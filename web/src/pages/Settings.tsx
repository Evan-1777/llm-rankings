import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ApiError, api, errorMessage } from "../api/client";
import type { Dimension, EditionSummary, ModelSummary } from "../api/types";
import { Button, IconButton } from "../components/Button";
import { useConfirm } from "../components/Confirm";
import { CopyEditionDialog } from "../components/CopyEditionDialog";
import { DimensionDialog } from "../components/DimensionDialog";
import { EditionDialog } from "../components/EditionDialog";
import { EditionSwitcher } from "../components/EditionSwitcher";
import { Icon } from "../components/Icons";
import { ModelDialog } from "../components/ModelDialog";
import { PageHeading } from "../components/PageHeading";
import { EmptyState, ErrorState, PageLoading } from "../components/States";
import { useToast } from "../components/Toast";
import ui from "../components/ui.module.css";
import { boardColumns, formatEditionPolicySummary } from "../domain/ranking";
import { useAsyncData } from "../hooks/useAsyncData";
import { monthKicker } from "../lib/format";
import { useDocumentTitle } from "../lib/useDocumentTitle";
import { useDisplayPreferences } from "../preferences/DisplayPreferences";
import { useSession } from "../session/SessionProvider";
import styles from "./Settings.module.css";
import { moveVisibleOrder } from "./dimensionOrder";

type Tab = "editions" | "dimensions" | "models" | "data" | "display";

const tabLabels: Record<Tab, string> = {
  editions: "期次",
  dimensions: "维度",
  models: "模型",
  data: "数据",
  display: "显示",
};

const tabOrder: Tab[] = ["editions", "dimensions", "models", "data", "display"];

function formatBaseline(value: number): string {
  return Number.isFinite(value) ? String(value) : "—";
}

function baselineMeta(dimension: Dimension): string {
  if (dimension.textMode) return "基准不适用";
  const configured = dimension.baselineMax != null ? `基准 ${formatBaseline(dimension.baselineMax)}（固定）` : "";
  if (dimension.archivedAt) return configured || "自动";
  if (configured) return configured;
  const effective = dimension.effectiveBaselineMax;
  return effective == null ? "自动 · —" : `自动 · ${formatBaseline(effective)}`;
}

function resolveTab(raw: string | null): Tab {
  return raw === "dimensions" || raw === "models" || raw === "data" || raw === "display" ? raw : "editions";
}

type DragScope = "editions" | "dimensions";

export function Settings() {
  useDocumentTitle("设置");
  const [params, setParams] = useSearchParams();
  const editionParam = params.get("edition")?.trim() || undefined;

  const [orderBusy, setOrderBusy] = useState(false);
  const orderLock = useRef(false);
  const pendingOrderReload = useRef(false);

  const { data, loading, error, reload } = useAsyncData(
    async (signal) => {
      const [editionsRes, modelsRes] = await Promise.all([api.editions(signal), api.models(true, signal)]);
      const editionList = editionsRes.editions;
      const matched = editionParam ? editionList.find((e) => e.slug === editionParam) : undefined;
      const targetSlug = matched?.slug ?? editionsRes.defaultEditionSlug ?? editionList[0]?.slug;
      const dimsRes = targetSlug
        ? await api.dimensions(true, signal, targetSlug)
        : { edition: null, dimensions: [] as Dimension[] };
      if (pendingOrderReload.current) {
        pendingOrderReload.current = false;
        orderLock.current = false;
        setOrderBusy(false);
      }
      return {
        editions: editionList,
        defaultEditionSlug: editionsRes.defaultEditionSlug,
        activeDimensionEditionSlug: targetSlug ?? null,
        dimensions: dimsRes.dimensions,
        models: modelsRes.models,
      };
    },
    [editionParam],
  );

  const session = useSession();
  const {
    dimensionScoreEmphasis,
    setDimensionScoreEmphasis,
    scorePercentageMode,
    scorePercentageMaxMode,
    setScorePercentageMode,
    setScorePercentageMaxMode,
    maintenanceMode,
    setMaintenanceMode,
    readError,
    retrying,
    retryRead,
    loading: displayLoading,
    saving: displaySaving,
  } = useDisplayPreferences();
  const navigate = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();

  const [showArchived, setShowArchived] = useState(false);
  const [editionOpen, setEditionOpen] = useState(false);
  const [editionEdit, setEditionEdit] = useState<EditionSummary | null>(null);
  const [copySource, setCopySource] = useState<EditionSummary | null>(null);
  const [dimensionOpen, setDimensionOpen] = useState(false);
  const [dimensionEdit, setDimensionEdit] = useState<Dimension | null>(null);
  const [modelOpen, setModelOpen] = useState(false);
  const [modelEdit, setModelEdit] = useState<ModelSummary | null>(null);
  const [exporting, setExporting] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkName, setBulkName] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [newGroupFor, setNewGroupFor] = useState<number | null>(null);
  const [newGroupName, setNewGroupName] = useState("");

  const [drag, setDrag] = useState<{ scope: DragScope; id: number; over: number | null } | null>(null);
  const dragRef = useRef<{
    scope: DragScope;
    pointerId: number;
    id: number;
    from: number;
    over: number | null;
    y: number;
    raf: number | null;
  } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const handlesRef = useRef(new Map<string, HTMLButtonElement>());
  const tabRefs = useRef(new Map<Tab, HTMLButtonElement>());
  const pendingFocus = useRef<string | null>(null);

  const tab = resolveTab(params.get("tab"));
  const editions = data?.editions ?? [];
  const activeDimEditionSlug = data?.activeDimensionEditionSlug ?? null;
  const dimensions = data?.dimensions ?? [];
  const models = data?.models ?? [];
  const activeModels = models.filter((model) => !model.archivedAt);
  const archivedModels = models.filter((model) => model.archivedAt);
  const activeDimensions = dimensions.filter((dimension) => !dimension.archivedAt);
  const archivedDimensions = dimensions.filter((dimension) => dimension.archivedAt);
  const visibleDimensions = showArchived ? dimensions : activeDimensions;
  const totalScores = models.reduce((sum, model) => sum + model.scoreCount, 0);
  const totalEditionDimensions = editions.reduce((sum, item) => sum + item.dimensionCount, 0);
  const totalWeight = activeDimensions.reduce((sum, dimension) => sum + dimension.weight, 0);
  const visibleKey = visibleDimensions.map((dimension) => dimension.id).join(",");

  const groupNames = useMemo(() => {
    const names: string[] = [];
    for (const dimension of dimensions) {
      const name = dimension.groupName.trim();
      if (name && !names.includes(name)) names.push(name);
    }
    return names;
  }, [dimensions]);

  const groupColors = useMemo(() => {
    const map = new Map<string, string>();
    for (const group of boardColumns(dimensions.filter((dimension) => !dimension.archivedAt)).groups) {
      map.set(group.name, group.color);
    }
    return map;
  }, [dimensions]);

  const setTab = (next: Tab) => {
    const nextParams = new URLSearchParams(params);
    if (next === "editions") nextParams.delete("tab");
    else nextParams.set("tab", next);
    setParams(nextParams);
  };

  const selectDimEdition = (slug: string) => {
    setSelected(new Set());
    const nextParams = new URLSearchParams(params);
    nextParams.set("edition", slug);
    setParams(nextParams);
  };

  const moveTab = (event: React.KeyboardEvent<HTMLButtonElement>, current: Tab) => {
    const index = tabOrder.indexOf(current);
    let next: Tab | undefined;
    if (event.key === "ArrowRight") next = tabOrder[(index + 1) % tabOrder.length];
    else if (event.key === "ArrowLeft") next = tabOrder[(index - 1 + tabOrder.length) % tabOrder.length];
    else if (event.key === "Home") next = tabOrder[0];
    else if (event.key === "End") next = tabOrder[tabOrder.length - 1];
    if (!next) return;
    event.preventDefault();
    setTab(next);
    tabRefs.current.get(next)?.focus();
  };

  const refreshAll = () => {
    reload();
    void session.refresh();
  };

  const stopAutoScroll = () => {
    const current = dragRef.current;
    if (current?.raf != null) {
      cancelAnimationFrame(current.raf);
      current.raf = null;
    }
  };

  const endDrag = () => {
    stopAutoScroll();
    dragRef.current = null;
    setDrag(null);
  };

  const targetIndexAt = (y: number, scope: DragScope): number | null => {
    const list = listRef.current;
    if (!list) return null;
    const bounds = list.getBoundingClientRect();
    if (y < bounds.top || y > bounds.bottom) return null;
    const selector = scope === "editions" ? "[data-edition-row]" : "[data-dim-row]";
    const rows = Array.from(list.querySelectorAll<HTMLElement>(selector));
    if (rows.length === 0) return null;
    for (let index = 0; index < rows.length; index += 1) {
      const rect = rows[index].getBoundingClientRect();
      if (y < rect.top + rect.height / 2) return index;
    }
    return rows.length - 1;
  };

  const updateTarget = () => {
    const current = dragRef.current;
    if (!current) return;
    const over = targetIndexAt(current.y, current.scope);
    if (over === current.over) return;
    current.over = over;
    setDrag({ scope: current.scope, id: current.id, over });
  };

  const autoScroll = () => {
    const current = dragRef.current;
    if (!current || current.raf != null) return;
    const step = () => {
      const active = dragRef.current;
      if (!active) return;
      let delta = 0;
      if (active.y < 48) delta = -Math.min(20, (48 - active.y) / 2 + 4);
      else if (active.y > window.innerHeight - 48) delta = Math.min(20, (active.y - (window.innerHeight - 48)) / 2 + 4);
      if (delta === 0) {
        active.raf = null;
        return;
      }
      const before = window.scrollY;
      window.scrollBy(0, delta);
      if (window.scrollY === before) {
        active.raf = null;
        return;
      }
      updateTarget();
      active.raf = requestAnimationFrame(step);
    };
    current.raf = requestAnimationFrame(step);
  };

  const saveOrder = async (scope: DragScope, ids: number[], focusId?: number) => {
    if (orderLock.current) return;
    if (scope === "dimensions" && !activeDimEditionSlug) return;
    orderLock.current = true;
    setOrderBusy(true);
    try {
      if (scope === "editions") {
        await api.reorderEditions(ids);
        toast("期次顺序已保存");
      } else {
        await api.reorderDimensions(activeDimEditionSlug!, ids);
        toast("维度顺序已保存");
      }
      if (focusId != null) pendingFocus.current = `${scope}:${focusId}`;
      pendingOrderReload.current = true;
      reload();
      void session.refresh();
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        toast("列表已变化，已重新加载", "error");
        pendingOrderReload.current = true;
        reload();
        return;
      }
      orderLock.current = false;
      setOrderBusy(false);
      toast(errorMessage(caught), "error");
    }
  };

  const beginDrag = (scope: DragScope, event: React.PointerEvent<HTMLButtonElement>, id: number, index: number) => {
    if (orderBusy || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { scope, pointerId: event.pointerId, id, from: index, over: index, y: event.clientY, raf: null };
    setDrag({ scope, id, over: index });
    autoScroll();
  };

  const moveDrag = (event: React.PointerEvent<HTMLButtonElement>) => {
    const current = dragRef.current;
    if (!current || current.pointerId !== event.pointerId) return;
    current.y = event.clientY;
    updateTarget();
    autoScroll();
  };

  const finishDrag = (event: React.PointerEvent<HTMLButtonElement>) => {
    const current = dragRef.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const { scope, from, over } = current;
    endDrag();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (over == null || over === from) return;
    if (scope === "editions") {
      const ids = editions.map((item) => item.id);
      const order = moveVisibleOrder(ids, ids, from, over);
      if (order) void saveOrder("editions", order);
    } else {
      const order = moveVisibleOrder(dimensions.map((item) => item.id), visibleDimensions.map((item) => item.id), from, over);
      if (order) void saveOrder("dimensions", order);
    }
  };

  const handleOrderKey = (scope: DragScope, event: React.KeyboardEvent<HTMLButtonElement>, id: number, index: number) => {
    if (event.key === "Escape" && dragRef.current) {
      event.preventDefault();
      endDrag();
      return;
    }
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    if (orderBusy) return;
    const total = scope === "editions" ? editions.length : visibleDimensions.length;
    const to = event.key === "ArrowUp" ? index - 1 : index + 1;
    if (to < 0 || to >= total) return;
    if (scope === "editions") {
      const ids = editions.map((item) => item.id);
      const order = moveVisibleOrder(ids, ids, index, to);
      if (order) void saveOrder("editions", order, id);
    } else {
      const order = moveVisibleOrder(dimensions.map((item) => item.id), visibleDimensions.map((item) => item.id), index, to);
      if (order) void saveOrder("dimensions", order, id);
    }
  };

  useEffect(() => {
    if (dragRef.current) endDrag();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleKey, showArchived, tab]);

  useEffect(() => {
    if (!data) return;
    const key = pendingFocus.current;
    if (!key) return;
    handlesRef.current.get(key)?.focus();
    pendingFocus.current = null;
  }, [data]);

  useEffect(
    () => () => {
      const current = dragRef.current;
      if (current?.raf != null) cancelAnimationFrame(current.raf);
      dragRef.current = null;
    },
    [],
  );

  const toggleSelected = (id: number) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const assignGroup = async (ids: number[], name: string) => {
    if (ids.length === 0 || bulkBusy) return;
    const groupName = name.trim() === "" ? null : name.trim();
    setBulkBusy(true);
    let submitted = 0;
    let failed = 0;
    for (const id of ids) {
      try {
        await api.updateDimension(id, { groupName });
        submitted += 1;
      } catch (caught) {
        failed += 1;
        if (failed === 1) toast(errorMessage(caught), "error");
      }
    }
    setBulkBusy(false);
    setSelected(new Set());
    if (failed === 0) toast(groupName == null ? "已移出分组" : `已分配到「${groupName}」`);
    else toast(`已提交 ${submitted}/${ids.length}，失败项可重试`, "error");
    refreshAll();
  };

  const toggleEditionPublished = async (edition: EditionSummary) => {
    try {
      await api.updateEdition(edition.slug, { published: !edition.published });
      toast(edition.published ? "已撤回为草稿" : "期次已公开");
      refreshAll();
    } catch (caught) {
      toast(errorMessage(caught), "error");
    }
  };

  const toggleEditionDefault = async (edition: EditionSummary) => {
    if (!edition.published) return;
    try {
      await api.updateEdition(edition.slug, { isDefault: !edition.isDefault });
      toast(edition.isDefault ? "已取消默认标记" : `已将「${edition.name}」设为默认公开期`);
      refreshAll();
    } catch (caught) {
      toast(errorMessage(caught), "error");
    }
  };

  const deleteEdition = async (edition: EditionSummary) => {
    const confirmed = await confirm({
      title: `永久删除期次「${edition.name}」？`,
      body: `将永久清除该期的 ${edition.dimensionCount} 个维度与全部评分/跳过/文字记录，不会删除全局模型库中的模型。`,
      confirmLabel: "永久删除",
      danger: true,
    });
    if (!confirmed) return;
    try {
      await api.deleteEdition(edition.slug);
      toast("期次已删除");
      if (editionParam === edition.slug) {
        const nextParams = new URLSearchParams(params);
        nextParams.delete("edition");
        setParams(nextParams);
      }
      refreshAll();
    } catch (caught) {
      toast(errorMessage(caught), "error");
    }
  };

  const openNewDimension = () => {
    setDimensionEdit(null);
    setDimensionOpen(true);
  };

  const openDimension = (dimension: Dimension) => {
    setDimensionEdit(dimension);
    setDimensionOpen(true);
  };

  const archiveDimension = async (dimension: Dimension) => {
    try {
      await api.setDimensionArchived(dimension.id, !dimension.archivedAt);
      toast(dimension.archivedAt ? "维度已恢复" : "维度已归档");
      refreshAll();
    } catch (caught) {
      toast(errorMessage(caught), "error");
    }
  };

  const deleteDimension = async (dimension: Dimension) => {
    const confirmed = await confirm({
      title: `删除维度「${dimension.name}」？`,
      body: "该维度的全部评分会一并删除，且无法恢复。",
      confirmLabel: "永久删除",
      danger: true,
    });
    if (!confirmed) return;
    try {
      await api.deleteDimension(dimension.id);
      toast("维度已删除");
      refreshAll();
    } catch (caught) {
      toast(errorMessage(caught), "error");
    }
  };

  const openNewModel = () => {
    setModelEdit(null);
    setModelOpen(true);
  };

  const openModel = (model: ModelSummary) => {
    setModelEdit(model);
    setModelOpen(true);
  };

  const deleteModel = async (model: ModelSummary) => {
    const confirmed = await confirm({
      title: `删除模型「${model.name}」？`,
      body: "该模型及其在全部期次中的评分与文字记录会被永久删除，无法恢复。",
      confirmLabel: "永久删除",
      danger: true,
    });
    if (!confirmed) return;
    try {
      await api.deleteModel(model.slug);
      toast("模型已删除");
      refreshAll();
    } catch (caught) {
      toast(errorMessage(caught), "error");
    }
  };

  const archiveModel = async (model: ModelSummary) => {
    try {
      await api.setModelArchived(model.slug, !model.archivedAt);
      toast(model.archivedAt ? "模型已恢复" : "模型已归档");
      refreshAll();
    } catch (caught) {
      toast(errorMessage(caught), "error");
    }
  };

  const exportJSON = async () => {
    setExporting(true);
    try {
      const response = await fetch("/api/export", { credentials: "same-origin" });
      if (response.status === 401) {
        window.dispatchEvent(new Event("llmrank:unauthorized"));
        toast("会话已过期，请重新登录", "error");
        return;
      }
      if (!response.ok) throw new Error("导出失败");
      const blob = await response.blob();
      const disposition = response.headers.get("Content-Disposition") ?? "";
      const match = disposition.match(/filename=([^;]+)/);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = match?.[1]?.replaceAll('"', "").trim() || `llm-rank-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      toast("导出已开始");
    } catch (caught) {
      toast(errorMessage(caught), "error");
    } finally {
      setExporting(false);
    }
  };

  let panel: ReactNode;
  if (loading && !data) {
    panel = <PageLoading label="正在加载设置" />;
  } else if (error) {
    panel = <ErrorState error={error} onRetry={reload} />;
  } else if (tab === "editions") {
    panel = (
      <section role="tabpanel" id="panel-editions" aria-labelledby="tab-editions" className={styles.panel}>
        <div className={styles.panelHead}>
          <div className={styles.panelIntro}>
            <p className={ui.sectionLabel}>期次</p>
            <span className={ui.sectionMeta}>
              {editions.filter((e) => e.published).length} 公开 / {editions.filter((e) => !e.published).length} 草稿
            </span>
          </div>
          <Button
            variant="primary"
            onClick={() => {
              setEditionEdit(null);
              setEditionOpen(true);
            }}
          >
            <Icon name="plus" size={14} />
            新建期次
          </Button>
        </div>

        {editions.length === 0 ? (
          <EmptyState title="尚未创建期次" text="新建首个期次，或直接复制已有期次快速开新期。">
            <Button
              variant="primary"
              onClick={() => {
                setEditionEdit(null);
                setEditionOpen(true);
              }}
            >
              新建第一个期次
            </Button>
          </EmptyState>
        ) : (
          <div className={styles.list} ref={listRef}>
            <div className={`${styles.listHead} ${styles.editionCols}`}>
              <span>#</span>
              <span>期次</span>
              <span>slug</span>
              <span>规模</span>
              <span>状态</span>
              <span className={styles.actionsHead}>操作</span>
            </div>
            {editions.map((edition, index) => {
              const isAutoDefault = !edition.isDefault && edition.slug === data?.defaultEditionSlug && edition.published;
              return (
                <div
                  key={edition.id}
                  data-edition-row
                  className={`${styles.editionRow} ${drag?.scope === "editions" && drag.id === edition.id ? styles.dragSource : ""} ${
                    drag?.scope === "editions" && drag.id !== edition.id && drag.over === index ? styles.dropTarget : ""
                  }`}
                >
                  <button
                    type="button"
                    className={styles.handle}
                    ref={(node) => {
                      if (node) handlesRef.current.set(`editions:${edition.id}`, node);
                      else handlesRef.current.delete(`editions:${edition.id}`);
                    }}
                    aria-label={`调整期次顺序：${edition.name}，使用上下方向键移动`}
                    aria-keyshortcuts="ArrowUp ArrowDown"
                    disabled={orderBusy}
                    onPointerDown={(event) => beginDrag("editions", event, edition.id, index)}
                    onPointerMove={moveDrag}
                    onPointerUp={finishDrag}
                    onPointerCancel={endDrag}
                    onLostPointerCapture={endDrag}
                    onKeyDown={(event) => handleOrderKey("editions", event, edition.id, index)}
                  >
                    <Icon name="grip" size={14} />
                    <span className={styles.handleIndex}>{String(index + 1).padStart(2, "0")}</span>
                  </button>
                  <div className={styles.nameBlock}>
                    <span className={styles.itemName}>{edition.name}</span>
                    <span className={styles.policyMeta}>{formatEditionPolicySummary(edition)}</span>
                    {edition.rankingNotes.trim() ? <span className={styles.itemMeta}>含榜单备注</span> : null}
                  </div>
                  <span className={styles.slug}>{edition.slug}</span>
                  <span className={styles.scoreCount}>
                    {edition.dimensionCount} 维 / {edition.modelCount} 模
                  </span>
                  <span className={styles.status}>
                    {edition.published ? (
                      <span className={styles.statusLive}>公开</span>
                    ) : (
                      <span className={`${styles.statusTag} ${styles.statusIdle}`}>草稿</span>
                    )}
                    {edition.isDefault ? (
                      <span className={`${styles.statusTag}`} style={{ marginLeft: 6 }}>
                        默认
                      </span>
                    ) : isAutoDefault ? (
                      <span className={`${styles.statusTag} ${styles.statusIdle}`} style={{ marginLeft: 6 }}>
                        自动默认
                      </span>
                    ) : null}
                  </span>
                  <div className={styles.rowActions}>
                    <button
                      type="button"
                      className={`${styles.editionActionText} ${edition.published ? styles.editionActionActive : ""}`}
                      onClick={() => void toggleEditionPublished(edition)}
                    >
                      {edition.published ? "撤回草稿" : "公开"}
                    </button>
                    <button
                      type="button"
                      disabled={!edition.published}
                      className={`${styles.editionActionText} ${edition.isDefault ? styles.editionActionActive : ""}`}
                      onClick={() => void toggleEditionDefault(edition)}
                    >
                      {edition.isDefault ? "取消默认" : "设为默认"}
                    </button>
                    <button
                      type="button"
                      className={styles.editionActionText}
                      onClick={() => setCopySource(edition)}
                    >
                      复制
                    </button>
                    <IconButton
                      label={`编辑期次：${edition.name}`}
                      onClick={() => {
                        setEditionEdit(edition);
                        setEditionOpen(true);
                      }}
                    >
                      <Icon name="edit" />
                    </IconButton>
                    <IconButton
                      label={`删除期次：${edition.name}`}
                      danger
                      onClick={() => void deleteEdition(edition)}
                    >
                      <Icon name="trash" />
                    </IconButton>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    );
  } else if (tab === "dimensions") {
    panel = (
      <section role="tabpanel" id="panel-dimensions" aria-labelledby="tab-dimensions" className={styles.panel}>
        <div className={styles.panelHead}>
          <div className={styles.panelIntro}>
            <p className={ui.sectionLabel}>按期维度</p>
            <EditionSwitcher
              editions={editions}
              value={activeDimEditionSlug}
              onChange={selectDimEdition}
              showStatusTags
            />
            {activeDimEditionSlug ? (
              <>
                <span className={ui.sectionMeta}>
                  {activeDimensions.length} 启用 / {archivedDimensions.length} 归档
                </span>
                <label className={ui.checkboxRow}>
                  <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />
                  显示已归档
                </label>
              </>
            ) : null}
          </div>
          {activeDimEditionSlug ? (
            <Button variant="primary" onClick={openNewDimension}>
              <Icon name="plus" size={14} />
              新增维度
            </Button>
          ) : null}
        </div>

        {!activeDimEditionSlug ? (
          <EmptyState title="尚未创建期次" text="维度按期次隔离管理，请先在「期次」分区创建期次。">
            <Button variant="primary" onClick={() => setTab("editions")}>
              前往期次管理
            </Button>
          </EmptyState>
        ) : (
          <>
            {selected.size > 0 ? (
              <div className={styles.bulkBar}>
                <span className={styles.bulkNames}>
                  已选择 {selected.size} 个维度：
                  {dimensions
                    .filter((dimension) => selected.has(dimension.id))
                    .map((dimension) => dimension.name)
                    .join("、")}
                </span>
                <div className={styles.bulkActions}>
                  <input
                    className={styles.bulkInput}
                    value={bulkName}
                    maxLength={20}
                    list="dimension-groups"
                    placeholder="组名"
                    aria-label="批量组名"
                    onChange={(event) => setBulkName(event.target.value)}
                  />
                  <Button compact onClick={() => void assignGroup([...selected], bulkName)} disabled={bulkBusy || bulkName.trim() === ""}>
                    分配到组
                  </Button>
                  <Button compact onClick={() => void assignGroup([...selected], "")} disabled={bulkBusy}>
                    移出分组
                  </Button>
                  <Button compact onClick={() => setSelected(new Set())} disabled={bulkBusy}>
                    清除选择
                  </Button>
                </div>
              </div>
            ) : null}
            <datalist id="dimension-groups">
              {groupNames.map((group) => (
                <option key={group} value={group} />
              ))}
            </datalist>

            {visibleDimensions.length === 0 ? (
              <EmptyState title={archivedDimensions.length > 0 ? "没有启用的维度" : "本期尚未创建维度"} text="维度决定该期排行与评分工作台中的评分项。">
                <Button variant="primary" onClick={openNewDimension}>
                  创建第一个维度
                </Button>
              </EmptyState>
            ) : (
              <div className={styles.list} ref={listRef}>
                <div className={`${styles.listHead} ${styles.dimCols}`}>
                  <span />
                  <span>#</span>
                  <span>维度</span>
                  <span>权重</span>
                  <span>状态</span>
                  <span>维度组</span>
                  <span className={styles.actionsHead}>操作</span>
                </div>
                {visibleDimensions.map((dimension, index) => (
                  <div
                    className={`${styles.dimRow} ${dimension.archivedAt ? styles.archived : ""} ${
                      drag?.scope === "dimensions" && drag.id === dimension.id ? styles.dragSource : ""
                    } ${
                      drag?.scope === "dimensions" && drag.id !== dimension.id && drag.over === index ? styles.dropTarget : ""
                    }`}
                    data-dim-row
                    key={dimension.id}
                  >
                    <span className={styles.pickCell}>
                      <input
                        type="checkbox"
                        checked={selected.has(dimension.id)}
                        onChange={() => toggleSelected(dimension.id)}
                        aria-label={`选择 ${dimension.name}`}
                      />
                    </span>
                    <button
                      type="button"
                      className={styles.handle}
                      ref={(node) => {
                        if (node) handlesRef.current.set(`dimensions:${dimension.id}`, node);
                        else handlesRef.current.delete(`dimensions:${dimension.id}`);
                      }}
                      aria-label={`调整维度顺序：${dimension.name}，使用上下方向键移动`}
                      aria-keyshortcuts="ArrowUp ArrowDown"
                      disabled={orderBusy}
                      onPointerDown={(event) => beginDrag("dimensions", event, dimension.id, index)}
                      onPointerMove={moveDrag}
                      onPointerUp={finishDrag}
                      onPointerCancel={endDrag}
                      onLostPointerCapture={endDrag}
                      onKeyDown={(event) => handleOrderKey("dimensions", event, dimension.id, index)}
                    >
                      <Icon name="grip" size={14} />
                      <span className={styles.handleIndex}>{String(index + 1).padStart(2, "0")}</span>
                    </button>
                    <div className={styles.nameBlock}>
                      <span className={styles.itemName}>{dimension.name}</span>
                      {dimension.description ? <span className={styles.itemMeta}>{dimension.description}</span> : null}
                      <span className={styles.itemMeta}>{baselineMeta(dimension)}</span>
                    </div>
                    <span className={styles.weight}>{dimension.weight}</span>
                    <span className={styles.status}>
                      {dimension.archivedAt ? (
                        <span className={ui.tag}>已归档</span>
                      ) : dimension.textMode ? (
                        <span className={`${styles.statusTag} ${styles.statusIdle}`}>文字</span>
                      ) : dimension.weight === 0 ? (
                        <span className={`${styles.statusTag} ${styles.statusIdle}`}>不纳入</span>
                      ) : (
                        <span className={styles.statusLive}>参与排行</span>
                      )}
                    </span>
                    <span className={styles.groupCell}>
                      {!dimension.archivedAt && dimension.weight > 0 && !dimension.textMode ? (
                        newGroupFor === dimension.id ? (
                          <input
                            type="text"
                            className={styles.groupInput}
                            value={newGroupName}
                            maxLength={20}
                            autoFocus
                            placeholder="组名"
                            aria-label={`${dimension.name} 新组名`}
                            onChange={(event) => setNewGroupName(event.target.value)}
                            onBlur={(event) => {
                              const name = event.currentTarget.value.trim();
                              if (name !== "") void assignGroup([dimension.id], name);
                              setNewGroupFor(null);
                            }}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                event.currentTarget.blur();
                              } else if (event.key === "Escape") {
                                event.preventDefault();
                                event.currentTarget.value = "";
                                setNewGroupFor(null);
                              }
                            }}
                          />
                        ) : (
                          <>
                            <span
                              className={styles.groupSwatch}
                              style={{ background: groupColors.get(dimension.groupName) ?? "transparent" }}
                              aria-hidden="true"
                            />
                            <select
                              className={ui.select}
                              value={dimension.groupName}
                              disabled={bulkBusy}
                              aria-label={`${dimension.name} 维度组`}
                              onChange={(event) => {
                                if (event.target.value === "__new") {
                                  setNewGroupName("");
                                  setNewGroupFor(dimension.id);
                                  return;
                                }
                                void assignGroup([dimension.id], event.target.value);
                              }}
                            >
                              <option value="">不分组</option>
                              {groupNames.map((group) => (
                                <option key={group} value={group}>
                                  {group}
                                </option>
                              ))}
                              <option value="__new">+ 新建组名…</option>
                            </select>
                          </>
                        )
                      ) : (
                        <span className={styles.groupNone}>—</span>
                      )}
                    </span>
                    <div className={styles.rowActions}>
                      {!dimension.archivedAt ? (
                        <IconButton label={`编辑维度：${dimension.name}`} onClick={() => openDimension(dimension)}>
                          <Icon name="edit" />
                        </IconButton>
                      ) : null}
                      <IconButton
                        label={dimension.archivedAt ? `恢复维度：${dimension.name}` : `归档维度：${dimension.name}`}
                        onClick={() => void archiveDimension(dimension)}
                      >
                        <Icon name={dimension.archivedAt ? "restore" : "archive"} />
                      </IconButton>
                      <IconButton label={`删除维度：${dimension.name}`} danger onClick={() => void deleteDimension(dimension)}>
                        <Icon name="trash" />
                      </IconButton>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </section>
    );
  } else if (tab === "models") {
    panel = (
      <section role="tabpanel" id="panel-models" aria-labelledby="tab-models" className={styles.panel}>
        <div className={styles.panelHead}>
          <div className={styles.panelIntro}>
            <p className={ui.sectionLabel}>全局模型库</p>
            <span className={ui.sectionMeta}>
              {activeModels.length} 启用 / {archivedModels.length} 归档 · 隐藏与参评名单在工作台「本期模型」按期管理
            </span>
          </div>
          <Button variant="primary" onClick={openNewModel}>
            <Icon name="plus" size={14} />
            新增模型
          </Button>
        </div>

        {activeModels.length === 0 ? (
          <EmptyState
            title={archivedModels.length > 0 ? "没有启用的模型" : "尚未创建模型"}
            text="全局模型库跨期共享模型档案与评语；新建后可在工作台加入对应期次。"
          >
            <Button variant="primary" onClick={openNewModel}>
              {archivedModels.length > 0 ? "新增模型" : "创建第一个模型"}
            </Button>
          </EmptyState>
        ) : (
          <div className={styles.list}>
            <div className={`${styles.listHead} ${styles.modelCols}`}>
              <span>#</span>
              <span>模型</span>
              <span>slug</span>
              <span>参评期次</span>
              <span className={styles.actionsHead}>操作</span>
            </div>
            {activeModels.map((model, index) => (
              <div className={styles.modelRow} key={model.slug}>
                <span className={styles.index}>{String(index + 1).padStart(2, "0")}</span>
                <div className={styles.nameBlock}>
                  <span className={styles.nameLine}>
                    <span className={styles.itemName}>{model.name}</span>
                    {model.commentary?.trim() ? (
                      <span className={`${styles.statusTag} ${styles.statusIdle}`}>
                        {model.commentaryPublic ? "公开评语" : "私密评语"}
                      </span>
                    ) : null}
                  </span>
                  <span className={styles.itemMeta}>{model.vendor || "—"}</span>
                </div>
                <span className={styles.slug}>{model.slug}</span>
                <span className={styles.scoreCount}>{model.editionCount} 期</span>
                <div className={styles.rowActions}>
                  <IconButton label={`查看 ${model.name} 详情`} onClick={() => navigate(`/models/${model.slug}`)}>
                    <Icon name="arrowRight" />
                  </IconButton>
                  <IconButton label={`编辑模型：${model.name}`} onClick={() => openModel(model)}>
                    <Icon name="edit" />
                  </IconButton>
                  <IconButton label={`归档模型：${model.name}`} onClick={() => void archiveModel(model)}>
                    <Icon name="archive" />
                  </IconButton>
                  <IconButton label={`删除模型：${model.name}`} danger onClick={() => void deleteModel(model)}>
                    <Icon name="trash" />
                  </IconButton>
                </div>
              </div>
            ))}
          </div>
        )}

        {archivedModels.length > 0 ? (
          <section className={styles.archiveSection} aria-label="已归档模型">
            <div className={styles.archiveHead}>
              <p className={ui.sectionLabel}>已归档</p>
              <span className={ui.sectionMeta}>{archivedModels.length} 个模型</span>
            </div>
            <div className={styles.list}>
              {archivedModels.map((model) => (
                <div className={styles.archivedRow} key={model.slug}>
                  <div className={styles.nameBlock}>
                    <span className={styles.itemName}>{model.name}</span>
                    <span className={styles.itemMeta}>
                      {model.vendor || "—"}
                      {model.archivedAt ? ` · 归档于 ${new Date(model.archivedAt).toLocaleDateString("zh-CN")}` : ""}
                    </span>
                  </div>
                  <span className={styles.slug}>{model.slug}</span>
                  <div className={styles.rowActions}>
                    <IconButton label={`恢复模型：${model.name}`} onClick={() => void archiveModel(model)}>
                      <Icon name="restore" />
                    </IconButton>
                    <IconButton label={`删除模型：${model.name}`} danger onClick={() => void deleteModel(model)}>
                      <Icon name="trash" />
                    </IconButton>
                  </div>
                </div>
              ))}
            </div>
          </section>
        ) : null}
      </section>
    );
  } else if (tab === "display") {
    panel = (
      <section role="tabpanel" id="panel-display" aria-labelledby="tab-display" className={styles.panel}>
        <div className={styles.panelHead}>
          <div className={styles.panelIntro}>
            <p className={ui.sectionLabel}>显示</p>
            <span className={ui.sectionMeta}>全站显示口径与本机偏好（各期榜单备注请在「期次」内编辑）</span>
          </div>
        </div>
        {readError ? (
          <div className={styles.readError} role="alert">
            <p>站点设置读取失败，暂时无法保存。</p>
            <Button onClick={retryRead} disabled={retrying}>
              {retrying ? "正在重试" : "重新读取"}
            </Button>
          </div>
        ) : null}
        <label className={styles.preference}>
          <span className={styles.preferenceCopy}>
            <span className={styles.preferenceLabel}>百分比模式</span>
            <span className={styles.preferenceHint}>所有设备 · 综合分与维度分显示为百分比</span>
          </span>
          <span className={ui.checkboxRow}>
            <input
              type="checkbox"
              checked={scorePercentageMode}
              disabled={displayLoading || displaySaving || Boolean(readError)}
              onChange={(event) => void setScorePercentageMode(event.target.checked)}
            />
            {scorePercentageMode ? "开启" : "关闭"}
          </span>
        </label>
        <label className={styles.preference}>
          <span className={styles.preferenceCopy}>
            <span className={styles.preferenceLabel}>最高分占比</span>
            <span className={styles.preferenceHint}>
              {scorePercentageMode ? "所有设备 · 得分 ÷ 同项最高分 · 关闭时按分差（1%–100%）" : "所有设备 · 需先开启百分比模式"}
            </span>
          </span>
          <span className={ui.checkboxRow}>
            <input
              type="checkbox"
              checked={scorePercentageMaxMode}
              disabled={displayLoading || displaySaving || Boolean(readError) || !scorePercentageMode}
              onChange={(event) => void setScorePercentageMaxMode(event.target.checked)}
            />
            {scorePercentageMaxMode ? "开启" : "关闭"}
          </span>
        </label>
        <label className={styles.preference}>
          <span className={styles.preferenceCopy}>
            <span className={styles.preferenceLabel}>维护模式</span>
            <span className={styles.preferenceHint}>所有设备 · 未登录访客只显示维护页</span>
          </span>
          <span className={ui.checkboxRow}>
            <input
              type="checkbox"
              checked={maintenanceMode}
              disabled={displayLoading || displaySaving || Boolean(readError)}
              onChange={(event) => void setMaintenanceMode(event.target.checked)}
            />
            {maintenanceMode ? "开启" : "关闭"}
          </span>
        </label>
        <label className={styles.preference}>
          <span className={styles.preferenceCopy}>
            <span className={styles.preferenceLabel}>维度得分强调</span>
            <span className={styles.preferenceHint}>
              当前浏览器
              <span className={`${ui.legendSwatch} ${ui.legendLow}`} aria-hidden="true" />
              低分红 <span aria-hidden="true">→</span>
              <span className={`${ui.legendSwatch} ${ui.legendHigh}`} aria-hidden="true" />
              高分蓝
            </span>
          </span>
          <span className={ui.checkboxRow}>
            <input
              type="checkbox"
              checked={dimensionScoreEmphasis}
              onChange={(event) => setDimensionScoreEmphasis(event.target.checked)}
            />
            {dimensionScoreEmphasis ? "开启" : "关闭"}
          </span>
        </label>
      </section>
    );
  } else {
    panel = (
      <section role="tabpanel" id="panel-data" aria-labelledby="tab-data" className={styles.panel}>
        <div className={styles.panelHead}>
          <div className={styles.panelIntro}>
            <p className={ui.sectionLabel}>数据</p>
            <span className={ui.sectionMeta}>全量多期 JSON 导出 / 仅管理员</span>
          </div>
        </div>
        <div className={styles.dataGrid}>
          <div>
            <span>期次</span>
            <strong>{editions.length}</strong>
          </div>
          <div>
            <span>全局模型</span>
            <strong>{models.length}</strong>
          </div>
          <div>
            <span>总维度</span>
            <strong>{totalEditionDimensions}</strong>
          </div>
        </div>
        <div className={styles.exportBox}>
          <div>
            <h2 className={styles.exportTitle}>导出全量多期 JSON</h2>
            <p className={styles.exportText}>
              导出格式 v2：包含全局模型库（含归档与评语备注）及全部期次的元数据、参评名单、按期隐藏、维度、评分、跳过与文字记录。
            </p>
          </div>
          <Button variant="primary" onClick={() => void exportJSON()} disabled={exporting}>
            <Icon name="download" size={14} />
            {exporting ? "导出中…" : "导出全量多期 JSON"}
          </Button>
        </div>
        <p className={styles.backupNote}>数据库文件位于服务端 DB_PATH，完整备份以数据卷为准。</p>
      </section>
    );
  }

  return (
    <div className="shell page-enter">
      <PageHeading kicker={monthKicker(session.now, "设置")} title="设置">
        <div className={ui.stats}>
          <div className={ui.statsTop}>
            <span>{editions.length} 个期次</span>
            <span>{activeModels.length} 个模型</span>
          </div>
          <div className={ui.statsBottom}>
            <span>权重合计 {totalWeight}</span>
            <span>{totalScores} 条评分</span>
          </div>
        </div>
      </PageHeading>

      <nav className={styles.tabs} role="tablist" aria-label="设置分区">
        {tabOrder.map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            id={`tab-${key}`}
            ref={(node) => {
              if (node) tabRefs.current.set(key, node);
              else tabRefs.current.delete(key);
            }}
            aria-selected={tab === key}
            aria-controls={`panel-${key}`}
            tabIndex={tab === key ? 0 : -1}
            className={`${styles.tab} ${tab === key ? styles.activeTab : ""}`}
            onClick={() => setTab(key)}
            onKeyDown={(event) => moveTab(event, key)}
          >
            {tabLabels[key]}
          </button>
        ))}
      </nav>

      {panel}

      <EditionDialog
        open={editionOpen}
        edition={editionEdit}
        onClose={() => setEditionOpen(false)}
        onSaved={(slug) => {
          const nextParams = new URLSearchParams(params);
          nextParams.set("edition", slug);
          setParams(nextParams);
          refreshAll();
        }}
      />
      <CopyEditionDialog
        open={copySource != null}
        source={copySource}
        onClose={() => setCopySource(null)}
        onSaved={(slug) => {
          const nextParams = new URLSearchParams(params);
          nextParams.set("edition", slug);
          setParams(nextParams);
          refreshAll();
        }}
      />
      {activeDimEditionSlug ? (
        <DimensionDialog
          open={dimensionOpen}
          editionSlug={activeDimEditionSlug}
          dimension={dimensionEdit}
          groups={groupNames}
          onClose={() => setDimensionOpen(false)}
          onSaved={refreshAll}
        />
      ) : null}
      <ModelDialog
        open={modelOpen}
        model={modelEdit}
        models={activeModels}
        onClose={() => setModelOpen(false)}
        onSaved={refreshAll}
      />

      <p className={styles.footerNote}>
        期次、维度与模型的永久删除不可恢复。需要留存时先导出全量多期 JSON。 <Link to="/">返回排行</Link>
      </p>
    </div>
  );
}
