import type { KeyboardEvent, PointerEvent, RefObject } from "react";
import type { EditionSummary } from "../../api/types";
import { Button, IconButton } from "../../components/Button";
import { Icon } from "../../components/Icons";
import { EmptyState } from "../../components/States";
import { formatEditionPolicySummary } from "../../domain/ranking";
import type { OrderDragScope } from "../../hooks/useOrderDrag";
import styles from "../Settings.module.css";

interface SettingsEditionsTabProps {
  editions: EditionSummary[];
  defaultEditionSlug: string | null;
  listRef: RefObject<HTMLDivElement | null>;
  drag: { scope: OrderDragScope; id: number; over: number | null } | null;
  orderBusy: boolean;
  bindHandle: (scope: OrderDragScope, id: number) => (node: HTMLButtonElement | null) => void;
  beginDrag: (scope: OrderDragScope, event: PointerEvent<HTMLButtonElement>, id: number, index: number) => void;
  moveDrag: (event: PointerEvent<HTMLButtonElement>) => void;
  finishDrag: (event: PointerEvent<HTMLButtonElement>, fullIds: number[], visibleIds: number[]) => void;
  endDrag: () => void;
  handleOrderKey: (
    scope: OrderDragScope,
    event: KeyboardEvent<HTMLButtonElement>,
    id: number,
    index: number,
    fullIds: number[],
    visibleIds: number[],
  ) => void;
  onNew: () => void;
  onEdit: (edition: EditionSummary) => void;
  onCopy: (edition: EditionSummary) => void;
  onTogglePublished: (edition: EditionSummary) => void;
  onToggleDefault: (edition: EditionSummary) => void;
  onDelete: (edition: EditionSummary) => void;
}

export function SettingsEditionsTab({
  editions,
  defaultEditionSlug,
  listRef,
  drag,
  orderBusy,
  bindHandle,
  beginDrag,
  moveDrag,
  finishDrag,
  endDrag,
  handleOrderKey,
  onNew,
  onEdit,
  onCopy,
  onTogglePublished,
  onToggleDefault,
  onDelete,
}: SettingsEditionsTabProps) {
  const editionIds = editions.map((item) => item.id);
  return (
    <section role="tabpanel" id="panel-editions" aria-labelledby="tab-editions" className={styles.panel}>
      <div className={styles.panelHead}>
        <div className={styles.panelIntro}>
          <p className={styles.sectionLabel}>期次</p>
          <span className={styles.sectionMeta}>
            {editions.filter((e) => e.published).length} 公开 · {editions.filter((e) => !e.published).length} 草稿
          </span>
        </div>
        <Button variant="primary" className={styles.primaryBtn} onClick={onNew}>
          <Icon name="plus" size={14} />
          新建期次
        </Button>
      </div>

      {editions.length === 0 ? (
        <EmptyState title="尚未创建期次" text="新建首个期次，或直接复制已有期次快速开新期。">
          <Button variant="primary" onClick={onNew}>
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
            const isAutoDefault = !edition.isDefault && edition.slug === defaultEditionSlug && edition.published;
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
                  ref={bindHandle("editions", edition.id)}
                  aria-label={`调整期次顺序：${edition.name}，使用上下方向键移动`}
                  aria-keyshortcuts="ArrowUp ArrowDown"
                  disabled={orderBusy}
                  onPointerDown={(event) => beginDrag("editions", event, edition.id, index)}
                  onPointerMove={moveDrag}
                  onPointerUp={(event) => finishDrag(event, editionIds, editionIds)}
                  onPointerCancel={endDrag}
                  onLostPointerCapture={endDrag}
                  onKeyDown={(event) => handleOrderKey("editions", event, edition.id, index, editionIds, editionIds)}
                >
                  <Icon name="grip" size={14} />
                  <span className={styles.handleIndex}>{String(index + 1).padStart(2, "0")}</span>
                </button>
                <div className={styles.nameBlock}>
                  <span className={styles.nameLine}>
                    <span className={styles.itemName}>{edition.name}</span>
                    {edition.isDefault && edition.published ? (
                      <span className={styles.leadDiamond} aria-hidden="true" />
                    ) : null}
                  </span>
                  <span className={styles.policyMeta}>
                    <span className={styles.policyRule}>{formatEditionPolicySummary(edition)}</span>
                    {edition.rankingNotes.trim() ? (
                      <span className={styles.policyNote}>· 含榜单备注</span>
                    ) : null}
                  </span>
                </div>
                <span className={styles.slug}>{edition.slug}</span>
                <span className={styles.scoreCount}>
                  {edition.dimensionCount} 维 / {edition.modelCount} 模
                </span>
                <span className={styles.status}>
                  {edition.published ? (
                    <span className={`${styles.statusTag} ${styles.statusLive}`}>公开</span>
                  ) : (
                    <span className={`${styles.statusTag} ${styles.statusIdle}`}>草稿</span>
                  )}
                  {edition.isDefault ? (
                    <span className={`${styles.statusTag} ${styles.statusAccent}`}>默认</span>
                  ) : isAutoDefault ? (
                    <span className={`${styles.statusTag} ${styles.statusIdle}`}>自动默认</span>
                  ) : null}
                </span>
                <div className={styles.rowActions}>
                  <button
                    type="button"
                    className={styles.editionActionText}
                    onClick={() => onTogglePublished(edition)}
                  >
                    {edition.published ? "撤回草稿" : "公开"}
                  </button>
                  <button
                    type="button"
                    disabled={!edition.published}
                    className={`${styles.editionActionText} ${edition.isDefault ? styles.editionActionAccent : ""}`}
                    onClick={() => onToggleDefault(edition)}
                  >
                    {edition.isDefault ? "取消默认" : "设为默认"}
                  </button>
                  <button type="button" className={styles.editionActionText} onClick={() => onCopy(edition)}>
                    复制
                  </button>
                  <IconButton className={styles.iconAction} label={`编辑期次：${edition.name}`} onClick={() => onEdit(edition)}>
                    <Icon name="edit" />
                  </IconButton>
                  <IconButton className={styles.iconAction} label={`删除期次：${edition.name}`} danger onClick={() => onDelete(edition)}>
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
}
