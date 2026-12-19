import { newId } from "./store";
import type { Conn } from "./types";

interface BackupEnvelope {
  app: "webdav-file-manager";
  v: 1;
  enc: boolean;
  salt?: string;
  iv?: string;
  data?: string;
  conns?: Conn[];
}

function bytesToB64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function b64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const buf = new ArrayBuffer(bin.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveKey(password: string, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 100_000, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function exportConnectionsBackup(conns: Conn[], passphrase: string): Promise<string> {
  const clean = conns.map((c) => ({
    id: c.id,
    name: c.name,
    url: c.url,
    username: c.username,
    password: c.password,
    insecure: c.insecure === true,
  }));
  const pwd = passphrase.trim();
  if (!pwd) {
    const env: BackupEnvelope = { app: "webdav-file-manager", v: 1, enc: false, conns: clean };
    return JSON.stringify(env, null, 2);
  }
  if (typeof crypto === "undefined" || !crypto.subtle) {
    throw new Error("当前环境不支持 WebCrypto 加密，请留空口令或改用 HTTPS / App");
  }
  const salt = new Uint8Array(new ArrayBuffer(16));
  const iv = new Uint8Array(new ArrayBuffer(12));
  crypto.getRandomValues(salt);
  crypto.getRandomValues(iv);
  const key = await deriveKey(pwd, salt);
  const plain = new TextEncoder().encode(JSON.stringify(clean));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain));
  const env: BackupEnvelope = {
    app: "webdav-file-manager",
    v: 1,
    enc: true,
    salt: bytesToB64(salt),
    iv: bytesToB64(iv),
    data: bytesToB64(cipher),
  };
  return JSON.stringify(env, null, 2);
}

function validateImportedConns(raw: unknown): Conn[] {
  if (!Array.isArray(raw)) throw new Error("备份内容格式无效");
  const out: Conn[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const url = typeof o.url === "string" ? o.url.trim() : "";
    if (!url || (!url.startsWith("http://") && !url.startsWith("https://"))) continue;
    out.push({
      id: typeof o.id === "string" && o.id.trim() ? o.id.trim() : newId(),
      name: typeof o.name === "string" && o.name.trim() ? o.name.trim() : url,
      url,
      username: typeof o.username === "string" ? o.username : "",
      password: typeof o.password === "string" ? o.password : "",
      insecure: o.insecure === true,
    });
  }
  if (out.length === 0) throw new Error("备份中没有有效的 WebDAV 连接");
  return out;
}

export async function importConnectionsBackup(text: string, passphrase: string): Promise<Conn[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.trim());
  } catch {
    throw new Error("备份文本不是有效的 JSON 格式");
  }
  if (!parsed || typeof parsed !== "object") throw new Error("备份内容格式无效");
  const env = parsed as Partial<BackupEnvelope>;
  if (env.app !== "webdav-file-manager") {
    throw new Error("不是本应用生成的连接备份");
  }
  if (!env.enc) {
    return validateImportedConns(env.conns);
  }
  const pwd = passphrase.trim();
  if (!pwd) throw new Error("该备份已加密，请输入解密口令");
  if (typeof crypto === "undefined" || !crypto.subtle) {
    throw new Error("当前环境不支持 WebCrypto 解密");
  }
  if (!env.salt || !env.iv || !env.data) {
    throw new Error("加密备份数据不完整");
  }
  try {
    const key = await deriveKey(pwd, b64ToBytes(env.salt));
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: b64ToBytes(env.iv) },
      key,
      b64ToBytes(env.data),
    );
    const json = new TextDecoder().decode(plain);
    return validateImportedConns(JSON.parse(json));
  } catch {
    throw new Error("解密失败，请检查口令是否正确或备份是否完整");
  }
}
