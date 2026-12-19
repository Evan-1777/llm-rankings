import { useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, errorMessage } from "../api/client";
import type { Dimension, EditionSummary, ModelSummary } from "../api/types";
import { useConfirm } from "../components/Confirm";
import { CopyEditionDialog } from "../components/CopyEditionDialog";
import { DimensionDialog } from "../components/DimensionDialog";
import { EditionDialog } from "../components/EditionDialog";
import { ModelDialog } from "../components/ModelDialog";
import { PageHeading } from "../components/PageHeading";
import { ErrorState, PageLoading } from "../components/States";
import { useToast } from "../components/Toast";
import { boardColumns } from "../domain/ranking";
import { useAsyncData } from "../hooks/useAsyncData";
import { useOrderDrag, type OrderDragScope } from "../hooks/useOrderDrag";
import { monthKicker } from "../lib/format";
import { useDocumentTitle } from "../lib/useDocumentTitle";
import { useSession } from "../session/SessionProvider";
import styles from "./Settings.module.css";
import { SettingsDataTab } from "./settings/SettingsDataTab";
import { SettingsDimensionsTab } from "./settings/SettingsDimensionsTab";
import { SettingsDisplayTab } from "./settings/SettingsDisplayTab";
import { SettingsEditionsTab } from "./settings/SettingsEditionsTab";
import { SettingsModelsTab } from "./settings/SettingsModelsTab";

type Tab = "editions" | "dimensions" | "models" | "data" | "display";

const tabLabels: Record<Tab, string> = {
  editions: "期次",
  dimensions: "维度",
  models: "模型",
  data: "数据",
  display: "显示",
};

const tabOrder: Tab[] = ["editions", "dimensions", "models", "data", "display"];

const rowSelectorByScope: Record<OrderDragScope, string> = {
  editions: "[data-edition-row]",
  dimensions: "[data-dim-row]",
};

const orderSuccessMessage: Record<OrderDragScope, string> = {
  editions: "期次顺序已保存",
  dimensions: "维度顺序已保存",
};

function resolveTab(raw: string | null): Tab {
  return raw === "dimensions" || raw === "models" || raw === "data" || raw === "display" ? raw : "editions";
}

export function Settings() {
  useDocumentTitle("设置");
  const [params, setParams] = useSearchParams();
  const editionParam = params.get("edition")?.trim() || undefined;
  const session = useSession();
  const toast = useToast();
  const confirm = useConfirm();

  const { data, loading, error, reload } = useAsyncData(
    async (signal) => {
      const [editionsRes, modelsRes] = await Promise.all([api.editions(signal), api.models(true, signal)]);
      const editionList = editionsRes.editions;
      const matched = editionParam ? editionList.find((e) => e.slug === editionParam) : undefined;
      const targetSlug = matched?.slug ?? editionsRes.defaultEditionSlug ?? editionList[0]?.slug;
      const dimsRes = targetSlug
        ? await api.dimensions(true, signal, targetSlug)
        : { edition: null, dimensions: [] as Dimension[] };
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
  const [bulkBusy, setBulkBusy] = useState(false);
  const tabRefs = useRef(new Map<Tab, HTMLButtonElement>());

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
  const visibleKey = `${tab}:${showArchived}:${visibleDimensions.map((d) => d.id).join(",")}`;

  const refreshAll = () => {
    reload();
    void session.refresh();
  };

  const orderDrag = useOrderDrag({
    rowSelectorByScope,
    successMessage: orderSuccessMessage,
    resetKey: visibleKey,
    dataToken: data,
    onReload: refreshAll,
    onSave: async (scope, ids) => {
      if (scope === "editions") await api.reorderEditions(ids);
      else if (activeDimEditionSlug) await api.reorderDimensions(activeDimEditionSlug, ids);
    },
  });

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

  const runAction = async (action: () => Promise<unknown>, successText: string) => {
    try {
      await action();
      toast(successText);
      refreshAll();
    } catch (caught) {
      toast(errorMessage(caught), "error");
    }
  };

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

  const deleteEdition = async (edition: EditionSummary) => {
    const confirmed = await confirm({
      title: `永久删除期次「${edition.name}」？`,
      body: `将永久清除该期的 ${edition.dimensionCount} 个维度与全部评分/跳过/文字记录，不会删除全局模型库中的模型。`,
      confirmLabel: "永久删除",
      danger: true,
    });
    if (!confirmed) return;
    await runAction(async () => {
      await api.deleteEdition(edition.slug);
      if (editionParam === edition.slug) {
        const nextParams = new URLSearchParams(params);
        nextParams.delete("edition");
        setParams(nextParams);
      }
    }, "期次已删除");
  };

  const deleteDimension = async (dimension: Dimension) => {
    const confirmed = await confirm({
      title: `删除维度「${dimension.name}」？`,
      body: "该维度的全部评分会一并删除，且无法恢复。",
      confirmLabel: "永久删除",
      danger: true,
    });
    if (!confirmed) return;
    await runAction(() => api.deleteDimension(dimension.id), "维度已删除");
  };

  const deleteModel = async (model: ModelSummary) => {
    const confirmed = await confirm({
      title: `删除模型「${model.name}」？`,
      body: "该模型及其在全部期次中的评分与文字记录会被永久删除，无法恢复。",
      confirmLabel: "永久删除",
      danger: true,
    });
    if (!confirmed) return;
    await runAction(() => api.deleteModel(model.slug), "模型已删除");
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

  const onEditionSaved = (slug: string) => {
    const nextParams = new URLSearchParams(params);
    nextParams.set("edition", slug);
    setParams(nextParams);
    refreshAll();
  };

  let panel: ReactNode;
  if (loading && !data) {
    panel = <PageLoading label="正在加载设置" />;
  } else if (error) {
    panel = <ErrorState error={error} onRetry={reload} />;
  } else if (tab === "editions") {
    panel = (
      <SettingsEditionsTab
        editions={editions}
        defaultEditionSlug={data?.defaultEditionSlug ?? null}
        listRef={orderDrag.listRef}
        drag={orderDrag.drag}
        orderBusy={orderDrag.orderBusy}
        bindHandle={orderDrag.bindHandle}
        beginDrag={orderDrag.beginDrag}
        moveDrag={orderDrag.moveDrag}
        finishDrag={orderDrag.finishDrag}
        endDrag={orderDrag.endDrag}
        handleOrderKey={orderDrag.handleOrderKey}
        onNew={() => { setEditionEdit(null); setEditionOpen(true); }}
        onEdit={(edition) => { setEditionEdit(edition); setEditionOpen(true); }}
        onCopy={setCopySource}
        onTogglePublished={(edition) =>
          void runAction(() => api.updateEdition(edition.slug, { published: !edition.published }), edition.published ? "已撤回为草稿" : "期次已公开")
        }
        onToggleDefault={(edition) => {
          if (!edition.published) return;
          void runAction(
            () => api.updateEdition(edition.slug, { isDefault: !edition.isDefault }),
            edition.isDefault ? "已取消默认标记" : `已将「${edition.name}」设为默认公开期`,
          );
        }}
        onDelete={(edition) => void deleteEdition(edition)}
      />
    );
  } else if (tab === "dimensions") {
    panel = (
      <SettingsDimensionsTab
        editions={editions}
        activeDimEditionSlug={activeDimEditionSlug}
        dimensions={dimensions}
        visibleDimensions={visibleDimensions}
        activeCount={activeDimensions.length}
        archivedCount={archivedDimensions.length}
        showArchived={showArchived}
        onShowArchivedChange={setShowArchived}
        onSelectEdition={selectDimEdition}
        onGoEditions={() => setTab("editions")}
        groupNames={groupNames}
        groupColors={groupColors}
        selected={selected}
        onToggleSelected={toggleSelected}
        onClearSelected={() => setSelected(new Set())}
        bulkBusy={bulkBusy}
        onAssignGroup={(ids, name) => void assignGroup(ids, name)}
        listRef={orderDrag.listRef}
        drag={orderDrag.drag}
        orderBusy={orderDrag.orderBusy}
        bindHandle={orderDrag.bindHandle}
        beginDrag={orderDrag.beginDrag}
        moveDrag={orderDrag.moveDrag}
        finishDrag={orderDrag.finishDrag}
        endDrag={orderDrag.endDrag}
        handleOrderKey={orderDrag.handleOrderKey}
        onNew={() => { setDimensionEdit(null); setDimensionOpen(true); }}
        onEdit={(dimension) => { setDimensionEdit(dimension); setDimensionOpen(true); }}
        onArchive={(dimension) =>
          void runAction(() => api.setDimensionArchived(dimension.id, !dimension.archivedAt), dimension.archivedAt ? "维度已恢复" : "维度已归档")
        }
        onDelete={(dimension) => void deleteDimension(dimension)}
      />
    );
  } else if (tab === "models") {
    panel = (
      <SettingsModelsTab
        activeModels={activeModels}
        archivedModels={archivedModels}
        onNew={() => { setModelEdit(null); setModelOpen(true); }}
        onEdit={(model) => { setModelEdit(model); setModelOpen(true); }}
        onArchive={(model) =>
          void runAction(() => api.setModelArchived(model.slug, !model.archivedAt), model.archivedAt ? "模型已恢复" : "模型已归档")
        }
        onDelete={(model) => void deleteModel(model)}
      />
    );
  } else if (tab === "display") {
    panel = <SettingsDisplayTab />;
  } else {
    panel = (
      <SettingsDataTab
        editionCount={editions.length}
        modelCount={models.length}
        totalEditionDimensions={totalEditionDimensions}
        exporting={exporting}
        onExport={() => void exportJSON()}
      />
    );
  }

  const tabCounts: Partial<Record<Tab, number>> = {
    editions: editions.length,
    dimensions: activeDimensions.length,
    models: activeModels.length,
  };

  return (
    <div className="shell page-enter">
      <PageHeading
        kicker={monthKicker(session.now, "设置")}
        title="设置"
        className={styles.pageHead}
        titleClassName={styles.title}
      >
        <div className="masthead-ledger" aria-label="站点数据概览">
          <div>
            <span>期次</span>
            <strong>{editions.length}</strong>
          </div>
          <div>
            <span>模型</span>
            <strong>{activeModels.length}</strong>
          </div>
          <div>
            <span>权重合计</span>
            <strong>{totalWeight}</strong>
          </div>
          <div>
            <span>评分记录</span>
            <strong>{totalScores}</strong>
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
            <span>{tabLabels[key]}</span>
            {tabCounts[key] != null ? (
              <span className={styles.tabCount}>{tabCounts[key]}</span>
            ) : null}
          </button>
        ))}
      </nav>

      {panel}

      <EditionDialog open={editionOpen} edition={editionEdit} onClose={() => setEditionOpen(false)} onSaved={onEditionSaved} />
      <CopyEditionDialog open={copySource != null} source={copySource} onClose={() => setCopySource(null)} onSaved={onEditionSaved} />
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
      <ModelDialog open={modelOpen} model={modelEdit} models={activeModels} onClose={() => setModelOpen(false)} onSaved={refreshAll} />

      <p className={styles.footerNote}>
        期次、维度与模型的永久删除不可恢复。需要留存时先导出全量多期 JSON。 <Link to="/">返回排行</Link>
      </p>
    </div>
  );
}
