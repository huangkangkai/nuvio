import { useState } from "react";
import { Empty, Sheet, useToast } from "../components";
import { Icon } from "../icons";
import { hasLocalStorage } from "../native";
import { newId, type SyncRule } from "../store";
import { runIncrementalSync } from "../sync";
import { useTransfers } from "../transferCenter";
import { CloudTransferPicker, LocalFolderPicker } from "../transferPickers";
import { formatDate, type Conn } from "../types";
import type { IndexPatch } from "./Browser";

const DIR_LABELS: Record<SyncRule["direction"], string> = {
  local_to_cloud: "本机 → 云端",
  cloud_to_local: "云端 → 本机",
  both: "双向同步",
};

export function SyncSheet({
  conns,
  activeConnId,
  rules,
  onSaveRules,
  onPatchConnIndex,
  onAddConn,
  onClose,
}: {
  conns: Conn[];
  activeConnId: string | null;
  rules: SyncRule[];
  onSaveRules: (next: SyncRule[]) => void;
  onPatchConnIndex: (connId: string, patch: IndexPatch) => void;
  onAddConn: () => void;
  onClose: () => void;
}) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [localDir, setLocalDir] = useState("DCIM/Camera");
  const [connId, setConnId] = useState(activeConnId ?? conns[0]?.id ?? "");
  const [remoteDir, setRemoteDir] = useState("");
  const [direction, setDirection] = useState<SyncRule["direction"]>("local_to_cloud");
  const [pickLocal, setPickLocal] = useState(false);
  const [pickCloud, setPickCloud] = useState(false);
  const toast = useToast();
  const { enqueue } = useTransfers();

  const connById = (id: string) => conns.find((c) => c.id === id) ?? null;

  const triggerSync = (rule: SyncRule) => {
    const conn = connById(rule.connId);
    if (!conn) {
      toast("该同步规则关联的网盘连接已删除", "err");
      return;
    }
    enqueue(`同步：${rule.name}`, async (onProgress, signal) => {
      const res = await runIncrementalSync({ rule, conn, onProgress, signal });
      if (res.added.length > 0) {
        onPatchConnIndex(conn.id, { added: res.added });
      }
      onSaveRules(
        rules.map((r) => (r.id === rule.id ? { ...r, lastSyncAt: Date.now() } : r)),
      );
      if (res.uploaded === 0 && res.downloaded === 0) {
        return `「${rule.name}」已是最新（跳过 ${res.skipped} 个相同文件）`;
      }
      const parts: string[] = [];
      if (res.uploaded > 0) parts.push(`上传 ${res.uploaded}`);
      if (res.downloaded > 0) parts.push(`下载 ${res.downloaded}`);
      if (res.skipped > 0) parts.push(`跳过 ${res.skipped}`);
      return `同步完成：${parts.join(" · ")}`;
    });
    onClose();
  };

  const saveNewRule = () => {
    const targetConn = connById(connId) ?? conns[0];
    if (!targetConn) {
      toast("请先添加 WebDAV 连接", "err");
      return;
    }
    const rule: SyncRule = {
      id: newId(),
      name: name.trim() || `${localDir || "本机"} ⇄ ${targetConn.name}`,
      localDir,
      connId: targetConn.id,
      remoteDir,
      direction,
    };
    onSaveRules([rule, ...rules]);
    setCreating(false);
    setName("");
    toast("已保存同步规则", "ok");
  };

  const removeRule = (id: string) => {
    onSaveRules(rules.filter((r) => r.id !== id));
    toast("已删除同步规则", "ok");
  };

  return (
    <>
      <Sheet
        title={creating ? "新建增量同步规则" : "文件夹增量同步"}
        sub="自动比对大小与修改时间，仅传输新增与变动文件"
        onClose={onClose}
      >
        {!hasLocalStorage() ? (
          <Empty
            icon="sync"
            title="仅 Android APK 支持本机文件夹同步"
            sub="网页端因浏览器安全沙箱限制无法直接访问本机目录"
          />
        ) : creating ? (
          <>
            <div className="field">
              <label>规则名称</label>
              <input
                value={name}
                placeholder="例如：相册备份到 NAS"
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <div className="field">
              <label>同步方向</label>
              <div className="theme-pills" style={{ width: "100%", display: "flex" }}>
                {(Object.keys(DIR_LABELS) as SyncRule["direction"][]).map((d) => (
                  <button
                    key={d}
                    type="button"
                    className={`theme-pill${direction === d ? " active" : ""}`}
                    style={{ flex: 1, padding: "7px 0", fontSize: 12.5 }}
                    onClick={() => setDirection(d)}
                  >
                    {DIR_LABELS[d]}
                  </button>
                ))}
              </div>
            </div>

            <div className="field">
              <label>本机文件夹</label>
              <button
                type="button"
                className="picker-row-btn"
                onClick={() => setPickLocal(true)}
              >
                <Icon name="phone" size={18} />
                <span>/本机存储/{localDir}</span>
                <Icon name="chevron-right" size={16} />
              </button>
            </div>

            <div className="field">
              <label>云端网盘目录</label>
              <button
                type="button"
                className="picker-row-btn"
                onClick={() => setPickCloud(true)}
              >
                <Icon name="cloud" size={18} />
                <span>
                  {connById(connId)?.name ?? "选择网盘"} · /{remoteDir}
                </span>
                <Icon name="chevron-right" size={16} />
              </button>
            </div>

            <div className="form-actions">
              <button className="btn ghost" onClick={() => setCreating(false)}>
                取消
              </button>
              <button className="btn" onClick={saveNewRule}>
                保存规则
              </button>
            </div>
          </>
        ) : (
          <>
            {rules.length === 0 ? (
              <Empty
                icon="sync"
                title="还没有同步规则"
                sub="配置本机与 WebDAV 目录映射后，随时一键增量备份相册、文档或工作目录"
                action={{
                  label: "新建同步规则",
                  onClick: () => setCreating(true),
                }}
              />
            ) : (
              <>
                <div className="action-list" style={{ maxHeight: "48dvh", overflowY: "auto" }}>
                  {rules.map((r) => {
                    const c = connById(r.connId);
                    return (
                      <div key={r.id} className="transfer-job-card">
                        <div className="transfer-job-head">
                          <span className="transfer-job-title">{r.name}</span>
                          <span className="md-badge">{DIR_LABELS[r.direction]}</span>
                        </div>
                        <div className="transfer-job-sub">
                          本机 /{r.localDir} ⇄ {c?.name ?? "未知网盘"} /{r.remoteDir}
                        </div>
                        {r.lastSyncAt && (
                          <div className="transfer-job-sub">
                            上次同步：{formatDate(r.lastSyncAt)}
                          </div>
                        )}
                        <div className="transfer-job-actions">
                          <button
                            className="btn text danger"
                            style={{ height: 32, padding: "0 10px", fontSize: 12.5 }}
                            onClick={() => removeRule(r.id)}
                          >
                            删除
                          </button>
                          <button
                            className="btn tonal"
                            style={{ height: 32, padding: "0 14px", fontSize: 12.5 }}
                            onClick={() => triggerSync(r)}
                          >
                            <Icon name="sync" size={14} />
                            立即同步
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="form-actions">
                  <button className="btn" onClick={() => setCreating(true)}>
                    <Icon name="plus" size={17} />
                    新建同步规则
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </Sheet>

      {pickLocal && (
        <LocalFolderPicker
          title="选择本机同步目录"
          onPick={(p) => {
            setLocalDir(p);
            setPickLocal(false);
          }}
          onClose={() => setPickLocal(false)}
        />
      )}

      {pickCloud && (
        <CloudTransferPicker
          title="选择云端同步目录"
          conns={conns}
          initialConnId={connId}
          confirmLabel="选择此云端目录"
          onPick={(c, dir) => {
            setConnId(c.id);
            setRemoteDir(dir);
            setPickCloud(false);
          }}
          onAddConn={onAddConn}
          onClose={() => setPickCloud(false)}
        />
      )}
    </>
  );
}
