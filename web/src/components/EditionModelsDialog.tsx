import { useEffect, useMemo, useState } from "react";
import { api, errorMessage } from "../api/client";
import type { EditionModelEntry } from "../api/types";
import { Button } from "./Button";
import { Dialog, DialogHeader } from "./Dialog";
import { ErrorState, PageLoading } from "./States";
import { useToast } from "./Toast";
import ui from "./ui.module.css";
import styles from "./EditionModelsDialog.module.css";

interface EditionModelsDialogProps {
  open: boolean;
  editionSlug: string;
  editionName: string;
  onClose: () => void;
  onSaved: () => void;
}

interface EntryState {
  joined: boolean;
  hidden: boolean;
}

export function EditionModelsDialog({
  open,
  editionSlug,
  editionName,
  onClose,
  onSaved,
}: EditionModelsDialogProps) {
  const toast = useToast();
  const [entries, setEntries] = useState<EditionModelEntry[]>([]);
  const [initial, setInitial] = useState<Record<string, EntryState>>({});
  const [draft, setDraft] = useState<Record<string, EntryState>>({});
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<Error | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [search, setSearch] = useState("");
  const [vendorFilter, setVendorFilter] = useState("");
  const [onlyJoined, setOnlyJoined] = useState(false);

  const load = (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(null);
    setSaveError("");
    api
      .editionModels(editionSlug, signal)
      .then((res) => {
        const init: Record<string, EntryState> = {};
        const nextDraft: Record<string, EntryState> = {};
        for (const item of res.models) {
          init[item.modelSlug] = { joined: item.joined, hidden: item.hidden };
          nextDraft[item.modelSlug] = { joined: item.joined, hidden: item.hidden };
        }
        setEntries(res.models);
        setInitial(init);
        setDraft(nextDraft);
      })
      .catch((err: unknown) => {
        if (err instanceof Error && err.name === "AbortError") return;
        setLoadError(err instanceof Error ? err : new Error("加载失败"));
      })
      .finally(() => {
        if (!signal?.aborted) setLoading(false);
      });
  };

  useEffect(() => {
    if (!open || !editionSlug) return;
    const controller = new AbortController();
    setSearch("");
    setVendorFilter("");
    setOnlyJoined(false);
    load(controller.signal);
    return () => controller.abort();
  }, [open, editionSlug]);

  const vendors = useMemo(() => {
    const set = new Set<string>();
    for (const e of entries) {
      if (e.vendor.trim()) set.add(e.vendor.trim());
    }
    return [...set].sort((a, b) => a.localeCompare(b, "zh-CN"));
  }, [entries]);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return entries.filter((entry) => {
      if (onlyJoined && !draft[entry.modelSlug]?.joined) return false;
      if (vendorFilter && entry.vendor.trim() !== vendorFilter) return false;
      if (needle) {
        const hay = `${entry.name} ${entry.modelSlug} ${entry.vendor}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
  }, [draft, entries, onlyJoined, search, vendorFilter]);

  const diff = useMemo(() => {
    const add: string[] = [];
    const remove: string[] = [];
    const hidden: Record<string, boolean> = {};
    for (const entry of entries) {
      const prev = initial[entry.modelSlug];
      const curr = draft[entry.modelSlug];
      if (!prev || !curr) continue;
      if (!prev.joined && curr.joined) add.push(entry.modelSlug);
      else if (prev.joined && !curr.joined) remove.push(entry.modelSlug);
      if (curr.joined && (prev.hidden !== curr.hidden || (!prev.joined && curr.hidden))) {
        hidden[entry.modelSlug] = curr.hidden;
      }
    }
    return {
      add,
      remove,
      hidden,
      total: add.length + remove.length + Object.keys(hidden).length,
    };
  }, [draft, entries, initial]);

  const allFilteredJoined =
    filtered.length > 0 && filtered.every((entry) => draft[entry.modelSlug]?.joined);

  const toggleAllFiltered = () => {
    const nextJoined = !allFilteredJoined;
    setDraft((curr) => {
      const updated = { ...curr };
      for (const entry of filtered) {
        const item = updated[entry.modelSlug] ?? { joined: false, hidden: false };
        updated[entry.modelSlug] = { ...item, joined: nextJoined };
      }
      return updated;
    });
  };

  const save = async () => {
    if (saving || diff.total === 0) return;
    setSaving(true);
    setSaveError("");
    try {
      await api.syncEditionModels(editionSlug, {
        add: diff.add,
        remove: diff.remove,
        hidden: diff.hidden,
      });
      toast("本期参评模型已更新");
      onSaved();
      onClose();
    } catch (caught) {
      setSaveError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  };

  const joinedCount = entries.filter((e) => draft[e.modelSlug]?.joined).length;

  return (
    <Dialog open={open} width="wide" labelledBy="edition-models-title" onRequestClose={() => !saving && onClose()}>
      <DialogHeader
        titleId="edition-models-title"
        kicker={`${editionName} / 参评名单`}
        title="本期模型管理"
        onClose={() => !saving && onClose()}
      />
      <div className={ui.dialogBody}>
        {loading ? (
          <PageLoading label="正在加载全局模型库" />
        ) : loadError ? (
          <ErrorState error={loadError} onRetry={() => load()} />
        ) : (
          <>
            <div className={styles.filters}>
              <input
                type="search"
                className={styles.searchInput}
                placeholder="按名称或标识筛选…"
                aria-label="筛选模型"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <select
                className={styles.vendorSelect}
                aria-label="按厂商筛选"
                value={vendorFilter}
                onChange={(event) => setVendorFilter(event.target.value)}
              >
                <option value="">全部厂商</option>
                {vendors.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
              <button
                type="button"
                aria-pressed={onlyJoined}
                className={`${styles.filterToggle} ${onlyJoined ? styles.filterToggleActive : ""}`}
                onClick={() => setOnlyJoined((curr) => !curr)}
              >
                仅看已参评
              </button>
              <Button compact disabled={filtered.length === 0 || saving} onClick={toggleAllFiltered}>
                {allFilteredJoined ? "取消全选当前" : "全选当前筛选"}
              </Button>
            </div>

            {filtered.length === 0 ? (
              <div className={styles.empty}>没有符合筛选条件的未归档模型</div>
            ) : (
              <ul className={styles.list}>
                {filtered.map((entry) => {
                  const state = draft[entry.modelSlug] ?? { joined: false, hidden: false };
                  return (
                    <li key={entry.modelSlug} className={styles.row}>
                      <label className={styles.checkLabel}>
                        <input
                          type="checkbox"
                          checked={state.joined}
                          disabled={saving}
                          onChange={(event) => {
                            const checked = event.target.checked;
                            setDraft((curr) => ({
                              ...curr,
                              [entry.modelSlug]: { ...state, joined: checked },
                            }));
                          }}
                        />
                        <div className={styles.modelMeta}>
                          <span className={styles.modelName}>{entry.name}</span>
                          <span className={styles.vendor}>{entry.vendor || entry.modelSlug}</span>
                          {entry.scoreCount > 0 ? (
                            <span
                              className={`${styles.scoreBadge} ${
                                !state.joined ? styles.retainedBadge : ""
                              }`}
                            >
                              {state.joined
                                ? `已评 ${entry.scoreCount} 项`
                                : `移出保留 ${entry.scoreCount} 项`}
                            </span>
                          ) : null}
                        </div>
                      </label>
                      <button
                        type="button"
                        aria-pressed={state.hidden}
                        disabled={saving || !state.joined}
                        className={`${styles.hiddenBtn} ${state.hidden && state.joined ? styles.hiddenBtnActive : ""}`}
                        onClick={() =>
                          setDraft((curr) => ({
                            ...curr,
                            [entry.modelSlug]: { ...state, hidden: !state.hidden },
                          }))
                        }
                      >
                        {state.hidden ? "本期已隐藏" : "本期隐藏"}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}

            <div className={styles.summaryBar}>
              <span>
                已参评 {joinedCount} / {entries.length} 个未归档模型
              </span>
              <span>
                {diff.total > 0
                  ? `待保存：+${diff.add.length} / -${diff.remove.length} / 隐藏改动 ${Object.keys(diff.hidden).length}`
                  : "无改动"}
              </span>
            </div>

            {saveError ? (
              <p className={ui.error} role="alert">
                {saveError}
              </p>
            ) : null}
          </>
        )}
      </div>
      <div className={ui.dialogFooter}>
        <Button onClick={onClose} disabled={saving}>
          取消
        </Button>
        <Button variant="primary" onClick={() => void save()} disabled={loading || saving || diff.total === 0}>
          {saving ? "保存中…" : "保存变更"}
        </Button>
      </div>
    </Dialog>
  );
}
