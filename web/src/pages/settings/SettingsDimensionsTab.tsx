import { useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import type { Dimension, EditionSummary } from "../../api/types";
import { Button, IconButton } from "../../components/Button";
import { EditionSwitcher } from "../../components/EditionSwitcher";
import { Icon } from "../../components/Icons";
import { EmptyState } from "../../components/States";
import ui from "../../components/ui.module.css";
import type { OrderDragScope } from "../../hooks/useOrderDrag";
import styles from "../Settings.module.css";

function baselineMeta(dimension: Dimension): string {
  if (dimension.textMode) return "基准不适用";
  const format = (v: number) => (Number.isFinite(v) ? String(v) : "—");
  const configured = dimension.baselineMax != null ? `基准 ${format(dimension.baselineMax)}（固定）` : "";
  if (dimension.archivedAt) return configured || "自动";
  if (configured) return configured;
  const effective = dimension.effectiveBaselineMax;
  return effective == null ? "自动 · —" : `自动 · ${format(effective)}`;
}

interface SettingsDimensionsTabProps {
  editions: EditionSummary[];
  activeDimEditionSlug: string | null;
  dimensions: Dimension[];
  visibleDimensions: Dimension[];
  activeCount: number;
  archivedCount: number;
  showArchived: boolean;
  onShowArchivedChange: (checked: boolean) => void;
  onSelectEdition: (slug: string) => void;
  onGoEditions: () => void;
  groupNames: string[];
  groupColors: Map<string, string>;
  selected: Set<number>;
  onToggleSelected: (id: number) => void;
  onClearSelected: () => void;
  bulkBusy: boolean;
  onAssignGroup: (ids: number[], name: string) => void;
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
  onEdit: (dimension: Dimension) => void;
  onArchive: (dimension: Dimension) => void;
  onDelete: (dimension: Dimension) => void;
}

export function SettingsDimensionsTab({
  editions,
  activeDimEditionSlug,
  dimensions,
  visibleDimensions,
  activeCount,
  archivedCount,
  showArchived,
  onShowArchivedChange,
  onSelectEdition,
  onGoEditions,
  groupNames,
  groupColors,
  selected,
  onToggleSelected,
  onClearSelected,
  bulkBusy,
  onAssignGroup,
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
  onArchive,
  onDelete,
}: SettingsDimensionsTabProps) {
  const [bulkName, setBulkName] = useState("");
  const [newGroupFor, setNewGroupFor] = useState<number | null>(null);
  const [newGroupName, setNewGroupName] = useState("");

  const fullIds = dimensions.map((item) => item.id);
  const visibleIds = visibleDimensions.map((item) => item.id);

  return (
    <section role="tabpanel" id="panel-dimensions" aria-labelledby="tab-dimensions" className={styles.panel}>
      <div className={styles.panelHead}>
        <div className={styles.panelIntro}>
          <p className={styles.sectionLabel}>按期维度</p>
          <EditionSwitcher editions={editions} value={activeDimEditionSlug} onChange={onSelectEdition} showStatusTags />
          {activeDimEditionSlug ? (
            <>
              <span className={styles.sectionMeta}>
                {activeCount} 启用 · {archivedCount} 归档
              </span>
              <label className={`${ui.checkboxRow} ${styles.filterCheck}`}>
                <input type="checkbox" checked={showArchived} onChange={(event) => onShowArchivedChange(event.target.checked)} />
                显示已归档
              </label>
            </>
          ) : null}
        </div>
        {activeDimEditionSlug ? (
          <Button variant="primary" className={styles.primaryBtn} onClick={onNew}>
            <Icon name="plus" size={14} />
            新增维度
          </Button>
        ) : null}
      </div>

      {!activeDimEditionSlug ? (
        <EmptyState title="尚未创建期次" text="维度按期次隔离管理，请先在「期次」分区创建期次。">
          <Button variant="primary" onClick={onGoEditions}>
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
                <Button compact onClick={() => onAssignGroup([...selected], bulkName)} disabled={bulkBusy || bulkName.trim() === ""}>
                  分配到组
                </Button>
                <Button compact onClick={() => onAssignGroup([...selected], "")} disabled={bulkBusy}>
                  移出分组
                </Button>
                <Button compact onClick={onClearSelected} disabled={bulkBusy}>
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
            <EmptyState title={archivedCount > 0 ? "没有启用的维度" : "本期尚未创建维度"} text="维度决定该期排行与评分工作台中的评分项。">
              <Button variant="primary" onClick={onNew}>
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
                      onChange={() => onToggleSelected(dimension.id)}
                      aria-label={`选择 ${dimension.name}`}
                    />
                  </span>
                  <button
                    type="button"
                    className={styles.handle}
                    ref={bindHandle("dimensions", dimension.id)}
                    aria-label={`调整维度顺序：${dimension.name}，使用上下方向键移动`}
                    aria-keyshortcuts="ArrowUp ArrowDown"
                    disabled={orderBusy}
                    onPointerDown={(event) => beginDrag("dimensions", event, dimension.id, index)}
                    onPointerMove={moveDrag}
                    onPointerUp={(event) => finishDrag(event, fullIds, visibleIds)}
                    onPointerCancel={endDrag}
                    onLostPointerCapture={endDrag}
                    onKeyDown={(event) => handleOrderKey("dimensions", event, dimension.id, index, fullIds, visibleIds)}
                  >
                    <Icon name="grip" size={14} />
                    <span className={styles.handleIndex}>{String(index + 1).padStart(2, "0")}</span>
                  </button>
                  <div className={styles.nameBlock}>
                    <span className={styles.itemName}>{dimension.name}</span>
                    {dimension.description ? <span className={styles.itemMeta}>{dimension.description}</span> : null}
                    <span className={styles.itemMeta}>{baselineMeta(dimension)}</span>
                  </div>
                  <span className={`${styles.weight} ${dimension.weight === 0 ? styles.weightZero : ""}`}>{dimension.weight}</span>
                  <span className={styles.status}>
                    {dimension.archivedAt ? (
                      <span className={`${styles.statusTag} ${styles.statusArchived}`}>已归档</span>
                    ) : dimension.textMode ? (
                      <span className={`${styles.statusTag} ${styles.statusIdle}`}>文字</span>
                    ) : dimension.weight === 0 ? (
                      <span className={`${styles.statusTag} ${styles.statusIdle}`}>不纳入</span>
                    ) : (
                      <span className={`${styles.statusTag} ${styles.statusLive}`}>参与排行</span>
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
                            if (name !== "") onAssignGroup([dimension.id], name);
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
                              onAssignGroup([dimension.id], event.target.value);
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
                      <IconButton className={styles.iconAction} label={`编辑维度：${dimension.name}`} onClick={() => onEdit(dimension)}>
                        <Icon name="edit" />
                      </IconButton>
                    ) : null}
                    <IconButton
                      className={styles.iconAction}
                      label={dimension.archivedAt ? `恢复维度：${dimension.name}` : `归档维度：${dimension.name}`}
                      onClick={() => onArchive(dimension)}
                    >
                      <Icon name={dimension.archivedAt ? "restore" : "archive"} />
                    </IconButton>
                    <IconButton className={styles.iconAction} label={`删除维度：${dimension.name}`} danger onClick={() => onDelete(dimension)}>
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
}
