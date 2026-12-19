import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Sheet, useToast } from "./components";
import { loadConflictPolicy, saveConflictPolicy, type ConflictPolicy } from "./store";
import type { TransferProgress } from "./transfer";

export type JobStatus = "queued" | "running" | "done" | "error" | "cancelled";

export interface TransferJob {
  id: string;
  title: string;
  status: JobStatus;
  progress: TransferProgress | null;
  summary?: string;
  error?: string;
  createdAt: number;
  run: (
    onProgress: (p: TransferProgress) => void,
    signal: AbortSignal,
    conflict: ConflictPolicy,
  ) => Promise<string>;
}

interface TransferCtxValue {
  jobs: TransferJob[];
  activeCount: number;
  conflict: ConflictPolicy;
  setConflict: (c: ConflictPolicy) => void;
  enqueue: (title: string, run: TransferJob["run"]) => string;
  cancelJob: (id: string) => void;
  retryJob: (id: string) => void;
  clearFinished: () => void;
  openCenter: () => void;
}

const TransferCtx = createContext<TransferCtxValue>({
  jobs: [],
  activeCount: 0,
  conflict: "overwrite",
  setConflict: () => {},
  enqueue: () => "",
  cancelJob: () => {},
  retryJob: () => {},
  clearFinished: () => {},
  openCenter: () => {},
});

export const useTransfers = () => useContext(TransferCtx);

let jobSeq = 0;

export function TransferProvider({ children }: { children: ReactNode }) {
  const [jobs, setJobs] = useState<TransferJob[]>([]);
  const [open, setOpen] = useState(false);
  const [conflict, setConflictState] = useState<ConflictPolicy>(loadConflictPolicy);
  const conflictRef = useRef(conflict);
  conflictRef.current = conflict;
  const runningIdRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const toast = useToast();

  const setConflict = useCallback((c: ConflictPolicy) => {
    setConflictState(c);
    saveConflictPolicy(c);
  }, []);

  const enqueue = useCallback(
    (title: string, run: TransferJob["run"]) => {
      const id = `job-${++jobSeq}-${Date.now()}`;
      const job: TransferJob = {
        id,
        title,
        status: "queued",
        progress: null,
        createdAt: Date.now(),
        run,
      };
      setJobs((prev) => [job, ...prev].slice(0, 40));
      toast(`已加入传输队列：${title}`, "info");
      return id;
    },
    [toast],
  );

  // Sequential queue runner: starts the next queued job whenever idle.
  useEffect(() => {
    if (runningIdRef.current) return;
    // Jobs are prepended, so pick the oldest queued job (from the end).
    const next = [...jobs].reverse().find((j) => j.status === "queued");
    if (!next) return;

    runningIdRef.current = next.id;
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    setJobs((prev) =>
      prev.map((j) =>
        j.id === next.id
          ? { ...j, status: "running", error: undefined, summary: undefined }
          : j,
      ),
    );

    void (async () => {
      try {
        const summary = await next.run(
          (p) => {
            setJobs((prev) =>
              prev.map((j) => (j.id === next.id ? { ...j, progress: p } : j)),
            );
          },
          ctrl.signal,
          conflictRef.current,
        );
        setJobs((prev) =>
          prev.map((j) =>
            j.id === next.id
              ? {
                  ...j,
                  status: "done",
                  summary,
                  progress: j.progress ? { ...j.progress, pct: 100 } : null,
                }
              : j,
          ),
        );
        toast(summary, "ok");
      } catch (e) {
        const cancelled = ctrl.signal.aborted;
        const msg = (e as Error).message || "传输失败";
        setJobs((prev) =>
          prev.map((j) =>
            j.id === next.id
              ? { ...j, status: cancelled ? "cancelled" : "error", error: msg }
              : j,
          ),
        );
        toast(cancelled ? `已取消：${next.title}` : `${next.title} 失败：${msg}`, cancelled ? "info" : "err");
      } finally {
        if (runningIdRef.current === next.id) {
          runningIdRef.current = null;
          abortRef.current = null;
        }
      }
    })();
  }, [jobs, toast]);

  const cancelJob = useCallback((id: string) => {
    if (runningIdRef.current === id) {
      abortRef.current?.abort();
      return;
    }
    setJobs((prev) =>
      prev.map((j) =>
        j.id === id && j.status === "queued"
          ? { ...j, status: "cancelled", error: "已取消" }
          : j,
      ),
    );
  }, []);

  const retryJob = useCallback((id: string) => {
    setJobs((prev) =>
      prev.map((j) =>
        j.id === id && (j.status === "error" || j.status === "cancelled")
          ? { ...j, status: "queued", error: undefined, progress: null }
          : j,
      ),
    );
  }, []);

  const clearFinished = useCallback(() => {
    setJobs((prev) => prev.filter((j) => j.status === "running" || j.status === "queued"));
  }, []);

  const activeJobs = jobs.filter((j) => j.status === "running" || j.status === "queued");
  const runningJob = jobs.find((j) => j.status === "running");

  return (
    <TransferCtx.Provider
      value={{
        jobs,
        activeCount: activeJobs.length,
        conflict,
        setConflict,
        enqueue,
        cancelJob,
        retryJob,
        clearFinished,
        openCenter: () => setOpen(true),
      }}
    >
      {children}

      {activeJobs.length > 0 && !open && (
        <button
          className="transfer-pill"
          aria-label="查看后台传输任务"
          onClick={() => setOpen(true)}
        >
          <span className="spinner" />
          <span className="transfer-pill-text">
            {runningJob?.progress
              ? `${runningJob.progress.label}${runningJob.progress.total > 1 ? ` (${runningJob.progress.idx}/${runningJob.progress.total})` : ""} · ${runningJob.progress.pct}%`
              : `传输中 (${activeJobs.length})`}
          </span>
        </button>
      )}

      {open && (
        <Sheet
          title="传输中心"
          sub={
            activeJobs.length > 0
              ? `${activeJobs.length} 个任务进行中，切换页面不会中断`
              : "查看历史记录与同名文件冲突策略"
          }
          onClose={() => setOpen(false)}
        >
          <div style={{ padding: "0 20px 14px" }}>
            <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--md-on-surface-variant)", marginBottom: 8 }}>
              同名文件策略
            </div>
            <div className="theme-pills" style={{ width: "100%", display: "flex" }}>
              {(
                [
                  ["overwrite", "覆盖"],
                  ["skip", "跳过同名"],
                  ["rename", "自动重命名"],
                ] as const
              ).map(([val, lbl]) => (
                <button
                  key={val}
                  type="button"
                  className={`theme-pill${conflict === val ? " active" : ""}`}
                  style={{ flex: 1, padding: "7px 0", fontSize: 13 }}
                  onClick={() => setConflict(val)}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          <div className="action-list" style={{ maxHeight: "48dvh", overflowY: "auto" }}>
            {jobs.length === 0 ? (
              <div className="empty" style={{ padding: 32 }}>
                <div className="empty-sub">暂无传输任务</div>
              </div>
            ) : (
              jobs.map((job) => (
                <div key={job.id} className="transfer-job-card">
                  <div className="transfer-job-head">
                    <span className="transfer-job-title">{job.title}</span>
                    <span className={`transfer-badge ${job.status}`}>
                      {job.status === "running"
                        ? `${job.progress?.pct ?? 0}%`
                        : job.status === "queued"
                          ? "排队中"
                          : job.status === "done"
                            ? "已完成"
                            : job.status === "cancelled"
                              ? "已取消"
                              : "失败"}
                    </span>
                  </div>
                  {job.status === "running" && job.progress && (
                    <>
                      <div className="transfer-job-sub">
                        {job.progress.total > 1 ? `(${job.progress.idx}/${job.progress.total}) ` : ""}
                        {job.progress.name}
                      </div>
                      <div className="md-progress" style={{ marginTop: 6 }}>
                        <i style={{ width: `${job.progress.pct}%` }} />
                      </div>
                    </>
                  )}
                  {job.summary && <div className="transfer-job-sub">{job.summary}</div>}
                  {job.error && (
                    <div className="transfer-job-sub" style={{ color: "var(--md-error)" }}>
                      {job.error}
                    </div>
                  )}
                  <div className="transfer-job-actions">
                    {(job.status === "running" || job.status === "queued") && (
                      <button className="btn text danger" style={{ height: 32, padding: "0 10px", fontSize: 12.5 }} onClick={() => cancelJob(job.id)}>
                        取消
                      </button>
                    )}
                    {(job.status === "error" || job.status === "cancelled") && (
                      <button className="btn text" style={{ height: 32, padding: "0 10px", fontSize: 12.5 }} onClick={() => retryJob(job.id)}>
                        重试
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          {jobs.some((j) => j.status !== "running" && j.status !== "queued") && (
            <div className="form-actions">
              <button className="btn tonal" onClick={clearFinished}>
                清空已完成记录
              </button>
              <button className="btn" onClick={() => setOpen(false)}>
                关闭
              </button>
            </div>
          )}
        </Sheet>
      )}
    </TransferCtx.Provider>
  );
}
