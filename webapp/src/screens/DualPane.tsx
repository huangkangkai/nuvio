import { useCallback, useEffect, useMemo, useState } from "react";
import { davList, davOp } from "../api";
import { Empty, PromptDialog, SkeletonRows, Thumb, useBackHandler, useToast } from "../components";
import { Icon } from "../icons";
import {
  hasLocalStorage,
  nativeLocalList,
  nativeLocalOp,
  nativeLocalStatus,
  nativeRequestLocalPermission,
} from "../native";
import { transferCloudToCloud, transferCloudToLocal, transferLocalToCloud } from "../transfer";
import { useTransfers } from "../transferCenter";
import { formatBytes, joinPath, parentPath, sortEntries, type Conn, type Entry } from "../types";
import type { IndexPatch } from "./Browser";

export type PaneSource = { kind: "local" } | { kind: "dav"; connId: string };

interface PaneProps {
  side: "left" | "right";
  source: PaneSource;
  otherSource: PaneSource;
  otherPath: string;
  conns: Conn[];
  thumbs: boolean;
  reloadToken: number;
  onChangeSource: (src: PaneSource) => void;
  onPathChange: (p: string) => void;
  onTransferToOther: (items: Entry[], move: boolean) => void;
  onPreview: (items: Entry[], idx: number, source: PaneSource) => void;
}

function Pane({
  side,
  source,
  otherSource,
  otherPath,
  conns,
  thumbs,
  reloadToken,
  onChangeSource,
  onPathChange,
  onTransferToOther,
  onPreview,
}: PaneProps) {
  const [path, setPath] = useState("");
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [localGranted, setLocalGranted] = useState(() => nativeLocalStatus().granted);
  const toast = useToast();

  const conn = source.kind === "dav" ? conns.find((c) => c.id === source.connId) ?? null : null;

  useEffect(() => {
    setPath("");
    setSelected(new Set());
    onPathChange("");
  }, [source.kind, source.kind === "dav" ? source.connId : "", onPathChange]);

  const load = useCallback(async () => {
    setEntries(null);
    setError("");
    try {
      if (source.kind === "local") {
        const ok = nativeLocalStatus().granted;
        setLocalGranted(ok);
        if (!ok) {
          setEntries([]);
          return;
        }
        const list = await nativeLocalList(path, false);
        setEntries(sortEntries(list, "name", "asc"));
      } else {
        if (!conn) {
          setEntries([]);
          return;
        }
        const r = await davList(conn, path);
        setEntries(sortEntries(r.entries, "name", "asc"));
      }
    } catch (e) {
      setError((e as Error).message);
      setEntries([]);
    }
  }, [source.kind, conn, path]);

  useEffect(() => {
    void load();
  }, [load, reloadToken]);

  const navigate = (next: string) => {
    setSelected(new Set());
    setPath(next);
    onPathChange(next);
  };

  const toggle = (p: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });
  };

  const previewable = useMemo(() => (entries ?? []).filter((e) => !e.dir), [entries]);
  const selectedEntries = useMemo(
    () => (entries ?? []).filter((e) => selected.has(e.path)),
    [entries, selected],
  );

  const otherLabel =
    otherSource.kind === "local"
      ? `本机/${otherPath}`
      : `${conns.find((c) => c.id === otherSource.connId)?.name ?? "云端"}/${otherPath}`;

  const createFolder = async (name: string) => {
    const trimmed = name.trim();
    if (!trimmed || /[/\\]/.test(trimmed) || trimmed === "." || trimmed === "..") {
      toast("文件夹名称不合法", "err");
      return;
    }
    setCreatingFolder(false);
    try {
      const target = joinPath(path, trimmed);
      if (source.kind === "local") await nativeLocalOp("MKCOL", target);
      else if (conn) await davOp(conn, "MKCOL", target, undefined, true);
      toast("已创建文件夹", "ok");
      void load();
    } catch (e) {
      toast((e as Error).message, "err");
    }
  };

  const selectVal = source.kind === "local" ? "__local__" : source.connId;
  const crumbs = path ? path.split("/") : [];

  return (
    <section className="dual-pane">
      <div className="dual-pane-head">
        <select
          className="dual-select"
          aria-label={side === "left" ? "左侧存储位置" : "右侧存储位置"}
          value={selectVal}
          onChange={(e) => {
            const v = e.target.value;
            if (v === "__local__") onChangeSource({ kind: "local" });
            else onChangeSource({ kind: "dav", connId: v });
          }}
        >
          {hasLocalStorage() && <option value="__local__">📱 本机存储</option>}
          {conns.map((c) => (
            <option key={c.id} value={c.id}>
              ☁️ {c.name}
            </option>
          ))}
        </select>
        <div className="header-actions" style={{ gap: 2 }}>
          {path !== "" && (
            <button className="icon-btn" aria-label="上一级" onClick={() => navigate(parentPath(path))}>
              <Icon name="arrow-up" size={18} />
            </button>
          )}
          <button className="icon-btn" aria-label="新建文件夹" onClick={() => setCreatingFolder(true)}>
            <Icon name="plus" size={18} />
          </button>
          <button className="icon-btn" aria-label="刷新" onClick={() => void load()}>
            <Icon name="refresh" size={18} />
          </button>
        </div>
      </div>

      <div className="crumbs" style={{ padding: "2px 12px 8px" }}>
        <button className={`crumb${path === "" ? " current" : ""}`} onClick={() => navigate("")}>
          {source.kind === "local" ? "本机" : "根目录"}
        </button>
        {crumbs.map((seg, i) => (
          <button
            key={i}
            className={`crumb${i === crumbs.length - 1 ? " current" : ""}`}
            onClick={() => navigate(crumbs.slice(0, i + 1).join("/"))}
          >
            {seg}
          </button>
        ))}
      </div>

      <div className="dual-pane-body">
        {source.kind === "local" && !localGranted ? (
          <Empty
            icon="phone"
            title="需要本机存储权限"
            action={{ label: "前往授权", onClick: () => nativeRequestLocalPermission() }}
          />
        ) : entries === null ? (
          <SkeletonRows n={5} />
        ) : error ? (
          <Empty icon="alert" title="加载失败" sub={error} action={{ label: "重试", onClick: () => void load() }} />
        ) : entries.length === 0 ? (
          <Empty title="空文件夹" />
        ) : (
          <div className="list-card" style={{ margin: "0 10px 12px" }}>
            {entries.map((e) => {
              const isSel = selected.has(e.path);
              return (
                <div
                  key={e.path}
                  role="button"
                  tabIndex={0}
                  className={`row${isSel ? " selected" : ""}`}
                  style={{ minHeight: 54, padding: "8px 10px" }}
                  onClick={() => {
                    if (e.dir) navigate(e.path);
                    else {
                      const idx = previewable.findIndex((x) => x.path === e.path);
                      onPreview(previewable, Math.max(0, idx), source);
                    }
                  }}
                >
                  <button
                    type="button"
                    aria-label={isSel ? "取消选择" : "选择"}
                    className={`check${isSel ? " on" : ""}`}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      toggle(e.path);
                    }}
                  >
                    {isSel && <Icon name="check" size={14} strokeWidth={3} />}
                  </button>
                  <Thumb
                    conn={conn}
                    entry={e}
                    size={36}
                    enabled={thumbs}
                    local={source.kind === "local"}
                  />
                  <span className="row-main">
                    <span className="row-title" style={{ fontSize: 14 }}>
                      {e.name}
                    </span>
                    <span className="row-sub" style={{ fontSize: 11.5 }}>
                      {e.dir ? "文件夹" : formatBytes(e.size)}
                    </span>
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {selectedEntries.length > 0 && (
        <div className="dual-pane-foot">
          <span className="dual-foot-info">
            已选 {selectedEntries.length} 项 → {otherLabel}
          </span>
          <div style={{ display: "flex", gap: 6 }}>
            <button
              className="btn tonal"
              style={{ height: 34, padding: "0 12px", fontSize: 12.5 }}
              onClick={() => {
                onTransferToOther(selectedEntries, false);
                setSelected(new Set());
              }}
            >
              复制到对面 {side === "left" ? "→" : "←"}
            </button>
            <button
              className="btn"
              style={{ height: 34, padding: "0 12px", fontSize: 12.5 }}
              onClick={() => {
                onTransferToOther(selectedEntries, true);
                setSelected(new Set());
              }}
            >
              移动 {side === "left" ? "→" : "←"}
            </button>
          </div>
        </div>
      )}

      {creatingFolder && (
        <PromptDialog
          title="新建文件夹"
          placeholder="文件夹名称"
          okText="创建"
          onSubmit={(v) => void createFolder(v)}
          onClose={() => setCreatingFolder(false)}
        />
      )}
    </section>
  );
}

export function DualPane({
  conns,
  activeConnId,
  thumbs,
  onClose,
  onPreview,
  onPatchConnIndex,
}: {
  conns: Conn[];
  activeConnId: string | null;
  thumbs: boolean;
  onClose: () => void;
  onPreview: (items: Entry[], idx: number, source: PaneSource) => void;
  onPatchConnIndex: (connId: string, patch: IndexPatch) => void;
}) {
  useBackHandler(onClose, true);
  const defaultCloudId = activeConnId && conns.some((c) => c.id === activeConnId)
    ? activeConnId
    : conns[0]?.id ?? "";
  const secondCloudId = conns.find((c) => c.id !== defaultCloudId)?.id ?? defaultCloudId;

  const [leftSrc, setLeftSrc] = useState<PaneSource>(() =>
    hasLocalStorage() ? { kind: "local" } : { kind: "dav", connId: defaultCloudId },
  );
  const [rightSrc, setRightSrc] = useState<PaneSource>(() =>
    defaultCloudId
      ? { kind: "dav", connId: hasLocalStorage() ? defaultCloudId : secondCloudId }
      : { kind: "local" },
  );
  const [leftPath, setLeftPath] = useState("");
  const [rightPath, setRightPath] = useState("");
  const [reloadToken, setReloadToken] = useState(0);
  const { enqueue, activeCount, openCenter } = useTransfers();
  const toast = useToast();

  useEffect(() => {
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = "";
    };
  }, []);

  const runTransfer = (
    fromSrc: PaneSource,
    toSrc: PaneSource,
    destPath: string,
    items: Entry[],
    move: boolean,
  ) => {
    const connOf = (src: PaneSource) =>
      src.kind === "dav" ? conns.find((c) => c.id === src.connId) ?? null : null;

    const verb = move ? "移动" : "复制";

    if (fromSrc.kind === "local" && toSrc.kind === "local") {
      enqueue(`本机${verb} ${items.length} 项`, async (_p, signal) => {
        for (const e of items) {
          if (signal.aborted) throw new Error("传输已取消");
          const dst = joinPath(destPath, e.name);
          if (dst !== e.path) await nativeLocalOp(move ? "MOVE" : "COPY", e.path, dst);
        }
        setReloadToken((n) => n + 1);
        return `本机${verb}完成（${items.length} 项）`;
      });
      return;
    }

    if (fromSrc.kind === "local" && toSrc.kind === "dav") {
      const dstConn = connOf(toSrc);
      if (!dstConn) {
        toast("请先选择目标云端网盘", "err");
        return;
      }
      enqueue(`${verb} ${items.length} 项到 ${dstConn.name}`, async (onProgress, signal, conflict) => {
        const res = await transferLocalToCloud({
          entries: items,
          conn: dstConn,
          remoteDestDir: destPath,
          move,
          conflict,
          onProgress,
          signal,
        });
        if (res.added.length) onPatchConnIndex(dstConn.id, { added: res.added });
        setReloadToken((n) => n + 1);
        return `已${verb} ${res.fileCount} 个文件到「${dstConn.name}」${res.skippedCount ? `（跳过 ${res.skippedCount}）` : ""}`;
      });
      return;
    }

    if (fromSrc.kind === "dav" && toSrc.kind === "local") {
      const srcConn = connOf(fromSrc);
      if (!srcConn) return;
      enqueue(`${verb} ${items.length} 项到本机`, async (onProgress, signal, conflict) => {
        const res = await transferCloudToLocal({
          entries: items,
          conn: srcConn,
          localDestDir: destPath,
          move,
          conflict,
          onProgress,
          signal,
        });
        if (res.removed.length || res.removedDirs.length) {
          onPatchConnIndex(srcConn.id, { removed: res.removed, removedDirs: res.removedDirs });
        }
        setReloadToken((n) => n + 1);
        return `已${verb} ${res.fileCount} 个文件到本机${res.skippedCount ? `（跳过 ${res.skippedCount}）` : ""}`;
      });
      return;
    }

    if (fromSrc.kind === "dav" && toSrc.kind === "dav") {
      const srcConn = connOf(fromSrc);
      const dstConn = connOf(toSrc);
      if (!srcConn || !dstConn) return;
      if (srcConn.id === dstConn.id) {
        enqueue(`网盘内${verb} ${items.length} 项`, async (_p, signal) => {
          for (const e of items) {
            if (signal.aborted) throw new Error("传输已取消");
            const dst = joinPath(destPath, e.name);
            if (dst !== e.path) await davOp(srcConn, move ? "MOVE" : "COPY", e.path, dst, e.dir);
          }
          setReloadToken((n) => n + 1);
          return `${verb}完成（${items.length} 项）`;
        });
        return;
      }
      enqueue(`跨盘${verb} ${items.length} 项到 ${dstConn.name}`, async (onProgress, signal, conflict) => {
        const res = await transferCloudToCloud({
          entries: items,
          srcConn,
          dstConn,
          remoteDestDir: destPath,
          move,
          conflict,
          onProgress,
          signal,
        });
        if (res.added.length) onPatchConnIndex(dstConn.id, { added: res.added });
        if (res.removed.length || res.removedDirs.length) {
          onPatchConnIndex(srcConn.id, { removed: res.removed, removedDirs: res.removedDirs });
        }
        setReloadToken((n) => n + 1);
        return `已跨盘${verb} ${res.fileCount} 个文件到「${dstConn.name}」${res.skippedCount ? `（跳过 ${res.skippedCount}）` : ""}`;
      });
    }
  };

  return (
    <div className="browser dual-shell">
      <header className="md-top-bar compact">
        <button className="icon-btn" aria-label="退出双栏" onClick={onClose}>
          <Icon name="back" size={22} />
        </button>
        <div className="md-top-title">双窗分栏管理</div>
        <button className="icon-btn" aria-label="传输中心" onClick={openCenter}>
          <Icon name="queue" size={21} />
          {activeCount > 0 && <span className="icon-dot" />}
        </button>
      </header>

      <div className="dual-grid">
        <Pane
          side="left"
          source={leftSrc}
          otherSource={rightSrc}
          otherPath={rightPath}
          conns={conns}
          thumbs={thumbs}
          reloadToken={reloadToken}
          onChangeSource={setLeftSrc}
          onPathChange={setLeftPath}
          onTransferToOther={(items, move) => runTransfer(leftSrc, rightSrc, rightPath, items, move)}
          onPreview={onPreview}
        />
        <Pane
          side="right"
          source={rightSrc}
          otherSource={leftSrc}
          otherPath={leftPath}
          conns={conns}
          thumbs={thumbs}
          reloadToken={reloadToken}
          onChangeSource={setRightSrc}
          onPathChange={setRightPath}
          onTransferToOther={(items, move) => runTransfer(rightSrc, leftSrc, leftPath, items, move)}
          onPreview={onPreview}
        />
      </div>
    </div>
  );
}
