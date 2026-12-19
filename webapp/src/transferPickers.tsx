import { useEffect, useState } from "react";
import { davList, davOp } from "./api";
import { Empty, PromptDialog, Sheet, useToast } from "./components";
import { Icon, connColor } from "./icons";
import {
  nativeLocalList,
  nativeLocalOp,
  nativeLocalStatus,
  nativeRequestLocalPermission,
  subscribeNativeResume,
} from "./native";
import { hostOf, joinPath, parentPath, type Conn, type Entry } from "./types";

const QUICK_LOCAL_DIRS: { dir: string; label: string }[] = [
  { dir: "Download", label: "下载" },
  { dir: "DCIM", label: "相册" },
  { dir: "Pictures", label: "图片" },
  { dir: "Documents", label: "文档" },
  { dir: "Movies", label: "视频" },
  { dir: "Music", label: "音乐" },
];

export function LocalFolderPicker({
  title,
  confirmLabel = "选择此文件夹",
  exclude = [],
  onPick,
  onClose,
}: {
  title: string;
  confirmLabel?: string;
  exclude?: string[];
  onPick: (relPath: string) => void;
  onClose: () => void;
}) {
  const [granted, setGranted] = useState(() => nativeLocalStatus().granted);
  const [path, setPath] = useState("");
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState("");
  const [reloadNonce, setReloadNonce] = useState(0);
  const [creating, setCreating] = useState(false);
  const toast = useToast();

  useEffect(() => {
    return subscribeNativeResume(() => {
      const ok = nativeLocalStatus().granted;
      setGranted(ok);
      if (ok) setReloadNonce((n) => n + 1);
    });
  }, []);

  useEffect(() => {
    if (!granted) return;
    let alive = true;
    setEntries(null);
    setError("");
    nativeLocalList(path, false)
      .then((list) => {
        if (!alive) return;
        setEntries(
          list
            .filter((e) => e.dir && !exclude.includes(e.path))
            .sort((a, b) => a.name.localeCompare(b.name, "zh")),
        );
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [granted, path, exclude, reloadNonce]);

  const doCreate = async (name: string) => {
    const trimmed = name.trim();
    if (!trimmed || trimmed === "." || trimmed === ".." || /[/\\]/.test(trimmed)) {
      toast("文件夹名称不合法", "err");
      return;
    }
    setCreating(false);
    try {
      const target = joinPath(path, trimmed);
      await nativeLocalOp("MKCOL", target);
      toast("已创建文件夹", "ok");
      setPath(target);
      setReloadNonce((n) => n + 1);
    } catch (e) {
      toast((e as Error).message, "err");
    }
  };

  const crumbs = path ? path.split("/") : [];

  return (
    <>
      <Sheet title={title} sub={path ? `/本机存储/${path}` : "/本机存储"} onClose={onClose}>
        {!granted ? (
          <Empty
            icon="phone"
            title="需要本机存储访问权限"
            sub="授权后即可选择任意本机文件夹来保存或转移文件"
            action={{
              label: "授予存储权限",
              onClick: () => nativeRequestLocalPermission(),
            }}
          />
        ) : (
          <>
            <div className="crumbs" style={{ padding: "0 16px 8px" }}>
              <button className={`crumb${path === "" ? " current" : ""}`} onClick={() => setPath("")}>
                本机存储
              </button>
              {crumbs.map((seg, i) => (
                <button
                  key={i}
                  className={`crumb${i === crumbs.length - 1 ? " current" : ""}`}
                  onClick={() => setPath(crumbs.slice(0, i + 1).join("/"))}
                >
                  {seg}
                </button>
              ))}
            </div>

            {path === "" && entries && (
              <div className="crumbs" style={{ padding: "0 16px 10px" }}>
                {QUICK_LOCAL_DIRS.filter((q) => entries.some((e) => e.name === q.dir)).map((q) => (
                  <button key={q.dir} className="crumb" onClick={() => setPath(q.dir)}>
                    {q.label}
                  </button>
                ))}
              </div>
            )}

            <div className="action-list" style={{ maxHeight: "42dvh", overflowY: "auto" }}>
              {path !== "" && (
                <button className="action-item" onClick={() => setPath(parentPath(path))}>
                  <Icon name="arrow-up" size={21} />
                  <span>上一级</span>
                </button>
              )}
              {error && (
                <div className="empty" style={{ padding: 28 }}>
                  <div className="empty-sub">{error}</div>
                </div>
              )}
              {!entries && !error && (
                <div className="scanning-note" style={{ padding: 24 }}>
                  <span className="spinner" /> 加载中…
                </div>
              )}
              {entries?.map((e) => (
                <button key={e.path} className="action-item" onClick={() => setPath(e.path)}>
                  <Icon name="folder" size={21} />
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {e.name}
                  </span>
                  <span className="action-end">
                    <Icon name="chevron-right" size={16} />
                  </span>
                </button>
              ))}
              {entries?.length === 0 && !error && (
                <div className="empty" style={{ padding: 24 }}>
                  <div className="empty-sub">没有子文件夹</div>
                </div>
              )}
            </div>

            <div className="form-actions">
              <button className="btn ghost" onClick={() => setCreating(true)}>
                <Icon name="plus" size={17} />
                新建
              </button>
              <button
                className="btn"
                onClick={() => {
                  if (exclude.includes(path)) {
                    toast("不能操作到所选文件夹自身", "err");
                    return;
                  }
                  onPick(path);
                }}
              >
                {confirmLabel}
              </button>
            </div>
          </>
        )}
      </Sheet>

      {creating && (
        <PromptDialog
          title="新建本机文件夹"
          placeholder="文件夹名称"
          okText="创建"
          onSubmit={(v) => void doCreate(v)}
          onClose={() => setCreating(false)}
        />
      )}
    </>
  );
}

export function CloudTransferPicker({
  title,
  conns,
  initialConnId,
  confirmLabel = "传输到此文件夹",
  onPick,
  onAddConn,
  onClose,
}: {
  title: string;
  conns: Conn[];
  initialConnId: string | null;
  confirmLabel?: string;
  onPick: (conn: Conn, remoteDir: string) => void;
  onAddConn?: () => void;
  onClose: () => void;
}) {
  const [connId, setConnId] = useState<string>(
    () => (initialConnId && conns.some((c) => c.id === initialConnId) ? initialConnId : conns[0]?.id ?? ""),
  );
  const conn = conns.find((c) => c.id === connId) ?? conns[0] ?? null;
  const [path, setPath] = useState("");
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState("");
  const [reloadNonce, setReloadNonce] = useState(0);
  const [creating, setCreating] = useState(false);
  const toast = useToast();

  useEffect(() => {
    setPath("");
  }, [conn?.id]);

  useEffect(() => {
    if (!conn) return;
    let alive = true;
    setEntries(null);
    setError("");
    davList(conn, path)
      .then((r) => {
        if (!alive) return;
        setEntries(
          r.entries
            .filter((e) => e.dir)
            .sort((a, b) => a.name.localeCompare(b.name, "zh")),
        );
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [conn, path, reloadNonce]);

  const doCreate = async (name: string) => {
    if (!conn) return;
    const trimmed = name.trim();
    if (!trimmed || trimmed === "." || trimmed === ".." || /[/\\]/.test(trimmed)) {
      toast("文件夹名称不合法", "err");
      return;
    }
    setCreating(false);
    try {
      const target = joinPath(path, trimmed);
      await davOp(conn, "MKCOL", target, undefined, true);
      toast("已创建云端文件夹", "ok");
      setPath(target);
      setReloadNonce((n) => n + 1);
    } catch (e) {
      toast((e as Error).message, "err");
    }
  };

  const crumbs = path ? path.split("/") : [];

  return (
    <>
      <Sheet
        title={title}
        sub={conn ? `${conn.name} · ${path ? `/${path}` : hostOf(conn.url)}` : "尚未配置 WebDAV 网盘"}
        onClose={onClose}
      >
        {!conn ? (
          <Empty
            icon="cloud"
            title="还没有云端网盘"
            sub="请先添加一个 WebDAV 连接，即可将本机文件传输到云端"
            action={
              onAddConn
                ? {
                    label: "添加连接",
                    onClick: () => {
                      onClose();
                      onAddConn();
                    },
                  }
                : undefined
            }
          />
        ) : (
          <>
            {conns.length > 1 && (
              <div className="crumbs" style={{ padding: "0 16px 10px" }}>
                {conns.map((c) => (
                  <button
                    key={c.id}
                    className={`crumb${c.id === conn.id ? " current" : ""}`}
                    onClick={() => setConnId(c.id)}
                  >
                    <span
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: "50%",
                        background: connColor(c.id),
                        marginRight: 6,
                      }}
                    />
                    {c.name}
                  </button>
                ))}
              </div>
            )}

            <div className="crumbs" style={{ padding: "0 16px 10px" }}>
              <button className={`crumb${path === "" ? " current" : ""}`} onClick={() => setPath("")}>
                根目录
              </button>
              {crumbs.map((seg, i) => (
                <button
                  key={i}
                  className={`crumb${i === crumbs.length - 1 ? " current" : ""}`}
                  onClick={() => setPath(crumbs.slice(0, i + 1).join("/"))}
                >
                  {seg}
                </button>
              ))}
            </div>

            <div className="action-list" style={{ maxHeight: "42dvh", overflowY: "auto" }}>
              {path !== "" && (
                <button className="action-item" onClick={() => setPath(parentPath(path))}>
                  <Icon name="arrow-up" size={21} />
                  <span>上一级</span>
                </button>
              )}
              {error && (
                <div className="empty" style={{ padding: 28 }}>
                  <div className="empty-sub">{error}</div>
                </div>
              )}
              {!entries && !error && (
                <div className="scanning-note" style={{ padding: 24 }}>
                  <span className="spinner" /> 加载中…
                </div>
              )}
              {entries?.map((e) => (
                <button key={e.path} className="action-item" onClick={() => setPath(e.path)}>
                  <Icon name="folder" size={21} />
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {e.name}
                  </span>
                  <span className="action-end">
                    <Icon name="chevron-right" size={16} />
                  </span>
                </button>
              ))}
              {entries?.length === 0 && !error && (
                <div className="empty" style={{ padding: 24 }}>
                  <div className="empty-sub">没有子文件夹</div>
                </div>
              )}
            </div>

            <div className="form-actions">
              <button className="btn ghost" onClick={() => setCreating(true)}>
                <Icon name="plus" size={17} />
                新建
              </button>
              <button className="btn" onClick={() => onPick(conn, path)}>
                {confirmLabel}
              </button>
            </div>
          </>
        )}
      </Sheet>

      {creating && (
        <PromptDialog
          title="新建云端文件夹"
          placeholder="文件夹名称"
          okText="创建"
          onSubmit={(v) => void doCreate(v)}
          onClose={() => setCreating(false)}
        />
      )}
    </>
  );
}
