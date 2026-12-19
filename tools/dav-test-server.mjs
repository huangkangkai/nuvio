// Minimal in-memory WebDAV server for local end-to-end testing only.
import { createServer } from "node:http";

const AUTH = "Basic " + Buffer.from("demo:demo123").toString("base64");
const ROOT = "/dav/";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const pdf = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF",
);

const dirs = new Set(["照片", "照片/2026", "文档", "音乐", "视频", "备份", "应用", "[Airota&Nekomoe kissaten&VCB-Studio] 超长文件夹名称测试 女武神驱动 -美人鱼- [BDrip 1080P]"]);
const files = new Map([
  ["照片/2026/风景.png", { body: png, type: "image/png", m: Date.now() - 3600e3 }],
  ["照片/头像.jpg", { body: png, type: "image/jpeg", m: Date.now() - 86400e3 }],
  ["文档/笔记.txt", { body: Buffer.from("你好,WebDAV!\n这是一份测试笔记。\n第二行内容。"), type: "text/plain; charset=utf-8", m: Date.now() - 7200e3 }],
  ["文档/报告.pdf", { body: pdf, type: "application/pdf", m: Date.now() - 5 * 86400e3 }],
  ["音乐/歌曲.mp3", { body: Buffer.alloc(2048, 7), type: "audio/mpeg", m: Date.now() - 2 * 86400e3 }],
  ["视频/短片.mp4", { body: Buffer.alloc(4096, 9), type: "video/mp4", m: Date.now() - 3 * 86400e3 }],
  ["备份/资料.zip", { body: Buffer.alloc(1024, 1), type: "application/zip", m: Date.now() - 9 * 86400e3 }],
  ["应用/工具.apk", { body: Buffer.alloc(3072, 2), type: "application/vnd.android.package-archive", m: Date.now() - 12 * 86400e3 }],
  ["readme.md", { body: Buffer.from("# WebDAV 测试盘\n\n用于验证文件管理应用。"), type: "text/markdown; charset=utf-8", m: Date.now() - 60e3 }],
]);

const enc = (p) => p.split("/").map(encodeURIComponent).join("/");
const dec = (p) => {
  try { return decodeURIComponent(p); } catch { return p; }
};
const strip = (pathname) => {
  let p = dec(pathname);
  if (p.startsWith(ROOT)) p = p.slice(ROOT.length);
  return p.replace(/^\/+|\/+$/g, "");
};
const rfc = (ts) => new Date(ts).toUTCString();

function propfindXml(rel, depth) {
  const base = "http://127.0.0.1:8090" + ROOT;
  const items = [];
  const selfHref = base + enc(rel) + (rel && !files.has(rel) ? "/" : "");
  const isDir = !files.has(rel);
  let quota = "";
  if (rel === "") {
    const used = [...files.values()].reduce((s, f) => s + f.body.length, 0);
    quota = `<D:quota-used-bytes>${used}</D:quota-used-bytes><D:quota-available-bytes>${10 * 1024 ** 3}</D:quota-available-bytes>`;
  }
  items.push(
    `<D:response><D:href>${selfHref}</D:href><D:propstat><D:status>HTTP/1.1 200 OK</D:status><D:prop>` +
    `<D:resourcetype>${isDir ? "<D:collection/>" : ""}</D:resourcetype>` +
    (isDir ? "" : `<D:getcontentlength>${files.get(rel).body.length}</D:getcontentlength><D:getlastmodified>${rfc(files.get(rel).m)}</D:getlastmodified>`) +
    quota +
    `</D:prop></D:propstat></D:response>`,
  );
  if (depth === "1" && isDir) {
    const prefix = rel ? rel + "/" : "";
    for (const d of dirs) {
      if (d.startsWith(prefix) && d !== rel && !d.slice(prefix.length).includes("/")) {
        items.push(
          `<D:response><D:href>${base + enc(d)}/</D:href><D:propstat><D:status>HTTP/1.1 200 OK</D:status><D:prop><D:resourcetype><D:collection/></D:resourcetype><D:getlastmodified>${rfc(Date.now())}</D:getlastmodified></D:prop></D:propstat></D:response>`,
        );
      }
    }
    for (const [p, f] of files) {
      if (p.startsWith(prefix) && !p.slice(prefix.length).includes("/")) {
        items.push(
          `<D:response><D:href>${base + enc(p)}</D:href><D:propstat><D:status>HTTP/1.1 200 OK</D:status><D:prop><D:resourcetype/><D:getcontentlength>${f.body.length}</D:getcontentlength><D:getlastmodified>${rfc(f.m)}</D:getlastmodified><D:getcontenttype>${f.type}</D:getcontenttype></D:prop></D:propstat></D:response>`,
        );
      }
    }
  }
  return `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">${items.join("")}</D:multistatus>`;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1:8090");
  if (req.headers.authorization !== AUTH) {
    res.writeHead(401, { "www-authenticate": 'Basic realm="dav"' });
    res.end("Unauthorized");
    return;
  }
  const rel = strip(url.pathname);
  const method = req.method;

  if (method === "PROPFIND") {
    const depth = req.headers.depth === "0" ? "0" : "1";
    if (rel && !dirs.has(rel) && !files.has(rel)) { res.writeHead(404); res.end(); return; }
    const xml = propfindXml(rel, depth);
    res.writeHead(207, { "content-type": "application/xml; charset=utf-8" });
    res.end(xml);
    return;
  }
  if (method === "GET" || method === "HEAD") {
    const f = files.get(rel);
    if (!f) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "content-type": f.type, "content-length": f.body.length, "accept-ranges": "bytes" });
    res.end(method === "HEAD" ? undefined : f.body);
    return;
  }
  if (method === "PUT") {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const parent = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
    if (parent && !dirs.has(parent)) { res.writeHead(409); res.end(); return; }
    files.set(rel, { body: Buffer.concat(chunks), type: req.headers["content-type"] || "application/octet-stream", m: Date.now() });
    res.writeHead(201); res.end();
    return;
  }
  if (method === "MKCOL") {
    if (dirs.has(rel) || files.has(rel)) { res.writeHead(405); res.end(); return; }
    dirs.add(rel);
    res.writeHead(201); res.end();
    return;
  }
  if (method === "DELETE") {
    if (files.has(rel)) files.delete(rel);
    else if (dirs.has(rel)) {
      for (const d of [...dirs]) if (d === rel || d.startsWith(rel + "/")) dirs.delete(d);
      for (const p of [...files.keys()]) if (p.startsWith(rel + "/")) files.delete(p);
    } else { res.writeHead(404); res.end(); return; }
    res.writeHead(204); res.end();
    return;
  }
  if (method === "MOVE" || method === "COPY") {
    const destHeader = req.headers.destination;
    if (!destHeader) { res.writeHead(400); res.end(); return; }
    const dest = strip(new URL(destHeader).pathname);
    const src = files.get(rel);
    if (!src && !dirs.has(rel)) { res.writeHead(404); res.end(); return; }
    if (files.has(dest) || dirs.has(dest)) { res.writeHead(412); res.end(); return; }
    if (src) {
      files.set(dest, { ...src, m: Date.now() });
      if (method === "MOVE") files.delete(rel);
    } else {
      dirs.add(dest);
      if (method === "MOVE") dirs.delete(rel);
    }
    res.writeHead(201); res.end();
    return;
  }
  res.writeHead(405); res.end();
});

server.listen(8090, "127.0.0.1", () => console.log("test WebDAV on http://127.0.0.1:8090/dav/ (demo/demo123)"));
