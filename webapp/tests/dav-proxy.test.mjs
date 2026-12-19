import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { spawn } from "node:child_process";
import test from "node:test";

async function openPort() {
  const s = createNetServer();
  await new Promise((resolve, reject) => {
    s.once("error", reject);
    s.listen(0, "127.0.0.1", resolve);
  });
  const addr = s.address();
  await new Promise((resolve, reject) => s.close((e) => (e ? reject(e) : resolve())));
  if (!addr || typeof addr === "string") throw new Error("failed to allocate port");
  return addr.port;
}

async function waitForHealth(baseUrl, child) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited ${child.exitCode}`);
    try {
      const r = await fetch(`${baseUrl}/healthz`);
      if (r.ok) return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error("proxy server did not become ready");
}

test("WebDAV proxy: quota null/full, XML edge cases, trailing slash, redirect auth stripping, SSRF guard", async () => {
  const cdnPort = await openPort();
  const davPort = await openPort();
  const proxyPort = await openPort();

  let cdnReceivedAuth = "NOT_CALLED";
  const cdnServer = createServer((req, res) => {
    cdnReceivedAuth = req.headers.authorization ?? null;
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end("cdn-file-body");
  });
  await new Promise((r) => cdnServer.listen(cdnPort, "127.0.0.1", r));

  const seenRequests = [];
  const davServer = createServer((req, res) => {
    seenRequests.push({
      method: req.method,
      url: req.url,
      dest: req.headers.destination ?? null,
    });
    if (req.url === "/dav/no-quota/" && req.method === "PROPFIND") {
      // Server omits quota-used-bytes and uses mixed-case tags + '>' inside an attribute.
      const xml =
        `<?xml version="1.0" encoding="utf-8"?>` +
        `<D:MultiStatus xmlns:D="DAV:" data-note="a > b">` +
        `<D:Response><D:Href>/dav/no-quota/</D:Href><D:PropStat><D:Status>HTTP/1.1 200 OK</D:Status>` +
        `<D:Prop><D:ResourceType><D:Collection/></D:ResourceType></D:Prop></D:PropStat></D:Response>` +
        `<D:Response><D:Href>/dav/no-quota/hello%20world.txt</D:Href><D:PropStat><D:Status>HTTP/1.1 200 OK</D:Status>` +
        `<D:Prop><D:ResourceType/><D:GetContentLength>123</D:GetContentLength></D:Prop></D:PropStat></D:Response>` +
        `</D:MultiStatus>`;
      res.writeHead(207, { "content-type": "application/xml; charset=utf-8" });
      res.end(xml);
      return;
    }
    if (req.url === "/dav/full-quota/" && req.method === "PROPFIND") {
      const xml =
        `<?xml version="1.0" encoding="utf-8"?>` +
        `<D:multistatus xmlns:D="DAV:">` +
        `<D:response><D:href>/dav/full-quota/</D:href><D:propstat><D:status>HTTP/1.1 200 OK</D:status>` +
        `<D:prop><D:resourcetype><D:collection/></D:resourcetype>` +
        `<D:quota-used-bytes>5000</D:quota-used-bytes><D:quota-available-bytes>0</D:quota-available-bytes>` +
        `</D:prop></D:propstat></D:response></D:multistatus>`;
      res.writeHead(207, { "content-type": "application/xml; charset=utf-8" });
      res.end(xml);
      return;
    }
    if (req.url === "/dav/no-quota/redir.txt" && req.method === "GET") {
      res.writeHead(302, { location: `http://127.0.0.1:${cdnPort}/direct/redir.txt` });
      res.end();
      return;
    }
    if (req.method === "MKCOL" || req.method === "MOVE") {
      res.writeHead(201);
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => davServer.listen(davPort, "127.0.0.1", r));

  const proxy = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(proxyPort) },
    stdio: "pipe",
  });
  const base = `http://127.0.0.1:${proxyPort}`;

  try {
    await waitForHealth(base, proxy);

    // 1. Missing quota must produce quota: null (not { used: 0, total: null }),
    //    and XML parser must handle '>' in attributes & mixed-case tags.
    const listRes = await fetch(`${base}/api/dav/list`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        conn: { url: `http://127.0.0.1:${davPort}/dav/no-quota/`, username: "u", password: "p" },
        path: "",
      }),
    });
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.equal(listJson.quota, null);
    assert.equal(listJson.entries.length, 1);
    assert.equal(listJson.entries[0].name, "hello world.txt");
    assert.equal(listJson.entries[0].size, 123);

    // 2. Full disk (quota-available-bytes = 0) must still preserve total = 5000.
    const fullRes = await fetch(`${base}/api/dav/test`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        conn: { url: `http://127.0.0.1:${davPort}/dav/full-quota/`, username: "u", password: "p" },
      }),
    });
    assert.equal(fullRes.status, 200);
    assert.deepEqual(await fullRes.json(), { ok: true, quota: { used: 5000, total: 5000 } });

    // 3. Directory MKCOL & MOVE must preserve trailing slash on URL & Destination.
    const mkRes = await fetch(`${base}/api/dav/op`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        conn: { url: `http://127.0.0.1:${davPort}/dav/no-quota/`, username: "u", password: "p" },
        method: "MKCOL",
        path: "newdir",
        isDir: true,
      }),
    });
    assert.equal(mkRes.status, 200);
    assert.equal(seenRequests[seenRequests.length - 1].url, "/dav/no-quota/newdir/");

    const mvRes = await fetch(`${base}/api/dav/op`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        conn: { url: `http://127.0.0.1:${davPort}/dav/no-quota/`, username: "u", password: "p" },
        method: "MOVE",
        path: "olddir",
        dest: "renamed",
        isDir: true,
      }),
    });
    assert.equal(mvRes.status, 200);
    const mvReq = seenRequests[seenRequests.length - 1];
    assert.equal(mvReq.url, "/dav/no-quota/olddir/");
    assert.ok(mvReq.dest?.endsWith("/dav/no-quota/renamed/"));

    // 4. Cross-origin 302 redirect via stream ticket must strip Authorization header.
    const tkRes = await fetch(`${base}/api/dav/ticket`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        conn: { url: `http://127.0.0.1:${davPort}/dav/no-quota/`, username: "u", password: "secret" },
        path: "redir.txt",
      }),
    });
    const { url: streamPath } = await tkRes.json();
    const streamRes = await fetch(`${base}${streamPath}`);
    assert.equal(streamRes.status, 200);
    assert.equal(await streamRes.text(), "cdn-file-body");
    assert.equal(cdnReceivedAuth, null);

    // 5. Cloud metadata SSRF target must be rejected with 403.
    const ssrfRes = await fetch(`${base}/api/dav/test`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        conn: { url: "http://169.254.169.254/latest/meta-data/", username: "", password: "" },
      }),
    });
    assert.equal(ssrfRes.status, 403);
  } finally {
    proxy.kill("SIGTERM");
    await new Promise((r) => proxy.once("close", r));
    await new Promise((r) => davServer.close(r));
    await new Promise((r) => cdnServer.close(r));
  }
});
