import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { davList, davTicketUrl } from "./api";
import { CatIcon, Icon } from "./icons";
import { nativeLocalMediaUrl } from "./native";
import {
  CATEGORY_META,
  categoryOf,
  formatBytes,
  formatDate,
  hostOf,
  parentPath,
  type Category,
  type Conn,
  type Entry,
} from "./types";

/* ---------------- Toasts ---------------- */

type ToastKind = "ok" | "err" | "info";
interface ToastItem {
  id: number;
  message: string;
  kind: ToastKind;
}

const ToastCtx = createContext<(message: string, kind?: ToastKind) => void>(
  () => {},
);
export const useToast = () => useContext(ToastCtx);

/* ---------------- Confirm ---------------- */

export interface ConfirmOptions {
  title: string;
  body?: string;
  okText?: string;
  danger?: boolean;
}

const ConfirmCtx = createContext<(opts: ConfirmOptions) => Promise<boolean>>(
  async () => false,
);
export const useConfirm = () => useContext(ConfirmCtx);

/* ---------------- Back Stack (Android hardware back / Escape) ---------------- */

type BackEntry = { id: number; fn: () => boolean | void };
const BackCtx = createContext<{
  push: (fn: () => boolean | void) => () => void;
}>({ push: () => () => {} });

export function useBackHandler(fn: () => boolean | void, active = true) {
  const { push } = useContext(BackCtx);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    if (!active) return;
    return push(() => fnRef.current());
  }, [push, active]);
}

let toastSeq = 0;
let backSeq = 0;

export function OverlayProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmState, setConfirmState] = useState<
    (ConfirmOptions & { resolve: (v: boolean) => void }) | null
  >(null);
  const backStackRef = useRef<BackEntry[]>([]);
  const confirmRef = useRef(confirmState);
  confirmRef.current = confirmState;
  const lastBackAtRef = useRef(0);

  const toast = useCallback((message: string, kind: ToastKind = "info") => {
    const id = ++toastSeq;
    setToasts((prev) => [...prev.slice(-2), { id, message, kind }]);
    window.setTimeout(
      () => setToasts((prev) => prev.filter((t) => t.id !== id)),
      2800,
    );
  }, []);

  const confirm = useCallback(
    (opts: ConfirmOptions) =>
      new Promise<boolean>((resolve) => {
        setConfirmState({ ...opts, resolve });
      }),
    [],
  );

  const closeConfirm = useCallback((value: boolean) => {
    setConfirmState((prev) => {
      prev?.resolve(value);
      return null;
    });
  }, []);

  const pushBack = useCallback((fn: () => boolean | void) => {
    const id = ++backSeq;
    backStackRef.current.push({ id, fn });
    return () => {
      backStackRef.current = backStackRef.current.filter((e) => e.id !== id);
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.__onNativeBack = () => {
      if (confirmRef.current) {
        closeConfirm(false);
        return;
      }
      const stack = backStackRef.current;
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        const res = stack[i].fn();
        if (res !== false) return;
      }
      const now = Date.now();
      if (now - lastBackAtRef.current < 2000) {
        window.DavNative?.exitApp();
      } else {
        lastBackAtRef.current = now;
        toast("再按一次退出应用", "info");
      }
    };
    return () => {
      window.__onNativeBack = undefined;
    };
  }, [closeConfirm, toast]);

  return (
    <BackCtx.Provider value={{ push: pushBack }}>
      <ToastCtx.Provider value={toast}>
        <ConfirmCtx.Provider value={confirm}>
          {children}
          <div className="toast-wrap" aria-live="polite">
            {toasts.map((t) => (
              <div key={t.id} className={`toast ${t.kind}`}>
                <Icon
                  name={t.kind === "ok" ? "check" : t.kind === "err" ? "alert" : "clock"}
                  size={18}
                />
                <span>{t.message}</span>
              </div>
            ))}
          </div>
          {confirmState && (
            <div className="dialog-wrap" onClick={() => closeConfirm(false)}>
              <div className="dialog" onClick={(e) => e.stopPropagation()}>
                <div className="dialog-title">{confirmState.title}</div>
                {confirmState.body && (
                  <div className="dialog-body">{confirmState.body}</div>
                )}
                <div className="dialog-actions">
                  <button className="btn text" onClick={() => closeConfirm(false)}>
                    取消
                  </button>
                  <button
                    className={`btn text${confirmState.danger ? " danger" : ""}`}
                    onClick={() => closeConfirm(true)}
                  >
                    {confirmState.okText ?? "确定"}
                  </button>
                </div>
              </div>
            </div>
          )}
        </ConfirmCtx.Provider>
      </ToastCtx.Provider>
    </BackCtx.Provider>
  );
}

/* ---------------- Sheet ---------------- */

export function Sheet({
  title,
  sub,
  onClose,
  children,
}: {
  title?: string;
  sub?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  useBackHandler(onClose, true);
  return createPortal(
    <>
      <div className="backdrop" onClick={onClose} />
      <div className="sheet" role="dialog" aria-modal>
        <div className="sheet-handle" />
        {title && <div className="sheet-title">{title}</div>}
        {sub && <div className="sheet-sub">{sub}</div>}
        {children}
      </div>
    </>,
    document.body,
  );
}

export interface ActionItem {
  icon: string;
  label: string;
  danger?: boolean;
  end?: ReactNode;
  onClick: () => void;
}

export function ActionSheet({
  title,
  sub,
  items,
  onClose,
}: {
  title?: string;
  sub?: string;
  items: ActionItem[];
  onClose: () => void;
}) {
  return (
    <Sheet title={title} sub={sub} onClose={onClose}>
      <div className="action-list">
        {items.map((item) => (
          <button
            key={item.label}
            className={`action-item${item.danger ? " danger" : ""}`}
            onClick={item.onClick}
          >
            <Icon name={item.icon} size={22} />
            <span>{item.label}</span>
            {item.end && <span className="action-end">{item.end}</span>}
          </button>
        ))}
      </div>
    </Sheet>
  );
}

/* ---------------- Prompt dialog ---------------- */

export function PromptDialog({
  title,
  label,
  initial = "",
  placeholder,
  okText = "确定",
  onSubmit,
  onClose,
}: {
  title: string;
  label?: string;
  initial?: string;
  placeholder?: string;
  okText?: string;
  onSubmit: (value: string) => void;
  onClose: () => void;
}) {
  useBackHandler(onClose, true);
  const [value, setValue] = useState(initial);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const t = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 120);
    return () => window.clearTimeout(t);
  }, []);
  const submit = () => {
    const v = value.trim();
    if (!v) return;
    onSubmit(v);
  };
  return createPortal(
    <div className="dialog-wrap" onClick={onClose}>
      <div className="dialog" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-title">{title}</div>
        <div style={{ height: 16 }} />
        <div className="field" style={{ margin: "0 0 18px" }}>
          {label && <label>{label}</label>}
          <input
            ref={inputRef}
            value={value}
            placeholder={placeholder}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") submit();
            }}
          />
        </div>
        <div className="dialog-actions">
          <button className="btn text" onClick={onClose}>
            取消
          </button>
          <button className="btn text" disabled={!value.trim()} onClick={submit}>
            {okText}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/* ---------------- Small pieces ---------------- */

export function Empty({
  icon = "folder",
  title,
  sub,
  action,
}: {
  icon?: string;
  title: string;
  sub?: string;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div className="empty">
      <div className="empty-icon">
        <Icon name={icon} size={34} strokeWidth={1.7} />
      </div>
      <div className="empty-title">{title}</div>
      {sub && <div className="empty-sub">{sub}</div>}
      {action && (
        <button className="btn" onClick={action.onClick}>
          {action.label}
        </button>
      )}
    </div>
  );
}

export function SkeletonRows({ n = 5 }: { n?: number }) {
  return (
    <div className="list-card">
      {Array.from({ length: n }, (_, i) => (
        <div className="skeleton-row" key={i}>
          <div className="sk-icon" />
          <div className="sk-lines">
            <div className="sk-line" style={{ width: `${55 + ((i * 17) % 30)}%` }} />
            <div className="sk-line" style={{ width: "32%", height: 9 }} />
          </div>
        </div>
      ))}
    </div>
  );
}

/* ---------------- Progressive list rendering ---------------- */

export function useVisibleCount(total: number, resetKey: string, pageSize = 80) {
  const [count, setCount] = useState(pageSize);
  const sentinelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setCount(pageSize);
  }, [resetKey, pageSize]);

  useEffect(() => {
    if (count >= total) return;
    const el = sentinelRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setCount((c) => Math.min(total, c + pageSize));
        }
      },
      { rootMargin: "320px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [count, total, pageSize]);

  return {
    visibleCount: Math.min(count, total),
    hasMore: count < total,
    sentinelRef,
    loadMore: () => setCount((c) => Math.min(total, c + pageSize)),
  };
}

/* ---------------- Media thumbnails ---------------- */

const TICKET_CACHE_TTL_MS = 8 * 60 * 1000;
const TICKET_CACHE_MAX = 180;
const ticketCache = new Map<string, { url: string; expires: number }>();

function getCachedTicket(key: string): string | null {
  const hit = ticketCache.get(key);
  if (!hit) return null;
  if (hit.expires <= Date.now()) {
    ticketCache.delete(key);
    return null;
  }
  // Refresh LRU order.
  ticketCache.delete(key);
  ticketCache.set(key, hit);
  return hit.url;
}

function setCachedTicket(key: string, url: string) {
  if (ticketCache.size >= TICKET_CACHE_MAX) {
    const oldest = ticketCache.keys().next().value;
    if (oldest !== undefined) ticketCache.delete(oldest);
  }
  ticketCache.set(key, { url, expires: Date.now() + TICKET_CACHE_TTL_MS });
}

export function invalidateMediaUrl(connId: string, path: string) {
  ticketCache.delete(`${connId}|${path}`);
}

export function clearMediaUrlCache() {
  ticketCache.clear();
}

export function useMediaUrl(
  conn: Conn | null,
  path: string | null,
  enabled: boolean,
  retryNonce = 0,
  local = false,
): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled || !path || (!local && !conn)) {
      setUrl(null);
      return;
    }
    const key = local ? `local|${path}` : `${conn!.id}|${path}`;
    const cached = getCachedTicket(key);
    if (cached) {
      setUrl(cached);
      return;
    }
    if (local) {
      try {
        const u = nativeLocalMediaUrl(path);
        setCachedTicket(key, u);
        setUrl(u);
      } catch {
        setUrl(null);
      }
      return;
    }
    let alive = true;
    davTicketUrl(conn!, path)
      .then((u) => {
        setCachedTicket(key, u);
        if (alive) setUrl(u);
      })
      .catch(() => {
        if (alive) setUrl(null);
      });
    return () => {
      alive = false;
    };
  }, [conn, path, enabled, retryNonce, local]);
  return url;
}

/* Limit simultaneous video metadata decoders in list views to prevent WebView OOM/jank. */
let activeVideoDecoders = 0;
const MAX_VIDEO_DECODERS = 2;
const videoQueue: (() => void)[] = [];

function acquireVideoSlot(onGrant: () => void): () => void {
  let granted = false;
  let cancelled = false;
  const grant = () => {
    if (cancelled) return;
    granted = true;
    activeVideoDecoders += 1;
    onGrant();
  };
  if (activeVideoDecoders < MAX_VIDEO_DECODERS) {
    grant();
  } else {
    videoQueue.push(grant);
  }
  return () => {
    cancelled = true;
    if (granted) {
      granted = false;
      activeVideoDecoders = Math.max(0, activeVideoDecoders - 1);
      const next = videoQueue.shift();
      if (next) next();
    } else {
      const idx = videoQueue.indexOf(grant);
      if (idx !== -1) videoQueue.splice(idx, 1);
    }
  };
}

export function Thumb({
  conn,
  entry,
  size = 42,
  enabled,
  fill = false,
  local = false,
}: {
  conn: Conn | null;
  entry: Entry;
  size?: number;
  enabled: boolean;
  fill?: boolean;
  local?: boolean;
}) {
  const cat = categoryOf(entry.name);
  const wantThumb = enabled && !entry.dir && (cat === "image" || cat === "video");
  const hostRef = useRef<HTMLSpanElement>(null);
  const [inView, setInView] = useState(false);
  const [seen, setSeen] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  const [retried, setRetried] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    setRetried(false);
    setRetryNonce(0);
    setSeen(false);
  }, [entry.path, conn?.id, local]);

  useEffect(() => {
    if (!wantThumb) {
      setInView(false);
      return;
    }
    const el = hostRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setInView(true);
      setSeen(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        const vis = entries.some((e) => e.isIntersecting);
        setInView(vis);
        if (vis) setSeen(true);
      },
      { rootMargin: "160px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [wantThumb, entry.path]);

  // Videos only hold a decoder while actually near the viewport and within concurrency cap.
  useEffect(() => {
    if (!wantThumb || cat !== "video" || !inView || failed) {
      setVideoReady(false);
      return;
    }
    const release = acquireVideoSlot(() => setVideoReady(true));
    return () => {
      setVideoReady(false);
      release();
    };
  }, [wantThumb, cat, inView, failed]);

  const shouldFetch = wantThumb && (cat === "image" ? seen : videoReady);
  const url = useMediaUrl(conn, shouldFetch ? entry.path : null, shouldFetch, retryNonce, local);

  const handleError = () => {
    if (!retried && (local || conn)) {
      invalidateMediaUrl(local ? "local" : conn!.id, entry.path);
      setRetried(true);
      setRetryNonce((n) => n + 1);
      return;
    }
    setFailed(true);
  };

  const radius = Math.round(size * 0.28);
  if (!wantThumb) {
    return <CatIcon cat={entry.dir ? "folder" : cat} size={size} />;
  }
  if (failed || !url || (cat === "video" && !inView)) {
    return (
      <span
        ref={hostRef}
        className={fill ? "thumb-fill-fallback" : undefined}
        style={fill ? undefined : { display: "inline-flex", flex: "none" }}
      >
        <CatIcon cat={cat} size={size} />
      </span>
    );
  }
  return (
    <span
      ref={hostRef}
      className={fill ? "thumb thumb-fill" : "thumb"}
      style={fill ? undefined : { width: size, height: size, borderRadius: radius }}
    >
      {cat === "image" ? (
        <img src={url} alt="" loading="lazy" decoding="async" onError={handleError} />
      ) : (
        <video
          src={url}
          preload="metadata"
          muted
          playsInline
          onLoadedMetadata={(e) => {
            try {
              e.currentTarget.currentTime = 0.1;
            } catch {
              /* keep first frame */
            }
          }}
          onError={handleError}
        />
      )}
    </span>
  );
}

/* ---------------- Category settings ---------------- */

export function CategorySettings({
  value,
  onChange,
  onClose,
}: {
  value: Exclude<Category, "other">[];
  onChange: (v: Exclude<Category, "other">[]) => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const cats = Object.keys(CATEGORY_META) as Exclude<Category, "other">[];
  const toggle = (cat: Exclude<Category, "other">) => {
    if (value.includes(cat)) {
      if (value.length === 1) {
        toast("至少保留一个分类", "err");
        return;
      }
      onChange(value.filter((c) => c !== cat));
    } else {
      onChange([...value, cat]);
    }
  };
  return (
    <Sheet title="首页分类" sub="选择要显示在首页的文件分类" onClose={onClose}>
      <div className="action-list">
        {cats.map((cat) => {
          const on = value.includes(cat);
          return (
            <div key={cat} className="cat-set-row">
              <CatIcon cat={cat} size={36} />
              <span className="cat-set-name">{CATEGORY_META[cat].label}</span>
              <button
                role="switch"
                aria-checked={on}
                aria-label={CATEGORY_META[cat].label}
                className={`switch${on ? " on" : ""}`}
                onClick={() => toggle(cat)}
              >
                <i />
              </button>
            </div>
          );
        })}
      </div>
      <div className="sheet-footer">
        <button className="btn" onClick={onClose}>
          完成
        </button>
      </div>
    </Sheet>
  );
}

/* ---------------- Folder picker ---------------- */

export function FolderPicker({
  conn,
  title,
  exclude = [],
  onPick,
  onClose,
}: {
  conn: Conn;
  title: string;
  exclude?: string[];
  onPick: (path: string) => void;
  onClose: () => void;
}) {
  const [path, setPath] = useState("");
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState("");
  const toast = useToast();

  useEffect(() => {
    let alive = true;
    setEntries(null);
    setError("");
    davList(conn, path)
      .then((r) => {
        if (!alive) return;
        setEntries(
          r.entries.filter(
            (e) => e.dir && !exclude.includes(e.path),
          ),
        );
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [conn, path, exclude]);

  const crumbs = path ? path.split("/") : [];

  return (
    <Sheet title={title} sub={path ? `/${path}` : hostOf(conn.url)} onClose={onClose}>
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
      <div className="action-list" style={{ maxHeight: "44dvh", overflowY: "auto" }}>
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
        <button className="btn ghost" onClick={onClose}>
          取消
        </button>
        <button
          className="btn"
          onClick={() => {
            if (exclude.includes(path)) {
              toast("不能移动到所选文件夹自身", "err");
              return;
            }
            onPick(path);
          }}
        >
          选择此文件夹
        </button>
      </div>
    </Sheet>
  );
}

/* ---------------- File details dialog ---------------- */

export function FileDetailsDialog({
  entry,
  onClose,
}: {
  entry: Entry;
  onClose: () => void;
}) {
  useBackHandler(onClose, true);
  const cat = entry.dir ? null : categoryOf(entry.name);
  const typeLabel = entry.dir
    ? "文件夹"
    : cat && cat !== "other"
      ? CATEGORY_META[cat].label
      : "文件";
  const exactDate = entry.mtime
    ? `${formatDate(entry.mtime)}（${new Date(entry.mtime).toLocaleString()}）`
    : "未知";
  return (
    <div className="dialog-wrap" onClick={onClose}>
      <div className="dialog" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-title">文件详情</div>
        <div className="detail-list">
          <div className="detail-row">
            <span className="detail-k">名称</span>
            <span className="detail-v">{entry.name}</span>
          </div>
          <div className="detail-row">
            <span className="detail-k">位置</span>
            <span className="detail-v">/{parentPath(entry.path)}</span>
          </div>
          <div className="detail-row">
            <span className="detail-k">类型</span>
            <span className="detail-v">{typeLabel}</span>
          </div>
          {!entry.dir && (
            <div className="detail-row">
              <span className="detail-k">大小</span>
              <span className="detail-v">
                {formatBytes(entry.size)}（{entry.size.toLocaleString()} 字节）
              </span>
            </div>
          )}
          <div className="detail-row">
            <span className="detail-k">修改时间</span>
            <span className="detail-v">{exactDate}</span>
          </div>
        </div>
        <div className="dialog-actions">
          <button className="btn text" onClick={onClose}>
            知道了
          </button>
        </div>
      </div>
    </div>
  );
}
