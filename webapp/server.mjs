import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { Agent } from "undici";

const host = process.env.HOST;
const port = Number(process.env.PORT);

if (!host) {
  throw new Error("HOST is required");
}
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error("PORT must be an integer between 1 and 65535");
}

const clientRoot = fileURLToPath(new URL("./dist/", import.meta.url));
const clientRootPrefix = clientRoot.endsWith(sep) ? clientRoot : `${clientRoot}${sep}`;
const indexPath = resolve(clientRoot, "index.html");

const contentTypes = new Map([
  [".css", "text/css; charset=utf-8"],
  [".gif", "image/gif"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".webp", "image/webp"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
]);

// ---------------- WebDAV proxy ----------------
// Credentials arrive per-request from the browser, are forwarded to the user's
// own WebDAV server, and are never persisted or logged. Stream tickets live in
// memory only.

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const tickets = new Map();
const TICKET_TTL_MS = 10 * 60 * 1000;
const TICKET_MAX = 500;
const DAV_OP_METHODS = new Set(["MKCOL", "DELETE", "MOVE", "COPY"]);
const PROPFIND_BODY =
  '<?xml version="1.0" encoding="utf-8"?>' +
  '<D:propfind xmlns:D="DAV:"><D:prop>' +
  "<D:resourcetype/><D:getcontentlength/><D:getlastmodified/>" +
  "<D:displayname/><D:getcontenttype/>" +
  "<D:quota-used-bytes/><D:quota-available-bytes/>" +
  "</D:prop></D:propfind>";

function sendJson(response, status, value) {
  send(response, status, JSON.stringify(value), "application/json; charset=utf-8");
}

async function readJsonBody(request, limit = 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, "请求体过大");
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "无效的请求数据");
  }
}

function normalizeConn(raw) {
  if (!raw || typeof raw.url !== "string" || !raw.url.trim()) {
    throw new HttpError(400, "缺少服务器地址");
  }
  let url;
  try {
    url = new URL(raw.url.trim());
  } catch {
    throw new HttpError(400, "服务器地址格式不正确");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new HttpError(400, "仅支持 http/https 地址");
  }
  let username = typeof raw.username === "string" ? raw.username : "";
  let password = typeof raw.password === "string" ? raw.password : "";
  if (url.username) {
    username = decodeURIComponent(url.username);
    password = decodeURIComponent(url.password);
    url.username = "";
    url.password = "";
  }
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  url.search = "";
  url.hash = "";
  const auth = username
    ? "Basic " + Buffer.from(`${username}:${password}`).toString("base64")
    : null;
  return { base: url, auth, insecure: raw.insecure === true };
}

// Opt-in per connection: user explicitly allows self-signed certificates.
const insecureAgent = new Agent({ connect: { rejectUnauthorized: false } });

const BLOCK_PRIVATE_NETWORKS = process.env.BLOCK_PRIVATE_NETWORKS === "1";

function assertSafeTarget(url) {
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  // Always block cloud metadata endpoints (AWS/GCP/Azure/Alibaba).
  if (
    hostname === "169.254.169.254" ||
    hostname === "100.100.100.200" ||
    hostname === "metadata.google.internal" ||
    hostname === "fd00:ec2::254"
  ) {
    throw new HttpError(403, "禁止访问受限元数据地址");
  }
  if (BLOCK_PRIVATE_NETWORKS) {
    if (
      hostname === "localhost" ||
      hostname === "::1" ||
      /^127\./.test(hostname) ||
      /^10\./.test(hostname) ||
      /^192\.168\./.test(hostname) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(hostname) ||
      /^169\.254\./.test(hostname) ||
      /^(fc|fd|fe80:)/i.test(hostname)
    ) {
      throw new HttpError(403, "当前部署已禁用内网地址代理");
    }
  }
}

function joinDavUrl(conn, relPath, trailingSlash = false) {
  const clean = String(relPath ?? "").replace(/^\/+/, "").replace(/\/+$/, "");
  const encoded = clean
    .split("/")
    .filter((part) => part.length > 0)
    .map((part) => encodeURIComponent(part))
    .join("/");
  const suffix = trailingSlash && encoded ? `${encoded}/` : encoded;
  return new URL(suffix, conn.base);
}

async function davFetch(conn, relPath, init = {}, timeoutMs = 30_000, trailingSlash = false) {
  let currentUrl = joinDavUrl(conn, relPath, trailingSlash);
  assertSafeTarget(currentUrl);
  const initialOrigin = currentUrl.origin;
  const controller = new AbortController();
  const timer = timeoutMs
    ? setTimeout(() => controller.abort(), timeoutMs)
    : null;
  try {
    const maxRedirects = 5;
    let method = (init.method ?? "GET").toUpperCase();
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const headers = { ...(init.headers ?? {}) };
      if (conn.auth && currentUrl.origin === initialOrigin) {
        headers.authorization = conn.auth;
      } else {
        delete headers.authorization;
        delete headers.Authorization;
      }
      const res = await fetch(currentUrl, {
        ...init,
        method,
        headers,
        signal: controller.signal,
        redirect: "manual",
        ...(conn.insecure ? { dispatcher: insecureAgent } : {}),
      });
      if (
        res.status >= 300 &&
        res.status < 400 &&
        res.headers.has("location") &&
        hop < maxRedirects &&
        (!init.body || typeof init.body === "string")
      ) {
        const nextUrl = new URL(res.headers.get("location"), currentUrl);
        if (nextUrl.protocol !== "http:" && nextUrl.protocol !== "https:") {
          return res;
        }
        assertSafeTarget(nextUrl);
        await res.body?.cancel().catch(() => {});
        if (res.status === 303) method = "GET";
        currentUrl = nextUrl;
        continue;
      }
      return res;
    }
    throw new HttpError(502, "重定向次数过多");
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (controller.signal.aborted) {
      throw new HttpError(504, "连接服务器超时");
    }
    throw new HttpError(502, "无法连接服务器,请检查地址与网络");
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function decodeEntities(text) {
  const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  return text.replace(
    /&(?:#(\d+)|#x([0-9a-fA-F]+)|(amp|lt|gt|quot|apos));/g,
    (match, dec, hex, name) => {
      if (dec !== undefined) return String.fromCodePoint(Number(dec));
      if (hex !== undefined) return String.fromCodePoint(parseInt(hex, 16));
      return named[name] ?? match;
    },
  );
}

// Minimal namespace-agnostic XML parser for machine-generated DAV responses.
function parseXml(text) {
  const root = { tag: "#root", children: [] };
  const stack = [root];
  const pushText = (raw) => {
    const decoded = decodeEntities(raw);
    if (decoded.trim()) stack[stack.length - 1].children.push(decoded);
  };
  let i = 0;
  while (i < text.length) {
    const lt = text.indexOf("<", i);
    if (lt === -1) {
      pushText(text.slice(i));
      break;
    }
    if (lt > i) pushText(text.slice(i, lt));
    if (text.startsWith("<!--", lt)) {
      const end = text.indexOf("-->", lt);
      i = end === -1 ? text.length : end + 3;
      continue;
    }
    if (text.startsWith("<![CDATA[", lt)) {
      const end = text.indexOf("]]>", lt);
      stack[stack.length - 1].children.push(
        text.slice(lt + 9, end === -1 ? text.length : end),
      );
      i = end === -1 ? text.length : end + 3;
      continue;
    }
    if (text.startsWith("<?", lt) || text.startsWith("<!", lt)) {
      const end = text.indexOf(">", lt);
      i = end === -1 ? text.length : end + 1;
      continue;
    }
    // Scan past quoted attribute values so '>' inside an attribute does not prematurely close the tag.
    let gt = -1;
    let quote = "";
    for (let j = lt + 1; j < text.length; j += 1) {
      const ch = text[j];
      if (quote) {
        if (ch === quote) quote = "";
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        gt = j;
        break;
      }
    }
    if (gt === -1) break;
    const rawTag = text.slice(lt + 1, gt).trim();
    i = gt + 1;
    if (rawTag.startsWith("/")) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const selfClosing = rawTag.endsWith("/");
    const nameMatch = /^([^\s/>]+)/.exec(rawTag);
    if (!nameMatch) continue;
    const rawName = nameMatch[1].includes(":")
      ? nameMatch[1].split(":").pop()
      : nameMatch[1];
    const tag = rawName.toLowerCase();
    const node = { tag, children: [] };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) stack.push(node);
  }
  return root;
}

function childNode(node, tag) {
  const want = tag.toLowerCase();
  return (
    node.children.find((c) => typeof c === "object" && c.tag === want) ?? null
  );
}

function childNodes(node, tag) {
  const want = tag.toLowerCase();
  return node.children.filter((c) => typeof c === "object" && c.tag === want);
}

function nodeText(node) {
  if (!node) return "";
  return node.children
    .filter((c) => typeof c === "string")
    .join("")
    .trim();
}

function textOf(node, tag) {
  return nodeText(childNode(node, tag));
}

function parseMultistatus(xmlText) {
  const doc = parseXml(xmlText);
  const ms = childNode(doc, "multistatus");
  if (!ms) return [];
  return childNodes(ms, "response").map((resp) => {
    const props = {};
    for (const ps of childNodes(resp, "propstat")) {
      const status = textOf(ps, "status");
      if (status && !status.includes("200")) continue;
      const prop = childNode(ps, "prop");
      if (!prop) continue;
      for (const p of prop.children) {
        if (typeof p === "object") props[p.tag] = p;
      }
    }
    const rt = props.resourcetype;
    const mtimeText = nodeText(props.getlastmodified);
    const quotaUsedText = nodeText(props["quota-used-bytes"]);
    const quotaAvailText = nodeText(props["quota-available-bytes"]);
    const quotaUsed = quotaUsedText !== "" ? Number(quotaUsedText) : NaN;
    const quotaAvailable = quotaAvailText !== "" ? Number(quotaAvailText) : NaN;
    return {
      href: textOf(resp, "href"),
      isDir: Boolean(rt && childNode(rt, "collection")),
      size: Number(nodeText(props.getcontentlength)) || 0,
      mtime: mtimeText ? Date.parse(mtimeText) || 0 : 0,
      quotaUsed: Number.isFinite(quotaUsed) && quotaUsed >= 0 ? quotaUsed : null,
      quotaAvailable:
        Number.isFinite(quotaAvailable) && quotaAvailable >= 0 ? quotaAvailable : null,
    };
  });
}

function hrefToRel(href, base) {
  let u;
  try {
    u = new URL(href, base);
  } catch {
    return null;
  }
  let pathname;
  try {
    pathname = decodeURIComponent(u.pathname);
  } catch {
    pathname = u.pathname;
  }
  const rootPath = decodeURIComponent(base.pathname);
  let rel = pathname;
  if (rel.startsWith(rootPath)) {
    rel = rel.slice(rootPath.length);
  } else {
    const rootNoSlash = rootPath.replace(/\/+$/, "");
    if (rootNoSlash && (rel === rootNoSlash || rel.startsWith(`${rootNoSlash}/`))) {
      rel = rel.slice(rootNoSlash.length);
    }
  }
  return rel.replace(/^\/+/, "").replace(/\/+$/, "");
}

async function davList(conn, relPath, depth) {
  const res = await davFetch(
    conn,
    relPath,
    {
      method: "PROPFIND",
      headers: {
        depth: String(depth),
        "content-type": "application/xml; charset=utf-8",
      },
      body: PROPFIND_BODY,
    },
    30_000,
    true,
  );
  if (res.status === 401 || res.status === 403) {
    throw new HttpError(res.status, "认证失败,请检查用户名和密码");
  }
  if (res.status === 404) throw new HttpError(404, "目录不存在,请检查服务器地址");
  if (res.status === 429) throw new HttpError(429, "请求过于频繁(429),请稍后重试");
  if (res.status === 503) throw new HttpError(503, "服务器暂时繁忙(503),请稍后重试");
  if (res.status !== 207) {
    throw new HttpError(502, `服务器返回异常状态(${res.status})`);
  }
  const items = parseMultistatus(await res.text());
  const normSelf = String(relPath).replace(/^\/+/, "").replace(/\/+$/, "");
  const prefix = normSelf ? `${normSelf}/` : "";
  const entries = [];
  let quota = null;
  for (const item of items) {
    const rel = hrefToRel(item.href, conn.base);
    if (rel === null) continue;
    if (rel === normSelf) {
      if (item.quotaUsed !== null) {
        const total =
          item.quotaAvailable !== null && item.quotaUsed + item.quotaAvailable > 0
            ? item.quotaUsed + item.quotaAvailable
            : null;
        quota = { used: item.quotaUsed, total };
      }
      continue;
    }
    if (depth === 1) {
      if (!rel.startsWith(prefix)) continue;
      const rest = rel.slice(prefix.length);
      if (!rest || rest.includes("/")) continue;
    }
    entries.push({
      name: rel.split("/").pop() || rel,
      path: rel,
      dir: item.isDir,
      size: item.size,
      mtime: item.mtime,
    });
  }
  return { entries, quota };
}

async function davOp(conn, body) {
  const method = String(body.method ?? "").toUpperCase();
  if (!DAV_OP_METHODS.has(method)) throw new HttpError(400, "不支持的操作");
  const path = String(body.path ?? "");
  if (!path) throw new HttpError(400, "缺少文件路径");
  const dirSlash = body.isDir === true || method === "MKCOL";
  const headers = {};
  if (method === "MOVE" || method === "COPY") {
    const dest = String(body.dest ?? "");
    if (!dest) throw new HttpError(400, "缺少目标路径");
    headers.destination = joinDavUrl(conn, dest, dirSlash).href;
    headers.overwrite = "F";
  }
  const res = await davFetch(conn, path, { method, headers }, 30_000, dirSlash);
  await res.body?.cancel().catch(() => {});
  if (res.status === 401 || res.status === 403) {
    throw new HttpError(res.status, "认证失败或没有权限");
  }
  if (res.status === 404) throw new HttpError(404, "文件不存在");
  if (res.status === 409) throw new HttpError(409, "目标目录不存在");
  if (res.status === 412) throw new HttpError(412, "目标位置已存在同名文件");
  if (res.status === 423) throw new HttpError(423, "文件被锁定,无法操作");
  if (res.status === 429) throw new HttpError(429, "请求过于频繁(429),请稍后重试");
  if (res.status === 503) throw new HttpError(503, "服务器暂时繁忙(503),请稍后重试");
  if (res.status >= 400) throw new HttpError(502, `操作失败(${res.status})`);
  return { ok: true, status: res.status };
}

function pruneTickets() {
  const now = Date.now();
  for (const [id, ticket] of tickets) {
    if (ticket.expires < now) tickets.delete(id);
  }
}

function createTicket(conn, path) {
  pruneTickets();
  if (tickets.size >= TICKET_MAX) {
    tickets.delete(tickets.keys().next().value);
  }
  const id = randomUUID();
  tickets.set(id, { conn, path, expires: Date.now() + TICKET_TTL_MS });
  return id;
}

async function handleStream(request, response, id, download) {
  pruneTickets();
  const ticket = tickets.get(id);
  if (!ticket) {
    sendJson(response, 404, { error: "链接已过期,请重新打开文件" });
    return;
  }
  const headers = {};
  if (request.headers.range) headers.range = request.headers.range;
  const res = await davFetch(
    ticket.conn,
    ticket.path,
    { method: request.method === "HEAD" ? "HEAD" : "GET", headers },
    30_000,
  );
  if (res.status >= 400) {
    await res.body?.cancel().catch(() => {});
    sendJson(response, res.status === 401 ? 401 : 502, {
      error: `文件获取失败(${res.status})`,
    });
    return;
  }
  const contentType =
    res.headers.get("content-type") || "application/octet-stream";
  const outHeaders = {
    "content-type": contentType,
    "accept-ranges": "bytes",
    "cache-control": "private, max-age=300",
    "x-content-type-options": "nosniff",
  };
  // Neutralize active content served from this origin.
  if (/text\/html|application\/xhtml|image\/svg\+xml/i.test(contentType)) {
    outHeaders["content-security-policy"] = "sandbox";
  }
  const length = res.headers.get("content-length");
  if (length) outHeaders["content-length"] = length;
  const range = res.headers.get("content-range");
  if (range) outHeaders["content-range"] = range;
  if (download) {
    const name = ticket.path.split("/").pop() || "download";
    outHeaders["content-disposition"] =
      `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;
  }
  response.writeHead(res.status, outHeaders);
  if (request.method === "HEAD" || !res.body) {
    response.end();
    return;
  }
  const stream = Readable.fromWeb(res.body);
  stream.on("error", () => response.destroy());
  response.on("close", () => stream.destroy());
  stream.pipe(response);
}

async function handleUpload(request, response) {
  let connRaw;
  let path;
  try {
    connRaw = JSON.parse(
      Buffer.from(String(request.headers["x-dav-conn"] ?? ""), "base64").toString("utf8"),
    );
    path = decodeURIComponent(String(request.headers["x-dav-path"] ?? ""));
  } catch {
    throw new HttpError(400, "上传参数无效");
  }
  if (!path) throw new HttpError(400, "缺少目标路径");
  const conn = normalizeConn(connRaw);
  const headers = {
    "content-type": request.headers["content-type"] || "application/octet-stream",
  };
  const length = request.headers["content-length"];
  if (length) headers["content-length"] = length;
  const res = await davFetch(
    conn,
    path,
    {
      method: "PUT",
      headers,
      body: Readable.toWeb(request),
      duplex: "half",
    },
    0,
  );
  await res.body?.cancel().catch(() => {});
  if (res.status === 401 || res.status === 403) {
    throw new HttpError(res.status, "认证失败或没有上传权限");
  }
  if (res.status === 409) throw new HttpError(409, "目标目录不存在");
  if (res.status === 507) throw new HttpError(507, "服务器存储空间不足");
  if (res.status >= 400) throw new HttpError(502, `上传失败(${res.status})`);
  sendJson(response, 200, { ok: true });
}

function send(response, status, body, contentType) {
  response.writeHead(status, {
    "content-type": contentType,
    "x-content-type-options": "nosniff",
  });
  response.end(body);
}

function isInsideClientRoot(path) {
  return path === clientRoot || path.startsWith(clientRootPrefix);
}

async function existingFile(path) {
  try {
    const details = await stat(path);
    return details.isFile() ? path : null;
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") {
      return null;
    }
    throw error;
  }
}

async function resolveClientFile(pathname) {
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    return null;
  }

  const relativePath = decodedPath.replace(/^\/+/, "") || "index.html";
  const candidate = resolve(clientRoot, relativePath);
  if (!isInsideClientRoot(candidate)) {
    return null;
  }

  const file = await existingFile(candidate);
  if (file) {
    return file;
  }

  return extname(decodedPath) ? null : existingFile(indexPath);
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? "/", "http://qwenwork.local");

    if (url.pathname === "/healthz") {
      send(response, 200, "ok", "text/plain; charset=utf-8");
      return;
    }

    if (url.pathname === "/api/health") {
      send(
        response,
        200,
        JSON.stringify({ status: "ok" }),
        "application/json; charset=utf-8",
      );
      return;
    }

    if (url.pathname.startsWith("/api/dav/")) {
      try {
        if (request.method === "POST" && url.pathname === "/api/dav/list") {
          const body = await readJsonBody(request);
          const conn = normalizeConn(body.conn);
          const depth = body.depth === 0 ? 0 : 1;
          const result = await davList(conn, String(body.path ?? ""), depth);
          sendJson(response, 200, result);
          return;
        }
        if (request.method === "POST" && url.pathname === "/api/dav/test") {
          const body = await readJsonBody(request);
          const conn = normalizeConn(body.conn);
          const result = await davList(conn, "", 0);
          sendJson(response, 200, { ok: true, quota: result.quota });
          return;
        }
        if (request.method === "POST" && url.pathname === "/api/dav/op") {
          const body = await readJsonBody(request);
          const conn = normalizeConn(body.conn);
          sendJson(response, 200, await davOp(conn, body));
          return;
        }
        if (request.method === "POST" && url.pathname === "/api/dav/ticket") {
          const body = await readJsonBody(request);
          const conn = normalizeConn(body.conn);
          const path = String(body.path ?? "");
          if (!path) throw new HttpError(400, "缺少文件路径");
          const id = createTicket(conn, path);
          sendJson(response, 200, { url: `/api/dav/stream/${id}` });
          return;
        }
        if (request.method === "POST" && url.pathname === "/api/dav/upload") {
          await handleUpload(request, response);
          return;
        }
        const streamMatch = /^\/api\/dav\/stream\/([0-9a-f-]+)$/.exec(url.pathname);
        if (streamMatch && (request.method === "GET" || request.method === "HEAD")) {
          await handleStream(
            request,
            response,
            streamMatch[1],
            url.searchParams.get("dl") === "1",
          );
          return;
        }
        sendJson(response, 404, { error: "Not Found" });
        return;
      } catch (error) {
        if (error instanceof HttpError) {
          sendJson(response, error.status, { error: error.message });
          return;
        }
        console.error("DAV proxy request failed:", error?.message ?? error);
        sendJson(response, 500, { error: "服务内部错误" });
        return;
      }
    }

    if (url.pathname.startsWith("/api/")) {
      sendJson(response, 404, { error: "Not Found" });
      return;
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      response.setHeader("allow", "GET, HEAD");
      send(response, 405, "Method Not Allowed", "text/plain; charset=utf-8");
      return;
    }

    const file = await resolveClientFile(url.pathname);
    if (!file) {
      send(response, 404, "Not Found", "text/plain; charset=utf-8");
      return;
    }

    const body = request.method === "HEAD" ? undefined : await readFile(file);
    send(
      response,
      200,
      body,
      contentTypes.get(extname(file).toLowerCase()) ?? "application/octet-stream",
    );
  } catch (error) {
    console.error("Request failed", error);
    send(response, 500, "Internal Server Error", "text/plain; charset=utf-8");
  }
});

server.listen(port, host, () => {
  console.log(`QW Page server listening on http://${host}:${port}`);
});
