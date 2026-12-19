import { useMemo, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ApiError, api } from "../api/client";
import type { RankingModel } from "../api/types";
import { Button, IconButton } from "../components/Button";
import { DimensionScore } from "../components/DimensionScore";
import { EditionPrint } from "../components/EditionPrint";
import { EditionSwitcher } from "../components/EditionSwitcher";
import { Icon } from "../components/Icons";
import { ScoreTable } from "../components/ScoreTable";
import { EmptyState, ErrorState, PageLoading } from "../components/States";
import { useToast } from "../components/Toast";
import ui from "../components/ui.module.css";
import { splitAxisChipName } from "../domain/axisLayout";
import { dimensionMax, formatEditionPolicySummary } from "../domain/ranking";
import { useAsyncData } from "../hooks/useAsyncData";
import { dimensionScoreRanges, displayScoreLabel, formatDisplayScore, scoreMax, scoreRange } from "../lib/scoreEmphasis";
import { useDocumentTitle } from "../lib/useDocumentTitle";
import { useDisplayPreferences } from "../preferences/DisplayPreferences";
import { useSession } from "../session/SessionProvider";
import styles from "./Compare.module.css";

export function Compare() {
  useDocumentTitle("模型对比");
  const session = useSession();
  const { scorePercentageMode, scorePercentageMaxMode } = useDisplayPreferences();
  const displayMode = useMemo(
    () => ({ percentage: scorePercentageMode, maxShare: scorePercentageMaxMode }),
    [scorePercentageMode, scorePercentageMaxMode],
  );
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const editionParam = params.get("edition")?.trim() || undefined;
  const { data, loading, error, reload } = useAsyncData(
    (signal) => api.rankings(false, signal, editionParam),
    [editionParam],
  );
  const [candidate, setCandidate] = useState("");

  const activeEditionSlug = data?.edition?.slug ?? editionParam;
  const editionQuery = activeEditionSlug ? `?edition=${encodeURIComponent(activeEditionSlug)}` : "";
  const models = data?.models ?? [];
  const dimensions = data?.dimensions ?? [];
  const requested = useMemo(() => [...new Set((params.get("models") ?? "").split(",").filter(Boolean))], [params]);
  const selected = useMemo(
    () => requested.map((slug) => models.find((model) => model.slug === slug)).filter((model): model is RankingModel => Boolean(model)).slice(0, 4),
    [requested, models],
  );
  const available = models.filter((model) => !selected.some((chosen) => chosen.slug === model.slug));

  const selectEdition = (nextSlug: string) => {
    const next = new URLSearchParams(params);
    next.set("edition", nextSlug);
    setCandidate("");
    setParams(next);
  };

  const setSelection = (slugs: string[]) => {
    const next = new URLSearchParams(params);
    if (slugs.length > 0) next.set("models", slugs.join(","));
    else next.delete("models");
    setParams(next);
  };

  const add = (slug: string) => {
    if (!slug) return;
    if (selected.length >= 4) {
      toast("最多对比 4 个模型", "error");
      return;
    }
    setSelection([...selected.map((model) => model.slug), slug]);
    setCandidate("");
  };

  const remove = (slug: string) => {
    setSelection(selected.filter((model) => model.slug !== slug).map((model) => model.slug));
  };

  const scoreRanges = useMemo(() => dimensionScoreRanges(models, dimensions.map((dimension) => dimension.id)), [models, dimensions]);
  const dimensionMaxima = useMemo(
    () => new Map(dimensions.map((dimension) => [dimension.id, dimensionMax(models, dimension.id)])),
    [models, dimensions],
  );
  const compositeRange = useMemo(() => scoreRange(models.map((model) => model.score)), [models]);
  const compositeMax = useMemo(() => scoreMax(models.map((model) => model.score)), [models]);
  const compositeLabel = displayScoreLabel(displayMode, "综合分", "综合强度", "综合占比");
  const percentageNote = scorePercentageMaxMode ? "100% = 同项最高分" : "100% = 最强";

  let content: ReactNode;
  if (loading && !data) {
    content = <PageLoading label="正在加载对比" />;
  } else if (error) {
    if (error instanceof ApiError && error.status === 404 && editionParam) {
      content = (
        <EmptyState title="期次不存在或未公开">
          <Button
            variant="primary"
            onClick={() => {
              const next = new URLSearchParams(params);
              next.delete("edition");
              setParams(next);
            }}
          >
            返回默认期次
          </Button>
        </EmptyState>
      );
    } else {
      content = <ErrorState error={error} onRetry={reload} />;
    }
  } else if (data?.edition == null) {
    content = <EmptyState title="暂无可对比期次" />;
  } else if (models.length === 0) {
    content = (
      <EmptyState title="尚无模型">
        <Button variant="primary" onClick={() => window.location.assign(`/${editionQuery}`)}>
          返回排行
        </Button>
      </EmptyState>
    );
  } else if (selected.length < 2) {
    content = (
      <EmptyState title={selected.length ? "再选一个模型" : "选择至少两个模型"}>
        <div className={styles.candidates}>
          {available.slice(0, 8).map((model) => (
            <Button key={model.slug} compact onClick={() => add(model.slug)}>
              {model.name}
            </Button>
          ))}
        </div>
      </EmptyState>
    );
  } else if (dimensions.length === 0) {
    content = (
      <EmptyState title="暂无对比维度" />
    );
  } else {
    content = (
      <>
        <div className={styles.tableWrap}>
          <ScoreTable className={styles.table} aria-label="模型对比">
            <thead>
              <tr>
                <th scope="col" className={styles.dimHead}>
                  维度
                </th>
                {selected.map((model) => {
                  const { head, tail } = splitAxisChipName(model.name, 9);
                  return (
                    <th scope="col" key={model.slug} className={styles.modelHead}>
                      <div className={styles.modelHeadTop}>
                        <Link
                          to={`/models/${model.slug}${editionQuery}`}
                          className={styles.modelName}
                          aria-label={model.name}
                          title={model.name}
                        >
                          <span>{head}</span>{tail}
                        </Link>
                        <IconButton label={`移出对比：${model.name}`} onClick={() => remove(model.slug)}>
                          <Icon name="close" size={13} />
                        </IconButton>
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              <tr className={styles.totals}>
                <th scope="row">{compositeLabel}</th>
                {selected.map((model) => (
                  <td key={model.slug} className={styles.modelScore}>
                    {formatDisplayScore(model.score, displayMode, compositeRange, compositeMax)}
                  </td>
                ))}
              </tr>
              {dimensions.map((dimension) => (
                <tr key={dimension.id}>
                  <th scope="row" className={styles.rowHead}>
                    <div className={styles.rowHeadInner}>
                      {dimension.name}
                      {dimension.weight === 0 ? <span className={styles.zeroBadge}>不计分</span> : null}
                    </div>
                  </th>
                  {selected.map((model) => (
                    <td key={model.slug} className={styles.valueCell}>
                      {model.skips.includes(dimension.id) ? (
                        <span className={ui.skip}>Skip</span>
                      ) : (
                        <DimensionScore
                          value={model.scores[String(dimension.id)]}
                          range={scoreRanges.get(dimension.id)}
                          max={dimensionMaxima.get(dimension.id)}
                          plain
                        />
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </ScoreTable>
        </div>
        <details className={styles.tableFoot}>
          <summary>评分口径</summary>
          <p>{formatEditionPolicySummary(data?.edition)}</p>
        </details>

        <div className={styles.cards}>
          {selected.map((model) => (
            <article className={styles.card} key={model.slug}>
              <header className={styles.cardHead}>
                <div className={styles.cardIdentity}>
                  <Link to={`/models/${model.slug}${editionQuery}`} className={styles.modelName}>
                    {model.name}
                  </Link>
                  <span className={styles.vendor}>{model.vendor || "—"}</span>
                </div>
                <IconButton className={styles.removeBtn} label={`移出对比：${model.name}`} onClick={() => remove(model.slug)}>
                  <Icon name="close" size={13} />
                </IconButton>
              </header>
              <div className={styles.cardScore}>
                <div className={styles.cardScoreValue}>
                  {scorePercentageMode ? <span className={styles.modelScoreLabel}>{compositeLabel}</span> : null}
                  <strong>
                    {formatDisplayScore(model.score, displayMode, compositeRange, compositeMax)}
                  </strong>
                </div>
              </div>
              <dl className={styles.cardDims}>
                {dimensions.map((dimension) => (
                  <div key={dimension.id}>
                    <dt>
                      {dimension.name}
                      {dimension.weight === 0 ? <span className={styles.zeroBadge}>不计分</span> : null}
                    </dt>
                    <dd>
                      {model.skips.includes(dimension.id) ? (
                        <span className={ui.skip}>Skip</span>
                      ) : (
                        <DimensionScore
                          value={model.scores[String(dimension.id)]}
                          range={scoreRanges.get(dimension.id)}
                          max={dimensionMaxima.get(dimension.id)}
                          plain
                        />
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </article>
          ))}
        </div>
      </>
    );
  }

  return (
    <div className="shell page-enter">
      <header className="edition-head">
        <h1>模型对比</h1>
        <div className="edition-meta">
          <span>{selected.length} / 4 模型</span>
          <span>{dimensions.length} 维度</span>
        </div>
        <EditionPrint />
      </header>

      <div className={styles.toolbar}>
        {session.editions.length > 1 ? (
          <div className={styles.picker}>
            <EditionSwitcher
              hideLabel
              editions={session.editions}
              value={activeEditionSlug}
              onChange={selectEdition}
              showStatusTags={session.authenticated}
            />
          </div>
        ) : null}
        <div className={styles.picker}>
          <div className={styles.pickerRow}>
            <select
              id="compare-select"
              aria-label="加入模型"
              className={ui.select}
              value={candidate}
              onChange={(event) => setCandidate(event.target.value)}
              disabled={available.length === 0 || selected.length >= 4}
            >
              <option value="">选择模型</option>
              {available.map((model) => (
                <option key={model.slug} value={model.slug}>
                  {model.name}
                </option>
              ))}
            </select>
            <Button onClick={() => add(candidate)} disabled={!candidate || selected.length >= 4}>
              加入
            </Button>
          </div>
        </div>
        {scorePercentageMode ? <p className={styles.modeNote}>{percentageNote}</p> : null}
      </div>

      {content}
    </div>
  );
}
