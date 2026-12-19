import { useEffect, useRef, useState } from "react";
import { davTest } from "../api";
import { exportConnectionsBackup, importConnectionsBackup } from "../backup";
import { Empty, Sheet, useConfirm, useToast } from "../components";
import { Icon, connColor } from "../icons";
import { isNative, nativeSaveTextFile } from "../native";
import { newId } from "../store";
import { formatBytes, hostOf, type Conn } from "../types";

interface FormState {
  id: string | null;
  name: string;
  url: string;
  username: string;
  password: string;
  insecure: boolean;
}

const emptyForm: FormState = {
  id: null,
  name: "",
  url: "",
  username: "",
  password: "",
  insecure: false,
};

export function Connections({
  conns,
  activeId,
  addFormNonce = 0,
  onSelect,
  onSave,
  onDelete,
  onImport,
}: {
  conns: Conn[];
  activeId: string | null;
  addFormNonce?: number;
  onSelect: (id: string) => void;
  onSave: (conn: Conn) => void;
  onDelete: (id: string) => void;
  onImport: (imported: Conn[]) => number;
}) {
  const [form, setForm] = useState<FormState | null>(null);
  const [backupOpen, setBackupOpen] = useState<"export" | "import" | null>(null);
  const [backupPwd, setBackupPwd] = useState("");
  const [backupText, setBackupText] = useState("");
  const [backupBusy, setBackupBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [showPwd, setShowPwd] = useState(false);
  const handledNonceRef = useRef(0);
  const importFileRef = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const confirm = useConfirm();

  useEffect(() => {
    if (addFormNonce > 0 && addFormNonce !== handledNonceRef.current) {
      handledNonceRef.current = addFormNonce;
      setShowPwd(false);
      setForm(emptyForm);
    }
  }, [addFormNonce]);

  const set = (patch: Partial<FormState>) =>
    setForm((f) => (f ? { ...f, ...patch } : f));

  const validUrl = (url: string) => {
    try {
      const u = new URL(url.trim());
      return u.protocol === "http:" || u.protocol === "https:";
    } catch {
      return false;
    }
  };

  const test = async () => {
    if (!form || !validUrl(form.url)) {
      toast("请先填写正确的服务器地址", "err");
      return;
    }
    setTesting(true);
    try {
      const r = await davTest({
        id: "test",
        name: form.name,
        url: form.url.trim(),
        username: form.username.trim(),
        password: form.password,
        insecure: form.insecure,
      });
      toast(
        r.quota?.total
          ? `连接成功，空间 ${formatBytes(r.quota.used)} / ${formatBytes(r.quota.total)}`
          : "连接成功",
        "ok",
      );
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setTesting(false);
    }
  };

  const save = () => {
    if (!form) return;
    if (!validUrl(form.url)) {
      toast("服务器地址需以 http:// 或 https:// 开头", "err");
      return;
    }
    const url = form.url.trim();
    const conn: Conn = {
      id: form.id ?? newId(),
      name: form.name.trim() || hostOf(url),
      url,
      username: form.username.trim(),
      password: form.password,
      insecure: form.insecure,
    };
    onSave(conn);
    setForm(null);
    toast("已保存连接", "ok");
  };

  const remove = async (id: string, name: string) => {
    const ok = await confirm({
      title: `删除连接「${name}」？`,
      body: "只会移除本机保存的连接信息，不会删除网盘上的文件。",
      okText: "删除",
      danger: true,
    });
    if (!ok) return;
    onDelete(id);
    setForm(null);
    toast("已删除连接", "ok");
  };

  const openEdit = (c: Conn) => {
    setShowPwd(false);
    setForm({
      id: c.id,
      name: c.name,
      url: c.url,
      username: c.username,
      password: c.password,
      insecure: c.insecure === true,
    });
  };

  const openBackup = (mode: "export" | "import") => {
    setBackupPwd("");
    setBackupText("");
    setBackupOpen(mode);
  };

  const doGenerateBackup = async () => {
    if (conns.length === 0) {
      toast("当前没有可导出的连接", "err");
      return;
    }
    setBackupBusy(true);
    try {
      const json = await exportConnectionsBackup(conns, backupPwd);
      setBackupText(json);
      toast(backupPwd.trim() ? "已生成加密备份" : "已生成明文备份", "ok");
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setBackupBusy(false);
    }
  };

  const copyBackup = async () => {
    if (!backupText) return;
    try {
      await navigator.clipboard.writeText(backupText);
      toast("已复制到剪贴板", "ok");
    } catch {
      toast("复制失败，请手动全选复制", "err");
    }
  };

  const saveBackupFile = () => {
    if (!backupText) return;
    const stamp = new Date().toISOString().slice(0, 10);
    const filename = `webdav-connections-${stamp}.json`;
    if (isNative()) {
      const r = nativeSaveTextFile(filename, backupText);
      if (r.ok) toast(`已保存到下载目录：${filename}`, "ok");
      else toast(r.error ?? "保存失败", "err");
      return;
    }
    const blob = new Blob([backupText], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast("已下载备份文件", "ok");
  };

  const doImportBackup = async () => {
    if (!backupText.trim()) {
      toast("请先粘贴备份内容或选择备份文件", "err");
      return;
    }
    setBackupBusy(true);
    try {
      const imported = await importConnectionsBackup(backupText, backupPwd);
      const count = onImport(imported);
      setBackupOpen(null);
      toast(`已导入 ${count} 个连接`, "ok");
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setBackupBusy(false);
    }
  };

  return (
    <div className="screen">
      <header className="md-top-bar">
        <h1 className="md-top-title">连接管理</h1>
        <div className="header-actions">
          <button
            className="icon-btn"
            aria-label="备份与导入连接"
            onClick={() => openBackup(conns.length > 0 ? "export" : "import")}
          >
            <Icon name="shield" size={21} />
          </button>
          <button
            className="icon-btn"
            aria-label="添加连接"
            onClick={() => {
              setShowPwd(false);
              setForm(emptyForm);
            }}
          >
            <Icon name="plus" size={22} />
          </button>
        </div>
      </header>

      {conns.length === 0 ? (
        <div className="list-card" style={{ marginTop: 8 }}>
          <Empty
            icon="cloud"
            title="还没有连接"
            sub="添加你的 WebDAV 服务器，或点击右上角盾牌图标从备份导入"
            action={{
              label: "添加连接",
              onClick: () => {
                setShowPwd(false);
                setForm(emptyForm);
              },
            }}
          />
        </div>
      ) : (
        <div className="list-card" style={{ marginTop: 4 }}>
          {conns.map((c) => (
            <div
              key={c.id}
              role="button"
              tabIndex={0}
              className="row"
              onClick={() => onSelect(c.id)}
              onKeyDown={(ev) => {
                if (ev.key === "Enter" || ev.key === " ") {
                  ev.preventDefault();
                  onSelect(c.id);
                }
              }}
            >
              <span
                className="cat-block"
                style={{
                  background: `${connColor(c.id)}20`,
                  color: connColor(c.id),
                  width: 42,
                  height: 42,
                  borderRadius: 12,
                }}
              >
                <Icon name="cloud" size={22} strokeWidth={2} />
              </span>
              <span className="row-main">
                <span className="row-title">{c.name}</span>
                <span className="row-sub">
                  {hostOf(c.url)}
                  {c.username ? ` · ${c.username}` : ""}
                </span>
              </span>
              <span className="row-end">
                {c.id === activeId && <span className="md-badge">当前</span>}
                <button
                  type="button"
                  className="row-more-btn"
                  aria-label="编辑连接"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    openEdit(c);
                  }}
                >
                  <Icon name="pencil" size={18} />
                </button>
              </span>
            </div>
          ))}
        </div>
      )}

      <div className="scanning-note" style={{ padding: "18px 28px", lineHeight: 1.6, textAlign: "center" }}>
        {isNative() ? (
          <>连接凭据已通过 Android Keystore 加密保存在本机，App 直连你的 WebDAV 服务器。</>
        ) : (
          <>
            连接信息仅保存在本机浏览器中，
            <br />
            通过本应用服务端转发到你的 WebDAV 服务器。
          </>
        )}
      </div>

      {form && (
        <Sheet
          title={form.id ? "编辑连接" : "添加 WebDAV 连接"}
          onClose={() => setForm(null)}
        >
          <div className="field">
            <label>名称</label>
            <input
              value={form.name}
              placeholder="例如：我的坚果云"
              onChange={(e) => set({ name: e.target.value })}
            />
          </div>
          <div className="field">
            <label>服务器地址</label>
            <input
              value={form.url}
              placeholder="https://dav.jianguoyun.com/dav/"
              inputMode="url"
              autoCapitalize="off"
              autoCorrect="off"
              onChange={(e) => set({ url: e.target.value })}
            />
            <div className="field-hint">
              坚果云：dav.jianguoyun.com/dav/ · Alist：http://主机:5244/dav
            </div>
          </div>
          <div className="field">
            <label>用户名</label>
            <input
              value={form.username}
              placeholder="账号 / 邮箱"
              autoCapitalize="off"
              autoCorrect="off"
              onChange={(e) => set({ username: e.target.value })}
            />
          </div>
          <div className="field">
            <label>密码</label>
            <div style={{ position: "relative" }}>
              <input
                type={showPwd ? "text" : "password"}
                value={form.password}
                placeholder="密码或应用授权码"
                style={{ paddingRight: 46 }}
                onChange={(e) => set({ password: e.target.value })}
              />
              <button
                type="button"
                aria-label="显示密码"
                style={{
                  position: "absolute",
                  right: 12,
                  top: "50%",
                  transform: "translateY(-50%)",
                  color: "var(--md-on-surface-variant)",
                  display: "grid",
                  placeItems: "center",
                }}
                onClick={() => setShowPwd((v) => !v)}
              >
                <Icon name="eye" size={19} />
              </button>
            </div>
            <div className="field-hint">坚果云等服务请使用「应用密码 / 授权码」，而非登录密码。</div>
          </div>
          <div className="field">
            <div className="switch-row">
              <div style={{ minWidth: 0 }}>
                <div className="switch-label">允许自签名证书</div>
                <div className="field-hint" style={{ marginTop: 2 }}>
                  自建 NAS 等使用自签名 HTTPS 证书时开启；会降低连接安全性，仅对你信任的服务器开启
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={form.insecure}
                aria-label="允许自签名证书"
                className={`switch${form.insecure ? " on" : ""}`}
                onClick={() => set({ insecure: !form.insecure })}
              >
                <i />
              </button>
            </div>
          </div>
          <div className="sheet-sticky-actions">
            <div className="form-actions" style={{ margin: 0 }}>
              <button className="btn tonal" disabled={testing} onClick={() => void test()}>
                {testing ? <span className="spinner" /> : <Icon name="link" size={17} />}
                测试连接
              </button>
              <button className="btn" onClick={save}>
                保存
              </button>
            </div>
            {form.id && (
              <div className="form-actions" style={{ margin: "8px 0 0" }}>
                <button
                  className="btn text danger"
                  onClick={() => {
                    const c = conns.find((x) => x.id === form.id);
                    if (c) void remove(c.id, c.name);
                  }}
                >
                  <Icon name="trash" size={17} />
                  删除连接
                </button>
              </div>
            )}
          </div>
        </Sheet>
      )}

      <input
        ref={importFileRef}
        type="file"
        accept=".json,application/json,text/plain"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          void f.text().then((txt) => setBackupText(txt));
          e.target.value = "";
        }}
      />

      {backupOpen && (
        <Sheet
          title="连接备份与同步"
          sub="支持手机、平板与网页端之间加密迁移 WebDAV 连接"
          onClose={() => setBackupOpen(null)}
        >
          <div style={{ display: "flex", justifyContent: "center", padding: "0 20px 14px" }}>
            <div className="theme-pills" style={{ width: "100%", display: "flex" }}>
              <button
                type="button"
                className={`theme-pill${backupOpen === "export" ? " active" : ""}`}
                style={{ flex: 1, padding: "8px 0", fontSize: 13.5 }}
                onClick={() => {
                  setBackupOpen("export");
                  setBackupText("");
                }}
              >
                导出备份
              </button>
              <button
                type="button"
                className={`theme-pill${backupOpen === "import" ? " active" : ""}`}
                style={{ flex: 1, padding: "8px 0", fontSize: 13.5 }}
                onClick={() => {
                  setBackupOpen("import");
                  setBackupText("");
                }}
              >
                导入恢复
              </button>
            </div>
          </div>

          <div className="field">
            <label>{backupOpen === "export" ? "加密口令（强烈建议设置）" : "解密口令（若备份已加密）"}</label>
            <input
              type="password"
              value={backupPwd}
              placeholder={backupOpen === "export" ? "留空则导出明文 JSON" : "明文备份可留空"}
              onChange={(e) => setBackupPwd(e.target.value)}
            />
          </div>

          {backupOpen === "export" ? (
            <>
              <div className="form-actions" style={{ paddingTop: 0 }}>
                <button className="btn" disabled={backupBusy} onClick={() => void doGenerateBackup()}>
                  {backupBusy ? <span className="spinner" /> : <Icon name="shield" size={17} />}
                  生成备份（{conns.length} 个连接）
                </button>
              </div>
              {backupText && (
                <>
                  <div className="field" style={{ marginTop: 12 }}>
                    <label>备份内容</label>
                    <textarea className="backup-textarea" readOnly value={backupText} />
                  </div>
                  <div className="form-actions">
                    <button className="btn tonal" onClick={() => void copyBackup()}>
                      <Icon name="copy" size={17} />
                      复制文本
                    </button>
                    <button className="btn" onClick={saveBackupFile}>
                      <Icon name="download" size={17} />
                      保存文件
                    </button>
                  </div>
                </>
              )}
            </>
          ) : (
            <>
              <div className="field">
                <label>粘贴备份 JSON，或从本地选择文件</label>
                <textarea
                  className="backup-textarea"
                  placeholder='{"app":"webdav-file-manager", ...}'
                  value={backupText}
                  onChange={(e) => setBackupText(e.target.value)}
                />
              </div>
              <div className="form-actions">
                <button className="btn tonal" onClick={() => importFileRef.current?.click()}>
                  <Icon name="upload" size={17} />
                  选择文件
                </button>
                <button className="btn" disabled={backupBusy} onClick={() => void doImportBackup()}>
                  {backupBusy ? <span className="spinner" /> : <Icon name="check" size={17} />}
                  导入连接
                </button>
              </div>
            </>
          )}
        </Sheet>
      )}
    </div>
  );
}
