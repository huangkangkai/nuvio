import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  davTicketUrl,
  downloadEntry,
  openEntryExternal,
  readText,
  shareEntryExternal,
  writeText,
} from "../api";
import { useBackHandler, useToast } from "../components";
import { CatIcon, Icon } from "../icons";
import {
  hasNativePdf,
  hasNativeZip,
  isNative,
  nativeLocalMediaUrl,
  nativeLocalOpenFile,
  nativeLocalReadText,
  nativeLocalShareFile,
  nativeLocalWriteText,
  nativePdfClose,
  nativePdfOpen,
  nativeZipExtractLocal,
  nativeZipList,
  type PdfDocInfo,
  type ZipEntryItem,
} from "../native";
import { loadMediaPos, saveMediaPos } from "../store";
import {
  categoryOf,
  extOf,
  formatBytes,
  formatDate,
  joinPath,
  parentPath,
  type Conn,
  type Entry,
} from "../types";

const TEXT_EXTS = new Set(
  "txt md markdown csv json log xml html htm js ts jsx tsx css py sh yml yaml ini conf toml properties java c cpp h go rs rb php sql".split(
    " ",
  ),
);
const TEXT_LIMIT = 1.5 * 1024 * 1024;
const SPEED_STEPS = [1, 1.25, 1.5, 2, 0.75] as const;

type Kind = "image" | "video" | "audio" | "pdf" | "text" | "zip" | "other";

function kindOf(entry: Entry): Kind {
  const ext = extOf(entry.name);
  if (ext === "pdf") return hasNativePdf() || !isNative() ? "pdf" : "other";
  if (ext === "zip" && hasNativeZip()) return "zip";
  if (TEXT_EXTS.has(ext) && entry.size <= TEXT_LIMIT) return "text";
  const cat = categoryOf(entry.name);
  if (cat === "image" || cat === "video" || cat === "audio") return cat;
  return "other";
}

function formatTimeSec(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}

/** Safe pure-React inline markdown renderer (bold + inline code). */
function renderInlineMd(line: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const regex = /(`[^`]+`|\*\*[^*]+\*\*)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let k = 0;
  while ((match = regex.exec(line)) !== null) {
    if (match.index > last) parts.push(line.slice(last, match.index));
    const tok = match[0];
    if (tok.startsWith("`")) {
      parts.push(<code key={k++}>{tok.slice(1, -1)}</code>);
    } else if (tok.startsWith("**")) {
      parts.push(<strong key={k++}>{tok.slice(2, -2)}</strong>);
    }
    last = match.index + tok.length;
  }
  if (last < line.length) parts.push(line.slice(last));
  return parts;
}

function MarkdownReader({ content }: { content: string }) {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line.trim().startsWith("```")) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1;
      blocks.push(
        <pre key={key++}>
          {codeLines.join("\n")}
        </pre>,
      );
      continue;
    }
    const h3 = line.match(/^###\s+(.+)/);
    if (h3) {
      blocks.push(<h3 key={key++}>{renderInlineMd(h3[1])}</h3>);
      i += 1;
      continue;
    }
    const h2 = line.match(/^##\s+(.+)/);
    if (h2) {
      blocks.push(<h2 key={key++}>{renderInlineMd(h2[1])}</h2>);
      i += 1;
      continue;
    }
    const h1 = line.match(/^#\s+(.+)/);
    if (h1) {
      blocks.push(<h1 key={key++}>{renderInlineMd(h1[1])}</h1>);
      i += 1;
      continue;
    }
    if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
      const items: ReactNode[] = [];
      while (i < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[i])) {
        const txt = lines[i].replace(/^\s*([-*+]|\d+\.)\s+/, "");
        items.push(<li key={i}>{renderInlineMd(txt)}</li>);
        i += 1;
      }
      blocks.push(<ul key={key++}>{items}</ul>);
      continue;
    }
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith("```") &&
      !/^#{1,3}\s+/.test(lines[i]) &&
      !/^\s*([-*+]|\d+\.)\s+/.test(lines[i])
    ) {
      para.push(lines[i]);
      i += 1;
    }
    blocks.push(
      <p key={key++}>
        {para.map((p, idx) => (
          <Fragment key={idx}>
            {idx > 0 && <br />}
            {renderInlineMd(p)}
          </Fragment>
        ))}
      </p>,
    );
  }

  return <div className="md-reader">{blocks}</div>;
}

export function Preview({
  conn,
  local = false,
  items,
  index,
  onIndexChange,
  onClose,
}: {
  conn: Conn | null;
  local?: boolean;
  items: Entry[];
  index: number;
  onIndexChange: (nextIndex: number) => void;
  onClose: () => void;
}) {
  useBackHandler(onClose, true);
  const safeIdx = Math.max(0, Math.min(index, items.length - 1));
  const entry = items[safeIdx];
  const hasPrev = safeIdx > 0;
  const hasNext = safeIdx < items.length - 1;
  const kind = kindOf(entry);
  const ext = extOf(entry.name);
  const isMarkdown = kind === "text" && (ext === "md" || ext === "markdown");
  const nativePdf = kind === "pdf" && hasNativePdf();
  const zoomable = kind === "image" || nativePdf;
  const mediaKey = `${local ? "local" : (conn?.id ?? "dav")}:${entry.path}`;

  const [url, setUrl] = useState("");
  const [text, setText] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [mdReadMode, setMdReadMode] = useState(true);
  const [pdfDoc, setPdfDoc] = useState<PdfDocInfo | null>(null);
  const [pdfPage, setPdfPage] = useState(0);
  const [zipEntries, setZipEntries] = useState<ZipEntryItem[] | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [speed, setSpeed] = useState<number>(1);
  const [autoAdvanceAudio, setAutoAdvanceAudio] = useState(true);
  const [error, setError] = useState("");
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const lastSavedPosRef = useRef(0);
  const autoPlayNextAudioRef = useRef(false);
  const pinchStartRef = useRef<{ dist: number; scale: number } | null>(null);
  const panStartRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const swipeStartRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const lastTapRef = useRef(0);
  const toast = useToast();

  const goPrev = useCallback(() => {
    if (safeIdx > 0) onIndexChange(safeIdx - 1);
  }, [safeIdx, onIndexChange]);

  const goNext = useCallback(() => {
    if (safeIdx < items.length - 1) onIndexChange(safeIdx + 1);
  }, [safeIdx, items.length, onIndexChange]);

  useEffect(() => {
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = "";
    };
  }, []);

  // Reset zoom when turning PDF pages.
  useEffect(() => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
  }, [pdfPage]);

  // Keyboard shortcuts for tablet/desktop external keyboards.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (editing) return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (nativePdf && pdfDoc && pdfPage > 0) setPdfPage((p) => p - 1);
        else goPrev();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        if (nativePdf && pdfDoc && pdfPage < pdfDoc.pageCount - 1) setPdfPage((p) => p + 1);
        else goNext();
      } else if (zoomable && (e.key === "+" || e.key === "=")) {
        e.preventDefault();
        setScale((s) => Math.min(4, +(s + 0.5).toFixed(2)));
      } else if (zoomable && e.key === "-") {
        e.preventDefault();
        setScale((s) => {
          const next = Math.max(1, +(s - 0.5).toFixed(2));
          if (next <= 1.02) setOffset({ x: 0, y: 0 });
          return next;
        });
      } else if (zoomable && e.key === "0") {
        e.preventDefault();
        setScale(1);
        setOffset({ x: 0, y: 0 });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editing, goPrev, goNext, nativePdf, pdfDoc, pdfPage, zoomable]);

  useEffect(() => {
    let alive = true;
    let openedPdfId = "";
    setUrl("");
    setText(null);
    setEditing(false);
    setDraft("");
    setMdReadMode(true);
    setPdfDoc(null);
    setPdfPage(0);
    setZipEntries(null);
    setError("");
    setScale(1);
    setOffset({ x: 0, y: 0 });
    lastSavedPosRef.current = 0;

    (async () => {
      try {
        if (kind === "pdf" && hasNativePdf()) {
          const source = local
            ? ({ kind: "local", path: entry.path } as const)
            : conn
              ? ({ kind: "dav", conn, path: entry.path } as const)
              : null;
          if (!source) throw new Error("未选择网盘连接");
          const doc = await nativePdfOpen(source);
          if (!alive) {
            nativePdfClose(doc.docId);
            return;
          }
          openedPdfId = doc.docId;
          setPdfDoc(doc);
          setPdfPage(0);
          return;
        }

        if (kind === "zip" && hasNativeZip()) {
          const source = local
            ? ({ kind: "local", path: entry.path } as const)
            : conn
              ? ({ kind: "dav", conn, path: entry.path } as const)
              : null;
          if (!source) throw new Error("未选择网盘连接");
          const list = await nativeZipList(source);
          if (alive) setZipEntries(list);
          return;
        }

        if (local) {
          const u = nativeLocalMediaUrl(entry.path);
          if (!alive) return;
          setUrl(u);
          if (kind === "text") {
            const content = await nativeLocalReadText(entry.path);
            if (alive) setText(content);
          }
          return;
        }
        if (!conn) throw new Error("未选择网盘连接");
        const u = await davTicketUrl(conn, entry.path);
        if (!alive) return;
        setUrl(u);
        if (kind === "text") {
          const content = await readText(conn, entry.path);
          if (alive) setText(content);
        }
      } catch (e) {
        if (alive) setError((e as Error).message);
      }
    })();

    // Preload adjacent image neighbors for snappy album browsing.
    const neighbors = [items[safeIdx + 1], items[safeIdx - 1]].filter(
      (n): n is Entry => Boolean(n && !n.dir && categoryOf(n.name) === "image"),
    );
    for (const nb of neighbors) {
      if (local) {
        try {
          const img = new Image();
          img.src = nativeLocalMediaUrl(nb.path);
        } catch {
          /* ignore */
        }
      } else if (conn) {
        void davTicketUrl(conn, nb.path)
          .then((u) => {
            if (!alive) return;
            const img = new Image();
            img.src = u;
          })
          .catch(() => {});
      }
    }

    return () => {
      alive = false;
      if (openedPdfId) nativePdfClose(openedPdfId);
    };
  }, [conn, local, entry, kind, items, safeIdx]);

  const loading =
    !error &&
    (nativePdf
      ? !pdfDoc
      : kind === "zip"
        ? zipEntries === null
        : kind === "text"
          ? text === null
          : !url);

  const clampOffset = (x: number, y: number, s: number) => {
    const maxX = ((s - 1) * window.innerWidth) / 2 + 80;
    const maxY = ((s - 1) * window.innerHeight) / 2 + 80;
    return {
      x: Math.max(-maxX, Math.min(maxX, x)),
      y: Math.max(-maxY, Math.min(maxY, y)),
    };
  };

  const resetZoom = () => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
  };

  const onTouchStart = (e: React.TouchEvent) => {
    if (editing) return;
    if (zoomable && e.touches.length === 2) {
      swipeStartRef.current = null;
      panStartRef.current = null;
      setDragging(true);
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchStartRef.current = { dist: Math.hypot(dx, dy) || 1, scale };
      return;
    }
    if (e.touches.length === 1) {
      const t = e.touches[0];
      if (zoomable) {
        const now = Date.now();
        if (now - lastTapRef.current < 280) {
          if (scale > 1.2) {
            resetZoom();
          } else {
            setScale(2.2);
            setOffset({ x: 0, y: 0 });
          }
          lastTapRef.current = 0;
          return;
        }
        lastTapRef.current = now;
        if (scale > 1.05) {
          setDragging(true);
          panStartRef.current = { x: t.clientX, y: t.clientY, ox: offset.x, oy: offset.y };
          swipeStartRef.current = null;
          return;
        }
      }
      if (items.length > 1 && kind !== "text" && kind !== "pdf" && kind !== "zip") {
        swipeStartRef.current = { x: t.clientX, y: t.clientY, t: Date.now() };
      }
    }
  };

  const onTouchMove = (e: React.TouchEvent) => {
    if (zoomable && e.touches.length === 2 && pinchStartRef.current) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const ratio = Math.hypot(dx, dy) / pinchStartRef.current.dist;
      const next = Math.max(1, Math.min(4, pinchStartRef.current.scale * ratio));
      setScale(next);
      if (next <= 1.02) setOffset({ x: 0, y: 0 });
      return;
    }
    if (zoomable && e.touches.length === 1 && panStartRef.current && scale > 1.05) {
      const t = e.touches[0];
      const nx = panStartRef.current.ox + (t.clientX - panStartRef.current.x);
      const ny = panStartRef.current.oy + (t.clientY - panStartRef.current.y);
      setOffset(clampOffset(nx, ny, scale));
    }
  };

  const onTouchEnd = (e: React.TouchEvent) => {
    if (swipeStartRef.current && e.changedTouches.length === 1 && scale <= 1.05) {
      const end = e.changedTouches[0];
      const dx = end.clientX - swipeStartRef.current.x;
      const dy = end.clientY - swipeStartRef.current.y;
      const dt = Date.now() - swipeStartRef.current.t;
      if (Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.4 && dt < 650) {
        if (dx < 0) goNext();
        else goPrev();
      }
    }
    pinchStartRef.current = null;
    panStartRef.current = null;
    swipeStartRef.current = null;
    setDragging(false);
  };

  // Mouse drag panning on desktop / tablet trackpad when zoomed in.
  const onMouseDown = (e: React.MouseEvent) => {
    if (!zoomable || scale <= 1.05) return;
    e.preventDefault();
    setDragging(true);
    panStartRef.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y };
  };

  const onMouseMove = (e: React.MouseEvent) => {
    if (!panStartRef.current || scale <= 1.05) return;
    const nx = panStartRef.current.ox + (e.clientX - panStartRef.current.x);
    const ny = panStartRef.current.oy + (e.clientY - panStartRef.current.y);
    setOffset(clampOffset(nx, ny, scale));
  };

  const onMouseUp = () => {
    panStartRef.current = null;
    setDragging(false);
  };

  const saveEditedText = async () => {
    setSaving(true);
    try {
      if (local) {
        await nativeLocalWriteText(entry.path, draft);
      } else if (conn) {
        await writeText(conn, entry.path, draft);
      } else {
        throw new Error("未选择网盘连接");
      }
      setText(draft);
      setEditing(false);
      toast("文件已保存", "ok");
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setSaving(false);
    }
  };

  const extractLocalZipHere = async () => {
    if (!local || extracting) return;
    setExtracting(true);
    try {
      const stem = entry.name.replace(/\.zip$/i, "") || "unzipped";
      const destDir = joinPath(parentPath(entry.path), stem);
      const count = await nativeZipExtractLocal(entry.path, destDir);
      toast(`已解压 ${count} 个文件到 ${destDir}`, "ok");
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setExtracting(false);
    }
  };

  const cycleVideoSpeed = () => {
    const idx = SPEED_STEPS.indexOf(speed as (typeof SPEED_STEPS)[number]);
    const next = SPEED_STEPS[(idx + 1) % SPEED_STEPS.length];
    setSpeed(next);
    if (videoRef.current) videoRef.current.playbackRate = next;
  };

  const onAudioEnded = () => {
    if (!autoAdvanceAudio) return;
    for (let i = safeIdx + 1; i < items.length; i += 1) {
      if (!items[i].dir && categoryOf(items[i].name) === "audio") {
        autoPlayNextAudioRef.current = true;
        onIndexChange(i);
        return;
      }
    }
  };

  return (
    <div className="preview">
      <div className="preview-top">
        <button className="icon-btn" aria-label="关闭" onClick={onClose}>
          <Icon name="back" size={22} />
        </button>
        <div className="preview-name">{entry.name}</div>
        {items.length > 1 && !editing && (
          <span className="preview-counter">
            {safeIdx + 1} / {items.length}
          </span>
        )}
        {zoomable && scale > 1.05 && (
          <button className="preview-zoom-pill" onClick={resetZoom}>
            {Math.round(scale * 100)}%
          </button>
        )}
        {kind === "video" && !loading && !error && (
          <button className="preview-zoom-pill" onClick={cycleVideoSpeed} aria-label="切换倍速">
            {speed}x
          </button>
        )}
        {kind === "audio" && !loading && !error && (
          <button
            className="preview-zoom-pill"
            style={autoAdvanceAudio ? { background: "#a8c7fa", color: "#062e6f" } : undefined}
            onClick={() => setAutoAdvanceAudio((v) => !v)}
          >
            {autoAdvanceAudio ? "连播" : "单曲"}
          </button>
        )}
        {kind === "text" && !loading && !error && !editing && (
          <>
            {isMarkdown && (
              <button
                className="preview-zoom-pill"
                onClick={() => setMdReadMode((v) => !v)}
              >
                {mdReadMode ? "源码" : "阅读"}
              </button>
            )}
            <button
              className="preview-zoom-pill"
              onClick={() => {
                setDraft(text ?? "");
                setEditing(true);
              }}
            >
              编辑
            </button>
          </>
        )}
        {kind === "text" && editing && (
          <>
            <button
              className="preview-zoom-pill"
              onClick={() => setEditing(false)}
              disabled={saving}
            >
              取消
            </button>
            <button
              className="preview-zoom-pill"
              style={{ background: "#a8c7fa", color: "#062e6f" }}
              onClick={() => void saveEditedText()}
              disabled={saving}
            >
              {saving ? "保存中…" : "保存"}
            </button>
          </>
        )}
      </div>

      <div
        className={`preview-body${zoomable && scale > 1.05 ? " zoomed" : ""}`}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={onMouseUp}
        onMouseLeave={onMouseUp}
      >
        {hasPrev && !editing && (
          <button className="preview-nav prev" aria-label="上一个" onClick={goPrev}>
            <Icon name="chevron-left" size={24} />
          </button>
        )}
        {hasNext && !editing && (
          <button className="preview-nav next" aria-label="下一个" onClick={goNext}>
            <Icon name="chevron-right" size={24} />
          </button>
        )}

        {loading && (
          <div className="preview-loading">
            <span className="spinner" />
            {nativePdf
              ? "正在加载并渲染 PDF…"
              : kind === "zip"
                ? "正在读取压缩包目录…"
                : "正在加载…"}
          </div>
        )}
        {error && (
          <div className="preview-info">
            <Icon name="alert" size={40} style={{ color: "#f2b8b5" }} />
            <div className="file-name">无法打开文件</div>
            <div className="file-meta">{error}</div>
          </div>
        )}

        {!loading && !error && kind === "image" && (
          <img
            src={url}
            alt={entry.name}
            draggable={false}
            style={{
              transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
              transformOrigin: "center center",
              transition: dragging ? "none" : "transform 0.2s ease",
              touchAction: "none",
            }}
            onDoubleClick={() => {
              if (scale > 1.2) resetZoom();
              else {
                setScale(2.2);
                setOffset({ x: 0, y: 0 });
              }
            }}
          />
        )}

        {!loading && !error && kind === "video" && (
          <video
            ref={videoRef}
            src={url}
            controls
            playsInline
            preload="metadata"
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              v.playbackRate = speed;
              const saved = loadMediaPos(mediaKey);
              if (saved > 3 && (!v.duration || saved < v.duration - 5)) {
                v.currentTime = saved;
                toast(`已续播至 ${formatTimeSec(saved)}`, "info");
              }
            }}
            onTimeUpdate={(e) => {
              const cur = e.currentTarget.currentTime;
              if (Math.abs(cur - lastSavedPosRef.current) >= 3) {
                lastSavedPosRef.current = cur;
                saveMediaPos(mediaKey, cur);
              }
            }}
            onEnded={() => {
              lastSavedPosRef.current = 0;
              saveMediaPos(mediaKey, 0);
            }}
          />
        )}

        {!loading && !error && kind === "audio" && (
          <div className="preview-audio">
            <CatIcon cat="audio" size={88} />
            <div className="preview-info" style={{ padding: 0 }}>
              <div className="file-name">{entry.name}</div>
              <div className="file-meta">{formatBytes(entry.size)}</div>
            </div>
            <audio
              ref={audioRef}
              src={url}
              controls
              preload="metadata"
              onLoadedData={(e) => {
                if (autoPlayNextAudioRef.current) {
                  autoPlayNextAudioRef.current = false;
                  void e.currentTarget.play().catch(() => {});
                }
              }}
              onEnded={onAudioEnded}
            />
          </div>
        )}

        {!loading && !error && kind === "pdf" && !nativePdf && (
          <iframe src={url} title={entry.name} />
        )}

        {!loading && !error && nativePdf && pdfDoc && (
          pdfDoc.pageCount === 0 ? (
            <div className="preview-info">
              <div className="file-name">空白 PDF 文档</div>
            </div>
          ) : (
            <img
              key={`${pdfDoc.docId}-${pdfPage}`}
              src={`${pdfDoc.baseUrl}/${pdfPage}`}
              alt={`${entry.name} 第 ${pdfPage + 1} 页`}
              draggable={false}
              style={{
                background: "#fff",
                borderRadius: 4,
                transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
                transformOrigin: "center center",
                transition: dragging ? "none" : "transform 0.2s ease",
                touchAction: "none",
              }}
              onDoubleClick={() => {
                if (scale > 1.2) resetZoom();
                else {
                  setScale(2.2);
                  setOffset({ x: 0, y: 0 });
                }
              }}
            />
          )
        )}

        {!loading && !error && kind === "text" && (
          editing ? (
            <textarea
              className="preview-editor"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              spellCheck={false}
              autoFocus
            />
          ) : isMarkdown && mdReadMode ? (
            <MarkdownReader content={text ?? ""} />
          ) : (
            <pre className="preview-text">{text ?? ""}</pre>
          )
        )}

        {!loading && !error && kind === "zip" && zipEntries && (
          <div className="zip-preview-list">
            <div
              style={{
                padding: "4px 10px 12px",
                fontSize: 12.5,
                color: "#9aa0a6",
                display: "flex",
                justifyContent: "space-between",
              }}
            >
              <span>共 {zipEntries.length} 个条目</span>
              <span>{formatBytes(entry.size)}</span>
            </div>
            {zipEntries.length === 0 ? (
              <div className="preview-info" style={{ padding: 32 }}>
                <div className="file-meta">压缩包为空</div>
              </div>
            ) : (
              zipEntries.map((ze, idx) => (
                <div key={`${ze.path}-${idx}`} className="zip-preview-row">
                  <Icon
                    name={ze.dir ? "folder" : "file"}
                    size={17}
                    style={{ color: ze.dir ? "#a8c7fa" : "#9aa0a6", flex: "none" }}
                  />
                  <span className="zip-preview-path">{ze.path}</span>
                  <span className="zip-preview-size">{ze.dir ? "目录" : formatBytes(ze.size)}</span>
                </div>
              ))
            )}
          </div>
        )}

        {!loading && !error && kind === "other" && (
          <div className="preview-info">
            <CatIcon cat={categoryOf(entry.name)} size={80} />
            <div className="file-name">{entry.name}</div>
            <div className="file-meta">
              {formatBytes(entry.size)}
              {entry.mtime ? ` · ${formatDate(entry.mtime)}` : ""}
              <br />
              {entry.path}
              <br />
              {isNative()
                ? "该类型暂不支持内置预览，可下载、分享或用其他应用打开"
                : "该类型暂不支持预览，可下载后查看"}
            </div>
          </div>
        )}
      </div>

      {!loading && !error && nativePdf && pdfDoc && pdfDoc.pageCount > 1 && (
        <div className="pdf-bar">
          <button
            className="preview-zoom-pill"
            disabled={pdfPage <= 0}
            style={{ opacity: pdfPage <= 0 ? 0.35 : 1 }}
            onClick={() => setPdfPage((p) => Math.max(0, p - 1))}
          >
            上一页
          </button>
          <span style={{ fontSize: 13, color: "#e8eaed", fontVariantNumeric: "tabular-nums" }}>
            第 {pdfPage + 1} / {pdfDoc.pageCount} 页
          </span>
          <button
            className="preview-zoom-pill"
            disabled={pdfPage >= pdfDoc.pageCount - 1}
            style={{ opacity: pdfPage >= pdfDoc.pageCount - 1 ? 0.35 : 1 }}
            onClick={() => setPdfPage((p) => Math.min(pdfDoc.pageCount - 1, p + 1))}
          >
            下一页
          </button>
        </div>
      )}

      <div className="preview-foot">
        <div className="preview-foot-inner">
          {kind === "zip" && local && (
            <button
              className="btn"
              style={{ background: "#a8c7fa", color: "#062e6f" }}
              disabled={extracting}
              onClick={() => void extractLocalZipHere()}
            >
              <Icon name="archive" size={18} />
              {extracting ? "解压中…" : "解压到此处"}
            </button>
          )}
          {!local && conn && (
            <button
              className="btn"
              style={{ background: "#a8c7fa", color: "#062e6f" }}
              onClick={() => {
                downloadEntry(conn, entry)
                  .then(() => {
                    if (isNative()) toast("已开始下载，可在通知栏查看进度", "ok");
                  })
                  .catch((e: Error) => toast(e.message, "err"));
              }}
            >
              <Icon name="download" size={18} />
              下载
            </button>
          )}
          {isNative() && (
            <>
              <button
                className="btn"
                style={
                  local && kind !== "zip"
                    ? { background: "#a8c7fa", color: "#062e6f" }
                    : { background: "#282c34", color: "#e3e2e6" }
                }
                onClick={() => {
                  if (local) {
                    const r = nativeLocalOpenFile(entry.path);
                    if (!r.ok) toast(r.error ?? "打开失败", "err");
                  } else if (conn) {
                    openEntryExternal(conn, entry)
                      .then(() => toast("正在缓存并准备打开…", "info"))
                      .catch((e: Error) => toast(e.message, "err"));
                  }
                }}
              >
                <Icon name="link" size={18} />
                打开
              </button>
              <button
                className="btn"
                style={{ background: "#282c34", color: "#e3e2e6" }}
                onClick={() => {
                  if (local) {
                    const r = nativeLocalShareFile(entry.path);
                    if (!r.ok) toast(r.error ?? "分享失败", "err");
                  } else if (conn) {
                    shareEntryExternal(conn, entry)
                      .then(() => toast("正在准备分享…", "info"))
                      .catch((e: Error) => toast(e.message, "err"));
                  }
                }}
              >
                <Icon name="share" size={18} />
                分享
              </button>
            </>
          )}
          <button
            className="btn"
            style={{ background: "transparent", color: "#c4c6d0", border: "1px solid rgba(255,255,255,.2)" }}
            onClick={onClose}
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
