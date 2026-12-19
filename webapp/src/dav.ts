/**
 * Client-side WebDAV protocol helpers used by the native (APK) backend.
 * The web backend keeps using the server proxy; in the APK all requests go
 * through the native bridge directly to the user's WebDAV server.
 */
import type { Entry, ListResult, Quota } from "./types";

export const PROPFIND_BODY =
  '<?xml version="1.0" encoding="utf-8"?>' +
  '<D:propfind xmlns:D="DAV:"><D:prop>' +
  "<D:resourcetype/><D:getcontentlength/><D:getlastmodified/>" +
  "<D:displayname/><D:getcontenttype/>" +
  "<D:quota-used-bytes/><D:quota-available-bytes/>" +
  "</D:prop></D:propfind>";

export function basicAuth(username: string, password: string): string | null {
  if (!username) return null;
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return `Basic ${btoa(bin)}`;
}

export function normalizeBase(rawUrl: string): URL {
  const url = new URL(rawUrl.trim());
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("仅支持 http/https 地址");
  }
  if (url.username) {
    url.username = "";
    url.password = "";
  }
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  url.search = "";
  url.hash = "";
  return url;
}

export function buildDavUrl(
  baseUrl: URL,
  relPath: string,
  trailingSlash = false,
): string {
  const clean = String(relPath ?? "").replace(/^\/+/, "").replace(/\/+$/, "");
  const encoded = clean
    .split("/")
    .filter((p) => p.length > 0)
    .map((p) => encodeURIComponent(p))
    .join("/");
  const suffix = trailingSlash && encoded ? `${encoded}/` : encoded;
  return new URL(suffix, baseUrl).href;
}

/* ---------------- XML parsing ---------------- */

interface XmlNode {
  tag: string;
  children: (XmlNode | string)[];
}

function decodeEntities(text: string): string {
  const named: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
  };
  return text.replace(
    /&(?:#(\d+)|#x([0-9a-fA-F]+)|(amp|lt|gt|quot|apos));/g,
    (match, dec: string | undefined, hex: string | undefined, name: string | undefined) => {
      if (dec !== undefined) return String.fromCodePoint(Number(dec));
      if (hex !== undefined) return String.fromCodePoint(parseInt(hex, 16));
      return (name && named[name]) ?? match;
    },
  );
}

function parseXmlFallback(text: string): XmlNode {
  const root: XmlNode = { tag: "#root", children: [] };
  const stack: XmlNode[] = [root];
  const pushText = (raw: string) => {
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
    // Scan past quoted attribute values so '>' inside an attribute does not close the tag.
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
      ? nameMatch[1].split(":").pop()!
      : nameMatch[1];
    const node: XmlNode = { tag: rawName.toLowerCase(), children: [] };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) stack.push(node);
  }
  return root;
}

function domToXmlNode(el: Element): XmlNode {
  const tag = (el.localName || el.tagName.split(":").pop() || el.tagName).toLowerCase();
  const children: (XmlNode | string)[] = [];
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 1) {
      children.push(domToXmlNode(n as Element));
    } else if (n.nodeType === 3 || n.nodeType === 4) {
      const txt = n.nodeValue ?? "";
      if (txt.trim()) children.push(txt);
    }
  }
  return { tag, children };
}

function parseXml(text: string): XmlNode {
  if (typeof DOMParser !== "undefined") {
    try {
      const doc = new DOMParser().parseFromString(text, "application/xml");
      if (
        doc.documentElement &&
        doc.getElementsByTagName("parsererror").length === 0
      ) {
        return { tag: "#root", children: [domToXmlNode(doc.documentElement)] };
      }
    } catch {
      /* fall back to lightweight parser */
    }
  }
  return parseXmlFallback(text);
}

function childNode(node: XmlNode, tag: string): XmlNode | null {
  const want = tag.toLowerCase();
  return (
    node.children.find(
      (c): c is XmlNode => typeof c === "object" && c.tag === want,
    ) ?? null
  );
}

function childNodes(node: XmlNode, tag: string): XmlNode[] {
  const want = tag.toLowerCase();
  return node.children.filter(
    (c): c is XmlNode => typeof c === "object" && c.tag === want,
  );
}

function nodeText(node: XmlNode | null): string {
  if (!node) return "";
  return node.children
    .filter((c): c is string => typeof c === "string")
    .join("")
    .trim();
}

function textOf(node: XmlNode, tag: string): string {
  return nodeText(childNode(node, tag));
}

export interface DavItem {
  href: string;
  isDir: boolean;
  size: number;
  mtime: number;
  quotaUsed: number | null;
  quotaAvailable: number | null;
}

export function parseMultistatus(xmlText: string): DavItem[] {
  const doc = parseXml(xmlText);
  const ms = childNode(doc, "multistatus");
  if (!ms) return [];
  return childNodes(ms, "response").map((resp) => {
    const props: Record<string, XmlNode> = {};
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

export function hrefToRel(href: string, base: URL): string | null {
  let u: URL;
  try {
    u = new URL(href, base);
  } catch {
    return null;
  }
  let pathname: string;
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

export function mapListResult(
  items: DavItem[],
  base: URL,
  relPath: string,
  depth: 0 | 1,
): ListResult {
  const normSelf = String(relPath).replace(/^\/+/, "").replace(/\/+$/, "");
  const prefix = normSelf ? `${normSelf}/` : "";
  const entries: Entry[] = [];
  let quota: Quota | null = null;
  for (const item of items) {
    const rel = hrefToRel(item.href, base);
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

export function davStatusError(status: number, context: "list" | "op" | "upload"): Error {
  if (status === 401 || status === 403) {
    return new Error(context === "upload" ? "认证失败或没有上传权限" : "认证失败,请检查用户名和密码");
  }
  if (status === 404) {
    return new Error(context === "list" ? "目录不存在,请检查服务器地址" : "文件不存在");
  }
  if (status === 409) return new Error("目标目录不存在");
  if (status === 412) return new Error("目标位置已存在同名文件");
  if (status === 423) return new Error("文件被锁定,无法操作");
  if (status === 429) return new Error("请求过于频繁(429),请稍后重试");
  if (status === 503) return new Error("服务器暂时繁忙(503),请稍后重试");
  if (status === 507) return new Error("服务器存储空间不足");
  if (status === 0) return new Error("无法连接服务器,请检查地址与网络");
  return new Error(`服务器返回异常状态(${status})`);
}
