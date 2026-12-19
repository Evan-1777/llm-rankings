import { Button } from "../../components/Button";
import ui from "../../components/ui.module.css";
import { useDisplayPreferences } from "../../preferences/DisplayPreferences";
import styles from "../Settings.module.css";

export function SettingsDisplayTab() {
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

  return (
    <section role="tabpanel" id="panel-display" aria-labelledby="tab-display" className={styles.panel}>
      <div className={styles.panelHead}>
        <div className={styles.panelIntro}>
          <p className={styles.sectionLabel}>显示</p>
          <span className={styles.sectionMeta}>全站显示口径与本机偏好（各期榜单备注请在「期次」内编辑）</span>
        </div>
      </div>
      {readError ? (
        <div className={styles.readError} role="alert">
          <p>站点设置读取失败，暂时无法保存。</p>
          <Button className={styles.retryBtn} onClick={retryRead} disabled={retrying}>
            {retrying ? "正在重试" : "重新读取"}
          </Button>
        </div>
      ) : null}
      <div className={styles.prefList}>
        <label className={styles.preference}>
          <span className={styles.preferenceCopy}>
            <span className={styles.preferenceLabel}>百分比模式</span>
            <span className={styles.preferenceHint}>所有设备 · 综合分与维度分显示为百分比</span>
          </span>
          <span className={styles.switchControl}>
            <span className={styles.switchText}>{scorePercentageMode ? "开启" : "关闭"}</span>
            <input
              type="checkbox"
              role="switch"
              className={styles.switchInput}
              checked={scorePercentageMode}
              disabled={displayLoading || displaySaving || Boolean(readError)}
              onChange={(event) => void setScorePercentageMode(event.target.checked)}
            />
            <span className={styles.switchTrack} aria-hidden="true">
              <span className={styles.switchThumb} />
            </span>
          </span>
        </label>
        <label className={styles.preference}>
          <span className={styles.preferenceCopy}>
            <span className={styles.preferenceLabel}>最高分占比</span>
            <span className={styles.preferenceHint}>
              {scorePercentageMode ? "所有设备 · 得分 ÷ 同项最高分 · 关闭时按分差（1%–100%）" : "所有设备 · 需先开启百分比模式"}
            </span>
          </span>
          <span className={styles.switchControl}>
            <span className={styles.switchText}>{scorePercentageMaxMode ? "开启" : "关闭"}</span>
            <input
              type="checkbox"
              role="switch"
              className={styles.switchInput}
              checked={scorePercentageMaxMode}
              disabled={displayLoading || displaySaving || Boolean(readError) || !scorePercentageMode}
              onChange={(event) => void setScorePercentageMaxMode(event.target.checked)}
            />
            <span className={styles.switchTrack} aria-hidden="true">
              <span className={styles.switchThumb} />
            </span>
          </span>
        </label>
        <label className={styles.preference}>
          <span className={styles.preferenceCopy}>
            <span className={styles.preferenceLabel}>维护模式</span>
            <span className={styles.preferenceHint}>所有设备 · 未登录访客只显示维护页</span>
          </span>
          <span className={styles.switchControl}>
            <span className={styles.switchText}>{maintenanceMode ? "开启" : "关闭"}</span>
            <input
              type="checkbox"
              role="switch"
              className={styles.switchInput}
              checked={maintenanceMode}
              disabled={displayLoading || displaySaving || Boolean(readError)}
              onChange={(event) => void setMaintenanceMode(event.target.checked)}
            />
            <span className={styles.switchTrack} aria-hidden="true">
              <span className={styles.switchThumb} />
            </span>
          </span>
        </label>
        <label className={styles.preference}>
          <span className={styles.preferenceCopy}>
            <span className={styles.preferenceLabel}>维度得分强调</span>
            <span className={styles.preferenceHint}>
              当前浏览器 ·
              <span className={`${ui.legendSwatch} ${ui.legendLow} ${styles.swatch}`} aria-hidden="true" />
              低分 <span aria-hidden="true">→</span>
              <span className={`${ui.legendSwatch} ${ui.legendHigh} ${styles.swatch}`} aria-hidden="true" />
              高分
            </span>
          </span>
          <span className={styles.switchControl}>
            <span className={styles.switchText}>{dimensionScoreEmphasis ? "开启" : "关闭"}</span>
            <input
              type="checkbox"
              role="switch"
              className={styles.switchInput}
              checked={dimensionScoreEmphasis}
              onChange={(event) => setDimensionScoreEmphasis(event.target.checked)}
            />
            <span className={styles.switchTrack} aria-hidden="true">
              <span className={styles.switchThumb} />
            </span>
          </span>
        </label>
      </div>
    </section>
  );
}
