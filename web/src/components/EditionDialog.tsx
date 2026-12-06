import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError, errorMessage } from "../api/client";
import type { Edition, ImputationMode } from "../api/types";
import { defaultEditionImputation, editionImputation } from "../domain/ranking";
import { slugFromName } from "../lib/format";
import { Button } from "./Button";
import { Dialog, DialogHeader } from "./Dialog";
import { TextAreaField, TextField } from "./Field";
import { useToast } from "./Toast";
import ui from "./ui.module.css";
import styles from "./ModelDialog.module.css";

interface EditionDialogProps {
  open: boolean;
  edition?: Edition | null;
  onClose: () => void;
  onSaved: (slug: string) => void;
}

function parsePercentInput(raw: string): { value: number | null; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: null, error: "请输入 0–100 之间的比例" };
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
    return { value: null, error: "请输入 0–100 之间的比例" };
  }
  return { value: parsed };
}

export function EditionDialog({ open, edition = null, onClose, onSaved }: EditionDialogProps) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [rankingNotes, setRankingNotes] = useState("");
  const [skipPolicy, setSkipPolicy] = useState<ImputationMode>("median_pct");
  const [skipPercent, setSkipPercent] = useState("60");
  const [unratedPolicy, setUnratedPolicy] = useState<ImputationMode>("exclude");
  const [unratedPercent, setUnratedPercent] = useState("0");
  const [slugTouched, setSlugTouched] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const toast = useToast();

  useEffect(() => {
    if (!open) return;
    const policy = edition ? editionImputation(edition) : defaultEditionImputation();
    setName(edition?.name ?? "");
    setSlug(edition?.slug ?? "");
    setRankingNotes(edition?.rankingNotes ?? "");
    setSkipPolicy(policy.skipPolicy);
    setSkipPercent(String(policy.skipPercent));
    setUnratedPolicy(policy.unratedPolicy);
    setUnratedPercent(String(policy.unratedPercent));
    setSlugTouched(Boolean(edition));
    setErrors({});
    setSaveError("");
  }, [open, edition]);

  const validate = () => {
    const next: Record<string, string> = {};
    const trimmedName = name.trim();
    if (trimmedName.length < 1 || trimmedName.length > 60) {
      next.name = "名称需为 1–60 个字符";
    }
    if (!edition) {
      const trimmedSlug = slug.trim().toLowerCase();
      if (!trimmedSlug) next.slug = "请填写 slug";
      else if (trimmedSlug === "order") next.slug = "slug 不能使用保留词 order";
      else if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(trimmedSlug)) {
        next.slug = "slug 只能包含小写字母、数字与连字符";
      }
    }
    if (skipPolicy !== "exclude") {
      const parsed = parsePercentInput(skipPercent);
      if (parsed.error) next.skipPercent = parsed.error;
    }
    if (unratedPolicy !== "exclude") {
      const parsed = parsePercentInput(unratedPercent);
      if (parsed.error) next.unratedPercent = parsed.error;
    }
    if ([...rankingNotes].length > 20000) {
      next.rankingNotes = "榜单备注不能超过 20000 个字符";
    }
    return next;
  };

  const handlePolicyChange = (
    side: "skip" | "unrated",
    nextMode: ImputationMode,
    currentMode: ImputationMode,
    currentRaw: string,
    setMode: (mode: ImputationMode) => void,
    setRaw: (val: string) => void,
    fieldKey: "skipPercent" | "unratedPercent",
  ) => {
    setMode(nextMode);
    if (nextMode !== "exclude" && currentMode === "exclude") {
      const trimmed = currentRaw.trim();
      if (!trimmed || Number(trimmed) === 0) {
        setRaw(side === "skip" ? "60" : "50");
      }
    }
    if (errors[fieldKey]) {
      setErrors((prev) => {
        const next = { ...prev };
        delete next[fieldKey];
        return next;
      });
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const nextErrors = validate();
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    setSaving(true);
    setSaveError("");
    const skipPctVal = skipPolicy === "exclude" ? 0 : Number(skipPercent.trim());
    const unratedPctVal = unratedPolicy === "exclude" ? 0 : Number(unratedPercent.trim());
    try {
      if (edition) {
        const updated = await api.updateEdition(edition.slug, {
          name: name.trim(),
          rankingNotes,
          skipPolicy,
          skipPercent: skipPctVal,
          unratedPolicy,
          unratedPercent: unratedPctVal,
        });
        toast("期次已更新");
        onSaved(updated.slug);
      } else {
        const created = await api.createEdition({
          name: name.trim(),
          slug: slug.trim().toLowerCase(),
          rankingNotes,
          skipPolicy,
          skipPercent: skipPctVal,
          unratedPolicy,
          unratedPercent: unratedPctVal,
        });
        toast("草稿期次已创建");
        onSaved(created.slug);
      }
      onClose();
    } catch (caught) {
      if (caught instanceof ApiError && caught.fields) setErrors(caught.fields);
      setSaveError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} width="model" labelledBy="edition-dialog-title" onRequestClose={() => !saving && onClose()}>
      <DialogHeader
        titleId="edition-dialog-title"
        kicker={edition ? "期次 / 编辑" : "期次 / 新建"}
        title={edition ? edition.name : "新建草稿期次"}
        onClose={() => !saving && onClose()}
      />
      <form onSubmit={(event) => void submit(event)} noValidate>
        <div className={ui.dialogBody}>
          <div className={styles.form}>
            <TextField
              id="edition-name"
              label="期次名称"
              value={name}
              maxLength={60}
              data-autofocus
              error={errors.name}
              onChange={(event) => {
                const value = event.target.value;
                setName(value);
                if (!edition && !slugTouched) setSlug(slugFromName(value));
              }}
            />
            {edition ? (
              <div className={styles.readonly}>
                <span className={ui.label}>slug</span>
                <span className={styles.slug}>{edition.slug}</span>
              </div>
            ) : (
              <TextField
                id="edition-slug"
                label="短标识 (slug)"
                value={slug}
                maxLength={64}
                error={errors.slug}
                hint="唯一 URL 标识，创建后不可修改；不能使用保留词 order。"
                onChange={(event) => {
                  setSlugTouched(true);
                  setSlug(event.target.value.toLowerCase());
                }}
              />
            )}
            <div className={styles.policyBlock}>
              <div className={styles.policyRow}>
                <label className={ui.label} htmlFor="edition-skip-policy">
                  Skip 折算策略
                </label>
                <div className={styles.policyControls}>
                  <select
                    id="edition-skip-policy"
                    className={`${ui.select} ${styles.policySelect}`}
                    value={skipPolicy}
                    aria-invalid={Boolean(errors.skipPolicy)}
                    onChange={(event) =>
                      handlePolicyChange(
                        "skip",
                        event.target.value as ImputationMode,
                        skipPolicy,
                        skipPercent,
                        setSkipPolicy,
                        setSkipPercent,
                        "skipPercent",
                      )
                    }
                  >
                    <option value="exclude">不计入</option>
                    <option value="median_pct">中位数比例</option>
                    <option value="mean_pct">平均数比例</option>
                  </select>
                  {skipPolicy !== "exclude" ? (
                    <div className={styles.policyPercentWrap} data-invalid={Boolean(errors.skipPercent) || undefined}>
                      <input
                        id="edition-skip-percent"
                        type="number"
                        inputMode="decimal"
                        min={0}
                        max={100}
                        step="any"
                        className={styles.policyPercentInput}
                        value={skipPercent}
                        aria-label="Skip 折算比例（0–100）"
                        aria-invalid={Boolean(errors.skipPercent)}
                        onChange={(event) => setSkipPercent(event.target.value)}
                      />
                      <span className={styles.policyPercentSuffix} aria-hidden="true">
                        %
                      </span>
                    </div>
                  ) : null}
                </div>
                {errors.skipPolicy || errors.skipPercent ? (
                  <p className={ui.error} role="alert">
                    {errors.skipPolicy ?? errors.skipPercent}
                  </p>
                ) : null}
              </div>

              <div className={styles.policyRow}>
                <label className={ui.label} htmlFor="edition-unrated-policy">
                  未评分折算策略
                </label>
                <div className={styles.policyControls}>
                  <select
                    id="edition-unrated-policy"
                    className={`${ui.select} ${styles.policySelect}`}
                    value={unratedPolicy}
                    aria-invalid={Boolean(errors.unratedPolicy)}
                    onChange={(event) =>
                      handlePolicyChange(
                        "unrated",
                        event.target.value as ImputationMode,
                        unratedPolicy,
                        unratedPercent,
                        setUnratedPolicy,
                        setUnratedPercent,
                        "unratedPercent",
                      )
                    }
                  >
                    <option value="exclude">不计入</option>
                    <option value="median_pct">中位数比例</option>
                    <option value="mean_pct">平均数比例</option>
                  </select>
                  {unratedPolicy !== "exclude" ? (
                    <div className={styles.policyPercentWrap} data-invalid={Boolean(errors.unratedPercent) || undefined}>
                      <input
                        id="edition-unrated-percent"
                        type="number"
                        inputMode="decimal"
                        min={0}
                        max={100}
                        step="any"
                        className={styles.policyPercentInput}
                        value={unratedPercent}
                        aria-label="未评分折算比例（0–100）"
                        aria-invalid={Boolean(errors.unratedPercent)}
                        onChange={(event) => setUnratedPercent(event.target.value)}
                      />
                      <span className={styles.policyPercentSuffix} aria-hidden="true">
                        %
                      </span>
                    </div>
                  ) : null}
                </div>
                {errors.unratedPolicy || errors.unratedPercent ? (
                  <p className={ui.error} role="alert">
                    {errors.unratedPolicy ?? errors.unratedPercent}
                  </p>
                ) : null}
              </div>
            </div>
            <TextAreaField
              id="edition-notes"
              label="当期榜单备注（Markdown）"
              value={rankingNotes}
              rows={6}
              error={errors.rankingNotes}
              onChange={(event) => setRankingNotes(event.target.value)}
            />
            {saveError ? (
              <p className={ui.error} role="alert">
                {saveError}
              </p>
            ) : null}
          </div>
        </div>
        <div className={ui.dialogFoot}>
          <span />
          <div className={ui.actions}>
            <Button onClick={onClose} disabled={saving}>
              取消
            </Button>
            <Button type="submit" variant="primary" disabled={saving}>
              {saving ? "保存中…" : edition ? "保存期次" : "创建期次"}
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
