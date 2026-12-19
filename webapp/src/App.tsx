import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActionSheet,
  CategorySettings,
  clearMediaUrlCache,
  OverlayProvider,
  useBackHandler,
  useConfirm,
  useToast,
} from "./components";
import { connColor, Icon } from "./icons";
import {
  deleteConnData,
  deleteFiles,
  deleteScanState,
  getAllFiles,
  getMeta,
  getScanState,
  putFiles,
  putMeta,
  putScanState,
  replaceAllFiles,
  type IndexMeta,
} from "./idb";
import {
  hasLocalStorage,
  nativeConsumeSharedFiles,
  nativeLocalStatus,
  nativeReleasePickedUri,
  nativeSetAuth,
  nativeUploadUri,
  subscribeNativeResume,
  subscribeNativeShare,
  type NativePickedFile,
} from "./native";
import { scanConnection, type ScanResume } from "./scanner";
import {
  applyTheme,
  dropIndex,
  loadActiveId,
  loadCats,
  loadConns,
  loadIndex,
  loadPinned,
  loadSyncRules,
  loadTheme,
  loadThumbs,
  loadViewMode,
  newId,
  saveActiveId,
  saveCats,
  saveConns,
  savePinned,
  saveSyncRules,
  saveTheme,
  saveThumbs,
  saveViewMode,
  type PinnedFolder,
  type SyncRule,
  type ThemeMode,
  type ViewMode,
} from "./store";
import { TransferProvider, useTransfers } from "./transferCenter";
import { CloudTransferPicker } from "./transferPickers";
import { Browser, type IndexPatch } from "./screens/Browser";
import { Connections } from "./screens/Connections";
import { DualPane } from "./screens/DualPane";
import { Home } from "./screens/Home";
import { LocalBrowser } from "./screens/LocalBrowser";
import { CategoryView, Recent } from "./screens/Recent";
import { Preview } from "./screens/Preview";
import { Search } from "./screens/Search";
import { Statistics } from "./screens/Statistics";
import { SyncSheet } from "./screens/SyncSheet";
import { categoryOf, joinPath, type Category, type Conn, type Entry, type FileRec, type ScanIndex } from "./types";

function computeAggregates(files: FileRec[]) {
  let totalSize = 0;
  const catStats: ScanIndex["catStats"] = {};
  for (const f of files) {
    totalSize += f.s;
    const cat = categoryOf(f.p);
    const st = catStats[cat] ?? (catStats[cat] = { n: 0, s: 0 });
    st.n += 1;
    st.s += f.s;
  }
  const recent = [...files].sort((a, b) => b.m - a.m).slice(0, 200);
  return { fileCount: files.length, totalSize, catStats, recent };
}

function Shell() {
  const [conns, setConns] = useState<Conn[]>(loadConns);
  const [activeId, setActiveId] = useState<string | null>(() => {
    const saved = loadActiveId();
    const list = loadConns();
    if (saved && list.some((c) => c.id === saved)) return saved;
    return list[0]?.id ?? null;
  });
  const [index, setIndex] = useState<ScanIndex | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanDirs, setScanDirs] = useState(0);
  const [tab, setTab] = useState<"files" | "recent" | "connections">("files");
  const [browserPath, setBrowserPath] = useState<string | null>(null);
  const [localPath, setLocalPath] = useState<string | null>(null);
  const [localStatus, setLocalStatus] = useState(nativeLocalStatus);
  const [browserNonce, setBrowserNonce] = useState(0);
  const [category, setCategory] = useState<Exclude<Category, "other"> | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [addConnNonce, setAddConnNonce] = useState(0);
  const [preview, setPreview] = useState<{
    items: Entry[];
    index: number;
    local?: boolean;
    conn?: Conn | null;
  } | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [cats, setCats] = useState(loadCats);
  const [catsOpen, setCatsOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [pins, setPins] = useState<PinnedFolder[]>(loadPinned);
  const [syncRules, setSyncRules] = useState<SyncRule[]>(loadSyncRules);
  const [syncOpen, setSyncOpen] = useState(false);
  const [dualOpen, setDualOpen] = useState(false);
  const [sharedFiles, setSharedFiles] = useState<NativePickedFile[] | null>(null);
  const [thumbs, setThumbs] = useState(loadThumbs);
  const [viewMode, setViewMode] = useState<ViewMode>(loadViewMode);
  const [theme, setTheme] = useState<ThemeMode>(loadTheme);
  const [fullFiles, setFullFiles] = useState<FileRec[] | null>(null);
  const [fullLoading, setFullLoading] = useState(false);
  const [pendingScan, setPendingScan] = useState(false);
  const fullConnRef = useRef<string | null>(null);
  const fullFilesRef = useRef<FileRec[] | null>(null);
  fullFilesRef.current = fullFiles;
  const scanSeq = useRef(0);
  const toast = useToast();
  const confirm = useConfirm();
  const { enqueue, activeCount, openCenter } = useTransfers();

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    if (!hasLocalStorage()) return;
    return subscribeNativeResume(() => setLocalStatus(nativeLocalStatus()));
  }, []);

  // Receive files shared from other Android apps (ACTION_SEND / ACTION_SEND_MULTIPLE).
  useEffect(() => {
    const drain = () => {
      const incoming = nativeConsumeSharedFiles();
      if (incoming.length > 0) {
        setSharedFiles((prev) => (prev ? [...prev, ...incoming] : incoming));
      }
    };
    drain();
    return subscribeNativeShare(drain);
  }, []);

  const togglePin = useCallback(
    (item: Omit<PinnedFolder, "id">) => {
      setPins((prev) => {
        const exists = prev.find(
          (p) =>
            p.kind === item.kind &&
            (p.connId ?? "") === (item.connId ?? "") &&
            p.path === item.path,
        );
        const next = exists
          ? prev.filter((p) => p.id !== exists.id)
          : [{ ...item, id: newId() }, ...prev].slice(0, 24);
        savePinned(next);
        toast(exists ? "已取消收藏目录" : `已收藏「${item.label}」`, "ok");
        return next;
      });
    },
    [toast],
  );

  const removePin = useCallback((id: string) => {
    setPins((prev) => {
      const next = prev.filter((p) => p.id !== id);
      savePinned(next);
      return next;
    });
  }, []);

  const updateSyncRules = useCallback((next: SyncRule[]) => {
    setSyncRules(next);
    saveSyncRules(next);
  }, []);

  const changeTheme = useCallback((next: ThemeMode) => {
    setTheme(next);
    saveTheme(next);
  }, []);

  const toggleViewMode = useCallback(() => {
    setViewMode((prev) => {
      const next: ViewMode = prev === "list" ? "grid" : "list";
      saveViewMode(next);
      return next;
    });
  }, []);

  const switchTab = useCallback((next: "files" | "recent" | "connections") => {
    setTab(next);
    setBrowserPath(null);
    setLocalPath(null);
    setCategory(null);
    setSearchOpen(false);
    setDualOpen(false);
  }, []);

  const openFolder = useCallback((dirPath: string) => {
    setSearchOpen(false);
    setCategory(null);
    setLocalPath(null);
    setDualOpen(false);
    setTab("files");
    setBrowserPath(dirPath);
    setBrowserNonce((n) => n + 1);
  }, []);

  const openLocal = useCallback((dirPath = "") => {
    setSearchOpen(false);
    setCategory(null);
    setBrowserPath(null);
    setDualOpen(false);
    setTab("files");
    setLocalStatus(nativeLocalStatus());
    setLocalPath(dirPath);
    setBrowserNonce((n) => n + 1);
  }, []);

  const conn = conns.find((c) => c.id === activeId) ?? null;

  useBackHandler(() => setTab("files"), tab !== "files");

  // External keyboard shortcuts for tablets & desktop (Esc back, Ctrl/Cmd+F search).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inInput = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        if (conn && !preview) {
          e.preventDefault();
          setSearchOpen(true);
        }
      } else if (e.key === "Escape") {
        if (inInput && !searchOpen) return;
        if (window.__onNativeBack) {
          e.preventDefault();
          window.__onNativeBack();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [conn, preview, searchOpen]);

  const startScan = useCallback(
    (c: Conn, fresh = false) => {
      const seq = ++scanSeq.current;
      setScanning(true);
      setScanDirs(0);
      (async () => {
        let resume: ScanResume | null = null;
        if (fresh) {
          await deleteScanState(c.id).catch(() => {});
        } else {
          // Resume an interrupted scan when a persisted frontier exists.
          try {
            const state = await getScanState(c.id);
            if (state && state.queue.length > 0) {
              const files = await getAllFiles(c.id);
              resume = {
                queue: state.queue,
                dirCount: state.dirCount,
                failedDirs: state.failedDirs,
                quota: state.quota,
                files,
              };
            }
          } catch {
            /* fresh scan */
          }
        }
        if (scanSeq.current !== seq) return undefined;
        setPendingScan(Boolean(resume));
        if (resume) setScanDirs(resume.dirCount);
        return scanConnection(
          c,
          (n, snap) => {
            if (scanSeq.current !== seq) return;
            setScanDirs(n);
            if (snap) setIndex({ ...snap, partial: true });
          },
          () => scanSeq.current !== seq,
          (cp) => {
            if (scanSeq.current !== seq) return;
            // Files first, then frontier: dedup by path makes overlap safe.
            void (async () => {
              await replaceAllFiles(c.id, cp.files);
              await putScanState({
                connId: c.id,
                ts: Date.now(),
                queue: cp.queue,
                dirCount: cp.dirCount,
                failedDirs: cp.failedDirs,
                quota: cp.quota,
              });
            })().catch(() => {});
          },
          resume,
        );
      })()
        .then(async (idx) => {
          if (!idx || scanSeq.current !== seq) return;
          const recent = idx.files.slice(0, 200);
          const meta: IndexMeta = {
            connId: c.id,
            ts: idx.ts,
            dirCount: idx.dirCount,
            fileCount: idx.fileCount,
            totalSize: idx.totalSize,
            catStats: idx.catStats,
            quota: idx.quota,
            failedDirs: idx.failedDirs ?? 0,
            partial: false,
            recent,
          };
          try {
            await replaceAllFiles(c.id, idx.files);
            await putMeta(meta);
            await deleteScanState(c.id);
            dropIndex(c.id);
          } catch {
            /* storage unavailable — keep in-memory results */
          }
          setPendingScan(false);
          setIndex({ ...idx, files: recent, partial: false });
          if (fullConnRef.current === c.id) setFullFiles(idx.files);
        })
        .catch((e: Error) => {
          if (scanSeq.current !== seq || e.message === "cancelled") return;
          toast(`扫描失败:${e.message}`, "err");
        })
        .finally(() => {
          if (scanSeq.current === seq) setScanning(false);
        });
    },
    [toast],
  );

  useEffect(() => {
    nativeSetAuth(conn);
    clearMediaUrlCache();
    fullConnRef.current = null;
    setFullFiles(null);
    if (!conn) {
      scanSeq.current += 1;
      setIndex(null);
      setScanning(false);
      setPendingScan(false);
      setBrowserPath(null);
      setPreview(null);
      setCategory(null);
      return;
    }
    const c = conn;
    let alive = true;
    (async () => {
      let meta = await getMeta(c.id).catch(() => null);
      if (!meta) {
        // Migrate a pre-IndexedDB localStorage cache.
        const old = loadIndex(c.id);
        if (old) {
          const recent = [...old.files].sort((a, b) => b.m - a.m).slice(0, 200);
          meta = {
            connId: c.id,
            ts: old.ts,
            dirCount: old.dirCount,
            fileCount: old.fileCount,
            totalSize: old.totalSize,
            catStats: old.catStats,
            quota: old.quota,
            failedDirs: old.failedDirs ?? 0,
            partial: false,
            recent,
          };
          try {
            await replaceAllFiles(c.id, old.files);
            await putMeta(meta);
            dropIndex(c.id);
          } catch {
            /* ignore */
          }
        }
      }
      if (!alive) return;
      const st = await getScanState(c.id).catch(() => null);
      if (!alive) return;
      setPendingScan(Boolean(st && st.queue.length > 0));
      if (meta) {
        setIndex({
          ts: meta.ts,
          files: meta.recent,
          dirCount: meta.dirCount,
          fileCount: meta.fileCount,
          totalSize: meta.totalSize,
          catStats: meta.catStats,
          truncated: false,
          partial: meta.partial,
          failedDirs: meta.failedDirs,
          quota: meta.quota,
        });
      } else {
        // First time (or cache cleared): build the index. Later launches
        // reuse the cache; refresh is manual (wand / menu / statistics).
        startScan(c);
      }
    })();
    return () => {
      alive = false;
      scanSeq.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn?.id]);

  // Load the full index on demand for search / category views.
  useEffect(() => {
    if (!conn || (!searchOpen && !category)) return;
    if (fullConnRef.current === conn.id) return;
    const c = conn;
    let alive = true;
    setFullLoading(true);
    getAllFiles(c.id)
      .then((files) => {
        if (!alive) return;
        fullConnRef.current = c.id;
        setFullFiles(files);
      })
      .catch(() => {
        if (alive) setFullFiles([]);
      })
      .finally(() => {
        if (alive) setFullLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [conn, searchOpen, category]);

  const patchIndex = useCallback(
    (patch: IndexPatch) => {
      if (!conn) return;
      const connId = conn.id;
      const added = patch.added ?? [];
      const removed = patch.removed ?? [];
      const removedDirs = patch.removedDirs ?? [];
      const movedDirs = patch.movedDirs ?? [];
      if (!added.length && !removed.length && !removedDirs.length && !movedDirs.length) return;

      void (async () => {
        const base =
          fullConnRef.current === connId && fullFilesRef.current
            ? fullFilesRef.current
            : await getAllFiles(connId).catch(() => null);

        if (!base) {
          if (removed.length) await deleteFiles(connId, removed).catch(() => {});
          if (added.length) await putFiles(connId, added).catch(() => {});
          return;
        }

        const map = new Map<string, FileRec>();
        for (const f of base) map.set(f.p, f);

        const toDelete: string[] = [];
        const toPut: FileRec[] = [];

        for (const p of removed) {
          if (map.delete(p)) toDelete.push(p);
        }
        for (const dir of removedDirs) {
          const prefix = `${dir}/`;
          for (const key of [...map.keys()]) {
            if (key === dir || key.startsWith(prefix)) {
              map.delete(key);
              toDelete.push(key);
            }
          }
        }
        for (const { from, to } of movedDirs) {
          const prefix = `${from}/`;
          const destPrefix = `${to}/`;
          const movedEntries: [string, FileRec][] = [];
          for (const [key, rec] of map) {
            if (key.startsWith(prefix)) {
              movedEntries.push([key, { ...rec, p: destPrefix + key.slice(prefix.length) }]);
            }
          }
          for (const [oldKey, newRec] of movedEntries) {
            map.delete(oldKey);
            toDelete.push(oldKey);
            map.set(newRec.p, newRec);
            toPut.push(newRec);
          }
        }
        for (const f of added) {
          map.set(f.p, f);
          toPut.push(f);
        }

        if (toDelete.length) await deleteFiles(connId, toDelete).catch(() => {});
        if (toPut.length) await putFiles(connId, toPut).catch(() => {});

        const all = [...map.values()];
        if (fullConnRef.current === connId) setFullFiles(all);

        const agg = computeAggregates(all);
        setIndex((prev) => {
          if (!prev) return prev;
          const next: ScanIndex = {
            ...prev,
            ts: Date.now(),
            files: agg.recent,
            fileCount: agg.fileCount,
            totalSize: agg.totalSize,
            catStats: agg.catStats,
          };
          void putMeta({
            connId,
            ts: next.ts,
            dirCount: next.dirCount,
            fileCount: next.fileCount,
            totalSize: next.totalSize,
            catStats: next.catStats,
            quota: next.quota,
            failedDirs: next.failedDirs ?? 0,
            partial: next.partial ?? false,
            recent: agg.recent,
          }).catch(() => {});
          return next;
        });
      })();
    },
    [conn],
  );

  const activate = (id: string | null) => {
    setActiveId(id);
    saveActiveId(id);
  };

  const saveConn = (c: Conn) => {
    setConns((prev) => {
      const next = prev.some((x) => x.id === c.id)
        ? prev.map((x) => (x.id === c.id ? c : x))
        : [...prev, c];
      saveConns(next);
      return next;
    });
    if (!activeId) activate(c.id);
    else if (c.id === activeId) {
      nativeSetAuth(c);
      clearMediaUrlCache();
      startScan(c, true);
    }
  };

  const deleteConn = (id: string) => {
    setConns((prev) => {
      const next = prev.filter((c) => c.id !== id);
      saveConns(next);
      if (activeId === id) activate(next[0]?.id ?? null);
      return next;
    });
    dropIndex(id);
    void deleteConnData(id).catch(() => {});
  };

  const importConns = (imported: Conn[]): number => {
    let addedOrUpdated = 0;
    let firstId: string | null = null;
    const next = [...conns];
    for (const item of imported) {
      const matchIdx = next.findIndex(
        (x) =>
          x.url.trim().replace(/\/+$/, "") === item.url.trim().replace(/\/+$/, "") &&
          x.username === item.username,
      );
      if (matchIdx !== -1) {
        next[matchIdx] = { ...item, id: next[matchIdx].id };
        if (!firstId) firstId = next[matchIdx].id;
      } else {
        next.push(item);
        if (!firstId) firstId = item.id;
      }
      addedOrUpdated += 1;
    }
    saveConns(next);
    setConns(next);
    if (!activeId && firstId) activate(firstId);
    return addedOrUpdated;
  };

  const patchConnIndex = useCallback(
    (targetConnId: string, patch: IndexPatch) => {
      if (conn && targetConnId === conn.id) {
        patchIndex(patch);
        return;
      }
      const added = patch.added ?? [];
      if (!added.length) return;
      void (async () => {
        await putFiles(targetConnId, added).catch(() => {});
        const meta = await getMeta(targetConnId).catch(() => null);
        if (!meta) return;
        const all = await getAllFiles(targetConnId).catch(() => null);
        if (!all) return;
        const agg = computeAggregates(all);
        await putMeta({
          ...meta,
          ts: Date.now(),
          fileCount: agg.fileCount,
          totalSize: agg.totalSize,
          catStats: agg.catStats,
          recent: agg.recent,
        }).catch(() => {});
      })();
    },
    [conn, patchIndex],
  );

  const openConn = (id: string) => {
    activate(id);
    setCategory(null);
    setSearchOpen(false);
    setLocalPath(null);
    setTab("files");
    setBrowserPath("");
    setBrowserNonce((n) => n + 1);
  };

  const openAddConn = () => {
    setBrowserPath(null);
    setLocalPath(null);
    setCategory(null);
    setSearchOpen(false);
    setDualOpen(false);
    setTab("connections");
    setAddConnNonce((n) => n + 1);
  };

  const openPin = (pin: PinnedFolder) => {
    if (pin.kind === "local") {
      openLocal(pin.path);
      return;
    }
    const target = conns.find((c) => c.id === pin.connId);
    if (!target) {
      toast("该收藏关联的网盘连接已删除", "err");
      removePin(pin.id);
      return;
    }
    activate(target.id);
    openFolder(pin.path);
  };

  const uploadSharedToCloud = (targetConn: Conn, destDir: string) => {
    const items = sharedFiles ?? [];
    setSharedFiles(null);
    if (items.length === 0) return;
    enqueue(`上传分享的 ${items.length} 个文件到 ${targetConn.name}`, async (onProgress, signal) => {
      const added: FileRec[] = [];
      let started = 0;
      try {
        for (let i = 0; i < items.length; i += 1) {
          started = i;
          const file = items[i];
          if (signal.aborted) throw new Error("上传已取消");
          const dest = joinPath(destDir, file.name);
          onProgress({
            label: "上传分享文件",
            name: file.name,
            idx: i + 1,
            total: items.length,
            pct: 0,
          });
          await nativeUploadUri(
            targetConn,
            dest,
            file,
            (pct) =>
              onProgress({
                label: "上传分享文件",
                name: file.name,
                idx: i + 1,
                total: items.length,
                pct,
              }),
            signal,
          );
          added.push({ p: dest, s: file.size, m: Date.now() });
        }
        if (added.length > 0) patchConnIndex(targetConn.id, { added });
        return `已上传 ${added.length} 个分享文件到「${targetConn.name}」`;
      } catch (e) {
        for (let j = started; j < items.length; j += 1) {
          nativeReleasePickedUri(items[j].uriId);
        }
        if (added.length > 0) patchConnIndex(targetConn.id, { added });
        throw e;
      }
    });
  };

  const cancelSharedFiles = () => {
    if (sharedFiles) {
      for (const f of sharedFiles) nativeReleasePickedUri(f.uriId);
    }
    setSharedFiles(null);
  };

  const previewConn = preview ? (preview.conn !== undefined ? preview.conn : conn) : null;

  return (
    <div className="app-shell">
      {tab === "files" && (
        <Home
          conn={conn}
          conns={conns}
          cats={cats}
          pins={pins}
          activeTransfers={activeCount}
          index={index}
          scanning={scanning}
          scanDirs={scanDirs}
          localStatus={localStatus}
          onOpenFiles={() => openFolder("")}
          onOpenLocal={() => openLocal("")}
          onOpenPin={openPin}
          onRemovePin={removePin}
          onOpenDual={() => setDualOpen(true)}
          onOpenSync={() => setSyncOpen(true)}
          onOpenTransfers={openCenter}
          onOpenCategory={(cat) => setCategory(cat)}
          onOpenConn={openConn}
          onOpenStats={() => conn && setStatsOpen(true)}
          onEditCats={() => setCatsOpen(true)}
          onManageConns={() => setTab("connections")}
          onAddConn={openAddConn}
          onRefresh={() => conn && startScan(conn, false)}
          onSearch={() => setSearchOpen(true)}
          onMore={() => setMoreOpen(true)}
        />
      )}

      {tab === "recent" && (
        <Recent
          conn={conn}
          index={index}
          scanning={scanning}
          thumbs={thumbs}
          onPreview={(items, idx) => setPreview({ items, index: idx })}
          onOpenFolder={openFolder}
          onAddConn={openAddConn}
        />
      )}

      {tab === "connections" && (
        <Connections
          conns={conns}
          activeId={activeId}
          addFormNonce={addConnNonce}
          onSelect={openConn}
          onSave={saveConn}
          onDelete={deleteConn}
          onImport={importConns}
        />
      )}

      {/* Material Design 3 Adaptive Navigation (Bottom Bar / Rail / Drawer) */}
      <nav className="md-nav-bar" aria-label="主导航">
        <div className="md-nav-brand" aria-hidden="true">
          <span className="md-nav-brand-icon" style={{ background: "transparent", overflow: "hidden" }}>
            <img src="./favicon.png" alt="" style={{ width: "100%", height: "100%", objectFit: "cover", borderRadius: "inherit" }} />
          </span>
          <span className="md-nav-brand-text">Nuvio</span>
        </div>
        <button
          className={`md-nav-item${tab === "files" ? " active" : ""}`}
          aria-current={tab === "files" ? "page" : undefined}
          onClick={() => switchTab("files")}
        >
          <span className="md-nav-pill">
            <Icon name="folder" size={22} />
          </span>
          <span>浏览</span>
        </button>
        <button
          className={`md-nav-item${tab === "recent" ? " active" : ""}`}
          aria-current={tab === "recent" ? "page" : undefined}
          onClick={() => switchTab("recent")}
        >
          <span className="md-nav-pill">
            <Icon name="clock" size={22} />
          </span>
          <span>最近</span>
        </button>
        <button
          className={`md-nav-item${tab === "connections" ? " active" : ""}`}
          aria-current={tab === "connections" ? "page" : undefined}
          onClick={() => switchTab("connections")}
        >
          <span className="md-nav-pill">
            <Icon name="cloud" size={22} />
          </span>
          <span>连接</span>
        </button>

        {/* Landscape tablet / desktop drawer tools, drives & pinned shortcuts */}
        <div className="md-nav-drives">
          <div className="md-nav-section">效率工具</div>
          {(conns.length > 0 || hasLocalStorage()) && (
            <button
              className={`md-nav-drive${dualOpen ? " active" : ""}`}
              onClick={() => setDualOpen(true)}
            >
              <Icon name="columns" size={16} />
              <span className="md-nav-drive-name">双窗分栏</span>
            </button>
          )}
          {hasLocalStorage() && conns.length > 0 && (
            <button className="md-nav-drive" onClick={() => setSyncOpen(true)}>
              <Icon name="sync" size={16} />
              <span className="md-nav-drive-name">增量同步</span>
            </button>
          )}
          <button className="md-nav-drive" onClick={openCenter}>
            <Icon name="queue" size={16} />
            <span className="md-nav-drive-name">
              传输中心{activeCount > 0 ? ` (${activeCount})` : ""}
            </span>
          </button>

          {(conns.length > 0 || hasLocalStorage()) && (
            <>
              <div className="md-nav-section">存储位置</div>
              {hasLocalStorage() && (
                <button
                  className={`md-nav-drive${localPath !== null ? " active" : ""}`}
                  onClick={() => openLocal("")}
                >
                  <span className="md-nav-drive-dot" style={{ background: "var(--md-tertiary)" }} />
                  <span className="md-nav-drive-name">本机存储</span>
                </button>
              )}
              {conns.map((c) => (
                <button
                  key={c.id}
                  className={`md-nav-drive${localPath === null && c.id === activeId ? " active" : ""}`}
                  onClick={() => openConn(c.id)}
                >
                  <span className="md-nav-drive-dot" style={{ background: connColor(c.id) }} />
                  <span className="md-nav-drive-name">{c.name}</span>
                </button>
              ))}
            </>
          )}

          {pins.length > 0 && (
            <>
              <div className="md-nav-section">收藏目录</div>
              {pins.map((p) => (
                <button key={p.id} className="md-nav-drive" onClick={() => openPin(p)}>
                  <Icon name={p.kind === "local" ? "phone" : "pin"} size={14} />
                  <span className="md-nav-drive-name">{p.label}</span>
                </button>
              ))}
            </>
          )}
        </div>
      </nav>

      {browserPath !== null && conn && (
        <Browser
          key={`${conn.id}|${browserNonce}`}
          conn={conn}
          conns={conns}
          pins={pins}
          initialPath={browserPath}
          thumbs={thumbs}
          viewMode={viewMode}
          onToggleThumbs={() =>
            setThumbs((v) => {
              saveThumbs(!v);
              return !v;
            })
          }
          onToggleViewMode={toggleViewMode}
          onTogglePin={togglePin}
          onOpenDual={() => setDualOpen(true)}
          onExit={() => setBrowserPath(null)}
          onPreview={(items, idx) => setPreview({ items, index: idx })}
          onSearch={() => setSearchOpen(true)}
          onPatchIndex={patchIndex}
          onPatchConnIndex={patchConnIndex}
        />
      )}

      {localPath !== null && hasLocalStorage() && (
        <LocalBrowser
          key={`local|${browserNonce}`}
          conns={conns}
          activeConnId={activeId}
          pins={pins}
          initialPath={localPath}
          thumbs={thumbs}
          viewMode={viewMode}
          onToggleThumbs={() =>
            setThumbs((v) => {
              saveThumbs(!v);
              return !v;
            })
          }
          onToggleViewMode={toggleViewMode}
          onTogglePin={togglePin}
          onOpenDual={() => setDualOpen(true)}
          onExit={() => setLocalPath(null)}
          onPreview={(items, idx) => setPreview({ items, index: idx, local: true })}
          onAddConn={openAddConn}
          onPatchConnIndex={patchConnIndex}
        />
      )}

      {dualOpen && (
        <DualPane
          conns={conns}
          activeConnId={activeId}
          thumbs={thumbs}
          onClose={() => setDualOpen(false)}
          onPreview={(items, idx, src) => {
            if (src.kind === "local") {
              setPreview({ items, index: idx, local: true });
            } else {
              const target = conns.find((c) => c.id === src.connId) ?? conn;
              setPreview({ items, index: idx, local: false, conn: target });
            }
          }}
          onPatchConnIndex={patchConnIndex}
        />
      )}

      {syncOpen && (
        <SyncSheet
          conns={conns}
          activeConnId={activeId}
          rules={syncRules}
          onSaveRules={updateSyncRules}
          onPatchConnIndex={patchConnIndex}
          onAddConn={() => {
            setSyncOpen(false);
            openAddConn();
          }}
          onClose={() => setSyncOpen(false)}
        />
      )}

      {sharedFiles && sharedFiles.length > 0 && (
        <CloudTransferPicker
          title={`接收 ${sharedFiles.length} 个分享文件`}
          conns={conns}
          initialConnId={activeId}
          confirmLabel="上传到此云端文件夹"
          onPick={uploadSharedToCloud}
          onAddConn={() => {
            cancelSharedFiles();
            openAddConn();
          }}
          onClose={cancelSharedFiles}
        />
      )}

      {category && (
        <CategoryView
          cat={category}
          conn={conn}
          files={fullFiles}
          loading={fullLoading}
          thumbs={thumbs}
          viewMode={viewMode}
          onToggleViewMode={toggleViewMode}
          onClose={() => setCategory(null)}
          onPreview={(items, idx) => setPreview({ items, index: idx })}
          onOpenFolder={openFolder}
        />
      )}

      {searchOpen && (
        <Search
          conn={conn}
          files={fullFiles}
          loading={fullLoading}
          thumbs={thumbs}
          onClose={() => setSearchOpen(false)}
          onPreview={(items, idx) => setPreview({ items, index: idx })}
          onOpenFolder={openFolder}
        />
      )}

      {preview && (preview.local || previewConn) && (
        <Preview
          conn={previewConn}
          local={preview.local}
          items={preview.items}
          index={preview.index}
          onIndexChange={(idx) => setPreview((p) => (p ? { ...p, index: idx } : null))}
          onClose={() => setPreview(null)}
        />
      )}

      {statsOpen && conn && (
        <Statistics
          conn={conn}
          index={index}
          scanning={scanning}
          scanDirs={scanDirs}
          pendingScan={pendingScan}
          onRefresh={() => startScan(conn, false)}
          onFreshScan={() => startScan(conn, true)}
          onClose={() => setStatsOpen(false)}
        />
      )}

      {catsOpen && (
        <CategorySettings
          value={cats}
          onChange={(v) => {
            setCats(v);
            saveCats(v);
          }}
          onClose={() => setCatsOpen(false)}
        />
      )}

      {moreOpen && (
        <ActionSheet
          title="更多选项"
          onClose={() => setMoreOpen(false)}
          items={[
            {
              icon: theme === "dark" ? "moon" : "sun",
              label: "外观主题",
              end: (
                <div className="theme-pills" onClick={(e) => e.stopPropagation()}>
                  {(
                    [
                      ["system", "自动"],
                      ["light", "浅色"],
                      ["dark", "深色"],
                    ] as const
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      className={`theme-pill${theme === val ? " active" : ""}`}
                      onClick={() => changeTheme(val)}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              ),
              onClick: () => {
                const order: ThemeMode[] = ["system", "light", "dark"];
                changeTheme(order[(order.indexOf(theme) + 1) % order.length]);
              },
            },
            ...(conns.length > 0 || hasLocalStorage()
              ? [
                  {
                    icon: "columns",
                    label: "双窗分栏管理",
                    onClick: () => {
                      setMoreOpen(false);
                      setDualOpen(true);
                    },
                  },
                ]
              : []),
            ...(hasLocalStorage() && conns.length > 0
              ? [
                  {
                    icon: "sync",
                    label: "文件夹增量同步",
                    onClick: () => {
                      setMoreOpen(false);
                      setSyncOpen(true);
                    },
                  },
                ]
              : []),
            {
              icon: "queue",
              label: activeCount > 0 ? `传输中心（${activeCount} 进行中）` : "传输中心与冲突策略",
              onClick: () => {
                setMoreOpen(false);
                openCenter();
              },
            },
            {
              icon: "refresh",
              label: pendingScan ? "继续上次扫描" : "重新扫描文件",
              onClick: () => {
                setMoreOpen(false);
                if (conn) startScan(conn, false);
              },
            },
            {
              icon: "cloud",
              label: "空间统计",
              onClick: () => {
                setMoreOpen(false);
                if (conn) setStatsOpen(true);
              },
            },
            {
              icon: "image",
              label: "图片视频预览图",
              end: (
                <span className={`switch${thumbs ? " on" : ""}`} style={{ pointerEvents: "none" }}>
                  <i />
                </span>
              ),
              onClick: () => {
                setThumbs((v) => {
                  saveThumbs(!v);
                  return !v;
                });
              },
            },
            {
              icon: "select-all",
              label: "自定义首页分类",
              onClick: () => {
                setMoreOpen(false);
                setCatsOpen(true);
              },
            },
            {
              icon: "alert",
              label: "关于",
              onClick: () => {
                setMoreOpen(false);
                void confirm({
                  title: "Nuvio v1.0.0",
                  body: "Material Design 3 Adaptive 全能本机与 WebDAV 文件管理工具。支持双窗分栏、全局后台传输队列、跨网盘流式直传、文件夹增量同步、系统分享接收、常用目录收藏、内置分页 PDF 阅读、ZIP 查看/压缩/解压、文本/Markdown 读写及视频倍速续播。",
                  okText: "知道了",
                });
              },
            },
          ]}
        />
      )}
    </div>
  );
}

export function App() {
  return (
    <OverlayProvider>
      <TransferProvider>
        <Shell />
      </TransferProvider>
    </OverlayProvider>
  );
}
