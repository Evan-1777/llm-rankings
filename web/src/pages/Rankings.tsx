import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ApiError, api, errorMessage } from "../api/client";
import type { RankingDimension, RankingModel, Rankings as RankingsData } from "../api/types";
import { Button, IconButton } from "../components/Button";
import type { DetailTarget } from "../components/DetailDrawer";
import { DimensionScore } from "../components/DimensionScore";
import scoreStyles from "../components/DimensionScore.module.css";
import { EditionSwitcher } from "../components/EditionSwitcher";
import { EditionPrint } from "../components/EditionPrint";
import { Icon } from "../components/Icons";
import { LazyRankingNotes } from "../components/LazyRankingNotes";
import { SortButton } from "../components/SortButton";
import { ScoreTable } from "../components/ScoreTable";
import { EmptyState, ErrorState, PageLoading } from "../components/States";
import { useToast } from "../components/Toast";
import ui from "../components/ui.module.css";
import {
  boardColumns,
  dimensionKey,
  formatEditionPolicySummary,
  groupKey,
  groupValue,
  snapshotBaselines,
  sortRows,
  type BoardColumns,
  type DimensionGroup,
  type SortDir,
} from "../domain/ranking";
import { useAsyncData } from "../hooks/useAsyncData";
import type { ScorecardExportPalette } from "../lib/exportScorecardImage";
import { boardDisplays, displayScoreLabel, formatDisplayScore } from "../lib/scoreEmphasis";
import { formatClock, rankLabel } from "../lib/format";
import { useDocumentTitle } from "../lib/useDocumentTitle";
import { useDisplayPreferences } from "../preferences/DisplayPreferences";
import { useSession } from "../session/SessionProvider";
import styles from "./Rankings.module.css";

const AxisExportModelDialog = lazy(() =>
  import("../components/AxisExportModelDialog").then((m) => ({ default: m.AxisExportModelDialog })),
);
const BoardExportDialog = lazy(() =>
  import("../components/BoardExportDialog").then((m) => ({ default: m.BoardExportDialog })),
);
const DetailDrawer = lazy(() =>
  import("../components/DetailDrawer").then((m) => ({ default: m.DetailDrawer })),
);
const ModelDialog = lazy(() =>
  import("../components/ModelDialog").then((m) => ({ default: m.ModelDialog })),
);
const RankingsAxisView = lazy(() =>
  import("../components/RankingsAxisView").then((m) => ({ default: m.RankingsAxisView })),
);
const ScoreDialog = lazy(() =>
  import("../components/ScoreDialog").then((m) => ({ default: m.ScoreDialog })),
);

interface SortState {
  key: string;
  dir: SortDir;
}

function isSortKey(key: string, columns: BoardColumns<RankingDimension>): boolean {
  if (key === "model" || key === "score") return true;
  if (key.startsWith("group-")) return columns.groups.some((group) => groupKey(group.name) === key);
  return key.startsWith("dim-") && columns.ungrouped.some((dimension) => dimensionKey(dimension.id) === key);
}

function resolveSort(params: URLSearchParams, columns: BoardColumns<RankingDimension>): SortState {
  const rawKey = params.get("sort") ?? "score";
  const key = isSortKey(rawKey, columns) ? rawKey : "score";
  const rawDir = params.get("dir");
  const dir: SortDir = rawDir === "asc" || rawDir === "desc" ? rawDir : key === "model" ? "asc" : "desc";
  return { key, dir };
}

function resolveCompare(params: URLSearchParams, models: RankingModel[]): string[] {
  const raw = params.get("compare");
  if (!raw) return [];
  const known = new Set(models.map((model) => model.slug));
  return [...new Set(raw.split(",").filter((slug) => known.has(slug)))].slice(0, 4);
}

function SortHeader({
  label,
  right = false,
  active,
  dir,
  onClick,
  className,
}: {
  label: string;
  right?: boolean;
  active: boolean;
  dir: SortDir;
  onClick: () => void;
  className?: string;
}) {
  return (
    <th
      scope="col"
      aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : undefined}
      className={`${styles.th} ${right ? styles.alignRight : ""} ${className ?? ""}`}
    >
      <SortButton label={label} active={active} dir={dir} align={right ? "right" : "left"} className={styles.headTop} onClick={onClick} />
    </th>
  );
}

/** One rating column: shared by group columns and single dimensions. */
function ColumnHead({
  label,
  active,
  dir,
  onSort,
  onDetail,
}: {
  label: string;
  active: boolean;
  dir: SortDir;
  onSort: () => void;
  onDetail: () => void;
}) {
  return (
    <th
      scope="col"
      aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : undefined}
      className={`${styles.th} ${styles.alignRight} ${styles.dimCol}`}
    >
      <SortButton
        label={label}
        active={active}
        dir={dir}
        align="right"
        className={`${styles.headTop} ${styles.dimHead}`}
        onClick={onSort}
      />
      <button type="button" className={styles.detailBtn} aria-label={`查看 ${label} 明细`} onClick={onDetail}>
        <Icon name="chevron" size={10} />
      </button>
    </th>
  );
}

export function Rankings() {
  const session = useSession();
  const { dimensionScoreEmphasis, scorePercentageMode, scorePercentageMaxMode } = useDisplayPreferences();
  const displayMode = useMemo(
    () => ({ percentage: scorePercentageMode, maxShare: scorePercentageMaxMode }),
    [scorePercentageMode, scorePercentageMaxMode],
  );
  const toast = useToast();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const editionParam = params.get("edition")?.trim() || undefined;
  const viewMode: "table" | "axis" = params.get("view") === "axis" ? "axis" : "table";
  const focusedAxisKey = params.get("axis")?.trim() || null;
  const { data, loading, error, reload } = useAsyncData(
    (signal) => api.rankings(false, signal, editionParam),
    [editionParam],
  );
  const [scoreTarget, setScoreTarget] = useState<RankingModel | null>(null);
  const [modelOpen, setModelOpen] = useState(false);
  const [detail, setDetail] = useState<DetailTarget | null>(null);
  const [exporting, setExporting] = useState(false);
  const [lockedAxisSlug, setLockedAxisSlug] = useState<string | null>(null);
  const [axisPickerOpen, setAxisPickerOpen] = useState(false);
  const [boardExportOpen, setBoardExportOpen] = useState(false);
  const [adminExportRankings, setAdminExportRankings] = useState<RankingsData | null>(null);
  const [adminExportLoading, setAdminExportLoading] = useState(false);
  const [adminExportError, setAdminExportError] = useState<unknown>(null);
  const [adminReloadToken, setAdminReloadToken] = useState(0);

  const activeEditionSlug = data?.edition?.slug ?? editionParam;
  useDocumentTitle(data?.edition ? `${data.edition.name} · 综合排行` : "综合排行");

  const dimensions = data?.dimensions ?? [];
  const models = data?.models ?? [];
  const rankingNotes = data?.edition?.rankingNotes ?? "";
  // "已评分" means at least one rated, weighted, non-skipped dimension, matching
  // the bootstrap summary and the workbench column.
  const scoredCount = useMemo(() => models.filter((model) => model.scoredCount > 0).length, [models]);
  const columns = useMemo(() => boardColumns(dimensions), [dimensions]);
  // The board converts with the snapshot's effective baselines, so hidden
  // models that hold a maximum keep the visible group values in step.
  const baselines = useMemo(() => snapshotBaselines(dimensions), [dimensions]);
  const sort = useMemo(() => resolveSort(params, columns), [params, columns]);
  const compareSlugs = useMemo(() => resolveCompare(params, models), [params, models]);
  const sortedModels = useMemo(
    () => sortRows(models, sort.key, sort.dir, { groups: columns.groups, baselines, dimensions }),
    [models, sort.key, sort.dir, columns, baselines, dimensions],
  );
  // One definition of every column's display range and maximum, shared with the PNG export.
  const displays = useMemo(() => boardDisplays(dimensions, models), [dimensions, models]);

  useEffect(() => {
    if (lockedAxisSlug && !models.some((model) => model.slug === lockedAxisSlug)) {
      setLockedAxisSlug(null);
    }
  }, [lockedAxisSlug, models]);

  useEffect(() => {
    if (!boardExportOpen || !session.authenticated) {
      setAdminExportRankings(null);
      setAdminExportLoading(false);
      setAdminExportError(null);
      return;
    }
    const controller = new AbortController();
    setAdminExportLoading(true);
    setAdminExportError(null);
    void api
      .rankings(true, controller.signal, activeEditionSlug)
      .then((snapshot) => {
        if (controller.signal.aborted) return;
        setAdminExportRankings(snapshot);
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        setAdminExportError(caught);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setAdminExportLoading(false);
        }
      });
    return () => controller.abort();
  }, [boardExportOpen, session.authenticated, activeEditionSlug, adminReloadToken]);

  const updateSort = (key: string) => {
    const next = new URLSearchParams(params);
    const nextDir: SortDir = sort.key === key ? (sort.dir === "asc" ? "desc" : "asc") : key === "model" ? "asc" : "desc";
    next.set("sort", key);
    next.set("dir", nextDir);
    setParams(next);
  };

  const openGroupDetail = (group: DimensionGroup<RankingDimension>) => {
    setDetail({
      kicker: "维度组 / 组内明细",
      title: group.name,
      color: group.color,
      meta: `${group.dimensions.map((dimension) => dimension.name).join(" / ")} · 组值按组内参与计算维度加权平均`,
      dimensions: group.dimensions,
    });
  };

  const openDimensionDetail = (dimension: RankingDimension) => {
    setDetail({
      kicker: "维度 / 明细",
      title: dimension.name,
      color: null,
      meta: "名次按同维度已评分模型",
      dimensions: [dimension],
    });
  };

  const toggleCompare = (slug: string) => {
    const next = new URLSearchParams(params);
    let selected = compareSlugs;
    if (compareSlugs.includes(slug)) {
      selected = compareSlugs.filter((item) => item !== slug);
    } else {
      if (compareSlugs.length >= 4) {
        toast("最多选择 4 个模型", "error");
        return;
      }
      selected = [...compareSlugs, slug];
    }
    if (selected.length > 0) next.set("compare", selected.join(","));
    else next.delete("compare");
    setParams(next);
  };

  const refreshAll = () => {
    reload();
    void session.refresh();
  };

  const openSettings = () => {
    const query = activeEditionSlug ? `&edition=${encodeURIComponent(activeEditionSlug)}` : "";
    navigate(`/settings?tab=dimensions${query}`);
  };

  const selectEdition = (slug: string) => {
    setDetail(null);
    const next = new URLSearchParams(params);
    next.set("edition", slug);
    next.delete("sort");
    next.delete("dir");
    next.delete("compare");
    next.delete("axis");
    setParams(next);
  };

  const resetToDefaultEdition = () => {
    setDetail(null);
    const next = new URLSearchParams(params);
    next.delete("edition");
    next.delete("sort");
    next.delete("dir");
    next.delete("compare");
    next.delete("axis");
    setParams(next);
  };

  const switchView = (nextView: "table" | "axis") => {
    const next = new URLSearchParams(params);
    if (nextView === "axis") {
      next.set("view", "axis");
    } else {
      next.delete("view");
      next.delete("axis");
    }
    setParams(next);
  };

  const handleFocusAxisChange = useCallback((axisKey: string | null) => {
    const next = new URLSearchParams(params);
    next.set("view", "axis");
    if (axisKey) next.set("axis", axisKey);
    else next.delete("axis");
    setParams(next);
  }, [params, setParams]);

  const exportImage = useCallback(async (): Promise<boolean> => {
    if (!data || exporting) return false;
    setExporting(true);
    try {
      const { downloadRankingsImage } = await import("../lib/exportImage");
      await downloadRankingsImage(data, { ...displayMode, emphasis: dimensionScoreEmphasis });
      toast("图片已导出");
      return true;
    } catch (caught) {
      toast(errorMessage(caught), "error");
      return false;
    } finally {
      setExporting(false);
    }
  }, [data, dimensionScoreEmphasis, displayMode, exporting, toast]);

  const exportScorecardImage = useCallback(async (exportOptions: {
    rankings: RankingsData;
    selectedSlugs: string[];
    focusSlug: string | null;
    palette: ScorecardExportPalette;
  }): Promise<boolean> => {
    if (exporting) return false;
    setExporting(true);
    try {
      const { downloadScorecardRankingsImage } = await import("../lib/exportScorecardImage");
      await downloadScorecardRankingsImage(exportOptions.rankings, {
        selectedSlugs: exportOptions.selectedSlugs,
        focusSlug: exportOptions.focusSlug,
        palette: exportOptions.palette,
        display: displayMode,
      });
      toast("模型卡跑分已导出");
      return true;
    } catch (caught) {
      toast(errorMessage(caught), "error");
      return false;
    } finally {
      setExporting(false);
    }
  }, [displayMode, exporting, toast]);

  const exportAxisModel = useCallback(async (slug: string) => {
    if (!data || exporting) return;
    setExporting(true);
    try {
      const { downloadAxisModelImage } = await import("../lib/exportAxisImage");
      await downloadAxisModelImage(data, slug, { ...displayMode, emphasis: dimensionScoreEmphasis });
      toast("视角图已导出");
    } catch (caught) {
      toast(errorMessage(caught), "error");
    } finally {
      setExporting(false);
    }
  }, [data, dimensionScoreEmphasis, displayMode, exporting, toast]);

  const handleOpenScore = useCallback((model: RankingModel) => setScoreTarget(model), []);
  const handleExportAxisModel = useCallback((slug: string) => void exportAxisModel(slug), [exportAxisModel]);

  const compositeLabel = displayScoreLabel(displayMode, "综合分", "综合强度", "综合占比");
  const modeLabel = displayScoreLabel(displayMode, "加权平均", "相对强度", "最高分占比");
  const compositeNote = useMemo(
    () =>
      !scorePercentageMode
        ? "按当期规则计算综合分"
        : scorePercentageMaxMode
          ? displays.compositeMax > 0
            ? "100% = 同项最高分"
            : "需有大于 0 的分值"
          : displays.compositeRange
            ? "100% = 最强"
            : "需至少两个不同分值",
    [displays.compositeMax, displays.compositeRange, scorePercentageMaxMode, scorePercentageMode],
  );

  const editionQuery = activeEditionSlug ? `?edition=${encodeURIComponent(activeEditionSlug)}` : "";

  let content: ReactNode;
  if ((loading && !data) || session.loading) {
    content = <PageLoading label="正在加载排行" />;
  } else if (error) {
    if (error instanceof ApiError && error.status === 404 && editionParam) {
      content = (
        <EmptyState title="期次不存在或未公开">
          <Button variant="primary" onClick={resetToDefaultEdition}>
            返回默认榜单
          </Button>
        </EmptyState>
      );
    } else {
      content = <ErrorState error={error} onRetry={reload} />;
    }
  } else if (data) {
    if (data.edition == null) {
      content = session.authenticated ? (
        <EmptyState
          title={session.editions.length === 0 ? "尚未创建期次" : "暂无已公开期次"}
          text={
            session.editions.length === 0
              ? "先在设置中创建第一个榜单期次，再配置维度与参评模型。"
              : "当前所有期次均处于草稿状态，公开后访客即可浏览。"
          }
        >
          <Button variant="primary" onClick={() => navigate("/settings?tab=editions")}>
            前往期次设置
          </Button>
        </EmptyState>
      ) : (
        <EmptyState title="暂无已公开榜单" />
      );
    } else if (dimensions.length === 0) {
      content = (
        <EmptyState
          title="暂无参与排行的维度"
          text={
            session.authenticated
              ? "本期尚未启用参与排行的数值维度，在设置中添加或恢复维度后会在这里展开。"
              : undefined
          }
        >
          {session.authenticated ? (
            <Button variant="primary" onClick={openSettings}>
              前往维度设置
            </Button>
          ) : null}
        </EmptyState>
      );
    } else if (data.totalWeight === 0) {
      content = (
        <EmptyState
          title="维度均未纳入评分"
          text={session.authenticated ? "所有启用维度的权重均为 0。" : undefined}
        >
          {session.authenticated ? (
            <>
              <Button variant="primary" onClick={openSettings}>
                设置权重
              </Button>
              <Button onClick={() => setModelOpen(true)}>新增模型</Button>
            </>
          ) : null}
        </EmptyState>
      );
    } else if (models.length === 0) {
      content = (
        <EmptyState title="尚无模型">
          {session.authenticated ? (
            <Button variant="primary" onClick={() => setModelOpen(true)}>
              新增模型
            </Button>
          ) : null}
        </EmptyState>
      );
    } else if (viewMode === "axis") {
      content = (
        <Suspense fallback={<PageLoading label="正在加载数轴视图" />}>
          <RankingsAxisView
            dimensions={dimensions}
            models={models}
            totalWeight={data.totalWeight}
            editionSlug={activeEditionSlug}
            displayMode={displayMode}
            displays={displays}
            emphasis={dimensionScoreEmphasis}
            authenticated={session.authenticated}
            compareSlugs={compareSlugs}
            focusedAxisKey={focusedAxisKey}
            lockedSlug={lockedAxisSlug}
            exporting={exporting}
            onLockedSlugChange={setLockedAxisSlug}
            onFocusAxisChange={handleFocusAxisChange}
            onToggleCompare={toggleCompare}
            onOpenDetail={setDetail}
            onOpenScore={session.authenticated ? handleOpenScore : undefined}
            onExportModel={handleExportAxisModel}
          />
        </Suspense>
      );
    } else {
      content = (
        <>
          <div className={styles.tableWrap}>
            <ScoreTable className={styles.table} aria-label="模型加权综合排行">
              <thead>
                <tr>
                  <th scope="col" aria-label="综合排名" className={`${styles.th} ${styles.rankCol}`}>
                    <span className={styles.staticHead}>
                      <span className={styles.rankFull}>综合排名</span>
                      <span className={styles.rankShort}>排名</span>
                    </span>
                  </th>
                  <SortHeader label="模型" className={styles.modelCol} active={sort.key === "model"} dir={sort.dir} onClick={() => updateSort("model")} />
                  <SortHeader
                    label={compositeLabel}
                    className={styles.scoreCol}
                    right
                    active={sort.key === "score"}
                    dir={sort.dir}
                    onClick={() => updateSort("score")}
                  />
                  {columns.columns.map((column) => {
                    if (column.kind === "group") {
                      const { group } = column;
                      const key = groupKey(group.name);
                      return (
                        <ColumnHead
                          key={key}
                          label={group.name}
                          active={sort.key === key}
                          dir={sort.dir}
                          onSort={() => updateSort(key)}
                          onDetail={() => openGroupDetail(group)}
                        />
                      );
                    }
                    const { dimension } = column;
                    const key = dimensionKey(dimension.id);
                    return (
                      <ColumnHead
                        key={key}
                        label={dimension.name}
                        active={sort.key === key}
                        dir={sort.dir}
                        onSort={() => updateSort(key)}
                        onDetail={() => openDimensionDetail(dimension)}
                      />
                    );
                  })}
                  <th scope="col" aria-label="操作" className={`${styles.th} ${styles.actionCol}`} />
                </tr>
              </thead>
              <tbody>
                {sortedModels.map((model) => {
                  const selected = compareSlugs.includes(model.slug);
                  return (
                    <tr key={model.slug} className={styles.row} data-selected={selected ? "true" : undefined}>
                      <td className={`${styles.td} ${styles.rankCell}`}>
                        <span className={`${styles.rank} ${model.rank === 1 ? styles.topRank : ""}`}>{rankLabel(model.rank)}</span>
                      </td>
                      <td className={`${styles.td} ${styles.modelCell}`}>
                        <Link to={`/models/${model.slug}${editionQuery}`} className={styles.modelName}>
                          {model.name}
                        </Link>
                        <span className={styles.vendor}>{model.vendor || "—"}</span>
                      </td>
                      <td className={`${styles.td} ${styles.alignRight} ${styles.scoreValue}`}>
                        {formatDisplayScore(model.score, displayMode, displays.compositeRange, displays.compositeMax)}
                        {!scorePercentageMode && model.score != null && displays.compositeMax > 0 && (
                          <span className={styles.scoreTrack} aria-hidden="true">
                            <span style={{ width: `${100 * model.score / displays.compositeMax}%` }} />
                          </span>
                        )}
                      </td>
                      {columns.columns.map((column) => (
                        <td
                          key={column.kind === "group" ? column.group.name : column.dimension.id}
                          className={`${styles.td} ${styles.dimCol} ${styles.alignRight} ${styles.dimValue}`}
                        >
                          {column.kind === "group" ? (
                            <DimensionScore
                              value={groupValue(column.group, model.scores, baselines, model.skips, dimensions)}
                              range={displays.groups.get(column.group.name)?.range}
                              max={displays.groups.get(column.group.name)?.max}
                            />
                          ) : model.skips.includes(column.dimension.id) ? (
                            <span className={scoreStyles.score}>
                              <span className={ui.skip}>Skip</span>
                            </span>
                          ) : (
                            <DimensionScore
                              value={model.scores[String(column.dimension.id)]}
                              range={displays.dimensions.get(column.dimension.id)?.range}
                              max={displays.dimensions.get(column.dimension.id)?.max}
                            />
                          )}
                        </td>
                      ))}
                      <td className={`${styles.td} ${styles.actionCol}`}>
                        <div className={styles.rowActions}>
                          <IconButton
                            label={selected ? `移出对比：${model.name}` : `加入对比：${model.name}`}
                            active={selected}
                            aria-pressed={selected}
                            onClick={() => toggleCompare(model.slug)}
                          >
                            <Icon name={selected ? "check" : "compare"} />
                          </IconButton>
                          {session.authenticated ? (
                            <IconButton
                              label={model.score != null ? `编辑 ${model.name} 评分` : `为 ${model.name} 添加评分`}
                              onClick={() => setScoreTarget(model)}
                            >
                              <Icon name={model.score != null ? "edit" : "plus"} />
                            </IconButton>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </ScoreTable>
          </div>
        </>
      );
    }
  } else {
    content = null;
  }

  const canUseSessionCounts = !editionParam || editionParam === session.defaultEditionSlug;
  const dimensionCount = data ? dimensions.length : canUseSessionCounts ? session.counts.dimensions : 0;
  const modelCount = data ? models.length : canUseSessionCounts ? session.counts.models : 0;
  const scored = data ? scoredCount : canUseSessionCounts ? session.counts.scoredModels : 0;
  const updatedClock = data?.updatedAt ? formatClock(data.updatedAt) : "—";
  const countText =
    modelCount > 0 && scored < modelCount
      ? `${scored} / ${modelCount} 已评`
      : `${modelCount} 模型`;

  return (
    <>
      <div className={`shell page-enter ${compareSlugs.length > 0 ? styles.pageWithBar : ""}`}>
      <header className="edition-head">
        <div className={styles.titleRow}>
          <div className={styles.editionTitle}>
            <h1>{data?.edition?.name ?? "综合排行"}</h1>
            {session.editions.length > 1 && (
              <>
                <Icon name="chevron" size={18} />
                <EditionSwitcher
                  editions={session.editions}
                  value={activeEditionSlug}
                  onChange={selectEdition}
                  showStatusTags={session.authenticated}
                  hideLabel
                />
              </>
            )}
          </div>
          {data?.edition && !data.edition.published ? <span className={ui.draftBadge}>未公开草稿</span> : null}
        </div>
        <div className="edition-meta">
          <span>{countText}</span>
          <span>{dimensionCount} 维度</span>
          {updatedClock !== "—" ? <span>{updatedClock} 更新</span> : null}
        </div>
        <EditionPrint />
      </header>

      <div className={styles.billHead}>
        <div className={styles.billIntro}>
          {data?.edition && (
            <details className={styles.policyDetails}>
              <summary className={styles.policySummary} aria-label={`${modeLabel}，查看评分口径`}>
                {modeLabel}
                <Icon name="chevron" size={12} />
              </summary>
              <div className={styles.policyPopover}>
                <p>{compositeNote}</p>
                <p>{formatEditionPolicySummary(data.edition)}</p>
                {columns.groups.length > 0 && <p>组分为参与计算维度的加权平均</p>}
              </div>
            </details>
          )}
          {dimensionScoreEmphasis && dimensions.length > 0 && (
            <span className={styles.legend} role="img" aria-label="低分到高分">
              低<span aria-hidden="true" />高
            </span>
          )}
        </div>
        <div className={styles.billActions}>
          <div className={styles.viewSwitch} role="group" aria-label="排行展示视图">
            <button
              type="button"
              className={`${styles.viewSwitchBtn} ${viewMode === "table" ? styles.viewSwitchActive : ""}`}
              aria-label="表格视图"
              aria-pressed={viewMode === "table"}
              title="表格视图"
              onClick={() => switchView("table")}
            >
              <Icon name="table" size={14} />
            </button>
            <button
              type="button"
              className={`${styles.viewSwitchBtn} ${viewMode === "axis" ? styles.viewSwitchActive : ""}`}
              aria-label="横向数轴视图"
              aria-pressed={viewMode === "axis"}
              title="横向数轴视图"
              onClick={() => switchView("axis")}
            >
              <Icon name="axisH" size={14} />
            </button>
          </div>
          <Button
            compact
            className={styles.exportBtn}
            onClick={() => {
              if (viewMode === "axis") {
                setAxisPickerOpen(true);
              } else if (session.authenticated) {
                setBoardExportOpen(true);
              } else {
                void exportImage();
              }
            }}
            disabled={
              exporting ||
              !data ||
              data.edition == null ||
              ((viewMode === "axis" || !session.authenticated) &&
                (models.length === 0 || dimensions.length === 0 || data.totalWeight === 0))
            }
            aria-label={viewMode === "axis" ? "选择模型导出视角图" : "导出榜单图片"}
            title={viewMode === "axis" ? "导出视角图" : "导出图片"}
          >
            <Icon name="download" size={16} />
            {exporting && <span>导出中…</span>}
          </Button>
          {session.authenticated && data?.edition ? (
            <Button variant="primary" onClick={() => setModelOpen(true)}>
              <Icon name="plus" size={14} />
              新增模型
            </Button>
          ) : null}
        </div>
      </div>

      {content}

      {data && !error ? <LazyRankingNotes content={rankingNotes} className={styles.notes} /> : null}
      </div>

      {compareSlugs.length > 0 && data ? (
        <div className={styles.compareBar} role="region" aria-label="对比选择">
          <div className={`shell ${styles.compareInner}`}>
            <div className={styles.chips}>
              {compareSlugs.map((slug) => {
                const model = models.find((item) => item.slug === slug);
                if (!model) return null;
                return (
                  <span className={styles.chip} key={slug}>
                    {model.name}
                    <button type="button" aria-label={`移出对比：${model.name}`} onClick={() => toggleCompare(slug)}>
                      <Icon name="close" size={11} />
                    </button>
                  </span>
                );
              })}
            </div>
            <div className={styles.compareActions}>
              <span className={styles.compareHint}>{compareSlugs.length} / 4</span>
              <Button
                variant="primary"
                disabled={compareSlugs.length < 2}
                onClick={() => {
                  const prefix = activeEditionSlug ? `edition=${encodeURIComponent(activeEditionSlug)}&` : "";
                  navigate(`/compare?${prefix}models=${compareSlugs.join(",")}`);
                }}
              >
                对比
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      <Suspense fallback={null}>
        {scoreTarget && data ? (
          <ScoreDialog
            open
            model={scoreTarget}
            rankings={data}
            onClose={() => setScoreTarget(null)}
            onSaved={refreshAll}
          />
        ) : null}
        {modelOpen ? (
          <ModelDialog open models={models} editionSlug={activeEditionSlug} onClose={() => setModelOpen(false)} onSaved={refreshAll} />
        ) : null}
        {axisPickerOpen && data ? (
          <AxisExportModelDialog
            open
            editionName={data.edition?.name ?? "综合排行"}
            models={models}
            preselectedSlug={lockedAxisSlug}
            displayMode={displayMode}
            displays={displays}
            onSelect={(slug) => {
              setAxisPickerOpen(false);
              void exportAxisModel(slug);
            }}
            onClose={() => setAxisPickerOpen(false)}
          />
        ) : null}
        {session.authenticated && data && boardExportOpen ? (
          <BoardExportDialog
            open={boardExportOpen}
            publicRankings={data}
            compareSlugs={compareSlugs}
            displayMode={displayMode}
            emphasisEnabled={dimensionScoreEmphasis}
            adminRankings={adminExportRankings}
            adminLoading={adminExportLoading}
            adminError={adminExportError}
            onRetryAdminRankings={() => setAdminReloadToken((token) => token + 1)}
            exporting={exporting}
            onExportBoard={exportImage}
            onExportScorecard={exportScorecardImage}
            onClose={() => setBoardExportOpen(false)}
          />
        ) : null}
        {detail ? (
          <DetailDrawer
            key={`${detail.kicker}:${detail.title}`}
            target={detail}
            rows={models}
            imputation={data?.edition}
            onClose={() => setDetail(null)}
          />
        ) : null}
      </Suspense>
    </>
  );
}
