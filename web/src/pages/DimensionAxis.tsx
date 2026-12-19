import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useBlocker, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, errorMessage } from "../api/client";
import { AxisInspector } from "../components/AxisInspector";
import { Button, IconButton } from "../components/Button";
import { useConfirm } from "../components/Confirm";
import { HorizontalAxisCanvas, type PoolDragState } from "../components/HorizontalAxisCanvas";
import { Icon } from "../components/Icons";
import { PageHeading } from "../components/PageHeading";
import { EmptyState, ErrorState, PageLoading } from "../components/States";
import { useToast } from "../components/Toast";
import {
  collectAxisChanges,
  commitAxisChange,
  createAxisState,
  placeModelAtScore,
  placeModelOnAxis,
  previewDimensionImpact,
  removeModelFromAxis,
  toggleAnchor,
  unskipModel,
  type AxisDropTarget,
  type AxisModelMeta,
  type AxisState,
} from "../domain/axisEdit";
import type { QuickEditCell } from "../domain/quickEdit";
import { formatDimension, formatScore, formatSkipRefLabel } from "../domain/ranking";
import { useAsyncData } from "../hooks/useAsyncData";
import { useDocumentTitle } from "../lib/useDocumentTitle";
import { useSession } from "../session/SessionProvider";
import styles from "./DimensionAxis.module.css";

const MAX_HISTORY = 50;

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

export function DimensionAxis() {
  const { dimensionId } = useParams<{ dimensionId: string }>();
  const [searchParams] = useSearchParams();
  const editionParam = searchParams.get("edition")?.trim() || undefined;
  const navigate = useNavigate();
  const confirm = useConfirm();
  const toast = useToast();
  const session = useSession();

  const numericDimId = Number(dimensionId);

  const { data, loading, error, reload } = useAsyncData(
    (signal) => api.rankings(true, signal, editionParam, editionParam ? undefined : numericDimId),
    [editionParam, numericDimId],
  );

  const activeEditionSlug = data?.edition?.slug ?? editionParam;
  const dimension = useMemo(
    () => data?.dimensions.find((item) => item.id === numericDimId) ?? null,
    [data, numericDimId],
  );

  useDocumentTitle(dimension ? `${dimension.name} · 标尺轴评分` : "标尺轴评分");

  const [history, setHistory] = useState<AxisHistory>({ axis: EMPTY_AXIS, past: [], future: [] });
  const [baseline, setBaseline] = useState<Record<string, QuickEditCell>>({});
  const [saving, setSaving] = useState(false);
  const [savedCount, setSavedCount] = useState(0);
  const [saveError, setSaveError] = useState("");
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [hoveredSlug, setHoveredSlug] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<{ slug: string; nonce: number } | null>(null);

  const [poolDrag, setPoolDrag] = useState<PoolDragState | null>(null);
  const poolPointerRef = useRef<{ slug: string; startX: number; startY: number; active: boolean } | null>(
    null,
  );
  const poolDropTargetRef = useRef<{ slug: string; score: number } | null>(null);

  const axisRef = useRef<AxisState>(EMPTY_AXIS);
  const modelMetaRef = useRef<AxisModelMeta>({});
  const sessionRef = useRef(0);
  const aliveRef = useRef(true);
  const promptOpen = useRef(false);

  const { axis: axisState, past, future } = history;
  axisRef.current = axisState;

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
    setSaveError("");
    setSaving(false);
    setSavedCount(0);
    setSelectedSlug(null);
    setHoveredSlug(null);
    setFocusRequest(null);
    setPoolDrag(null);
  }, [data, dimension, loading]);

  const models = data?.models ?? [];
  const dimensions = data?.dimensions ?? [];

  const modelBySlug = useMemo(() => {
    const map: Record<string, (typeof models)[number]> = {};
    for (const model of models) map[model.slug] = model;
    return map;
  }, [models]);

  const modelMeta = useMemo(
    () => Object.fromEntries(models.map((m) => [m.slug, { name: m.name, slug: m.slug }])),
    [models],
  );
  modelMetaRef.current = modelMeta;

  const retainedSkippedMax = useMemo(() => {
    if (!dimension) return null;
    const key = String(dimension.id);
    let max = -1;
    for (const model of models) {
      if (!axisState.skips[model.slug]) continue;
      const value = model.scores[key];
      if (value != null && Number.isFinite(value) && value >= 0 && value > max) max = value;
    }
    return max >= 0 ? max : null;
  }, [axisState.skips, dimension, models]);

  const preview = useMemo(() => {
    if (!dimension || models.length === 0) {
      return { rows: [], bySlug: {}, skipMedian: null, unratedValue: null, effectiveBaselineMax: dimension?.effectiveBaselineMax ?? null };
    }
    return previewDimensionImpact(models, dimensions, dimension.id, axisState, data?.edition);
  }, [axisState, data?.edition, dimension, dimensions, models]);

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
    setSaveError("");
  }, []);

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
    setSelectedSlug(null);
    setSaveError("");
  }, [baseline, changes.length, confirm, data, dimension, dirty, models, saving]);

  // Global keyboard Undo/Redo and Escape deselect outside text inputs.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (saving) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.key === "Escape" && selectedSlug != null) {
        setSelectedSlug(null);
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
  }, [handleRedo, handleUndo, saving, selectedSlug]);

  // Global Pointer tracking when dragging a model from the unrated/skipped pool onto the canvas.
  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const pending = poolPointerRef.current;
      if (!pending) return;
      const dist = Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY);
      if (!pending.active && dist < 5) return;
      pending.active = true;
      setPoolDrag({
        slug: pending.slug,
        clientX: event.clientX,
        clientY: event.clientY,
        shiftKey: event.shiftKey,
      });
    };
    const onUp = () => {
      if (!poolPointerRef.current) return;
      const wasActive = poolPointerRef.current.active;
      poolPointerRef.current = null;
      setPoolDrag(null);
      const drop = wasActive ? poolDropTargetRef.current : null;
      poolDropTargetRef.current = null;
      if (drop) {
        pushState(placeModelAtScore(axisRef.current, drop.slug, drop.score, modelMetaRef.current));
        setSelectedSlug(drop.slug);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [pushState]);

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

  const handleQuickAdd = (slug: string) => {
    if (!dimension || saving) return;
    const target: AxisDropTarget = axisState.order.length === 0 ? { kind: "empty" } : { kind: "bottom" };
    pushState(placeModelOnAxis(axisState, slug, target, dimension.baselineMax, modelMeta));
    setSelectedSlug(slug);
  };

  const startPoolPointer = (slug: string, event: React.PointerEvent, requireDirectTouch = false) => {
    if (saving || event.button !== 0) return;
    if (requireDirectTouch || event.pointerType === "mouse") {
      if (event.pointerType === "mouse") event.preventDefault();
      poolPointerRef.current = { slug, startX: event.clientX, startY: event.clientY, active: false };
    }
  };

  if (loading && !data) {
    return (
      <div className="shell page-enter">
        <PageLoading label="正在加载横向标尺轴" />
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

  const workbenchHref = activeEditionSlug
    ? `/workbench?edition=${encodeURIComponent(activeEditionSlug)}`
    : "/workbench";

  if (!data || !dimension) {
    return (
      <div className="shell page-enter">
        <PageHeading kicker="工作台 / 维度" title="维度不存在" />
        <EmptyState title="未找到可评分的数值维度" text="该维度可能已归档、为文字维度或已被移除。">
          <Button variant="primary" onClick={() => navigate(workbenchHref)}>
            返回工作台
          </Button>
        </EmptyState>
      </div>
    );
  }

  const baselineLabel =
    dimension.baselineMax != null
      ? `固定基准 ${formatDimension(dimension.baselineMax)}`
      : `自动基准 ${formatDimension(preview.effectiveBaselineMax)}`;
  const kicker = [dimension.groupName || null, `权重 ${dimension.weight}`, baselineLabel]
    .filter(Boolean)
    .join(" / ");

  const axisRanks: Record<string, number> = {};
  for (let i = 0; i < axisState.order.length; i += 1) {
    const prevSlug = i > 0 ? axisState.order[i - 1] : null;
    const currSlug = axisState.order[i];
    if (prevSlug != null && axisState.scores[prevSlug] === axisState.scores[currSlug]) {
      axisRanks[currSlug] = axisRanks[prevSlug];
    } else {
      axisRanks[currSlug] = i + 1;
    }
  }

  const visiblePreviewRows = preview.rows.filter((row) => !row.hidden);

  return (
    <>
      <div className={`shell page-enter ${styles.page}`}>
        <div className={styles.topNav}>
          <div className={styles.navLeft}>
            <Button compact onClick={() => navigate(workbenchHref)}>
              <Icon name="arrowLeft" size={14} />
              评分工作台
            </Button>
            {data.edition ? (
              <span className={styles.editionBadge}>
                <span>{data.edition.name}</span>
                {!data.edition.published ? <span className={styles.draftTag}>草稿</span> : null}
              </span>
            ) : null}
          </div>
          <div className={styles.dimSwitch}>
            <label htmlFor="axis-dim-select" className={styles.dimSelectLabel}>
              切换维度
            </label>
            <select
              id="axis-dim-select"
              className={styles.dimSelect}
              value={String(dimension.id)}
              disabled={saving}
              onChange={(event) => {
                const suffix = activeEditionSlug ? `?edition=${encodeURIComponent(activeEditionSlug)}` : "";
                navigate(`/workbench/dimensions/${event.target.value}${suffix}`);
              }}
            >
              {dimensions.map((item) => (
                <option key={item.id} value={String(item.id)}>
                  {item.name}（权重 {item.weight}）
                </option>
              ))}
            </select>
          </div>
        </div>

        <PageHeading
          kicker={kicker}
          title={dimension.name}
          className={styles.pageHead}
          titleClassName={styles.title}
        >
          <div className="masthead-ledger" aria-label="维度入轴概览">
            <div>
              <span>已入轴</span>
              <strong>{axisState.order.length}</strong>
            </div>
            <div>
              <span>未评分</span>
              <strong>{unratedModels.length}</strong>
            </div>
            <div>
              <span>已跳过</span>
              <strong>{skippedModels.length}</strong>
            </div>
            <div>
              <span>模型总数</span>
              <strong>{models.length}</strong>
            </div>
          </div>
        </PageHeading>

        <HorizontalAxisCanvas
          axisState={axisState}
          modelBySlug={modelBySlug}
          modelMeta={modelMeta}
          effectiveBaselineMax={preview.effectiveBaselineMax}
          configuredBaselineMax={dimension.baselineMax}
          retainedSkippedMax={retainedSkippedMax}
          skipMedian={preview.skipMedian}
          imputation={data?.edition}
          saving={saving}
          selectedSlug={selectedSlug}
          hoveredSlug={hoveredSlug}
          focusRequest={focusRequest}
          poolDrag={poolDrag}
          onSelectSlug={setSelectedSlug}
          onHoverSlug={setHoveredSlug}
          onCommitAxis={pushState}
          poolDropTargetRef={poolDropTargetRef}
        />

        <AxisInspector
          axisState={axisState}
          selectedSlug={selectedSlug}
          axisRank={selectedSlug ? axisRanks[selectedSlug] ?? null : null}
          modelBySlug={modelBySlug}
          modelMeta={modelMeta}
          effectiveBaselineMax={preview.effectiveBaselineMax}
          configuredBaselineMax={dimension.baselineMax}
          saving={saving}
          onApplyState={pushState}
          onToggleAnchor={(slug) => pushState(toggleAnchor(axisState, slug))}
          onMarkSkip={(slug) => {
            pushState(removeModelFromAxis(axisState, slug, true));
            setSelectedSlug(null);
          }}
          onRemoveFromAxis={(slug) => {
            pushState(removeModelFromAxis(axisState, slug, false));
            setSelectedSlug(null);
          }}
          onClose={() => setSelectedSlug(null)}
        />

        <div className={styles.lowerGrid}>
          <section className={styles.dockPanel} aria-label="待入轴模型池">
            <div className={styles.dockHead}>
              <h2 className={styles.dockTitle}>待入轴模型池</h2>
              <span className={styles.dockMeta}>{unratedModels.length + skippedModels.length} 项</span>
            </div>

            <div className={styles.poolGroup}>
              <div className={styles.poolGroupTitle}>未评分 ({unratedModels.length})</div>
              {unratedModels.length === 0 ? (
                <div className={styles.emptyPool}>全部非跳过模型已入轴</div>
              ) : (
                <ul className={styles.poolList}>
                  {unratedModels.map((model) => (
                    <li key={model.slug} className={styles.poolItem}>
                      <div
                        className={styles.poolDragSurface}
                        onPointerDown={(event) => startPoolPointer(model.slug, event)}
                      >
                        <span
                          className={styles.poolGrip}
                          onPointerDown={(event) => {
                            event.stopPropagation();
                            startPoolPointer(model.slug, event, true);
                          }}
                          aria-hidden="true"
                        >
                          <Icon name="grip" size={14} />
                        </span>
                        <div className={styles.poolInfo}>
                          <div className={styles.poolName}>{model.name}</div>
                          <div className={styles.poolSub}>
                            {model.vendor || "—"}
                            {model.hidden ? " · 本期隐藏" : ""}
                          </div>
                        </div>
                      </div>
                      <div className={styles.poolActions}>
                        <IconButton
                          className={styles.axisIconBtn}
                          disabled={saving}
                          label={`将 ${model.name} 置入数轴`}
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
                      <li key={model.slug} className={styles.poolItem}>
                        <div
                          className={styles.poolDragSurface}
                          onPointerDown={(event) => startPoolPointer(model.slug, event)}
                        >
                          <span
                            className={styles.poolGrip}
                            onPointerDown={(event) => {
                              event.stopPropagation();
                              startPoolPointer(model.slug, event, true);
                            }}
                            aria-hidden="true"
                          >
                            <Icon name="grip" size={14} />
                          </span>
                          <div className={styles.poolInfo}>
                            <div className={styles.poolName}>{model.name}</div>
                            <div className={styles.poolSub}>
                              {model.vendor || "—"}
                              {retained != null ? ` · 保留 ${formatDimension(retained)}` : ""}
                            </div>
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

          <section className={styles.dockPanel} aria-label="综合排行实时预览">
            <div className={styles.dockHead}>
              <h2 className={styles.dockTitle}>综合排行实时预览</h2>
              <span className={styles.dockMeta}>
                {dimension.weight === 0
                  ? "权重 0 · 不参与综合分"
                  : preview.skipMedian == null
                    ? "Skip 不计入"
                    : `${formatSkipRefLabel(data?.edition)} ${preview.skipMedian.toFixed(1)}`}
              </span>
            </div>

            {dimension.weight === 0 ? (
              <div className={styles.emptyPool}>权重 0 · 不参与综合分</div>
            ) : (
              <ul className={styles.previewList}>
                {visiblePreviewRows.map((row) => {
                  const scoreChanged = row.scoreDelta != null && Math.abs(row.scoreDelta) >= 0.005;
                  const rankChanged = row.rankDelta != null && row.rankDelta !== 0;
                  const onAxis = axisState.scores[row.slug] != null;
                  const active = hoveredSlug === row.slug || selectedSlug === row.slug;
                  return (
                    <li key={row.slug}>
                      <button
                        type="button"
                        className={[
                          styles.previewRow,
                          onAxis ? styles.previewRowInteractive : "",
                          active ? styles.previewRowActive : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        onMouseEnter={() => {
                          if (onAxis) setHoveredSlug(row.slug);
                        }}
                        onMouseLeave={() => setHoveredSlug((curr) => (curr === row.slug ? null : curr))}
                        onClick={() => {
                          if (!onAxis) return;
                          setSelectedSlug(row.slug);
                          setFocusRequest((curr) => ({ slug: row.slug, nonce: (curr?.nonce ?? 0) + 1 }));
                        }}
                      >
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
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      </div>

      {poolDrag ? (
        <div
          className={styles.poolDragGhost}
          style={{ left: poolDrag.clientX, top: poolDrag.clientY }}
        >
          {modelBySlug[poolDrag.slug]?.name ?? poolDrag.slug}
        </div>
      ) : null}

      <div className={styles.editBar} role="region" aria-label="标尺轴保存栏">
        <div className={`shell ${styles.editBarInner}`}>
          <div className={styles.editStatus} aria-live="polite">
            <span className={styles.editCount}>
              {savedCount > 0 && dirty
                ? `已保存 ${savedCount} 项 / 剩余 ${changes.length} 项待保存`
                : `${changes.length} 项改动待保存`}
            </span>
            {saveError ? (
              <span className={styles.editError} role="alert">
                {saveError}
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
