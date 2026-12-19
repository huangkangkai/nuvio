import { useMemo } from "react";
import { Sheet } from "../components";
import { CatIcon, Icon } from "../icons";
import {
  CATEGORY_META,
  formatBytes,
  type Category,
  type Conn,
  type ScanIndex,
} from "../types";

const catLabel = (cat: string) =>
  CATEGORY_META[cat as Exclude<Category, "other">]?.label ?? "其他";

const catColor = (cat: string) =>
  CATEGORY_META[cat as Exclude<Category, "other">]?.color ?? "#90A0B7";

export function Statistics({
  conn,
  index,
  scanning,
  scanDirs,
  pendingScan,
  onRefresh,
  onFreshScan,
  onClose,
}: {
  conn: Conn;
  index: ScanIndex | null;
  scanning: boolean;
  scanDirs: number;
  pendingScan: boolean;
  onRefresh: () => void;
  onFreshScan: () => void;
  onClose: () => void;
}) {
  const rows = useMemo(
    () =>
      Object.entries(index?.catStats ?? {})
        .filter(([, st]) => st.n > 0)
        .sort((a, b) => b[1].s - a[1].s),
    [index],
  );
  const total = index?.totalSize ?? 0;
  const quota = index?.quota ?? null;

  return (
    <Sheet title="空间统计" sub={conn.name} onClose={onClose}>
      <div className="stats-hero">
        <div className="stats-label">总占用空间</div>
        <div className="stats-num">{formatBytes(total)}</div>
        <div className="stats-sub">
          {index
            ? `${index.fileCount} 个文件 · ${index.dirCount} 个文件夹`
            : "等待扫描"}
        </div>
        {quota?.total ? (
          <div className="stats-quota">
            <div className="md-progress">
              <i style={{ width: `${Math.min(100, (quota.used / quota.total) * 100)}%` }} />
            </div>
            <div className="stats-sub" style={{ marginTop: 8, marginBottom: 0 }}>
              服务器配额：已用 {formatBytes(quota.used)} / 共 {formatBytes(quota.total)}
            </div>
          </div>
        ) : null}
      </div>

      {scanning && (
        <div className="scanning-note">
          <span className="spinner" />
          正在扫描… 已遍历 {scanDirs} 个目录，数字实时更新
        </div>
      )}
      {(pendingScan || index?.partial) && !scanning && (
        <div className="stats-warn">
          <Icon name="alert" size={16} />
          上次扫描未完成，可继续上次进度或从头重新扫描
        </div>
      )}
      {(index?.failedDirs ?? 0) > 0 && !scanning && (
        <div className="stats-warn">
          <Icon name="alert" size={16} />
          {index?.failedDirs} 个目录无法访问（权限或网络原因），统计结果可能偏小
        </div>
      )}

      {rows.length > 0 && (
        <div className="action-list stats-cats">
          {rows.map(([cat, st]) => (
            <div key={cat} className="stats-cat-row">
              <CatIcon cat={cat as Category} size={34} color={catColor(cat)} />
              <div className="stats-cat-main">
                <div className="stats-cat-top">
                  <span className="stats-cat-name">
                    {catLabel(cat)}
                    <small>{st.n} 个</small>
                  </span>
                  <span className="stats-cat-size">{formatBytes(st.s)}</span>
                </div>
                <div className="stats-cat-bar">
                  <i
                    style={{
                      width: `${total > 0 ? Math.max(1.5, (st.s / total) * 100) : 0}%`,
                      background: catColor(cat),
                    }}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="form-actions">
        <button className="btn tonal" disabled={scanning} onClick={onRefresh}>
          <Icon name="refresh" size={17} />
          {pendingScan ? "继续扫描" : "重新扫描"}
        </button>
        {pendingScan && (
          <button className="btn ghost" disabled={scanning} onClick={onFreshScan}>
            从头重扫
          </button>
        )}
        <button className="btn" onClick={onClose}>
          完成
        </button>
      </div>
    </Sheet>
  );
}
