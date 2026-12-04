import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useBlocker, useNavigate, useParams } from "react-router-dom";
import { api, errorMessage } from "../api/client";
import type { RankingModel } from "../api/types";
import { AxisRail } from "../components/AxisRail";
import { Button, IconButton } from "../components/Button";
import { useConfirm } from "../components/Confirm";
import { Icon } from "../components/Icons";
import { PageHeading } from "../components/PageHeading";
import { EmptyState, ErrorState, PageLoading } from "../components/States";
import { useToast } from "../components/Toast";
import ui from "../components/ui.module.css";
import {
  collectAxisChanges,
  commitAxisChange,
  createAxisState,
  getAxisGaps,
  getRippleSide,
  parseAxisNumber,
  placeModelOnAxis,
  previewDimensionImpact,
  removeModelFromAxis,
  toggleAnchor,
  unskipModel,
  updateGapDelta,
  updateNodeScore,
  type AxisDropTarget,
  type AxisMutationResult,
  type AxisState,
} from "../domain/axisEdit";
import type { QuickEditCell } from "../domain/quickEdit";
import { formatDimension, formatScore } from "../domain/ranking";
import { useAsyncData } from "../hooks/useAsyncData";
import { useDocumentTitle } from "../lib/useDocumentTitle";
import { useSession } from "../session/SessionProvider";
import styles from "./DimensionAxis.module.css";

const MAX_HISTORY = 50;

type ActiveEdit =
  | { kind: "node"; slug: string; text: string; invalid: boolean; dirty: boolean }
  | { kind: "gap"; index: number; text: string; invalid: boolean; dirty: boolean };

interface AxisHistory {
  axis: AxisState;
  past: AxisState[];
  future: AxisState[];
}

const EMPTY_AXIS: AxisState = {
  order: [],
  scores: {},
  skips: {},
  anchorSlug: null,
};

function sameAxisState(a: AxisState, b: AxisState): boolean {
  if (a === b) return true;
  if (a.anchorSlug !== b.anchorSlug || a.order.length !== b.order.length) return false;
  for (let i = 0; i < a.order.length; i += 1) {
    const slug = a.order[i];
    if (slug !== b.order[i] || a.scores[slug] !== b.scores[slug]) return false;
  }
  const skipKeys = Object.keys(a.skips);
  if (skipKeys.length !== Object.keys(b.skips).length) return false;
  for (const key of skipKeys) {
    if (Boolean(a.skips[key]) !== Boolean(b.skips[key])) return false;
  }
  return true;
}

function isSelfDrop(slug: string, target: AxisDropTarget, axis: AxisState): boolean {
  if (target.kind === "tie") return target.targetSlug === slug;
  if (target.kind === "between") return target.upperSlug === slug || target.lowerSlug === slug;
  if ((target.kind === "top" || target.kind === "bottom") && axis.order.length === 1 && axis.order[0] === slug) {
    return true;
  }
  return false;
}

function shallowCentersEqual(a: Record<string, number>, b: Record<string, number>): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (b[key] == null || Math.abs(a[key] - b[key]) > 0.5) return false;
  }
  return true;
}

function stepTenths(value: number, deltaTenths: number): number {
  return Math.max(0, Math.round(value * 10 + deltaTenths) / 10);
}

function dropTargetKey(target: AxisDropTarget | null): string {
  if (!target) return "";
  if (target.kind === "tie") return `tie:${target.targetSlug}`;
  if (target.kind === "between") return `between:${target.upperSlug}:${target.lowerSlug}`;
  return target.kind;
}

function previewPlacementScore(
  target: AxisDropTarget,
  axis: AxisState,
  baselineMax: number | null,
): number {
  if (axis.order.length === 0 || target.kind === "empty") {
    return baselineMax != null && baselineMax > 0 ? Math.round(baselineMax * 8) / 10 : 8.0;
  }
  if (target.kind === "top") {
    return Math.round(axis.scores[axis.order[0]] * 10 + 10) / 10;
  }
  if (target.kind === "bottom") {
    const low = Math.round(axis.scores[axis.order[axis.order.length - 1]] * 10);
    if (low >= 10) return (low - 10) / 10;
    if (low > 0) return Math.floor(low / 2) / 10;
    return 0;
  }
  if (target.kind === "tie") return axis.scores[target.targetSlug];
  const upperT = Math.round(axis.scores[target.upperSlug] * 10);
  const lowerT = Math.round(axis.scores[target.lowerSlug] * 10);
  if (upperT - lowerT >= 2) return Math.round((upperT + lowerT) / 2) / 10;
  return axis.scores[target.upperSlug];
}

export function DimensionAxis() {
  const { dimensionId } = useParams();
  const numericDimId = Number(dimensionId);
  const navigate = useNavigate();
  const confirm = useConfirm();
  const toast = useToast();
  const session = useSession();

  const { data, loading, error, reload } = useAsyncData(
    (signal) => api.rankings(true, signal),
    [dimensionId],
  );

  const dimension = useMemo(
    () =>
      Number.isInteger(numericDimId) && data
        ? data.dimensions.find((item) => item.id === numericDimId) ?? null
        : null,
    [data, numericDimId],
  );

  useDocumentTitle(dimension ? `${dimension.name} · 轴评分` : "单维标尺轴");

  const [history, setHistory] = useState<AxisHistory>({
    axis: EMPTY_AXIS,
    past: [],
    future: [],
  });
  const axisState = history.axis;
  const { past, future } = history;
  const [baseline, setBaseline] = useState<Record<string, QuickEditCell>>({});
  const [activeEdit, setActiveEdit] = useState<ActiveEdit | null>(null);
  const [inputError, setInputError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const [savedCount, setSavedCount] = useState(0);

  const [hoveredSlug, setHoveredSlug] = useState<string | null>(null);
  const [hoveredGapIndex, setHoveredGapIndex] = useState<number | null>(null);
  const [focusedGapIndex, setFocusedGapIndex] = useState<number | null>(null);
  const [focusedAnchorSlug, setFocusedAnchorSlug] = useState<string | null>(null);
  const [draggingSlug, setDraggingSlug] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<AxisDropTarget | null>(null);
  const [poolDropActive, setPoolDropActive] = useState(false);

  const [nodeCenters, setNodeCenters] = useState<Record<string, number>>({});
  const [containerHeight, setContainerHeight] = useState(240);

  const spineRef = useRef<HTMLDivElement>(null);
  const nodeRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const inputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const pendingFocusSlug = useRef<string | null>(null);
  const axisRef = useRef<AxisState>(EMPTY_AXIS);
  const sessionRef = useRef(0);
  const aliveRef = useRef(true);
  const promptOpen = useRef(false);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  // Re-initialize axis workspace whenever the target dimension or fresh snapshot arrives.
  useEffect(() => {
    if (loading || !data || !dimension) return;
    sessionRef.current += 1;
    const initial = createAxisState(data.models, dimension.id);
    axisRef.current = initial.state;
    setHistory({ axis: initial.state, past: [], future: [] });
    setBaseline(initial.baseline);
    setActiveEdit(null);
    setInputError("");
    setSaveError("");
    setSaving(false);
    setSavedCount(0);
    setHoveredSlug(null);
    setHoveredGapIndex(null);
    setFocusedGapIndex(null);
    setFocusedAnchorSlug(null);
    setDraggingSlug(null);
    setDropTarget(null);
    setPoolDropActive(false);
  }, [data, dimension, loading]);

  const models = data?.models ?? [];
  const dimensions = data?.dimensions ?? [];

  const modelBySlug = useMemo(() => {
    const map: Record<string, RankingModel> = {};
    for (const model of models) map[model.slug] = model;
    return map;
  }, [models]);

  const modelMeta = useMemo(
    () => Object.fromEntries(models.map((m) => [m.slug, { name: m.name, slug: m.slug }])),
    [models],
  );

  const gaps = useMemo(() => getAxisGaps(axisState), [axisState]);

  const preview = useMemo(() => {
    if (!dimension || models.length === 0) {
      return { rows: [], bySlug: {}, skipMedian: 0, effectiveBaselineMax: dimension?.effectiveBaselineMax ?? null };
    }
    return previewDimensionImpact(models, dimensions, dimension.id, axisState);
  }, [axisState, dimension, dimensions, models]);

  const changes = useMemo(
    () => (dimension ? collectAxisChanges(axisState, baseline, dimension.id) : []),
    [axisState, baseline, dimension],
  );
  const dirty = changes.length > 0;

  const unratedModels = useMemo(
    () => models.filter((m) => axisState.scores[m.slug] == null && !axisState.skips[m.slug]),
    [axisState.scores, axisState.skips, models],
  );

  const skippedModels = useMemo(
    () => models.filter((m) => Boolean(axisState.skips[m.slug])),
    [axisState.skips, models],
  );

  const activeGapIndex = focusedGapIndex ?? hoveredGapIndex;

  const highlightedSlugs = useMemo(() => {
    const next = new Set<string>();
    if (focusedAnchorSlug != null && focusedAnchorSlug === axisState.anchorSlug) {
      for (const slug of axisState.order) next.add(slug);
      return next;
    }
    if (activeGapIndex != null && activeGapIndex >= 0 && activeGapIndex < axisState.order.length - 1) {
      const side = getRippleSide(axisState, activeGapIndex);
      if (side === "up") {
        for (let i = 0; i <= activeGapIndex; i += 1) next.add(axisState.order[i]);
      } else {
        for (let i = activeGapIndex + 1; i < axisState.order.length; i += 1) next.add(axisState.order[i]);
      }
    }
    return next;
  }, [activeGapIndex, axisState, focusedAnchorSlug]);

  const measureGeometry = useCallback(() => {
    const spineEl = spineRef.current;
    if (!spineEl) return;
    const spineRect = spineEl.getBoundingClientRect();
    const nextHeight = Math.max(220, Math.round(spineRect.height));
    const nextCenters: Record<string, number> = {};
    for (const slug of axisState.order) {
      const rowEl = nodeRefs.current[slug];
      if (!rowEl) continue;
      const rect = rowEl.getBoundingClientRect();
      nextCenters[slug] = rect.top - spineRect.top + rect.height / 2;
    }
    setContainerHeight((prev) => (Math.abs(prev - nextHeight) <= 0.5 ? prev : nextHeight));
    setNodeCenters((prev) => (shallowCentersEqual(prev, nextCenters) ? prev : nextCenters));
  }, [axisState.order]);

  useLayoutEffect(() => {
    measureGeometry();
    const pending = pendingFocusSlug.current;
    if (pending && inputRefs.current[pending]) {
      pendingFocusSlug.current = null;
      inputRefs.current[pending]?.focus();
      inputRefs.current[pending]?.select();
    }
  }, [measureGeometry, axisState.scores, gaps]);

  useEffect(() => {
    const spineEl = spineRef.current;
    if (!spineEl || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measureGeometry());
    observer.observe(spineEl);
    return () => observer.disconnect();
  }, [measureGeometry]);

  const pushState = useCallback((next: AxisState) => {
    if (sameAxisState(axisRef.current, next)) return;
    axisRef.current = next;
    setHistory((curr) => {
      if (sameAxisState(curr.axis, next)) return curr;
      return {
        axis: next,
        past: [...curr.past.slice(-(MAX_HISTORY - 1)), curr.axis],
        future: [],
      };
    });
    setInputError("");
    setSaveError("");
  }, []);

  const applyMutationResult = useCallback(
    (result: AxisMutationResult): boolean => {
      if (!result.ok) {
        setInputError(result.error);
        return false;
      }
      pushState(result.state);
      return true;
    },
    [pushState],
  );

  const handleUndo = useCallback(() => {
    if (saving) return;
    setHistory((curr) => {
      if (curr.past.length === 0) return curr;
      const previous = curr.past[curr.past.length - 1];
      axisRef.current = previous;
      return {
        axis: previous,
        past: curr.past.slice(0, -1),
        future: [curr.axis, ...curr.future],
      };
    });
    setActiveEdit(null);
    setInputError("");
  }, [saving]);

  const handleRedo = useCallback(() => {
    if (saving) return;
    setHistory((curr) => {
      if (curr.future.length === 0) return curr;
      const next = curr.future[0];
      axisRef.current = next;
      return {
        axis: next,
        past: [...curr.past.slice(-(MAX_HISTORY - 1)), curr.axis],
        future: curr.future.slice(1),
      };
    });
    setActiveEdit(null);
    setInputError("");
  }, [saving]);

  const handleReset = useCallback(async () => {
    if (saving || !dirty || !data || !dimension) return;
    if (changes.length > 1) {
      const ok = await confirm({
        title: "重置当前维度修改？",
        body: `将放弃尚未保存的 ${changes.length} 项修改并恢复到当前基线。`,
        confirmLabel: "重置",
        danger: true,
      });
      if (!ok) return;
    }
    const fresh = createAxisState(
      models.map((m) => {
        const cell = baseline[m.slug];
        const nextScores = { ...m.scores };
        if (cell?.value != null) nextScores[String(dimension.id)] = cell.value;
        else delete nextScores[String(dimension.id)];
        const nextSkips = m.skips.filter((id) => id !== dimension.id);
        if (cell?.skip) nextSkips.push(dimension.id);
        return { ...m, scores: nextScores, skips: nextSkips };
      }),
      dimension.id,
    );
    axisRef.current = fresh.state;
    setHistory({ axis: fresh.state, past: [], future: [] });
    setActiveEdit(null);
    setInputError("");
    setSaveError("");
  }, [baseline, changes.length, confirm, data, dimension, dirty, models, saving]);

  // Global keyboard Undo/Redo outside active text inputs.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (saving) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) {
        return;
      }
      if (!(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      if (key === "z" && !event.shiftKey) {
        event.preventDefault();
        handleUndo();
      } else if ((key === "z" && event.shiftKey) || key === "y") {
        event.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleRedo, handleUndo, saving]);

  const blocker = useBlocker(dirty);

  useEffect(() => {
    if (blocker.state !== "blocked" || promptOpen.current) return;
    promptOpen.current = true;
    void confirm({
      title: "离开单维标尺页？",
      body: saving
        ? "正在保存评分。已发出的请求会完成，剩余项不再提交。"
        : `当前维度还有 ${changes.length} 项修改尚未提交，离开后这些修改将丢失。`,
      confirmLabel: saving ? "仍要离开" : "放弃并离开",
      danger: true,
    }).then((confirmed) => {
      promptOpen.current = false;
      if (confirmed) blocker.proceed();
      else blocker.reset();
    });
  }, [blocker, changes.length, confirm, saving]);

  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  const save = async () => {
    if (!dimension || saving || changes.length === 0) return;
    const sessionToken = sessionRef.current;
    const queue = changes;
    setSaving(true);
    setSaveError("");
    let nextBaseline = baseline;
    let applied = 0;
    try {
      for (const change of queue) {
        if (!aliveRef.current || sessionRef.current !== sessionToken) return;
        for (const action of change.actions) {
          if (action.kind === "score") await api.putScore(change.slug, change.dimensionId, action.value);
          else if (action.kind === "deleteScore") await api.deleteScore(change.slug, change.dimensionId);
          else if (action.kind === "skip") await api.putSkip(change.slug, change.dimensionId);
          else await api.deleteSkip(change.slug, change.dimensionId);
        }
        if (!aliveRef.current || sessionRef.current !== sessionToken) return;
        nextBaseline = commitAxisChange(nextBaseline, change);
        applied += 1;
      }
      if (!aliveRef.current || sessionRef.current !== sessionToken) return;
      setBaseline(nextBaseline);
      setHistory((curr) => ({ axis: curr.axis, past: [], future: [] }));
      setSavedCount(0);
      toast("评分已保存");
      reload();
      void session.refresh();
    } catch (caught) {
      if (!aliveRef.current || sessionRef.current !== sessionToken) return;
      setBaseline(nextBaseline);
      setSavedCount((current) => current + applied);
      const remaining = queue.length - applied;
      const message = errorMessage(caught);
      setSaveError(
        applied > 0
          ? `${message}；已保存 ${applied} 项 / 剩余 ${remaining} 项未提交（其中 1 项失败）`
          : message,
      );
    } finally {
      if (aliveRef.current && sessionRef.current === sessionToken) {
        setSaving(false);
      }
    }
  };

  const handleDropToTarget = (target: AxisDropTarget, rawSlug?: string) => {
    const slug = rawSlug || draggingSlug;
    setDropTarget(null);
    setDraggingSlug(null);
    if (!slug || !dimension || saving) return;
    if (isSelfDrop(slug, target, axisState)) return;
    if (axisState.order.length === 0) pendingFocusSlug.current = slug;
    const next = placeModelOnAxis(axisState, slug, target, dimension.baselineMax, modelMeta);
    pushState(next);
  };

  const handleQuickAdd = (slug: string) => {
    if (!dimension || saving) return;
    const target: AxisDropTarget = axisState.order.length === 0 ? { kind: "empty" } : { kind: "bottom" };
    if (axisState.order.length === 0) pendingFocusSlug.current = slug;
    pushState(placeModelOnAxis(axisState, slug, target, dimension.baselineMax, modelMeta));
  };

  const commitNodeEdit = (slug: string, raw: string, onBlurRevert: boolean) => {
    const res = updateNodeScore(axisRef.current, slug, raw, modelMeta);
    if (!res.ok) {
      if (onBlurRevert) {
        setActiveEdit(null);
        setInputError("");
      } else {
        setActiveEdit({ kind: "node", slug, text: raw, invalid: true, dirty: true });
        setInputError(res.error);
      }
      return;
    }
    pushState(res.state);
    if (onBlurRevert) {
      setActiveEdit(null);
    } else {
      setActiveEdit({
        kind: "node",
        slug,
        text: formatDimension(res.state.scores[slug]),
        invalid: false,
        dirty: false,
      });
    }
  };

  const commitGapEdit = (gapIndex: number, raw: string, onBlurRevert: boolean) => {
    const res = updateGapDelta(axisRef.current, gapIndex, raw);
    if (!res.ok) {
      if (onBlurRevert) {
        setActiveEdit(null);
        setInputError("");
      } else {
        setActiveEdit({ kind: "gap", index: gapIndex, text: raw, invalid: true, dirty: true });
        setInputError(res.error);
      }
      return;
    }
    pushState(res.state);
    if (onBlurRevert) {
      setActiveEdit(null);
    } else {
      const nextGaps = getAxisGaps(res.state);
      const nextDelta = nextGaps[gapIndex]?.delta ?? 0;
      setActiveEdit({
        kind: "gap",
        index: gapIndex,
        text: formatDimension(nextDelta),
        invalid: false,
        dirty: false,
      });
    }
  };

  if (loading && !data) {
    return (
      <div className="shell page-enter">
        <PageLoading label="正在加载单维标尺轴" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="shell page-enter">
        <ErrorState error={error} onRetry={reload} />
      </div>
    );
  }

  if (!data || !dimension) {
    return (
      <div className="shell page-enter">
        <PageHeading kicker="工作台 / 维度" title="维度不存在" />
        <EmptyState title="未找到可评分的数值维度" text="该维度可能已归档、为文字维度或已被移除。">
          <Button variant="primary" onClick={() => navigate("/workbench")}>
            返回工作台
          </Button>
        </EmptyState>
      </div>
    );
  }

  const dropKey = dropTargetKey(dropTarget);
  const baselineLabel =
    dimension.baselineMax != null
      ? `固定基准 ${formatDimension(dimension.baselineMax)}`
      : `自动基准 ${formatDimension(preview.effectiveBaselineMax)}`;
  const kicker = [dimension.groupName || null, `权重 ${dimension.weight}`, baselineLabel]
    .filter(Boolean)
    .join(" / ");

  // Compute ordinal tie ranks along the axis (1, 1, 3...)
  const axisRanks: number[] = [];
  for (let i = 0; i < axisState.order.length; i += 1) {
    const prevSlug = i > 0 ? axisState.order[i - 1] : null;
    const currSlug = axisState.order[i];
    if (prevSlug != null && axisState.scores[prevSlug] === axisState.scores[currSlug]) {
      axisRanks.push(axisRanks[i - 1]);
    } else {
      axisRanks.push(i + 1);
    }
  }

  const visiblePreviewRows = preview.rows.filter((row) => !row.hidden);

  return (
    <>
      <div className={`shell page-enter ${styles.page}`}>
        <div className={styles.topNav}>
          <Button compact onClick={() => navigate("/workbench")}>
            <Icon name="arrowLeft" size={14} />
            评分工作台
          </Button>
          <div className={styles.dimSwitch}>
            <label htmlFor="axis-dim-select" className={styles.dimSelectLabel}>
              切换维度
            </label>
            <select
              id="axis-dim-select"
              className={styles.dimSelect}
              value={String(dimension.id)}
              disabled={saving}
              onChange={(event) => navigate(`/workbench/dimensions/${event.target.value}`)}
            >
              {dimensions.map((item) => (
                <option key={item.id} value={String(item.id)}>
                  {item.name}（权重 {item.weight}）
                </option>
              ))}
            </select>
          </div>
        </div>

        <PageHeading kicker={kicker} title={dimension.name}>
          <div className={ui.stats}>
            <div className={ui.statsTop}>
              <span>
                <strong className={ui.statStrong}>{axisState.order.length}</strong> 已入轴
              </span>
              <span>{unratedModels.length} 未评分</span>
            </div>
            <div className={ui.statsBottom}>
              <span>{skippedModels.length} 已跳过</span>
              <span>{models.length} 个模型</span>
            </div>
          </div>
        </PageHeading>

        <div className={styles.workspace}>
          <section className={styles.axisBoard} aria-label={`${dimension.name} 标尺轴`}>
            <AxisRail
              order={axisState.order}
              scores={axisState.scores}
              anchorSlug={axisState.anchorSlug}
              nodeCenters={nodeCenters}
              containerHeight={containerHeight}
              highlightedSlugs={highlightedSlugs}
              hoveredSlug={hoveredSlug}
            />

            <div ref={spineRef} className={styles.spine}>
              {axisState.order.length === 0 ? (
                <div
                  className={`${styles.emptyCanvas} ${dropKey === "empty" ? styles.emptyCanvasActive : ""}`}
                  onDragOver={(event) => {
                    if (!draggingSlug || saving) return;
                    event.preventDefault();
                    setDropTarget({ kind: "empty" });
                  }}
                  onDragLeave={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                      setDropTarget((curr) => (curr?.kind === "empty" ? null : curr));
                    }
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    const slug = event.dataTransfer.getData("text/plain") || draggingSlug || undefined;
                    handleDropToTarget({ kind: "empty" }, slug);
                  }}
                >
                  <span>暂无已入轴模型</span>
                  {dropKey === "empty" ? (
                    <span>
                      落位得分 {formatDimension(previewPlacementScore({ kind: "empty" }, axisState, dimension.baselineMax))}
                    </span>
                  ) : null}
                </div>
              ) : (
                <>
                  <div
                    className={`${styles.edgeZone} ${dropKey === "top" ? styles.edgeZoneActive : ""}`}
                    onDragOver={(event) => {
                      if (!draggingSlug || saving) return;
                      if (isSelfDrop(draggingSlug, { kind: "top" }, axisState)) return;
                      event.preventDefault();
                      setDropTarget({ kind: "top" });
                    }}
                    onDragLeave={(event) => {
                      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                        setDropTarget((curr) => (curr?.kind === "top" ? null : curr));
                      }
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      const slug = event.dataTransfer.getData("text/plain") || draggingSlug || undefined;
                      handleDropToTarget({ kind: "top" }, slug);
                    }}
                  >
                    <span>
                      {dropKey === "top"
                        ? `置顶 · ${formatDimension(previewPlacementScore({ kind: "top" }, axisState, dimension.baselineMax))}`
                        : ""}
                    </span>
                  </div>

                  {axisState.order.map((slug, index) => {
                    const model = modelBySlug[slug];
                    const score = axisState.scores[slug];
                    const isAnchored = axisState.anchorSlug === slug;
                    const isAffected = highlightedSlugs.has(slug);
                    const isEditingNode = activeEdit?.kind === "node" && activeEdit.slug === slug;
                    const rowPreview = preview.bySlug[slug];
                    const rankDelta = dimension.weight > 0 ? rowPreview?.rankDelta ?? 0 : 0;
                    const tieTarget: AxisDropTarget = { kind: "tie", targetSlug: slug };
                    const isTieDrop = dropKey === dropTargetKey(tieTarget);
                    const gap = index < gaps.length ? gaps[index] : null;

                    return (
                      <div key={slug}>
                        <div
                          ref={(el) => {
                            nodeRefs.current[slug] = el;
                          }}
                          draggable={!saving}
                          onDragStart={(event) => {
                            if (document.activeElement?.tagName === "INPUT" || saving) {
                              event.preventDefault();
                              return;
                            }
                            event.dataTransfer.effectAllowed = "move";
                            event.dataTransfer.setData("text/plain", slug);
                            setDraggingSlug(slug);
                          }}
                          onDragEnd={() => {
                            setDraggingSlug(null);
                            setDropTarget(null);
                            setPoolDropActive(false);
                          }}
                          onDragOver={(event) => {
                            if (!draggingSlug || saving || isSelfDrop(draggingSlug, tieTarget, axisState)) return;
                            event.preventDefault();
                            setDropTarget(tieTarget);
                          }}
                          onDragLeave={(event) => {
                            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                              setDropTarget((curr) => (curr?.kind === "tie" && curr.targetSlug === slug ? null : curr));
                            }
                          }}
                          onDrop={(event) => {
                            event.preventDefault();
                            const raw = event.dataTransfer.getData("text/plain") || draggingSlug || undefined;
                            handleDropToTarget(tieTarget, raw);
                          }}
                          onMouseEnter={() => setHoveredSlug(slug)}
                          onMouseLeave={() => setHoveredSlug((curr) => (curr === slug ? null : curr))}
                          className={[
                            styles.nodeRow,
                            isAnchored ? styles.nodeAnchored : "",
                            isAffected && !isAnchored ? styles.nodeAffected : "",
                            isTieDrop ? styles.nodeDropTie : "",
                            draggingSlug === slug ? styles.nodeDragging : "",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                        >
                          <span className={styles.dragGrip} aria-hidden="true">
                            <Icon name="grip" size={14} />
                          </span>
                          <span className={styles.nodeRank}>{String(axisRanks[index]).padStart(2, "0")}</span>
                          <IconButton
                            className={styles.axisIconBtn}
                            active={isAnchored}
                            aria-pressed={isAnchored}
                            disabled={saving}
                            label={isAnchored ? `取消 ${model?.name ?? slug} 锚点固定` : `固定 ${model?.name ?? slug} 为锚点`}
                            onFocus={() => {
                              if (isAnchored) setFocusedAnchorSlug(slug);
                            }}
                            onBlur={() => setFocusedAnchorSlug((curr) => (curr === slug ? null : curr))}
                            onClick={() => {
                              setHistory((curr) => {
                                const toggled = toggleAnchor(curr.axis, slug);
                                axisRef.current = toggled;
                                return { ...curr, axis: toggled };
                              });
                              setInputError("");
                            }}
                          >
                            <Icon name="pin" size={14} />
                          </IconButton>

                          <div className={styles.nodeIdentity}>
                            <div className={styles.nodeNameLine}>
                              <span className={`${styles.nodeName} ${model?.hidden ? styles.nodeHiddenName : ""}`}>
                                {model?.name ?? slug}
                              </span>
                              {model?.hidden ? <span className={styles.hiddenBadge}>隐藏</span> : null}
                            </div>
                            <div className={styles.nodeVendor}>{model?.vendor || "—"}</div>
                          </div>

                          {isTieDrop ? (
                            <span className={styles.dropBadge}>同分并列 · {formatDimension(score)}</span>
                          ) : null}

                          {rankDelta !== 0 ? (
                            <span
                              className={`${styles.nodeDeltaTag} ${rankDelta > 0 ? styles.rankUp : styles.rankDown}`}
                            >
                              {rankDelta > 0 ? `↑${rankDelta}` : `↓${Math.abs(rankDelta)}`}
                            </span>
                          ) : null}

                          <input
                            ref={(el) => {
                              inputRefs.current[slug] = el;
                            }}
                            type="text"
                            inputMode="decimal"
                            disabled={saving}
                            autoComplete="off"
                            aria-label={`${model?.name ?? slug} 分数`}
                            aria-invalid={isEditingNode ? activeEdit.invalid : false}
                            className={`${styles.scoreInput} ${isEditingNode && activeEdit.invalid ? styles.scoreInputInvalid : ""}`}
                            value={isEditingNode ? activeEdit.text : formatDimension(score)}
                            onFocus={(event) => {
                              setActiveEdit({
                                kind: "node",
                                slug,
                                text: formatDimension(score),
                                invalid: false,
                                dirty: false,
                              });
                              if (isAnchored) setFocusedAnchorSlug(slug);
                              event.currentTarget.select();
                            }}
                            onChange={(event) =>
                              setActiveEdit({
                                kind: "node",
                                slug,
                                text: event.target.value,
                                invalid: false,
                                dirty: true,
                              })
                            }
                            onKeyDown={(event) => {
                              if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                                event.preventDefault();
                                const parsed = parseAxisNumber(isEditingNode ? activeEdit.text : formatDimension(score));
                                const base = parsed ?? score;
                                const stepped = stepTenths(base, event.key === "ArrowUp" ? 1 : -1);
                                commitNodeEdit(slug, formatDimension(stepped), false);
                              } else if (event.key === "Enter") {
                                event.preventDefault();
                                commitNodeEdit(slug, isEditingNode ? activeEdit.text : formatDimension(score), false);
                              } else if (event.key === "Escape") {
                                event.preventDefault();
                                setActiveEdit(null);
                                setInputError("");
                                event.currentTarget.blur();
                              }
                            }}
                            onBlur={() => {
                              setFocusedAnchorSlug((curr) => (curr === slug ? null : curr));
                              if (isEditingNode && (activeEdit.dirty || activeEdit.invalid)) {
                                commitNodeEdit(slug, activeEdit.text, true);
                              } else if (isEditingNode) {
                                setActiveEdit(null);
                              }
                            }}
                          />

                          <div className={styles.nodeActions}>
                            <IconButton
                              className={styles.axisIconBtn}
                              disabled={saving}
                              label={`跳过 ${model?.name ?? slug}`}
                              onClick={() => pushState(removeModelFromAxis(axisState, slug, true))}
                            >
                              <Icon name="skip" size={14} />
                            </IconButton>
                            <IconButton
                              className={styles.axisIconBtn}
                              danger
                              disabled={saving}
                              label={`移出 ${model?.name ?? slug}`}
                              onClick={() => pushState(removeModelFromAxis(axisState, slug, false))}
                            >
                              <Icon name="close" size={14} />
                            </IconButton>
                          </div>
                        </div>

                        {gap ? (() => {
                          const isTie = gap.delta === 0;
                          const gapHeight = isTie ? 30 : Math.min(124, Math.max(44, Math.round(34 + gap.delta * 22)));
                          const betweenTarget: AxisDropTarget = {
                            kind: "between",
                            upperSlug: gap.upperSlug,
                            lowerSlug: gap.lowerSlug,
                          };
                          const isGapDrop = dropKey === dropTargetKey(betweenTarget);
                          const isEditingGap = activeEdit?.kind === "gap" && activeEdit.index === gap.index;
                          const rippleSide = activeGapIndex === gap.index ? getRippleSide(axisState, gap.index) : null;
                          const upperName = modelBySlug[gap.upperSlug]?.name ?? gap.upperSlug;
                          const lowerName = modelBySlug[gap.lowerSlug]?.name ?? gap.lowerSlug;

                          return (
                            <div
                              style={{ height: gapHeight }}
                              className={[
                                styles.gapSegment,
                                isTie ? styles.gapTie : "",
                                isGapDrop ? styles.gapActive : "",
                              ]
                                .filter(Boolean)
                                .join(" ")}
                              onMouseEnter={() => setHoveredGapIndex(gap.index)}
                              onMouseLeave={() => setHoveredGapIndex((curr) => (curr === gap.index ? null : curr))}
                              onDragOver={(event) => {
                                if (!draggingSlug || saving || isSelfDrop(draggingSlug, betweenTarget, axisState)) return;
                                event.preventDefault();
                                setDropTarget(betweenTarget);
                              }}
                              onDragLeave={(event) => {
                                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                                  setDropTarget((curr) =>
                                    curr?.kind === "between" && curr.upperSlug === gap.upperSlug ? null : curr,
                                  );
                                }
                              }}
                              onDrop={(event) => {
                                event.preventDefault();
                                const raw = event.dataTransfer.getData("text/plain") || draggingSlug || undefined;
                                handleDropToTarget(betweenTarget, raw);
                              }}
                            >
                              <div className={styles.gapControl}>
                                <button
                                  type="button"
                                  className={styles.deltaStep}
                                  disabled={saving || gap.delta <= 0}
                                  aria-label={`减小 ${upperName} 与 ${lowerName} 分差`}
                                  onFocus={() => setFocusedGapIndex(gap.index)}
                                  onBlur={() => setFocusedGapIndex((curr) => (curr === gap.index ? null : curr))}
                                  onClick={() => applyMutationResult(updateGapDelta(axisState, gap.index, stepTenths(gap.delta, -1)))}
                                >
                                  −
                                </button>
                                <span className={styles.gapPrefix} aria-hidden="true">
                                  {isTie ? "=" : "Δ"}
                                </span>
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  disabled={saving}
                                  autoComplete="off"
                                  aria-label={`${upperName} 与 ${lowerName} 分差`}
                                  aria-invalid={isEditingGap ? activeEdit.invalid : false}
                                  className={styles.deltaInput}
                                  value={isEditingGap ? activeEdit.text : formatDimension(gap.delta)}
                                  onFocus={(event) => {
                                    setFocusedGapIndex(gap.index);
                                    setActiveEdit({
                                      kind: "gap",
                                      index: gap.index,
                                      text: formatDimension(gap.delta),
                                      invalid: false,
                                      dirty: false,
                                    });
                                    event.currentTarget.select();
                                  }}
                                  onChange={(event) =>
                                    setActiveEdit({
                                      kind: "gap",
                                      index: gap.index,
                                      text: event.target.value,
                                      invalid: false,
                                      dirty: true,
                                    })
                                  }
                                  onKeyDown={(event) => {
                                    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                                      event.preventDefault();
                                      const parsed = parseAxisNumber(
                                        isEditingGap ? activeEdit.text : formatDimension(gap.delta),
                                      );
                                      const base = parsed ?? gap.delta;
                                      const stepped = stepTenths(base, event.key === "ArrowUp" ? 1 : -1);
                                      commitGapEdit(gap.index, formatDimension(stepped), false);
                                    } else if (event.key === "Enter") {
                                      event.preventDefault();
                                      commitGapEdit(
                                        gap.index,
                                        isEditingGap ? activeEdit.text : formatDimension(gap.delta),
                                        false,
                                      );
                                    } else if (event.key === "Escape") {
                                      event.preventDefault();
                                      setActiveEdit(null);
                                      setInputError("");
                                      event.currentTarget.blur();
                                    }
                                  }}
                                  onBlur={() => {
                                    setFocusedGapIndex((curr) => (curr === gap.index ? null : curr));
                                    if (isEditingGap && (activeEdit.dirty || activeEdit.invalid)) {
                                      commitGapEdit(gap.index, activeEdit.text, true);
                                    } else if (isEditingGap) {
                                      setActiveEdit(null);
                                    }
                                  }}
                                />
                                <button
                                  type="button"
                                  className={styles.deltaStep}
                                  disabled={saving}
                                  aria-label={`增大 ${upperName} 与 ${lowerName} 分差`}
                                  onFocus={() => setFocusedGapIndex(gap.index)}
                                  onBlur={() => setFocusedGapIndex((curr) => (curr === gap.index ? null : curr))}
                                  onClick={() => applyMutationResult(updateGapDelta(axisState, gap.index, stepTenths(gap.delta, 1)))}
                                >
                                  +
                                </button>
                                {rippleSide ? (
                                  <span className={styles.rippleArrow} aria-hidden="true">
                                    {rippleSide === "up" ? "↑" : "↓"}
                                  </span>
                                ) : null}
                              </div>
                              {isGapDrop ? (
                                <span className={styles.gapPreviewTag}>
                                  {gap.delta >= 0.2
                                    ? `中位 · ${formatDimension(previewPlacementScore(betweenTarget, axisState, dimension.baselineMax))}`
                                    : `并入上方 · 同分 ${formatDimension(axisState.scores[gap.upperSlug])}`}
                                </span>
                              ) : null}
                            </div>
                          );
                        })() : null}
                      </div>
                    );
                  })}

                  <div
                    className={`${styles.edgeZone} ${dropKey === "bottom" ? styles.edgeZoneActive : ""}`}
                    onDragOver={(event) => {
                      if (!draggingSlug || saving) return;
                      if (isSelfDrop(draggingSlug, { kind: "bottom" }, axisState)) return;
                      event.preventDefault();
                      setDropTarget({ kind: "bottom" });
                    }}
                    onDragLeave={(event) => {
                      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                        setDropTarget((curr) => (curr?.kind === "bottom" ? null : curr));
                      }
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      const slug = event.dataTransfer.getData("text/plain") || draggingSlug || undefined;
                      handleDropToTarget({ kind: "bottom" }, slug);
                    }}
                  >
                    <span>
                      {dropKey === "bottom"
                        ? `置底 · ${formatDimension(previewPlacementScore({ kind: "bottom" }, axisState, dimension.baselineMax))}`
                        : ""}
                    </span>
                  </div>
                </>
              )}
            </div>
          </section>

          <aside className={styles.dock} aria-label="模型池与排行预览">
            <section
              className={`${styles.dockPanel} ${poolDropActive ? styles.dockPanelActive : ""}`}
              onDragOver={(event) => {
                if (!draggingSlug || saving || axisState.scores[draggingSlug] == null) return;
                event.preventDefault();
                setPoolDropActive(true);
              }}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                  setPoolDropActive(false);
                }
              }}
              onDrop={(event) => {
                event.preventDefault();
                setPoolDropActive(false);
                const slug = event.dataTransfer.getData("text/plain") || draggingSlug;
                setDraggingSlug(null);
                setDropTarget(null);
                if (!slug || saving || axisState.scores[slug] == null) return;
                pushState(removeModelFromAxis(axisState, slug, false));
              }}
            >
              <div className={styles.dockHead}>
                <h2 className={styles.dockTitle}>待入轴模型池</h2>
                <span className={styles.dockMeta}>
                  {unratedModels.length + skippedModels.length} 项
                </span>
              </div>

              <div className={styles.poolGroup}>
                <div className={styles.poolGroupTitle}>未评分 ({unratedModels.length})</div>
                {unratedModels.length === 0 ? (
                  <div className={styles.emptyPool}>全部非跳过模型已入轴</div>
                ) : (
                  <ul className={styles.poolList}>
                    {unratedModels.map((model) => (
                      <li
                        key={model.slug}
                        draggable={!saving}
                        onDragStart={(event) => {
                          if (saving) return;
                          event.dataTransfer.effectAllowed = "move";
                          event.dataTransfer.setData("text/plain", model.slug);
                          setDraggingSlug(model.slug);
                        }}
                        onDragEnd={() => {
                          setDraggingSlug(null);
                          setDropTarget(null);
                        }}
                        className={styles.poolItem}
                      >
                        <div className={styles.poolInfo}>
                          <div className={styles.poolName}>{model.name}</div>
                          <div className={styles.poolSub}>
                            {model.vendor || "—"}
                            {model.hidden ? " · 隐藏" : ""}
                          </div>
                        </div>
                        <div className={styles.poolActions}>
                          <IconButton
                            className={styles.axisIconBtn}
                            disabled={saving}
                            label={`将 ${model.name} 置入标尺轴`}
                            onClick={() => handleQuickAdd(model.slug)}
                          >
                            <Icon name="plus" size={14} />
                          </IconButton>
                          <IconButton
                            className={styles.axisIconBtn}
                            disabled={saving}
                            label={`将 ${model.name} 标为跳过`}
                            onClick={() => pushState(removeModelFromAxis(axisState, model.slug, true))}
                          >
                            <Icon name="skip" size={14} />
                          </IconButton>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {skippedModels.length > 0 ? (
                <div className={styles.poolGroup}>
                  <div className={styles.poolGroupTitle}>已跳过 ({skippedModels.length})</div>
                  <ul className={styles.poolList}>
                    {skippedModels.map((model) => {
                      const retained = baseline[model.slug]?.value;
                      return (
                        <li
                          key={model.slug}
                          draggable={!saving}
                          onDragStart={(event) => {
                            if (saving) return;
                            event.dataTransfer.effectAllowed = "move";
                            event.dataTransfer.setData("text/plain", model.slug);
                            setDraggingSlug(model.slug);
                          }}
                          onDragEnd={() => {
                            setDraggingSlug(null);
                            setDropTarget(null);
                          }}
                          className={styles.poolItem}
                        >
                          <div className={styles.poolInfo}>
                            <div className={styles.poolName}>{model.name}</div>
                            <div className={styles.poolSub}>
                              {model.vendor || "—"}
                              {retained != null ? ` · 保留 ${formatDimension(retained)}` : ""}
                            </div>
                          </div>
                          <div className={styles.poolActions}>
                            <IconButton
                              className={styles.axisIconBtn}
                              disabled={saving}
                              label={`取消跳过 ${model.name}`}
                              onClick={() => pushState(unskipModel(axisState, baseline, model.slug, modelMeta))}
                            >
                              <Icon name="skipOff" size={14} />
                            </IconButton>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : null}
            </section>

            <section className={styles.dockPanel}>
              <div className={styles.dockHead}>
                <h2 className={styles.dockTitle}>综合排行实时预览</h2>
                <span className={styles.dockMeta}>
                  {dimension.weight === 0
                    ? "权重 0 · 不参与综合分"
                    : `跳过中位 ${preview.skipMedian.toFixed(1)}`}
                </span>
              </div>

              {dimension.weight === 0 ? (
                <div className={styles.emptyPool}>权重 0 · 不参与综合分</div>
              ) : (
                <ul className={styles.previewList}>
                  {visiblePreviewRows.map((row) => {
                    const scoreChanged = row.scoreDelta != null && Math.abs(row.scoreDelta) >= 0.005;
                    const rankChanged = row.rankDelta != null && row.rankDelta !== 0;
                    return (
                      <li key={row.slug} className={styles.previewRow}>
                        <span className={styles.previewRank}>
                          {row.afterRank != null ? `#${row.afterRank}` : "—"}
                        </span>
                        <span className={styles.previewName}>{row.name}</span>
                        <span className={styles.previewScore}>{formatScore(row.afterScore)}</span>
                        <span
                          className={`${styles.previewDelta} ${
                            rankChanged
                              ? row.rankDelta! > 0
                                ? styles.rankUp
                                : styles.rankDown
                              : scoreChanged
                                ? row.scoreDelta! > 0
                                  ? styles.rankUp
                                  : styles.rankDown
                                : ""
                          }`}
                        >
                          {rankChanged && scoreChanged
                            ? `${row.rankDelta! > 0 ? `↑${row.rankDelta}` : `↓${Math.abs(row.rankDelta!)}`} ${row.scoreDelta! > 0 ? "+" : ""}${row.scoreDelta!.toFixed(2)}`
                            : rankChanged
                              ? row.rankDelta! > 0
                                ? `↑${row.rankDelta}`
                                : `↓${Math.abs(row.rankDelta!)}`
                              : scoreChanged
                                ? `${row.scoreDelta! > 0 ? "+" : ""}${row.scoreDelta!.toFixed(2)}`
                                : "—"}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </aside>
        </div>
      </div>

      <div className={styles.editBar} role="region" aria-label="标尺轴保存栏">
        <div className={`shell ${styles.editBarInner}`}>
          <div className={styles.editStatus} aria-live="polite">
            <span className={styles.editCount}>
              {savedCount > 0 && dirty
                ? `已保存 ${savedCount} 项 / 剩余 ${changes.length} 项待保存`
                : `${changes.length} 项改动待保存`}
            </span>
            {inputError || saveError ? (
              <span className={styles.editError} role="alert">
                {inputError || saveError}
              </span>
            ) : null}
          </div>
          <div className={styles.editActions}>
            <IconButton
              className={styles.axisIconBtn}
              label="撤销"
              disabled={saving || past.length === 0}
              onClick={handleUndo}
            >
              <Icon name="undo" size={14} />
            </IconButton>
            <IconButton
              className={styles.axisIconBtn}
              label="重做"
              disabled={saving || future.length === 0}
              onClick={handleRedo}
            >
              <Icon name="redo" size={14} />
            </IconButton>
            <Button compact disabled={saving || !dirty} onClick={() => void handleReset()}>
              重置
            </Button>
            <Button variant="primary" disabled={saving || !dirty} onClick={() => void save()}>
              {saving ? "保存中…" : "保存评分"}
            </Button>
          </div>
        </div>
      </div>
    </>
  );
}
