import { useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError } from "../api/client";
import type { ModelDetail as ModelDetailData, RankingModel } from "../api/types";
import { Button } from "../components/Button";
import { DimensionScore } from "../components/DimensionScore";
import { EditionSwitcher } from "../components/EditionSwitcher";
import { Icon } from "../components/Icons";
import { PageHeading } from "../components/PageHeading";
import { ScoreDialog } from "../components/ScoreDialog";
import { ScoreTable } from "../components/ScoreTable";
import { EmptyState, ErrorState, PageLoading } from "../components/States";
import ui from "../components/ui.module.css";
import { dimensionMax, dimensionRanks, formatEditionPolicySummary } from "../domain/ranking";
import { useAsyncData } from "../hooks/useAsyncData";
import { barPercent, dimensionScoreRanges, displayScoreLabel, formatDisplayScore, scoreMax, scoreRange } from "../lib/scoreEmphasis";
import { rankLabel } from "../lib/format";
import { useDocumentTitle } from "../lib/useDocumentTitle";
import { useDisplayPreferences } from "../preferences/DisplayPreferences";
import { useSession } from "../session/SessionProvider";
import styles from "./ModelDetail.module.css";

function rankingModelFromDetail(detail: ModelDetailData): RankingModel {
  return {
    slug: detail.slug,
    name: detail.name,
    vendor: detail.vendor,
    hidden: detail.hidden,
    score: detail.score,
    rank: detail.rank,
    scoredCount: detail.scoredCount,
    skips: detail.skips,
    scores: Object.fromEntries(
      detail.dimensions
        .filter((dimension) => !dimension.textMode && dimension.value != null)
        .map((dimension) => [String(dimension.id), dimension.value as number]),
    ),
  };
}

export function ModelDetail() {
  const { slug = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const editionParam = params.get("edition")?.trim() || undefined;
  const navigate = useNavigate();
  const session = useSession();
  const { scorePercentageMode, scorePercentageMaxMode } = useDisplayPreferences();
  const displayMode = useMemo(
    () => ({ percentage: scorePercentageMode, maxShare: scorePercentageMaxMode }),
    [scorePercentageMode, scorePercentageMaxMode],
  );
  const [editOpen, setEditOpen] = useState(false);
  const { data, loading, error, reload } = useAsyncData(
    async (signal) => {
      const detail = await api.model(slug, signal, editionParam);
      if (!detail.edition) {
        return { detail, rankings: null };
      }
      const rankings = await api.rankings(false, signal, detail.edition.slug);
      return { detail, rankings };
    },
    [slug, editionParam],
  );
  useDocumentTitle(data?.detail.name ?? "模型详情");
  const numericDimensionIds = useMemo(
    () => (data?.detail.dimensions ?? []).filter((dimension) => !dimension.textMode).map((dimension) => dimension.id),
    [data?.detail.dimensions],
  );
  const selfModel = useMemo(() => (data ? rankingModelFromDetail(data.detail) : null), [data]);
  const displayModels = useMemo(() => {
    const models = data?.rankings?.models ?? [];
    return selfModel && !models.some((model) => model.slug === selfModel.slug) ? [...models, selfModel] : models;
  }, [data?.rankings?.models, selfModel]);
  const scoreRanges = useMemo(
    () => dimensionScoreRanges(displayModels, numericDimensionIds),
    [displayModels, numericDimensionIds],
  );
  const compositeRange = useMemo(() => scoreRange(displayModels.map((model) => model.score)), [displayModels]);
  const compositeMax = useMemo(() => scoreMax(displayModels.map((model) => model.score)), [displayModels]);
  const ranksByDimension = useMemo(
    () => dimensionRanks(data?.rankings?.models ?? [], numericDimensionIds),
    [data?.rankings?.models, numericDimensionIds],
  );

  const refreshAll = () => {
    reload();
    void session.refresh();
  };

  if (loading && !data) {
    return (
      <div className="shell page-enter">
        <PageLoading label="正在加载模型详情" />
      </div>
    );
  }

  if (error instanceof ApiError && error.status === 404) {
    return (
      <div className="shell page-enter">
        <EmptyState title="模型不存在">
          <Button variant="primary" onClick={() => navigate("/")}>
            返回排行
          </Button>
        </EmptyState>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="shell page-enter">
        <ErrorState error={error} onRetry={reload} />
      </div>
    );
  }

  const { detail, rankings } = data;
  const activeEditionSlug = detail.edition?.slug ?? editionParam;
  const editionQuery = activeEditionSlug ? `?edition=${encodeURIComponent(activeEditionSlug)}` : "";
  const ordered = rankings?.models ?? [];
  const index = ordered.findIndex((model) => model.slug === detail.slug);
  const nextModel = index >= 0 && ordered.length > 1 ? ordered[(index + 1) % ordered.length] : null;
  const numericDimensions = detail.dimensions.filter((dimension) => !dimension.textMode);
  const textDimensions = detail.dimensions.filter((dimension) => dimension.textMode);
  const storedRow = ordered.find((model) => model.slug === detail.slug);
  // displayModels appends the current model when the public ranking omits it.
  const scoreModel = storedRow ?? selfModel;

  const selectEdition = (nextSlug: string) => {
    const next = new URLSearchParams(params);
    next.set("edition", nextSlug);
    setParams(next);
  };

  return (
    <div className="shell page-enter">
      <PageHeading
        kicker={detail.vendor || "模型"}
        title={detail.name}
        className={styles.pageHead}
        titleClassName={styles.title}
      >
        <div className={styles.headSide}>
          <div className={styles.scoreLine}>
            <span>{displayScoreLabel(displayMode, "综合分", "综合强度", "综合占比")}</span>
            <strong>
              {formatDisplayScore(detail.score, displayMode, compositeRange, compositeMax)}
            </strong>
          </div>
          <div className={styles.facts}>
            <div>
              <span>综合排名</span>
              <b>{rankLabel(detail.rank)}</b>
            </div>
            <div>
              <span>已评分维度</span>
              <b>
                {detail.scoredCount} / {detail.dimensionCount}
              </b>
            </div>
          </div>
        </div>
      </PageHeading>

      <div className={styles.actionsBar}>
        <div className={styles.navLinks}>
          <Link to={activeEditionSlug ? `/?edition=${encodeURIComponent(activeEditionSlug)}` : "/"} className={styles.textLink}>
            <Icon name="arrowLeft" size={14} />
            排行
          </Link>
          {nextModel ? (
            <Link to={`/models/${nextModel.slug}${editionQuery}`} className={styles.textLink} aria-label={`下一个模型：${nextModel.name}`}>
              {nextModel.name}
              <Icon name="arrowRight" size={14} />
            </Link>
          ) : null}
        </div>
        <div className={ui.actions}>
          {detail.editions.length > 1 ? (
            <EditionSwitcher
              hideLabel
              editions={detail.editions}
              value={activeEditionSlug}
              onChange={selectEdition}
              showStatusTags={session.authenticated}
            />
          ) : detail.edition ? (
            <span className={ui.tag}>
              {detail.edition.name}
              {!detail.edition.published ? " · 草稿" : ""}
            </span>
          ) : null}
          {!detail.hidden && detail.edition ? (
            <Button
              onClick={() => {
                const prefix = activeEditionSlug ? `edition=${encodeURIComponent(activeEditionSlug)}&` : "";
                navigate(`/compare?${prefix}models=${detail.slug}`);
              }}
            >
              <Icon name="compare" size={14} />
              对比
            </Button>
          ) : null}
          {session.authenticated && detail.edition ? (
            <Button variant="primary" onClick={() => setEditOpen(true)}>
              <Icon name={detail.score != null ? "edit" : "plus"} size={14} />
              {detail.score != null ? "编辑评分" : "添加评分"}
            </Button>
          ) : null}
        </div>
      </div>

      {detail.edition == null ? (
        <EmptyState
          title="尚未加入任何期次"
          text="该模型已存在于全局模型库，在工作台「本期模型」中勾选加入对应期次后即可录入评分。"
        >
          <Button
            variant="primary"
            onClick={() => navigate("/workbench")}
          >
            前往工作台
          </Button>
        </EmptyState>
      ) : (
        <>
          <div className={ui.sectionHead}>
            <p className={ui.sectionLabel}>维度得分</p>
            <div className={styles.sectionNotes}>
              <span className={ui.sectionMeta}>
                {scorePercentageMode
                  ? scorePercentageMaxMode
                    ? "最高分占比"
                    : "相对强度"
                  : "实际分值"}
              </span>
              <details className={styles.policyDetails}>
                <summary className={styles.policySummary}>口径</summary>
                <div className={styles.policyPopover}>
                  <p>
                    {scorePercentageMode
                      ? scorePercentageMaxMode
                        ? "100% = 同项最高分"
                        : "100% = 最强，1% = 最弱"
                      : "名次按同维度已评分模型"}
                  </p>
                  <p>{formatEditionPolicySummary(detail.edition)}</p>
                  <p className={styles.hideMobile}>实心圆点标出当前得分，灰点标出其他模型。</p>
                </div>
              </details>
            </div>
          </div>

          {numericDimensions.length === 0 && textDimensions.length === 0 ? (
            <EmptyState
              title={session.authenticated ? "尚未设置维度权重" : "暂无评分维度"}
              text={session.authenticated ? "至少一个维度的权重需大于 0。" : undefined}
            >
              {session.authenticated ? (
                <Button
                  variant="primary"
                  onClick={() =>
                    navigate(
                      `/settings?tab=dimensions${activeEditionSlug ? `&edition=${encodeURIComponent(activeEditionSlug)}` : ""}`,
                    )
                  }
                >
                  前往维度设置
                </Button>
              ) : null}
            </EmptyState>
          ) : (
        <>
          {numericDimensions.length > 0 ? (
            <div className={styles.tableWrap}>
              <ScoreTable className={styles.dimTable} aria-label={`${detail.name} 的维度得分与同维度排名`}>
                <thead>
                  <tr>
                    <th scope="col">维度</th>
                    <th scope="col" className={styles.num}>
                      {displayScoreLabel(displayMode, "得分", "强度", "占比")}
                    </th>
                    <th scope="col" className={`${styles.rankCol} ${styles.num}`}>
                      维度排名
                    </th>
                    <th scope="col" className={styles.barCol}>
                      得分分布
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {numericDimensions.map((dimension) => {
                    const max = dimensionMax(displayModels, dimension.id);
                    const range = scoreRanges.get(dimension.id);
                    const hasScale = scorePercentageMode && !scorePercentageMaxMode ? range != null : max > 0;
                    const ranked = ranksByDimension.get(dimension.id);
                    const rank = ranked?.get(detail.slug) ?? null;
                    const skipped = detail.skips.includes(dimension.id);
                    return (
                      <tr key={dimension.id}>
                        <td className={styles.dimName}>
                          <span>{dimension.name}</span>
                          {dimension.weight === 0 ? <span className={styles.zeroBadge}>不计分</span> : null}
                        </td>
                        <td className={`${styles.score} ${styles.num}`}>
                          {skipped ? (
                            <span className={ui.skip}>Skip</span>
                          ) : (
                            <DimensionScore value={dimension.value} range={range} max={max} plain />
                          )}
                        </td>
                        <td className={`${styles.rankCell} ${styles.num}`}>
                          {rank == null || skipped ? (
                            <span className={styles.rankMissing}>—</span>
                          ) : (
                            <span className={styles.rank}>
                              <b>{rankLabel(rank)}</b>
                              <span className={styles.rankTotal}>/ {rankLabel(ranked?.size ?? 0)}</span>
                            </span>
                          )}
                        </td>
                        <td className={styles.barCol}>
                          {(() => {
                            const peerPositions: { slug: string; left: number }[] = [];
                            const allPositions: number[] = [];
                            if (hasScale) {
                              for (const model of ordered) {
                                const value = model.scores[dimension.id];
                                if (value == null || model.skips.includes(dimension.id)) continue;
                                const left = Math.max(0, Math.min(100, barPercent(value, displayMode, range, max)));
                                allPositions.push(left);
                                if (model.slug !== detail.slug) {
                                  peerPositions.push({ slug: model.slug, left });
                                }
                              }
                            }
                            const currentLeft =
                              hasScale && !skipped && dimension.value != null
                                ? Math.max(0, Math.min(100, barPercent(dimension.value, displayMode, range, max)))
                                : null;
                            const spanMin = allPositions.length >= 2 ? Math.min(...allPositions) : null;
                            const spanMax = allPositions.length >= 2 ? Math.max(...allPositions) : null;
                            return (
                              <span className={styles.barTrack} aria-hidden="true">
                                {spanMin != null && spanMax != null && spanMax > spanMin ? (
                                  <span
                                    className={styles.barSpan}
                                    style={{ left: `${spanMin}%`, width: `${spanMax - spanMin}%` }}
                                  />
                                ) : null}
                                {peerPositions.map((peer) => (
                                  <span key={peer.slug} className={styles.peer} style={{ left: `${peer.left}%` }} />
                                ))}
                                {currentLeft != null ? (
                                  <span className={styles.currentDot} style={{ left: `${currentLeft}%` }} />
                                ) : null}
                              </span>
                            );
                          })()}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </ScoreTable>
            </div>
          ) : null}

          {textDimensions.length > 0 ? (
            <section className={styles.textSection} aria-label="文字维度">
              <div className={ui.sectionHead}>
                <p className={ui.sectionLabel}>文字维度</p>
              </div>
              <div className={styles.textList}>
                {textDimensions.map((dimension) => (
                  <article className={styles.textRow} key={dimension.id}>
                    <div className={styles.textHead}>
                      <span className={styles.textName}>{dimension.name}</span>
                    </div>
                    <p className={styles.textContent}>{dimension.text?.trim() ? dimension.text : "—"}</p>
                  </article>
                ))}
              </div>
            </section>
          ) : null}
        </>
      )}
        </>
      )}

      {detail.commentary?.trim() ? (
        <section className={styles.foot} aria-label="模型评语">
          <div className={styles.footHead}>
            模型评语
            {!detail.commentaryPublic ? <span className={ui.tag}>未公开</span> : null}
          </div>
          <p className={styles.commentary}>
            {detail.commentary}
            {detail.commentaryAt ? (
              <time className={styles.commentaryTime} dateTime={detail.commentaryAt}>
                {detail.commentaryAt}
              </time>
            ) : null}
          </p>
        </section>
      ) : null}

      {session.authenticated ? (
        <section className={styles.foot} aria-label="私人备注">
          <div className={styles.footHead}>
            <Icon name="lock" size={13} />
            仅管理员
          </div>
          <p className={styles.footText}>{detail.notes?.trim() ? detail.notes : "暂无私人备注"}</p>
        </section>
      ) : null}

      {editOpen && rankings ? (
        <ScoreDialog open model={scoreModel} rankings={rankings} onClose={() => setEditOpen(false)} onSaved={refreshAll} />
      ) : null}
    </div>
  );
}
