import { useEffect, useMemo, useRef, useState } from "react";
import { downloadEntry, shareEntryExternal } from "../api";
import {
  ActionSheet,
  Empty,
  FileDetailsDialog,
  Thumb,
  useBackHandler,
  useToast,
} from "../components";
import { Icon } from "../icons";
import { isNative } from "../native";
import {
  formatBytes,
  formatDate,
  parentPath,
  type Conn,
  type Entry,
  type FileRec,
} from "../types";

const toEntry = (rec: FileRec): Entry => ({
  name: rec.p.split("/").pop() ?? rec.p,
  path: rec.p,
  dir: false,
  size: rec.s,
  mtime: rec.m,
});

export function Search({
  conn,
  files,
  loading,
  thumbs,
  onClose,
  onPreview,
  onOpenFolder,
}: {
  conn: Conn | null;
  files: FileRec[] | null;
  loading: boolean;
  thumbs: boolean;
  onClose: () => void;
  onPreview: (items: Entry[], idx: number) => void;
  onOpenFolder: (dirPath: string) => void;
}) {
  useBackHandler(onClose, true);
  const [query, setQuery] = useState("");
  const [sheetRec, setSheetRec] = useState<FileRec | null>(null);
  const [detailsEntry, setDetailsEntry] = useState<Entry | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const toast = useToast();

  useEffect(() => {
    document.body.style.overflow = "hidden";
    const t = window.setTimeout(() => inputRef.current?.focus(), 150);
    return () => {
      document.body.style.overflow = "";
      window.clearTimeout(t);
    };
  }, []);

  const results = useMemo(() => {
    const all = files ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return [...all].sort((a, b) => b.m - a.m).slice(0, 20);
    return all
      .filter((f) => (f.p.split("/").pop() ?? f.p).toLowerCase().includes(q))
      .sort((a, b) => b.m - a.m)
      .slice(0, 200);
  }, [files, query]);

  const entries = useMemo(() => results.map(toEntry), [results]);
  const busy = loading || files === null;

  return (
    <div className="search-overlay">
      <div className="search-bar">
        <button className="icon-btn" aria-label="返回" onClick={onClose}>
          <Icon name="back" size={22} />
        </button>
        <div className="search-input">
          <input
            ref={inputRef}
            value={query}
            placeholder="搜索整个网盘的文件名…"
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button className="icon-btn" aria-label="清空" onClick={() => setQuery("")}>
              <Icon name="close" size={20} />
            </button>
          )}
        </div>
      </div>

      <div className="search-body">
        {busy ? (
          <div className="scanning-note" style={{ padding: 32 }}>
            <span className="spinner" />
            正在加载完整文件索引…
          </div>
        ) : results.length === 0 ? (
          <Empty
            icon="search"
            title={query ? "没有找到匹配的文件" : "暂无文件"}
            sub={query ? "换个关键词试试,搜索覆盖整个网盘" : "网盘里还没有文件"}
          />
        ) : (
          <>
            <div className="group-label">
              {query ? `找到 ${results.length}${results.length >= 200 ? "+" : ""} 个结果 · 全盘搜索` : "最近文件"}
            </div>
            <div className="list-card">
              {results.map((f, idx) => {
                const name = f.p.split("/").pop() ?? f.p;
                return (
                  <div
                    key={f.p}
                    role="button"
                    tabIndex={0}
                    className="row"
                    onClick={() => onPreview(entries, idx)}
                    onKeyDown={(ev) => {
                      if (ev.key === "Enter" || ev.key === " ") {
                        ev.preventDefault();
                        onPreview(entries, idx);
                      }
                    }}
                  >
                    <Thumb
                      conn={conn}
                      entry={{ name, path: f.p, dir: false, size: f.s, mtime: f.m }}
                      size={44}
                      enabled={thumbs}
                    />
                    <span className="row-main">
                      <span className="row-title">{name}</span>
                      <span className="row-sub">
                        {formatBytes(f.s)} · {parentPath(f.p) || "根目录"}
                      </span>
                    </span>
                    <span className="row-end">
                      <span>{formatDate(f.m)}</span>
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
                    </span>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {sheetRec && (() => {
        const entry = toEntry(sheetRec);
        const dir = parentPath(sheetRec.p);
        return (
          <ActionSheet
            title={entry.name}
            sub={`${formatBytes(entry.size)} · /${dir}`}
            onClose={() => setSheetRec(null)}
            items={[
              {
                icon: "eye",
                label: "预览",
                onClick: () => {
                  const idx = results.findIndex((x) => x.p === sheetRec.p);
                  setSheetRec(null);
                  onPreview(entries, Math.max(0, idx));
                },
              },
              {
                icon: "folder",
                label: "打开所在文件夹",
                onClick: () => {
                  setSheetRec(null);
                  onOpenFolder(dir);
                },
              },
              {
                icon: "download",
                label: "下载",
                onClick: () => {
                  setSheetRec(null);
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
                        setSheetRec(null);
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
                  setSheetRec(null);
                  setDetailsEntry(entry);
                },
              },
            ]}
          />
        );
      })()}

      {detailsEntry && (
        <FileDetailsDialog entry={detailsEntry} onClose={() => setDetailsEntry(null)} />
      )}
    </div>
  );
}
