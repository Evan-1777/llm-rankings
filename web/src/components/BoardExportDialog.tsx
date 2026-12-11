import { useEffect, useId, useMemo, useState } from "react";
import type { RankingModel, Rankings } from "../api/types";
import { formatScore } from "../domain/ranking";
import type { GeminiExportPalette } from "../lib/exportGeminiImage";
import { displayScoreLabel, type ScoreDisplayMode } from "../lib/scoreEmphasis";
import {
  createInitialGeminiSelection,
  MAX_GEMINI_MODELS,
  moveGeminiModel,
  setGeminiFocus,
  toggleGeminiModel,
  type BoardExportMode,
  type BoardExportState,
} from "./boardExportState";
import { Button } from "./Button";
import { Dialog, DialogHeader } from "./Dialog";
import { Icon } from "./Icons";
import { ErrorState, PageLoading } from "./States";
import styles from "./BoardExportDialog.module.css";
import ui from "./ui.module.css";

export interface BoardExportDialogProps {
  open: boolean;
  publicRankings: Rankings;
  compareSlugs: string[];
  displayMode: ScoreDisplayMode;
  emphasisEnabled: boolean;
  adminRankings: Rankings | null;
  adminLoading: boolean;
  adminError: unknown;
  onRetryAdminRankings: () => void;
  exporting: boolean;
  onExportBoard: () => Promise<boolean> | boolean;
  onExportGemini: (options: {
    rankings: Rankings;
    selectedSlugs: string[];
    focusSlug: string | null;
    palette: GeminiExportPalette;
  }) => Promise<boolean> | boolean;
  onClose: () => void;
}

/**
 * Admin-only export configuration modal supporting either the standard public
 * board PNG or a Gemini-style benchmark comparison chart with hidden models.
 */
export function BoardExportDialog({
  open,
  publicRankings,
  compareSlugs,
  displayMode,
  emphasisEnabled,
  adminRankings,
  adminLoading,
  adminError,
  onRetryAdminRankings,
  exporting,
  onExportBoard,
  onExportGemini,
  onClose,
}: BoardExportDialogProps) {
  const titleId = useId();
  const [mode, setMode] = useState<BoardExportMode>("board");
  const [palette, setPalette] = useState<GeminiExportPalette>("google");
  const [selection, setSelection] = useState<BoardExportState | null>(null);
  const [search, setSearch] = useState("");

  useEffect(() => {
    if (!open) {
      setMode("board");
      setPalette("google");
      setSelection(null);
      setSearch("");
    }
  }, [open]);

  // Atomically seed selection once the admin snapshot arrives so retries or
  // parent re-renders never clobber edits already made inside the modal.
  useEffect(() => {
    if (open && adminRankings && selection === null) {
      setSelection(createInitialGeminiSelection(adminRankings.models, compareSlugs));
    }
  }, [open, adminRankings, selection, compareSlugs]);

  const editionName = publicRankings.edition?.name ?? "当前榜单";
  const displayDesc = displayScoreLabel(
    displayMode,
    "实际分（加权平均）",
    "相对强度（%）",
    "最高分占比（%）",
  );
  const boardUnavailable = publicRankings.models.length === 0 || publicRankings.dimensions.length === 0;

  const adminModels = adminRankings?.models ?? [];
  const adminModelMap = useMemo(
    () => new Map(adminModels.map((model) => [model.slug, model])),
    [adminModels],
  );

  const selectedSlugs = selection?.selectedSlugs ?? [];
  const selectedModels = useMemo(
    () =>
      selectedSlugs
        .map((slug) => adminModelMap.get(slug))
        .filter((model): model is RankingModel => model != null),
    [selectedSlugs, adminModelMap],
  );

  const activeFocusSlug =
    selection?.focusSlug && selectedModels.some((model) => model.slug === selection.focusSlug)
      ? selection.focusSlug
      : null;

  const atLimit = selectedSlugs.length >= MAX_GEMINI_MODELS;

  const filteredModels = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return adminModels;
    return adminModels.filter((model) =>
      `${model.name} ${model.vendor} ${model.slug}`.toLowerCase().includes(needle),
    );
  }, [adminModels, search]);

  const canExport =
    mode === "board"
      ? !boardUnavailable
      : Boolean(
          adminRankings &&
            !adminLoading &&
            !adminError &&
            adminRankings.dimensions.length > 0 &&
            selectedModels.length > 0,
        );

  const requestClose = () => {
    if (!exporting) onClose();
  };

  const handleConfirmExport = async () => {
    if (exporting || !canExport) return;
    if (mode === "board") {
      const ok = await onExportBoard();
      if (ok) onClose();
      return;
    }
    if (!adminRankings) return;
    const ok = await onExportGemini({
      rankings: adminRankings,
      selectedSlugs: selectedModels.map((model) => model.slug),
      focusSlug: activeFocusSlug,
      palette,
    });
    if (ok) onClose();
  };

  let footStatusText = "导出全榜可见模型（不含本期隐藏）";
  let footWarn = false;
  if (mode === "board") {
    if (publicRankings.dimensions.length === 0) {
      footStatusText = "无可用维度，禁止导出";
      footWarn = true;
    } else if (publicRankings.models.length === 0) {
      footStatusText = "无公开可见模型，不可导出原始全表图";
      footWarn = true;
    }
  } else if (adminLoading && !adminRankings) {
    footStatusText = "正在加载含隐藏模型快照…";
  } else if (adminError && !adminRankings) {
    footStatusText = "快照加载失败，请重试";
    footWarn = true;
  } else if ((adminRankings?.dimensions.length ?? 0) === 0) {
    footStatusText = "无可用维度，禁止导出";
    footWarn = true;
  } else if (selectedModels.length === 0) {
    footStatusText = "未选择模型，禁止导出";
    footWarn = true;
  } else {
    footStatusText = `已选 ${selectedModels.length} / ${MAX_GEMINI_MODELS} · ${
      activeFocusSlug ? "焦点置首列" : "无焦点均等"
    }`;
  }

  return (
    <Dialog open={open} width="model" labelledBy={titleId} onRequestClose={requestClose}>
      <DialogHeader
        titleId={titleId}
        kicker={`${editionName} / 图片导出`}
        title="导出榜单图片"
        onClose={requestClose}
      />

      <div className={`${ui.dialogBody} ${styles.dialogBodyTight}`}>
        <div className={styles.sectionBlock}>
          <div className={styles.sectionHead}>
            <span className={styles.sectionLabel}>导出样式</span>
          </div>
          <div className={styles.segRow} role="group" aria-label="导出样式">
            <button
              type="button"
              data-autofocus
              disabled={exporting}
              aria-pressed={mode === "board"}
              className={`${styles.segBtn} ${mode === "board" ? styles.segBtnActive : ""}`}
              onClick={() => setMode("board")}
            >
              原始全表图
            </button>
            <button
              type="button"
              disabled={exporting}
              aria-pressed={mode === "gemini"}
              className={`${styles.segBtn} ${mode === "gemini" ? styles.segBtnActive : ""}`}
              onClick={() => setMode("gemini")}
            >
              Gemini 跑分对比图
            </button>
          </div>
        </div>

        {mode === "board" ? (
          <div className={styles.sectionBlock}>
            <div className={styles.boardSummary}>
              <div className={styles.summaryItem}>
                <span className={styles.summaryKey}>期次快照</span>
                <span className={styles.summaryVal}>
                  {editionName}（{publicRankings.models.length} 个公开模型）
                </span>
              </div>
              <div className={styles.summaryItem}>
                <span className={styles.summaryKey}>显示口径</span>
                <span className={styles.summaryVal}>
                  {displayDesc} · {emphasisEnabled ? "含红蓝强调" : "无强调色"}
                </span>
              </div>
            </div>
            {boardUnavailable ? (
              <div className={styles.noticeBanner} role="status">
                {publicRankings.dimensions.length === 0
                  ? "当前期次暂无可用指标维度，无法导出图片。"
                  : "当前期次暂无公开可见模型，无法导出原始全表图；可切换至「Gemini 跑分对比图」选取隐藏模型导出。"}
              </div>
            ) : null}
          </div>
        ) : (
          <div className={styles.geminiPanel}>
            {adminLoading && !adminRankings ? (
              <PageLoading label="正在加载含隐藏模型快照" />
            ) : adminError && !adminRankings ? (
              <ErrorState error={adminError} onRetry={onRetryAdminRankings} />
            ) : adminRankings ? (
              adminRankings.dimensions.length === 0 ? (
                <div className={styles.emptyList}>当前期次暂无可用数值指标维度，无法导出跑分对比图。</div>
              ) : (
                <>
                  <div className={styles.sectionBlock}>
                    <div className={styles.sectionHead}>
                      <span className={styles.sectionLabel}>已选模型与列序</span>
                      <div className={styles.sectionActions}>
                        {activeFocusSlug && selectedModels.length > 0 ? (
                          <button
                            type="button"
                            className={styles.clearFocusBtn}
                            disabled={exporting}
                            onClick={() =>
                              setSelection((prev) => (prev ? setGeminiFocus(prev, null) : prev))
                            }
                          >
                            清空焦点
                          </button>
                        ) : null}
                        <span
                          className={`${styles.monoCount} ${
                            atLimit || selectedModels.length === 0 ? styles.monoCountWarn : ""
                          }`}
                        >
                          {atLimit
                            ? `${selectedModels.length} / ${MAX_GEMINI_MODELS}（已达上限）`
                            : `${selectedModels.length} / ${MAX_GEMINI_MODELS}`}
                        </span>
                      </div>
                    </div>

                    {selectedModels.length === 0 ? (
                      <div className={styles.selectedEmpty}>请从下方至少选择 1 个模型后再导出</div>
                    ) : (
                      <div className={styles.selectedList}>
                        {selectedModels.map((model, idx) => {
                          const isFocus = activeFocusSlug === model.slug;
                          return (
                            <div
                              key={model.slug}
                              className={`${styles.selectedRow} ${isFocus ? styles.selectedRowFocus : ""}`}
                            >
                              <div className={styles.selectedIdentity}>
                                <span className={styles.colBadge}>#{idx + 1}</span>
                                <span className={styles.selectedName}>{model.name}</span>
                                {model.hidden ? <span className={styles.hiddenTag}>本期隐藏</span> : null}
                              </div>
                              <div className={styles.selectedControls}>
                                <button
                                  type="button"
                                  disabled={exporting}
                                  aria-pressed={isFocus}
                                  className={`${styles.focusBtn} ${isFocus ? styles.focusBtnActive : ""}`}
                                  onClick={() =>
                                    setSelection((prev) =>
                                      prev ? setGeminiFocus(prev, isFocus ? null : model.slug) : prev,
                                    )
                                  }
                                >
                                  {isFocus ? "当前焦点" : "设为焦点"}
                                </button>
                                <button
                                  type="button"
                                  className={styles.miniBtn}
                                  aria-label={`前移 ${model.name}`}
                                  disabled={
                                    exporting ||
                                    isFocus ||
                                    idx === 0 ||
                                    (activeFocusSlug !== null && idx === 1)
                                  }
                                  onClick={() =>
                                    setSelection((prev) => (prev ? moveGeminiModel(prev, model.slug, -1) : prev))
                                  }
                                >
                                  <Icon name="arrowUp" size={12} />
                                </button>
                                <button
                                  type="button"
                                  className={styles.miniBtn}
                                  aria-label={`后移 ${model.name}`}
                                  disabled={exporting || isFocus || idx === selectedModels.length - 1}
                                  onClick={() =>
                                    setSelection((prev) => (prev ? moveGeminiModel(prev, model.slug, 1) : prev))
                                  }
                                >
                                  <Icon name="arrowDown" size={12} />
                                </button>
                                <button
                                  type="button"
                                  className={styles.miniBtn}
                                  aria-label={`移除 ${model.name}`}
                                  disabled={exporting}
                                  onClick={() =>
                                    setSelection((prev) => (prev ? toggleGeminiModel(prev, model.slug) : prev))
                                  }
                                >
                                  <Icon name="close" size={12} />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div className={styles.sectionBlock}>
                    <div className={styles.sectionHead}>
                      <span className={styles.sectionLabel}>选择参评模型（含本期隐藏）</span>
                      <span className={styles.monoCount}>
                        匹配 {filteredModels.length} / {adminModels.length}
                      </span>
                    </div>
                    <div className={styles.searchBar}>
                      <input
                        type="search"
                        className={styles.searchInput}
                        value={search}
                        disabled={exporting}
                        onChange={(event) => setSearch(event.target.value)}
                        placeholder="按模型名称、厂商或标识搜索…"
                        aria-label="搜索候选模型"
                      />
                    </div>
                    {adminModels.length === 0 ? (
                      <div className={styles.emptyList}>当前期次暂无参评模型。</div>
                    ) : filteredModels.length === 0 ? (
                      <div className={styles.emptyList}>没有匹配的模型。</div>
                    ) : (
                      <div className={styles.candidateList} role="list">
                        {filteredModels.map((model) => {
                          const checked = selectedSlugs.includes(model.slug);
                          return (
                            <button
                              key={model.slug}
                              type="button"
                              role="listitem"
                              disabled={exporting || (!checked && atLimit)}
                              aria-pressed={checked}
                              className={`${styles.candidateItem} ${checked ? styles.candidateSelected : ""}`}
                              onClick={() =>
                                setSelection((prev) => (prev ? toggleGeminiModel(prev, model.slug) : prev))
                              }
                            >
                              <span className={styles.checkBox} aria-hidden="true">
                                {checked ? <Icon name="check" size={11} /> : null}
                              </span>
                              <span className={styles.candRank}>
                                {model.rank != null ? String(model.rank).padStart(2, "0") : "—"}
                              </span>
                              <span className={styles.candIdentity}>
                                <span className={styles.candNameRow}>
                                  <span className={styles.candName}>{model.name}</span>
                                  {model.hidden ? <span className={styles.hiddenTag}>本期隐藏</span> : null}
                                </span>
                                <span className={styles.candVendor}>{model.vendor}</span>
                              </span>
                              <span className={styles.candScore}>{formatScore(model.score)}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div className={styles.sectionBlock}>
                    <div className={styles.sectionHead}>
                      <span className={styles.sectionLabel}>图面配色</span>
                    </div>
                    <div className={styles.segRow} role="group" aria-label="图面配色">
                      <button
                        type="button"
                        disabled={exporting}
                        aria-pressed={palette === "google"}
                        className={`${styles.segBtn} ${palette === "google" ? styles.segBtnActive : ""}`}
                        onClick={() => setPalette("google")}
                      >
                        <span className={styles.swatches} aria-hidden="true">
                          <span className={`${styles.swatch} ${styles.swatchGoogleBg}`} />
                          <span className={`${styles.swatch} ${styles.swatchGoogleFocus}`} />
                          <span className={`${styles.swatch} ${styles.swatchGoogleAccent}`} />
                        </span>
                        Google 原始配色
                      </button>
                      <button
                        type="button"
                        disabled={exporting}
                        aria-pressed={palette === "project"}
                        className={`${styles.segBtn} ${palette === "project" ? styles.segBtnActive : ""}`}
                        onClick={() => setPalette("project")}
                      >
                        <span className={styles.swatches} aria-hidden="true">
                          <span className={`${styles.swatch} ${styles.swatchProjectBg}`} />
                          <span className={`${styles.swatch} ${styles.swatchProjectInk}`} />
                          <span className={`${styles.swatch} ${styles.swatchProjectSignal}`} />
                        </span>
                        当前项目配色
                      </button>
                    </div>
                  </div>
                </>
              )
            ) : null}
          </div>
        )}
      </div>

      <footer className={`${ui.dialogFoot} ${styles.footBar}`}>
        <span className={`${styles.footStatus} ${footWarn ? styles.footStatusWarn : ""}`}>
          {footStatusText}
        </span>
        <div className={styles.footActions}>
          <Button onClick={requestClose} disabled={exporting}>
            取消
          </Button>
          <Button variant="primary" disabled={!canExport || exporting} onClick={() => void handleConfirmExport()}>
            <Icon name="download" size={14} />
            {exporting ? "导出中…" : "导出 PNG"}
          </Button>
        </div>
      </footer>
    </Dialog>
  );
}
