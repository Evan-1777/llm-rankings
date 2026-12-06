import { useEffect, useMemo, useState } from "react";
import type { RankingModel } from "../api/types";
import { formatScore } from "../domain/ranking";
import { rankLabel } from "../lib/format";
import { formatDisplayScore, type BoardDisplays, type ScoreDisplayMode } from "../lib/scoreEmphasis";
import { Dialog, DialogHeader } from "./Dialog";
import ui from "./ui.module.css";
import styles from "./AxisExportModelDialog.module.css";

interface AxisExportModelDialogProps {
  open: boolean;
  editionName: string;
  models: RankingModel[];
  preselectedSlug: string | null;
  displayMode: ScoreDisplayMode;
  displays: BoardDisplays;
  onSelect: (slug: string) => void;
  onClose: () => void;
}

export function AxisExportModelDialog({
  open,
  editionName,
  models,
  preselectedSlug,
  displayMode,
  displays,
  onSelect,
  onClose,
}: AxisExportModelDialogProps) {
  const [search, setSearch] = useState("");

  useEffect(() => {
    if (open) setSearch("");
  }, [open]);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return models;
    return models.filter((model) => {
      const hay = `${model.name} ${model.vendor} ${model.slug}`.toLowerCase();
      return hay.includes(needle);
    });
  }, [models, search]);

  const hasPreselected = preselectedSlug != null && filtered.some((model) => model.slug === preselectedSlug);

  return (
    <Dialog open={open} width="model" labelledBy="axis-export-model-title" onRequestClose={onClose}>
      <DialogHeader
        titleId="axis-export-model-title"
        kicker={`${editionName} / 单模型视角`}
        title="选择导出模型"
        onClose={onClose}
      />
      <div className={ui.dialogBody}>
        <div className={styles.searchBar}>
          <input
            type="search"
            className={styles.searchInput}
            placeholder="按模型名称或厂商筛选…"
            aria-label="筛选导出模型"
            value={search}
            data-autofocus={!hasPreselected ? true : undefined}
            onChange={(event) => setSearch(event.target.value)}
          />
          <span className={styles.count}>{filtered.length} / {models.length}</span>
        </div>

        {filtered.length === 0 ? (
          <div className={styles.empty}>没有匹配的模型</div>
        ) : (
          <div className={styles.list} role="list" aria-label="当期模型列表">
            {filtered.map((model) => {
              const isPreselected = model.slug === preselectedSlug;
              const isTop = model.rank === 1;
              return (
                <button
                  key={model.slug}
                  type="button"
                  role="listitem"
                  className={`${styles.item} ${isPreselected ? styles.itemPreselected : ""}`}
                  data-autofocus={isPreselected ? true : undefined}
                  onClick={() => onSelect(model.slug)}
                >
                  <span className={`${styles.rank} ${isTop ? styles.rankTop : ""}`}>
                    {rankLabel(model.rank)}
                  </span>
                  <span className={styles.identity}>
                    <span className={styles.nameRow}>
                      <span className={styles.name}>{model.name}</span>
                      {isPreselected ? <span className={styles.lockedBadge}>当前锁定</span> : null}
                    </span>
                    <span className={styles.vendor}>{model.vendor || "—"}</span>
                  </span>
                  <span className={styles.score}>
                    {formatDisplayScore(
                      model.score,
                      displayMode,
                      displays.compositeRange,
                      displays.compositeMax,
                      formatScore,
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </Dialog>
  );
}
