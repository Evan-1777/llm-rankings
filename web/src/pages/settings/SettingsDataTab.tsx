import { Button } from "../../components/Button";
import { Icon } from "../../components/Icons";
import styles from "../Settings.module.css";

interface SettingsDataTabProps {
  editionCount: number;
  modelCount: number;
  totalEditionDimensions: number;
  exporting: boolean;
  onExport: () => void;
}

export function SettingsDataTab({
  editionCount,
  modelCount,
  totalEditionDimensions,
  exporting,
  onExport,
}: SettingsDataTabProps) {
  return (
    <section role="tabpanel" id="panel-data" aria-labelledby="tab-data" className={styles.panel}>
      <div className={styles.panelHead}>
        <div className={styles.panelIntro}>
          <p className={styles.sectionLabel}>数据</p>
          <span className={styles.sectionMeta}>全量多期 JSON 导出 · 仅管理员</span>
        </div>
      </div>
      <div className={styles.dataGrid}>
        <div>
          <span>期次</span>
          <strong>{editionCount}</strong>
          <small className={styles.dataHint}>已创建评测期次</small>
        </div>
        <div>
          <span>全局模型</span>
          <strong>{modelCount}</strong>
          <small className={styles.dataHint}>含已归档档案</small>
        </div>
        <div>
          <span>总维度</span>
          <strong>{totalEditionDimensions}</strong>
          <small className={styles.dataHint}>累计跨期维度</small>
        </div>
      </div>
      <div className={styles.exportBox}>
        <div>
          <h2 className={styles.exportTitle}>导出全量多期 JSON</h2>
          <p className={styles.exportText}>
            导出格式 v2：包含全局模型库（含归档与评语备注）及全部期次的元数据、参评名单、按期隐藏、维度、评分、跳过与文字记录。
          </p>
        </div>
        <Button variant="primary" className={styles.primaryBtn} onClick={onExport} disabled={exporting}>
          <Icon name="download" size={14} />
          {exporting ? "导出中…" : "导出全量多期 JSON"}
        </Button>
      </div>
      <p className={styles.backupNote}>数据库文件位于服务端 DB_PATH，完整备份以数据卷为准。</p>
    </section>
  );
}
