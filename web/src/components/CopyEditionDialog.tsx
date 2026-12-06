import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError, errorMessage } from "../api/client";
import type { EditionSummary } from "../api/types";
import { formatEditionPolicySummary } from "../domain/ranking";
import { slugFromName } from "../lib/format";
import { Button } from "./Button";
import { Dialog, DialogHeader } from "./Dialog";
import { TextField } from "./Field";
import { useToast } from "./Toast";
import ui from "./ui.module.css";
import styles from "./ModelDialog.module.css";

interface CopyEditionDialogProps {
  open: boolean;
  source: EditionSummary | null;
  onClose: () => void;
  onSaved: (slug: string) => void;
}

export function CopyEditionDialog({ open, source, onClose, onSaved }: CopyEditionDialogProps) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [copyDimensions, setCopyDimensions] = useState(true);
  const [copyModels, setCopyModels] = useState(true);
  const [copyNotes, setCopyNotes] = useState(true);
  const [copyScores, setCopyScores] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const toast = useToast();

  useEffect(() => {
    if (!open || !source) return;
    const suggestedName = `${source.name} 副本`.slice(0, 60);
    setName(suggestedName);
    setSlug(`${source.slug}-copy`.slice(0, 64));
    setSlugTouched(false);
    setCopyDimensions(true);
    setCopyModels(true);
    setCopyNotes(true);
    setCopyScores(false);
    setErrors({});
    setSaveError("");
  }, [open, source]);

  if (!source) return null;

  const canCopyScores = copyDimensions && copyModels;

  const validate = () => {
    const next: Record<string, string> = {};
    const trimmedName = name.trim();
    if (trimmedName.length < 1 || trimmedName.length > 60) {
      next.name = "名称需为 1–60 个字符";
    }
    const trimmedSlug = slug.trim().toLowerCase();
    if (!trimmedSlug) next.slug = "请填写 slug";
    else if (trimmedSlug === "order") next.slug = "slug 不能使用保留词 order";
    else if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(trimmedSlug)) {
      next.slug = "slug 只能包含小写字母、数字与连字符";
    }
    return next;
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const nextErrors = validate();
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    setSaving(true);
    setSaveError("");
    try {
      const copied = await api.copyEdition(source.slug, {
        name: name.trim(),
        slug: slug.trim().toLowerCase(),
        copyDimensions,
        copyModels,
        copyScores: canCopyScores && copyScores,
        copyNotes,
      });
      toast("已复制生成新草稿期次");
      onSaved(copied.slug);
      onClose();
    } catch (caught) {
      if (caught instanceof ApiError && caught.fields) setErrors(caught.fields);
      setSaveError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} width="model" labelledBy="copy-edition-title" onRequestClose={() => !saving && onClose()}>
      <DialogHeader
        titleId="copy-edition-title"
        kicker={`期次 / 复制自「${source.name}」`}
        title="复制期次"
        onClose={() => !saving && onClose()}
      />
      <form onSubmit={(event) => void submit(event)}>
        <div className={ui.dialogBody}>
          <div className={styles.form}>
            <TextField
              id="copy-edition-name"
              label="新期次名称"
              value={name}
              maxLength={60}
              data-autofocus
              error={errors.name}
              onChange={(event) => {
                const value = event.target.value;
                setName(value);
                if (!slugTouched) setSlug(slugFromName(value));
              }}
            />
            <TextField
              id="copy-edition-slug"
              label="新短标识 (slug)"
              value={slug}
              maxLength={64}
              error={errors.slug}
              onChange={(event) => {
                setSlugTouched(true);
                setSlug(event.target.value.toLowerCase());
              }}
            />

            <label className={ui.checkboxRow}>
              <input
                type="checkbox"
                checked={copyDimensions}
                onChange={(event) => {
                  const next = event.target.checked;
                  setCopyDimensions(next);
                  if (!next) setCopyScores(false);
                }}
              />
              带入维度配置（{source.dimensionCount} 个启用维度）
            </label>
            <label className={ui.checkboxRow}>
              <input
                type="checkbox"
                checked={copyModels}
                onChange={(event) => {
                  const next = event.target.checked;
                  setCopyModels(next);
                  if (!next) setCopyScores(false);
                }}
              />
              带入参评模型名单（{source.modelCount} 个模型，含本期隐藏标记）
            </label>
            <label className={ui.checkboxRow}>
              <input
                type="checkbox"
                checked={copyNotes}
                onChange={(event) => setCopyNotes(event.target.checked)}
              />
              带入榜单备注
            </label>
            <label className={ui.checkboxRow}>
              <input
                type="checkbox"
                checked={canCopyScores && copyScores}
                disabled={!canCopyScores}
                onChange={(event) => setCopyScores(event.target.checked)}
              />
              带入已有评分、跳过与文字（需同时勾选维度与名单）
            </label>
            <p className={styles.policySummary}>
              继承策略：{formatEditionPolicySummary(source)}
            </p>
            <p className={ui.hint}>复制产物默认处于未公开草稿态并排在最新位。</p>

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
              {saving ? "复制中…" : "确认复制"}
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
