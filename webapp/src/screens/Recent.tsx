import { useEffect, useMemo, useState } from "react";
import { downloadEntry, shareEntryExternal } from "../api";
import {
  ActionSheet,
  Empty,
  FileDetailsDialog,
  Thumb,
  useBackHandler,
  useToast,
  useVisibleCount,
} from "../components";
import { CatIcon, Icon } from "../icons";
import { isNative } from "../native";
import type { ViewMode } from "../store";
import {
  CATEGORY_META,
  categoryOf,
  formatBytes,
  formatDate,
  parentPath,
  type Category,
  type Conn,
  type Entry,
  type FileRec,
  type ScanIndex,
} from "../types";

const toEntry = (rec: FileRec): Entry => ({
  name: rec.p.split("/").pop() ?? rec.p,
  path: rec.p,
  dir: false,
  size: rec.s,
  mtime: rec.m,
});

function FileRow({
  conn,
  rec,
  showPath,
  thumbs,
  onClick,
  onMore,
}: {
  conn: Conn | null;
  rec: FileRec;
  showPath?: boolean;
  thumbs: boolean;
  onClick: () => void;
  onMore: () => void;
}) {
  const name = rec.p.split("/").pop() ?? rec.p;
  const dir = parentPath(rec.p);
  return (
    <div
      role="button"
      tabIndex={0}
      className="row"
      onClick={onClick}
      onKeyDown={(ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          onClick();
        }
      }}
    >
      <Thumb
        conn={conn}
        entry={{ name, path: rec.p, dir: false, size: rec.s, mtime: rec.m }}
        size={44}
        enabled={thumbs}
      />
      <span className="row-main">
        <span className="row-title">{name}</span>
        <span className="row-sub">
          {formatBytes(rec.s)}
          {showPath ? ` · ${dir || "根目录"}` : ""}
        </span>
      </span>
      <span className="row-end">
        <span>{formatDate(rec.m)}</span>
        <button
          type="button"
          className="row-more-btn"
          aria-label="更多操作"
          onClick={(ev) => {
            ev.stopPropagation();
            onMore();
          }}
        >
          <Icon name="more" size={18} />
        </button>
      </span>
    </div>
  );
}

function dayGroup(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return "今天";
  if (d.toDateString() === new Date(now.getTime() - 86400_000).toDateString()) {
    return "昨天";
  }
  return "更早";
}

function FileQuickSheet({
  conn,
  rec,
  onClose,
  onPreview,
  onOpenFolder,
  onDetails,
}: {
  conn: Conn | null;
  rec: FileRec;
  onClose: () => void;
  onPreview: () => void;
  onOpenFolder: (dirPath: string) => void;
  onDetails: (entry: Entry) => void;
}) {
  const toast = useToast();
  const entry = toEntry(rec);
  const dir = parentPath(rec.p);
  return (
    <ActionSheet
      title={entry.name}
      sub={`${formatBytes(entry.size)} · /${dir}`}
      onClose={onClose}
      items={[
        { icon: "eye", label: "预览", onClick: () => { onClose(); onPreview(); } },
        {
          icon: "folder",
          label: "打开所在文件夹",
          onClick: () => {
            onClose();
            onOpenFolder(dir);
          },
        },
        {
          icon: "download",
          label: "下载",
          onClick: () => {
            onClose();
            if (!conn) return;
            downloadEntry(conn, entry)
              .then(() => { if (isNative()) toast("已开始下载", "ok"); })
              .catch((e: Error) => toast(e.message, "err"));
          },
        },
        ...(isNative()
          ? [
              {
                icon: "share",
                label: "分享",
                onClick: () => {
                  onClose();
                  if (!conn) return;
                  shareEntryExternal(conn, entry)
                    .then(() => toast("正在准备分享…", "info"))
                    .catch((e: Error) => toast(e.message, "err"));
                },
              },
            ]
          : []),
        {
          icon: "info",
          label: "文件详情",
          onClick: () => {
            onClose();
            onDetails(entry);
          },
        },
      ]}
    />
  );
}

export function Recent({
  conn,
  index,
  scanning,
  thumbs,
  onPreview,
  onOpenFolder,
  onAddConn,
}: {
  conn: Conn | null;
  index: ScanIndex | null;
  scanning: boolean;
  thumbs: boolean;
  onPreview: (items: Entry[], idx: number) => void;
  onOpenFolder: (dirPath: string) => void;
  onAddConn: () => void;
}) {
  const [sheetRec, setSheetRec] = useState<FileRec | null>(null);
  const [detailsEntry, setDetailsEntry] = useState<Entry | null>(null);

  const flat = useMemo(
    () =>
      [...(index?.files ?? [])]
        .sort((a, b) => b.m - a.m)
        .slice(0, 80),
    [index],
  );
  const entries = useMemo(() => flat.map(toEntry), [flat]);

  const groups = useMemo(() => {
    const out: { label: string; items: { rec: FileRec; idx: number }[] }[] = [];
    flat.forEach((f, idx) => {
      const label = dayGroup(f.m);
      const last = out[out.length - 1];
      if (last && last.label === label) last.items.push({ rec: f, idx });
      else out.push({ label, items: [{ rec: f, idx }] });
    });
    return out;
  }, [flat]);

  return (
    <div className="screen">
      <header className="md-top-bar">
        <h1 className="md-top-title">最近</h1>
      </header>

      {!conn ? (
        <div className="list-card" style={{ marginTop: 8 }}>
          <Empty
            icon="cloud"
            title="尚未连接网盘"
            sub="添加 WebDAV 连接后，这里会展示最近修改的文件"
            action={{ label: "添加连接", onClick: onAddConn }}
          />
        </div>
      ) : groups.length === 0 ? (
        <div className="list-card" style={{ marginTop: 8 }}>
          <Empty
            icon="clock"
            title={scanning ? "正在扫描文件…" : "暂无最近文件"}
            sub={scanning ? "扫描完成后，最近修改的文件会出现在这里" : "网盘里还没有文件，去上传一些吧"}
          />
        </div>
      ) : (
        groups.map((g) => (
          <div key={g.label}>
            <div className="group-label">{g.label}</div>
            <div className="list-card">
              {g.items.map(({ rec, idx }) => (
                <FileRow
                  key={rec.p}
                  conn={conn}
                  rec={rec}
                  showPath
                  thumbs={thumbs}
                  onClick={() => onPreview(entries, idx)}
                  onMore={() => setSheetRec(rec)}
                />
              ))}
            </div>
          </div>
        ))
      )}

      {scanning && conn && (
        <div className="scanning-note">
          <span className="spinner" />
          正在更新文件索引…
        </div>
      )}

      {sheetRec && (
        <FileQuickSheet
          conn={conn}
          rec={sheetRec}
          onClose={() => setSheetRec(null)}
          onPreview={() => {
            const idx = flat.findIndex((x) => x.p === sheetRec.p);
            onPreview(entries, Math.max(0, idx));
          }}
          onOpenFolder={onOpenFolder}
          onDetails={(entry) => setDetailsEntry(entry)}
        />
      )}

      {detailsEntry && (
        <FileDetailsDialog entry={detailsEntry} onClose={() => setDetailsEntry(null)} />
      )}
    </div>
  );
}

export function CategoryView({
  cat,
  conn,
  files,
  loading,
  thumbs,
  viewMode,
  onToggleViewMode,
  onClose,
  onPreview,
  onOpenFolder,
}: {
  cat: Exclude<Category, "other">;
  conn: Conn | null;
  files: FileRec[] | null;
  loading: boolean;
  thumbs: boolean;
  viewMode: ViewMode;
  onToggleViewMode: () => void;
  onClose: () => void;
  onPreview: (items: Entry[], idx: number) => void;
  onOpenFolder: (dirPath: string) => void;
}) {
  useBackHandler(onClose, true);
  const [sheetRec, setSheetRec] = useState<FileRec | null>(null);
  const [detailsEntry, setDetailsEntry] = useState<Entry | null>(null);

  useEffect(() => {
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = "";
    };
  }, []);

  const list = useMemo(
    () =>
      (files ?? [])
        .filter((f) => categoryOf(f.p) === cat)
        .sort((a, b) => b.m - a.m),
    [files, cat],
  );
  const entries = useMemo(() => list.map(toEntry), [list]);

  const { visibleCount, hasMore, sentinelRef, loadMore } = useVisibleCount(
    list.length,
    `${conn?.id ?? ""}|${cat}`,
    80,
  );
  const visible = useMemo(() => list.slice(0, visibleCount), [list, visibleCount]);
  const totalBytes = useMemo(() => list.reduce((s, f) => s + f.s, 0), [list]);

  const meta = CATEGORY_META[cat];
  const busy = loading || files === null;

  return (
    <div className="browser">
      <header className="md-top-bar compact">
        <button className="icon-btn" aria-label="返回" onClick={onClose}>
          <Icon name="back" size={22} />
        </button>
        <div className="md-top-title">{meta.label}</div>
        <div className="header-actions" style={{ gap: 6, paddingRight: 6 }}>
          <button
            className="icon-btn"
            aria-label={viewMode === "grid" ? "切换列表视图" : "切换网格视图"}
            onClick={onToggleViewMode}
          >
            <Icon name={viewMode === "grid" ? "list" : "grid"} size={21} />
          </button>
          <CatIcon cat={cat} size={34} />
        </div>
      </header>
      <div className="browser-body">
        <div className="list-meta">
          <span>{busy ? "加载中…" : `${list.length} 个文件`}</span>
          <span>{formatBytes(totalBytes)}</span>
        </div>
        {busy ? (
          <div className="scanning-note" style={{ padding: 32 }}>
            <span className="spinner" />
            正在加载完整文件索引…
          </div>
        ) : list.length === 0 ? (
          <Empty icon={cat === "image" ? "image" : cat === "video" ? "video" : cat === "audio" ? "music" : "file"} title={`暂无${meta.label}`} sub="整个网盘中没有找到该类型的文件" />
        ) : (
          <>
            {viewMode === "grid" ? (
              <div className="file-grid">
                {visible.map((f, idx) => {
                  const name = f.p.split("/").pop() ?? f.p;
                  return (
                    <div
                      key={f.p}
                      role="button"
                      tabIndex={0}
                      className="grid-card"
                      onClick={() => onPreview(entries, idx)}
                      onKeyDown={(ev) => {
                        if (ev.key === "Enter" || ev.key === " ") {
                          ev.preventDefault();
                          onPreview(entries, idx);
                        }
                      }}
                    >
                      <div className="grid-media">
                        <Thumb
                          conn={conn}
                          entry={{ name, path: f.p, dir: false, size: f.s, mtime: f.m }}
                          size={46}
                          enabled={thumbs}
                          fill
                        />
                      </div>
                      <div className="grid-foot">
                        <span className="grid-meta">
                          <span className="grid-title">{name}</span>
                          <span className="grid-sub">
                            {formatBytes(f.s)}
                            {f.m ? ` · ${formatDate(f.m)}` : ""}
                          </span>
                        </span>
                        <button
                          type="button"
                          className="row-more-btn"
                          aria-label="更多操作"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            setSheetRec(f);
                          }}
                        >
                          <Icon name="more" size={18} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="list-card">
                {visible.map((f, idx) => (
                  <FileRow
                    key={f.p}
                    conn={conn}
                    rec={f}
                    showPath
                    thumbs={thumbs}
                    onClick={() => onPreview(entries, idx)}
                    onMore={() => setSheetRec(f)}
                  />
                ))}
              </div>
            )}
            {hasMore && (
              <div ref={sentinelRef} className="scanning-note" style={{ padding: 18 }}>
                <button className="btn tonal" style={{ height: 36, padding: "0 18px", fontSize: 13 }} onClick={loadMore}>
                  已显示 {visibleCount} / {list.length} · 加载更多
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {sheetRec && (
        <FileQuickSheet
          conn={conn}
          rec={sheetRec}
          onClose={() => setSheetRec(null)}
          onPreview={() => {
            const idx = list.findIndex((x) => x.p === sheetRec.p);
            onPreview(entries, Math.max(0, idx));
          }}
          onOpenFolder={onOpenFolder}
          onDetails={(entry) => setDetailsEntry(entry)}
        />
      )}

      {detailsEntry && (
        <FileDetailsDialog entry={detailsEntry} onClose={() => setDetailsEntry(null)} />
      )}
    </div>
  );
}

export { toEntry };
