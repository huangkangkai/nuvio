import { useMemo } from "react";
import { CatIcon, Icon, connColor } from "../icons";
import { hasLocalStorage, type LocalStatus } from "../native";
import type { PinnedFolder } from "../store";
import {
  CATEGORY_META,
  formatBytes,
  hostOf,
  type Category,
  type Conn,
  type ScanIndex,
} from "../types";

const CATS = Object.keys(CATEGORY_META) as Exclude<Category, "other">[];

export function Home({
  conn,
  conns,
  cats,
  pins,
  activeTransfers,
  index,
  scanning,
  scanDirs,
  localStatus,
  onOpenFiles,
  onOpenLocal,
  onOpenPin,
  onRemovePin,
  onOpenDual,
  onOpenSync,
  onOpenTransfers,
  onOpenCategory,
  onOpenConn,
  onOpenStats,
  onEditCats,
  onManageConns,
  onAddConn,
  onRefresh,
  onSearch,
  onMore,
}: {
  conn: Conn | null;
  conns: Conn[];
  cats: Exclude<Category, "other">[];
  pins: PinnedFolder[];
  activeTransfers: number;
  index: ScanIndex | null;
  scanning: boolean;
  scanDirs: number;
  localStatus: LocalStatus;
  onOpenFiles: () => void;
  onOpenLocal: () => void;
  onOpenPin: (pin: PinnedFolder) => void;
  onRemovePin: (id: string) => void;
  onOpenDual: () => void;
  onOpenSync: () => void;
  onOpenTransfers: () => void;
  onOpenCategory: (cat: Exclude<Category, "other">) => void;
  onOpenConn: (id: string) => void;
  onOpenStats: () => void;
  onEditCats: () => void;
  onManageConns: () => void;
  onAddConn: () => void;
  onRefresh: () => void;
  onSearch: () => void;
  onMore: () => void;
}) {
  const stats = useMemo(() => {
    const counts: Record<string, number> = {};
    const sizes: Record<string, number> = {};
    for (const [cat, st] of Object.entries(index?.catStats ?? {})) {
      counts[cat] = st.n;
      sizes[cat] = st.s;
    }
    return { counts, sizes, total: index?.totalSize ?? 0 };
  }, [index]);

  const quota = index?.quota ?? null;
  const segTotal = CATS.reduce((sum, c) => sum + (stats.sizes[c] ?? 0), 0);
  const showLocal = hasLocalStorage();
  const localSub =
    localStatus.totalBytes > 0
      ? `可用 ${formatBytes(localStatus.freeBytes)} / 共 ${formatBytes(localStatus.totalBytes)}`
      : "内部存储 · 支持与云端互传文件";

  const localRow = showLocal ? (
    <button className="row" onClick={onOpenLocal}>
      <span
        className="cat-block"
        style={{
          background: "var(--md-tertiary-container)",
          color: "var(--md-on-tertiary-container)",
          width: 42,
          height: 42,
          borderRadius: 12,
        }}
      >
        <Icon name="phone" size={21} strokeWidth={2} />
      </span>
      <span className="row-main">
        <span className="row-title">本机存储</span>
        <span className="row-sub">{localSub}</span>
      </span>
      <Icon name="chevron-right" size={18} className="row-chevron" />
    </button>
  ) : null;

  const pinsSection =
    pins.length > 0 ? (
      <>
        <div className="md-section-head">
          <span className="md-section-title">收藏目录</span>
        </div>
        <div className="pin-chips">
          {pins.map((p) => (
            <div key={p.id} className="pin-chip" role="group">
              <button
                type="button"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  minWidth: 0,
                  maxWidth: 200,
                }}
                onClick={() => onOpenPin(p)}
              >
                <Icon
                  name={p.kind === "local" ? "phone" : "pin"}
                  size={15}
                  style={{
                    color: p.kind === "local" ? "var(--md-tertiary)" : "var(--md-primary)",
                    flex: "none",
                  }}
                />
                <span>{p.label}</span>
              </button>
              <button
                type="button"
                aria-label={`取消收藏 ${p.label}`}
                style={{
                  display: "grid",
                  placeItems: "center",
                  width: 20,
                  height: 20,
                  borderRadius: "50%",
                  color: "var(--md-on-surface-variant)",
                  flex: "none",
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  onRemovePin(p.id);
                }}
              >
                <Icon name="close" size={13} />
              </button>
            </div>
          ))}
        </div>
      </>
    ) : null;

  return (
    <div className="screen">
      {/* M3 Docked Search Bar Top Header */}
      <header className="md-search-header">
        <div className="md-search-bar">
          <button
            className="md-search-trigger"
            aria-label="搜索文件"
            onClick={onSearch}
          >
            <Icon name="search" size={21} />
            <span className="md-search-placeholder">
              {conn ? `在「${conn.name}」中搜索文件…` : "搜索 WebDAV 云端文件…"}
            </span>
          </button>
          {(conns.length > 0 || showLocal) && (
            <button className="icon-btn" aria-label="双窗分栏" onClick={onOpenDual}>
              <Icon name="columns" size={19} />
            </button>
          )}
          {showLocal && conns.length > 0 && (
            <button className="icon-btn" aria-label="增量同步" onClick={onOpenSync}>
              <Icon name="sync" size={19} />
            </button>
          )}
          <button className="icon-btn" aria-label="传输中心" onClick={onOpenTransfers}>
            <Icon name="queue" size={19} />
            {activeTransfers > 0 && <span className="icon-dot" />}
          </button>
          <button className="icon-btn" aria-label="更多选项" onClick={onMore}>
            <Icon name="more" size={20} />
          </button>
        </div>
      </header>

      {!conn ? (
        <div className="content-wrap">
          <div className="list-card" style={{ marginTop: 10 }}>
            <div className="empty">
              <div className="empty-icon">
                <Icon name="cloud" size={32} strokeWidth={1.8} />
              </div>
              <div className="empty-title">连接你的 WebDAV 网盘</div>
              <div className="empty-sub">
                支持坚果云、Alist、InfiniCloud、NAS 等标准 WebDAV 服务，随时随地管理与互传云端和本机文件
              </div>
              <button className="btn" onClick={onAddConn}>
                <Icon name="plus" size={18} />
                添加连接
              </button>
            </div>
          </div>
          {localRow && (
            <>
              <div className="md-section-head">
                <span className="md-section-title">本机文件</span>
              </div>
              <div className="list-card">{localRow}</div>
            </>
          )}
          {pinsSection}
        </div>
      ) : (
        <div className="home-adaptive">
          <div className="home-col-left">
            {/* M3 Storage Overview Card */}
            <section className="storage-hero" aria-label="当前网盘存储概览">
              <div className="storage-hero-top">
                <span
                  className="cat-block"
                  style={{
                    background: `${connColor(conn.id)}20`,
                    color: connColor(conn.id),
                    width: 44,
                    height: 44,
                    borderRadius: 12,
                  }}
                >
                  <Icon name="cloud" size={23} strokeWidth={2} />
                </span>
                <div className="storage-hero-meta">
                  <div className="storage-hero-title">
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {conn.name}
                    </span>
                  </div>
                  <div className="storage-hero-host">{hostOf(conn.url)}</div>
                </div>
                <button
                  className={`icon-btn tonal${scanning ? " spinning" : ""}`}
                  aria-label="重新扫描"
                  onClick={onRefresh}
                >
                  <Icon name="refresh" size={19} />
                </button>
              </div>

              <div className="storage-hero-num-row">
                <div className="storage-num">
                  {formatBytes(quota ? quota.used : stats.total)}
                </div>
                <div className="storage-sub">
                  {quota?.total
                    ? `共 ${formatBytes(quota.total)} · ${Math.min(100, Math.round((quota.used / quota.total) * 100))}%`
                    : `${index?.fileCount ?? 0} 个文件 · ${index?.dirCount ?? 0} 个文件夹${index?.partial && !scanning ? " · 未完" : ""}`}
                </div>
              </div>

              {quota?.total ? (
                <div className="md-progress">
                  <i style={{ width: `${Math.min(100, (quota.used / quota.total) * 100)}%` }} />
                </div>
              ) : (
                <div className="seg-bar">
                  {segTotal > 0 &&
                    CATS.map((c) =>
                      stats.sizes[c] ? (
                        <i
                          key={c}
                          style={{
                            width: `${((stats.sizes[c] ?? 0) / segTotal) * 100}%`,
                            background: CATEGORY_META[c].color,
                          }}
                        />
                      ) : null,
                    )}
                </div>
              )}

              <div className="storage-hero-actions">
                <button className="btn" onClick={onOpenFiles}>
                  <Icon name="folder" size={18} />
                  浏览文件
                </button>
                <button className="btn tonal" onClick={onOpenStats}>
                  空间统计
                </button>
              </div>
            </section>

            {scanning && (
              <div className="scanning-note">
                <span className="spinner" />
                正在扫描文件… 已遍历 {scanDirs} 个目录
              </div>
            )}

            {/* M3 Drives / Connections Section */}
            <div className="md-section-head">
              <span className="md-section-title">存储位置</span>
              <button className="md-section-action" onClick={onManageConns}>
                管理
              </button>
            </div>
            <div className="list-card">
              {localRow}
              {conns.map((c) => (
                <button key={c.id} className="row" onClick={() => onOpenConn(c.id)}>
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
                    <span className="row-sub">{hostOf(c.url)}</span>
                  </span>
                  <span className="row-end">
                    {c.id === conn?.id && <span className="md-badge">当前</span>}
                    <Icon name="chevron-right" size={18} className="row-chevron" />
                  </span>
                </button>
              ))}
              <button className="row" onClick={onAddConn}>
                <span
                  className="cat-block"
                  style={{
                    background: "var(--md-surface-container-high)",
                    color: "var(--md-on-surface-variant)",
                    width: 42,
                    height: 42,
                    borderRadius: 12,
                  }}
                >
                  <Icon name="plus" size={20} />
                </span>
                <span className="row-main">
                  <span className="row-title">添加连接</span>
                  <span className="row-sub">支持标准 WebDAV 协议</span>
                </span>
                <Icon name="chevron-right" size={18} className="row-chevron" />
              </button>
            </div>
          </div>

          <div className="home-col-right">
            {pinsSection}

            {/* M3 Categories Grid */}
            <div className="md-section-head">
              <span className="md-section-title">分类</span>
              <button className="md-section-action" onClick={onEditCats}>
                自定义
              </button>
            </div>

            <div className="cat-grid">
              {CATS.filter((c) => cats.includes(c)).map((c) => (
                <button
                  key={c}
                  className="cat-card"
                  onClick={() => onOpenCategory(c)}
                >
                  <CatIcon cat={c} size={40} />
                  <span className="cat-card-text">
                    <span className="cat-name">{CATEGORY_META[c].label}</span>
                    <span className="cat-count">{stats.counts[c] ?? 0} 项</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
