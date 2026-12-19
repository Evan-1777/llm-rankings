import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useBlocker, useNavigate, useSearchParams } from "react-router-dom";
import { ApiError, api, errorMessage } from "../api/client";
import type { RankingModel } from "../api/types";
import { Button } from "../components/Button";
import { useConfirm } from "../components/Confirm";
import { EditionModelsDialog } from "../components/EditionModelsDialog";
import { EditionSwitcher } from "../components/EditionSwitcher";
import { Icon } from "../components/Icons";
import { ModelDialog } from "../components/ModelDialog";
import { PageHeading } from "../components/PageHeading";
import { ScoreDialog } from "../components/ScoreDialog";
import { SortButton } from "../components/SortButton";
import { EmptyState, ErrorState, PageLoading } from "../components/States";
import { useToast } from "../components/Toast";
import ui from "../components/ui.module.css";
import { formatDimension, formatScore, sortWorkbenchRows, type SortDir } from "../domain/ranking";
import {
  collectQuickEdit,
  commitQuickEdit,
  createQuickEdit,
  type QuickEditBaseline,
  type QuickEditDraft,
} from "../domain/quickEdit";
import { parseScoreInput } from "../domain/scoreInput";
import { useAsyncData } from "../hooks/useAsyncData";
import { monthKicker, rankLabel } from "../lib/format";
import { useDocumentTitle } from "../lib/useDocumentTitle";
import { useSession } from "../session/SessionProvider";
import styles from "./Workbench.module.css";

interface SortState {
  key: string;
  dir: SortDir;
}

const INITIAL_SORT: SortState = { key: "scored", dir: "asc" };

function nextDirection(key: string, current: SortState): SortDir {
  if (current.key === key) return current.dir === "asc" ? "desc" : "asc";
  return key === "score" || key.startsWith("dim-") ? "desc" : "asc";
}

export function Workbench() {
  useDocumentTitle("评分工作台");
  const [params, setParams] = useSearchParams();
  const editionParam = params.get("edition")?.trim() || undefined;
  const { data, loading, error, reload } = useAsyncData(
    (signal) => api.rankings(true, signal, editionParam),
    [editionParam],
  );
  const session = useSession();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const toast = useToast();
  const [scoreTarget, setScoreTarget] = useState<RankingModel | null>(null);
  const [modelOpen, setModelOpen] = useState(false);
  const [editionModelsOpen, setEditionModelsOpen] = useState(false);
  const [sort, setSort] = useState<SortState>(INITIAL_SORT);
  const [editing, setEditing] = useState(false);
  const [axisMode, setAxisMode] = useState(false);
  const [draft, setDraft] = useState<QuickEditDraft>({});
  const [baseline, setBaseline] = useState<QuickEditBaseline>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [savedCount, setSavedCount] = useState(0);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const promptOpen = useRef(false);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const activeEditionSlug = data?.edition?.slug ?? editionParam;
  const editionQuery = activeEditionSlug ? `?edition=${encodeURIComponent(activeEditionSlug)}` : "";
  const dimensions = data?.dimensions ?? [];
  const models = data?.models ?? [];
  const weightDimensions = useMemo(() => dimensions.filter((dimension) => dimension.weight > 0), [dimensions]);
  // The server owns the "rated" count so the board, the workbench and the
  // score dialog never drift apart on skipped dimensions.
  const rows = useMemo(() => sortWorkbenchRows(models, sort.key, sort.dir), [models, sort.key, sort.dir]);
  const plan = useMemo(() => collectQuickEdit(draft, baseline, dimensions), [draft, baseline, dimensions]);

  const scored = models.filter((model) => model.scoredCount > 0).length;
  const canQuickEdit = Boolean(data?.edition && models.length > 0 && dimensions.length > 0);
  const dirty = editing && plan.pendingCount > 0;

  const selectEdition = async (nextSlug: string) => {
    if (nextSlug === activeEditionSlug || saving) return;
    if (dirty) {
      const ok = await confirm({
        title: "切换期次并放弃未保存修改？",
        body: `快捷编辑还有 ${plan.pendingCount} 项修改尚未保存，切期后将丢失。`,
        confirmLabel: "切换并放弃",
        danger: true,
      });
      if (!ok) return;
    }
    setEditing(false);
    setAxisMode(false);
    setDraft({});
    setBaseline({});
    setSaveError("");
    setSavedCount(0);
    const next = new URLSearchParams(params);
    next.set("edition", nextSlug);
    setParams(next);
  };

  const refreshAll = () => {
    reload();
    void session.refresh();
  };

  const updateSort = (key: string) => {
    setSort((current) => ({ key, dir: nextDirection(key, current) }));
  };

  const startEditing = () => {
    setAxisMode(false);
    const next = createQuickEdit(models, dimensions);
    setDraft(next.draft);
    setBaseline(next.baseline);
    setSaveError("");
    setSavedCount(0);
    setEditing(true);
  };

  const focusToggle = () => {
    window.requestAnimationFrame(() => toggleRef.current?.focus());
  };

  const leaveEditing = () => {
    setEditing(false);
    setDraft({});
    setBaseline({});
    setSaveError("");
    setSavedCount(0);
    focusToggle();
  };

  const requestExit = async () => {
    if (saving) return;
    if (plan.pendingCount > 0) {
      const confirmed = await confirm({
        title: "放弃未保存的修改？",
        body:
          savedCount > 0
            ? `已保存 ${savedCount} 项，放弃剩余 ${plan.pendingCount} 项未提交的修改？`
            : `有 ${plan.pendingCount} 项修改尚未提交，放弃后不会保存。`,
        confirmLabel: "放弃并退出",
        danger: true,
      });
      if (!confirmed) return;
    }
    const committed = savedCount;
    leaveEditing();
    if (committed > 0) refreshAll();
  };

  const save = async () => {
    if (!editing || saving || plan.errors.length > 0 || plan.changes.length === 0) return;
    setSaving(true);
    setSaveError("");
    let nextBaseline = baseline;
    let applied = 0;
    try {
      for (const change of plan.changes) {
        if (!aliveRef.current) break;
        for (const action of change.actions) {
          if (action.kind === "score") await api.putScore(change.slug, change.dimensionId, action.value);
          else if (action.kind === "deleteScore") await api.deleteScore(change.slug, change.dimensionId);
          else if (action.kind === "skip") await api.putSkip(change.slug, change.dimensionId);
          else await api.deleteSkip(change.slug, change.dimensionId);
        }
        nextBaseline = commitQuickEdit(nextBaseline, change.slug, change.dimensionId, change.value, change.skip);
        applied += 1;
      }
      if (!aliveRef.current) return;
      toast("评分已保存");
      leaveEditing();
      refreshAll();
    } catch (caught) {
      if (!aliveRef.current) return;
      setBaseline(nextBaseline);
      setSavedCount((current) => current + applied);
      const remaining = plan.changes.length - applied;
      const message = errorMessage(caught);
      setSaveError(
        applied > 0
          ? `${message}；已保存 ${applied} 项 / 剩余 ${remaining} 项未提交（其中 1 项失败）`
          : message,
      );
    } finally {
      setSaving(false);
    }
  };

  const updateCell = (slug: string, dimensionId: number, value: string) => {
    setDraft((current) => ({
      ...current,
      [slug]: { ...current[slug], [String(dimensionId)]: value },
    }));
  };

  const blocker = useBlocker(dirty);

  useEffect(() => {
    if (blocker.state !== "blocked" || promptOpen.current) return;
    promptOpen.current = true;
    void confirm({
      title: "离开评分工作台？",
      body: saving
        ? "正在保存评分。已发出的请求会完成，剩余项不再提交。"
        : `快捷编辑还有 ${plan.pendingCount} 项修改尚未提交，离开后这些修改将丢失。`,
      confirmLabel: saving ? "仍要离开" : "放弃并离开",
      danger: true,
    }).then((confirmed) => {
      promptOpen.current = false;
      if (confirmed) blocker.proceed();
      else blocker.reset();
    });
  }, [blocker, confirm, plan.pendingCount, saving]);

  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  let content: ReactNode;
  if ((loading && !data) || session.loading) {
    content = <PageLoading label="正在加载工作台" />;
  } else if (error) {
    if (error instanceof ApiError && error.status === 404 && editionParam) {
      content = (
        <EmptyState title="期次不存在" text="请切换到已有期次继续评分。">
          <Button
            variant="primary"
            onClick={() => {
              const next = new URLSearchParams(params);
              next.delete("edition");
              setParams(next);
            }}
          >
            回到默认期次
          </Button>
        </EmptyState>
      );
    } else {
      content = <ErrorState error={error} onRetry={reload} />;
    }
  } else if (data && data.edition == null) {
    content = (
      <EmptyState title="尚未创建期次" text="先在设置中创建第一个榜单期次，再配置维度与参评模型。">
        <Button variant="primary" onClick={() => navigate("/settings?tab=editions")}>
          前往期次设置
        </Button>
      </EmptyState>
    );
  } else if (data && dimensions.length === 0) {
    content = (
      <EmptyState
        title="暂无参与评分的数值维度"
        text="本期尚未配置数值维度，在设置中新增或恢复维度后即可开始评分。"
      >
        <Button
          variant="primary"
          onClick={() =>
            navigate(`/settings?tab=dimensions${activeEditionSlug ? `&edition=${encodeURIComponent(activeEditionSlug)}` : ""}`)
          }
        >
          前往维度设置
        </Button>
      </EmptyState>
    );
  } else if (models.length === 0) {
    content = (
      <EmptyState title="本期尚无参评模型" text="从全局模型库加入已有模型，或直接新建模型进入本期。">
        <Button variant="primary" onClick={() => setEditionModelsOpen(true)}>
          选择本期模型
        </Button>
        <Button onClick={() => setModelOpen(true)}>新增模型</Button>
      </EmptyState>
    );
  } else {
    content = (
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <caption className="sr-only">评分工作台：模型与各维度分值</caption>
          <colgroup>
            <col className={styles.modelCol} />
            {dimensions.map((dimension) => (
              <col key={dimension.id} className={styles.dimCol} />
            ))}
            <col className={styles.scoreCol} />
            <col className={styles.rankCol} />
            <col className={styles.scoredCol} />
            {!editing ? <col className={styles.actionCol} /> : null}
          </colgroup>
          <thead>
            <tr>
              <th scope="col" aria-sort={sort.key === "model" ? (sort.dir === "asc" ? "ascending" : "descending") : undefined} className={styles.th}>
                <SortButton label="模型" active={sort.key === "model"} dir={sort.dir} onClick={() => updateSort("model")} />
              </th>
              {dimensions.map((dimension) => {
                const key = `dim-${dimension.id}`;
                if (axisMode) {
                  return (
                    <th key={dimension.id} scope="col" className={`${styles.th} ${styles.alignRight}`}>
                      <button
                        type="button"
                        className={styles.axisEntryBtn}
                        aria-label={`进入 ${dimension.name} 轴评分`}
                        onClick={() => navigate(`/workbench/dimensions/${dimension.id}${editionQuery}`)}
                      >
                        <span className={styles.axisEntryLabel}>
                          <Icon name="arrowRight" size={11} className={styles.axisEntryArrow} />
                          {dimension.name}
                        </span>
                        <span className={styles.axisEntrySub}>权重 {dimension.weight}</span>
                      </button>
                    </th>
                  );
                }
                return (
                  <th
                    key={dimension.id}
                    scope="col"
                    aria-sort={sort.key === key ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
                    className={`${styles.th} ${styles.alignRight}`}
                  >
                    <SortButton
                      label={dimension.name}
                      sub={`权重 ${dimension.weight}`}
                      active={sort.key === key}
                      dir={sort.dir}
                      align="right"
                      wrap
                      onClick={() => updateSort(key)}
                    />
                  </th>
                );
              })}
              <th scope="col" aria-sort={sort.key === "score" ? (sort.dir === "asc" ? "ascending" : "descending") : undefined} className={`${styles.th} ${styles.alignRight}`}>
                <SortButton label="综合分" active={sort.key === "score"} dir={sort.dir} align="right" onClick={() => updateSort("score")} />
              </th>
              <th scope="col" aria-sort={sort.key === "rank" ? (sort.dir === "asc" ? "ascending" : "descending") : undefined} className={styles.th}>
                <SortButton label="排名" active={sort.key === "rank"} dir={sort.dir} onClick={() => updateSort("rank")} />
              </th>
              <th scope="col" aria-sort={sort.key === "scored" ? (sort.dir === "asc" ? "ascending" : "descending") : undefined} className={styles.th}>
                <SortButton label="已评分" active={sort.key === "scored"} dir={sort.dir} onClick={() => updateSort("scored")} />
              </th>
              {!editing ? (
                <th scope="col" className={`${styles.th} ${styles.actionHead}`}>
                  <span className="sr-only">操作</span>
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {rows.map((model) => {
              return (
                <tr key={model.slug} className={`${styles.row} ${model.hidden ? styles.hiddenRow : ""}`}>
                  <td className={`${styles.td} ${styles.modelCell}`}>
                    <Link to={`/models/${model.slug}${editionQuery}`} className={styles.modelName}>
                      {model.name}
                    </Link>
                    <span className={styles.vendor}>{model.vendor || "—"}</span>
                  </td>
                  {dimensions.map((dimension) => {
                    const key = String(dimension.id);
                    const raw = draft[model.slug]?.[key] ?? "";
                    const cellError = editing
                      ? plan.errors.find((item) => item.slug === model.slug && item.dimensionId === dimension.id)
                      : undefined;
                    const parsed = editing ? parseScoreInput(raw) : null;
                    const base = baseline[model.slug]?.[key] ?? null;
                    const skipped = editing ? Boolean(parsed?.skip) : model.skips.includes(dimension.id);
                    const changed = editing
                      ? Boolean(parsed && !parsed.error && (parsed.skip !== Boolean(base?.skip) || parsed.value !== (base?.value ?? null)))
                      : false;
                    return (
                      <td
                        key={dimension.id}
                        className={`${styles.td} ${styles.dimCell} ${editing ? styles.editCell : ""}`}
                      >
                        {editing ? (
                          <input
                            type="text"
                            inputMode="decimal"
                            className={`${styles.cellInput} ${changed ? styles.inputDirty : ""} ${cellError ? styles.inputError : ""} ${skipped ? styles.inputSkipped : ""}`}
                            value={raw}
                            placeholder="—"
                            disabled={saving}
                            name={`${model.slug}-${dimension.id}`}
                            autoComplete="off"
                            aria-label={`${model.name} ${dimension.name}`}
                            aria-invalid={Boolean(cellError)}
                            onChange={(event) => updateCell(model.slug, dimension.id, event.target.value)}
                          />
                        ) : skipped ? (
                          <span className={ui.skip}>Skip</span>
                        ) : (
                          <span className={styles.dimValue}>{formatDimension(model.scores[key])}</span>
                        )}
                      </td>
                    );
                  })}
                  <td className={`${styles.td} ${styles.alignRight} ${styles.scoreValue} ${editing ? styles.frozen : ""}`}>
                    {formatScore(model.score)}
                  </td>
                  <td className={`${styles.td} ${styles.rankValue} ${editing ? styles.frozen : ""}`}>{rankLabel(model.rank)}</td>
                  <td className={`${styles.td} ${editing ? styles.frozen : ""}`}>
                    <span className={styles.scoredValue}>
                      {model.scoredCount} <span className={styles.scoredTotal}>/ {weightDimensions.length}</span>
                    </span>
                  </td>
                  {!editing ? (
                    <td className={`${styles.td} ${styles.actionCell}`}>
                      <Button compact className={styles.rowActionBtn} onClick={() => setScoreTarget(model)}>
                        <Icon name={model.score != null ? "edit" : "plus"} size={13} />
                        {model.score != null ? "编辑评分" : "添加评分"}
                      </Button>
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  const firstError = plan.errors[0];
  const firstErrorModel = firstError ? models.find((model) => model.slug === firstError.slug)?.name : "";
  const firstErrorDimension = firstError ? dimensions.find((dimension) => dimension.id === firstError.dimensionId)?.name : "";

  return (
    <>
      <div className={`shell page-enter ${editing ? styles.pageWithBar : ""}`}>
      <PageHeading
        kicker={monthKicker(session.now, "工作台")}
        title="评分工作台"
        className={styles.pageHead}
        titleClassName={styles.title}
      >
        <div className="masthead-ledger" aria-label="工作台数据概览">
          <div>
            <span>模型</span>
            <strong>{models.length}</strong>
          </div>
          <div>
            <span>已评分</span>
            <strong>{scored}</strong>
          </div>
          <div>
            <span>权重合计</span>
            <strong>{data?.totalWeight ?? 0}</strong>
          </div>
          <div>
            <span>维度</span>
            <strong>{dimensions.length}</strong>
          </div>
        </div>
      </PageHeading>

      <div className={styles.toolbar}>
        <div className={styles.toolbarStart}>
          <EditionSwitcher
            editions={session.editions}
            value={activeEditionSlug}
            onChange={(slug) => void selectEdition(slug)}
            showStatusTags
            disabled={saving}
          />
          {editing ? (
            <span className={styles.modeLabel}>快捷编辑 / 保存后刷新排行</span>
          ) : axisMode ? (
            <span className={styles.modeLabel}>轴评分 / 选择维度列进入标尺</span>
          ) : (
            <Button
              onClick={() =>
                navigate(
                  `/settings?tab=dimensions${activeEditionSlug ? `&edition=${encodeURIComponent(activeEditionSlug)}` : ""}`,
                )
              }
            >
              <Icon name="settings" size={14} />
              维度设置
            </Button>
          )}
        </div>
        <div className={styles.toolbarActions}>
          {!editing && data?.edition ? (
            <Button onClick={() => setEditionModelsOpen(true)}>
              本期模型
            </Button>
          ) : null}
          {canQuickEdit ? (
            <>
              <Button
                aria-pressed={axisMode}
                disabled={editing || saving}
                onClick={() => setAxisMode((current) => !current)}
              >
                <Icon name="axis" size={14} />
                轴评分
              </Button>
              <Button
                ref={toggleRef}
                aria-pressed={editing}
                disabled={saving}
                onClick={() => {
                  if (editing) void requestExit();
                  else startEditing();
                }}
              >
                快捷编辑
              </Button>
            </>
          ) : null}
          {!editing && data?.edition ? (
            <Button variant="primary" onClick={() => setModelOpen(true)}>
              <Icon name="plus" size={14} />
              新增模型
            </Button>
          ) : null}
        </div>
      </div>

      {content}

      {scoreTarget && data && !editing ? (
        <ScoreDialog open model={scoreTarget} rankings={data} fullSnapshot onClose={() => setScoreTarget(null)} onSaved={refreshAll} />
      ) : null}
      {modelOpen && !editing ? (
        <ModelDialog
          open
          models={models}
          editionSlug={activeEditionSlug}
          onClose={() => setModelOpen(false)}
          onSaved={refreshAll}
        />
      ) : null}
      {editionModelsOpen && data?.edition && !editing ? (
        <EditionModelsDialog
          open
          editionSlug={data.edition.slug}
          editionName={data.edition.name}
          onClose={() => setEditionModelsOpen(false)}
          onSaved={refreshAll}
        />
      ) : null}
      </div>

      {editing ? (
        <div className={styles.editBar} role="region" aria-label="快捷编辑操作">
          <div className={`shell ${styles.editBarInner}`}>
            <div className={styles.editStatus} aria-live="polite">
              <span className={styles.editCount}>{plan.changes.length} 项改动待保存</span>
              <span className={styles.editHint}>保存后刷新排行</span>
              {firstError ? (
                <span className={styles.editError} role="alert">
                  {firstErrorModel} · {firstErrorDimension}：{firstError.message}
                </span>
              ) : saveError ? (
                <span className={styles.editError} role="alert">
                  {saveError}
                </span>
              ) : null}
            </div>
            <div className={styles.editActions}>
              <Button onClick={() => void requestExit()} disabled={saving}>
                取消
              </Button>
              <Button
                variant="primary"
                onClick={() => void save()}
                disabled={saving || plan.pendingCount === 0 || plan.errors.length > 0}
              >
                {saving ? "保存中…" : "保存评分"}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
