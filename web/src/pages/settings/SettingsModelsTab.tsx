import { useNavigate } from "react-router-dom";
import type { ModelSummary } from "../../api/types";
import { Button, IconButton } from "../../components/Button";
import { Icon } from "../../components/Icons";
import { EmptyState } from "../../components/States";
import styles from "../Settings.module.css";

interface SettingsModelsTabProps {
  activeModels: ModelSummary[];
  archivedModels: ModelSummary[];
  onNew: () => void;
  onEdit: (model: ModelSummary) => void;
  onArchive: (model: ModelSummary) => void;
  onDelete: (model: ModelSummary) => void;
}

export function SettingsModelsTab({
  activeModels,
  archivedModels,
  onNew,
  onEdit,
  onArchive,
  onDelete,
}: SettingsModelsTabProps) {
  const navigate = useNavigate();
  return (
    <section role="tabpanel" id="panel-models" aria-labelledby="tab-models" className={styles.panel}>
      <div className={styles.panelHead}>
        <div className={styles.panelIntro}>
          <p className={styles.sectionLabel}>全局模型库</p>
          <span className={styles.sectionMeta}>
            {activeModels.length} 启用 · {archivedModels.length} 归档 · 隐藏与参评名单在工作台「本期模型」按期管理
          </span>
        </div>
        <Button variant="primary" className={styles.primaryBtn} onClick={onNew}>
          <Icon name="plus" size={14} />
          新增模型
        </Button>
      </div>

      {activeModels.length === 0 ? (
        <EmptyState
          title={archivedModels.length > 0 ? "没有启用的模型" : "尚未创建模型"}
          text="全局模型库跨期共享模型档案与评语；新建后可在工作台加入对应期次。"
        >
          <Button variant="primary" onClick={onNew}>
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
                    <span className={`${styles.statusTag} ${model.commentaryPublic ? styles.statusNotePublic : styles.statusIdle}`}>
                      {model.commentaryPublic ? "公开评语" : "私密评语"}
                    </span>
                  ) : null}
                </span>
                <span className={styles.itemMeta}>{model.vendor || "—"}</span>
              </div>
              <span className={styles.slug}>{model.slug}</span>
              <span className={styles.scoreCount}>{model.editionCount} 期</span>
              <div className={styles.rowActions}>
                <IconButton className={styles.iconAction} label={`查看 ${model.name} 详情`} onClick={() => navigate(`/models/${model.slug}`)}>
                  <Icon name="arrowRight" />
                </IconButton>
                <IconButton className={styles.iconAction} label={`编辑模型：${model.name}`} onClick={() => onEdit(model)}>
                  <Icon name="edit" />
                </IconButton>
                <IconButton className={styles.iconAction} label={`归档模型：${model.name}`} onClick={() => onArchive(model)}>
                  <Icon name="archive" />
                </IconButton>
                <IconButton className={styles.iconAction} label={`删除模型：${model.name}`} danger onClick={() => onDelete(model)}>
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
            <p className={styles.sectionLabel}>已归档</p>
            <span className={styles.sectionMeta}>{archivedModels.length} 个模型</span>
          </div>
          <div className={styles.archiveList}>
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
                  <IconButton className={styles.iconAction} label={`恢复模型：${model.name}`} onClick={() => onArchive(model)}>
                    <Icon name="restore" />
                  </IconButton>
                  <IconButton className={styles.iconAction} label={`删除模型：${model.name}`} danger onClick={() => onDelete(model)}>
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
}
