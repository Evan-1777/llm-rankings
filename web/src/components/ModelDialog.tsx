import { useEffect, useMemo, useState, type FormEvent } from "react";
import { api, ApiError, errorMessage } from "../api/client";
import type { ModelSummary } from "../api/types";
import { slugFromName } from "../lib/format";
import { Button } from "./Button";
import { Dialog, DialogHeader } from "./Dialog";
import { Field, TextAreaField, TextField } from "./Field";
import { useToast } from "./Toast";
import ui from "./ui.module.css";
import styles from "./ModelDialog.module.css";

interface ModelDialogProps {
  open: boolean;
  model?: ModelSummary | null;
  models?: ReadonlyArray<{ vendor: string }>;
  editionSlug?: string;
  onClose: () => void;
  onSaved: () => void;
}

const EXISTING_VENDOR = "existing:";
const NEW_VENDOR = "new";

export function ModelDialog({ open, model = null, models = [], editionSlug, onClose, onSaved }: ModelDialogProps) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [vendor, setVendor] = useState("");
  const [commentary, setCommentary] = useState("");
  const [commentaryPublic, setCommentaryPublic] = useState(false);
  const [commentaryAt, setCommentaryAt] = useState("");
  const [notes, setNotes] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [customVendor, setCustomVendor] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const toast = useToast();

  useEffect(() => {
    if (!open) return;
    setName(model?.name ?? "");
    setSlug(model?.slug ?? "");
    setVendor(model?.vendor ?? "");
    setCommentary(model?.commentary ?? "");
    setCommentaryPublic(model?.commentaryPublic ?? false);
    setCommentaryAt(model?.commentaryAt ?? "");
    setNotes(model?.notes ?? "");
    setSlugTouched(Boolean(model));
    setCustomVendor(false);
    setErrors({});
    setSaveError("");
  }, [open, model]);

  const vendorChoices = useMemo(() => {
    const seen = new Set<string>();
    const choices: string[] = [];
    const add = (raw: string | undefined) => {
      const value = raw?.trim() ?? "";
      if (!value || seen.has(value)) return;
      seen.add(value);
      choices.push(value);
    };
    for (const item of models) add(item.vendor);
    add(model?.vendor);
    return choices.sort((a, b) => a.localeCompare(b, "zh-CN"));
  }, [models, model]);
  const hasChoices = vendorChoices.length > 0;
  const showVendorInput = customVendor || !hasChoices;
  const vendorSelection = customVendor
    ? NEW_VENDOR
    : vendor && vendorChoices.includes(vendor)
      ? `${EXISTING_VENDOR}${vendor}`
      : "";

  const onVendorSelect = (value: string) => {
    if (value === NEW_VENDOR) {
      setCustomVendor(true);
      setVendor("");
      return;
    }
    setCustomVendor(false);
    setVendor(value.startsWith(EXISTING_VENDOR) ? value.slice(EXISTING_VENDOR.length) : "");
  };

  const onNameChange = (value: string) => {
    setName(value);
    if (!model && !slugTouched) setSlug(slugFromName(value));
  };

  const validate = () => {
    const next: Record<string, string> = {};
    if (!name.trim()) next.name = "请填写模型名称";
    if (!model) {
      if (!slug.trim()) next.slug = "请填写 slug";
      else if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
        next.slug = "slug 只能包含小写字母、数字与连字符";
      }
    }
    if (vendor.length > 80) next.vendor = "厂商不能超过 80 个字符";
    if (commentary.length > 500) next.commentary = "评语不能超过 500 个字符";
    if (notes.length > 2000) next.notes = "备注不能超过 2000 个字符";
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
      if (model) {
        await api.updateModel(model.slug, {
          name: name.trim(),
          vendor: vendor.trim(),
          notes,
          commentary,
          commentaryPublic,
          commentaryAt,
        });
        toast("模型已更新");
      } else {
        await api.createModel({
          name: name.trim(),
          slug: slug.trim(),
          vendor: vendor.trim(),
          notes,
          editionSlug,
        });
        toast("模型已创建");
      }
      onSaved();
      onClose();
    } catch (error) {
      if (error instanceof ApiError && error.fields) setErrors(error.fields);
      setSaveError(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} width="model" labelledBy="model-title" onRequestClose={onClose}>
      <DialogHeader titleId="model-title" kicker={model ? "模型档案 / 编辑" : "模型档案 / 新建"} title={model ? model.name : "新增模型"} onClose={onClose} />
      <form onSubmit={(event) => void submit(event)}>
        <div className={ui.dialogBody}>
          <div className={styles.form}>
            <TextField
              id="model-name"
              label="名称"
              value={name}
              maxLength={80}
              data-autofocus
              error={errors.name}
              onChange={(event) => onNameChange(event.target.value)}
            />
            {model ? (
              <div className={styles.readonly}>
                <span className={ui.label}>slug</span>
                <span className={styles.slug}>{model.slug}</span>
              </div>
            ) : (
              <TextField
                id="model-slug"
                label="slug"
                value={slug}
                maxLength={64}
                error={errors.slug}
                hint="由名称生成；纯中文名称需要手动填写。"
                onChange={(event) => {
                  setSlugTouched(true);
                  setSlug(event.target.value.toLowerCase());
                }}
              />
            )}
            {hasChoices ? (
              <Field label="厂商" htmlFor="model-vendor-select" error={customVendor ? undefined : errors.vendor}>
                <select
                  id="model-vendor-select"
                  className={ui.select}
                  value={vendorSelection}
                  aria-invalid={Boolean(!customVendor && errors.vendor)}
                  onChange={(event) => onVendorSelect(event.target.value)}
                >
                  <option value="">不填写</option>
                  {vendorChoices.map((choice) => (
                    <option key={choice} value={`${EXISTING_VENDOR}${choice}`}>
                      {choice}
                    </option>
                  ))}
                  <option value={NEW_VENDOR}>新厂商…</option>
                </select>
              </Field>
            ) : null}
            {showVendorInput ? (
              <TextField
                id="model-vendor"
                label={hasChoices ? "新厂商" : "厂商"}
                value={vendor}
                maxLength={80}
                autoFocus
                error={errors.vendor}
                onChange={(event) => setVendor(event.target.value)}
              />
            ) : null}
            {model ? (
              <>
                <TextAreaField
                  id="model-commentary"
                  label="模型评语"
                  value={commentary}
                  maxLength={500}
                  rows={3}
                  error={errors.commentary}
                  hint="公开后显示在详情页底部。"
                  onChange={(event) => setCommentary(event.target.value)}
                />
                <TextField
                  id="model-commentary-at"
                  label="评语时间"
                  type="date"
                  value={commentaryAt}
                  error={errors.commentaryAt}
                  onChange={(event) => setCommentaryAt(event.target.value)}
                />
                <div>
                  <label className={ui.checkboxRow}>
                    <input
                      type="checkbox"
                      checked={commentaryPublic}
                      onChange={(event) => setCommentaryPublic(event.target.checked)}
                    />
                    公开显示
                  </label>
                  <p className={ui.hint}>关闭后仅管理员在详情页可见。</p>
                </div>
              </>
            ) : null}
            <TextAreaField
              id="model-notes"
              label="私人备注"
              value={notes}
              maxLength={2000}
              rows={4}
              error={errors.notes}
              hint="仅管理员可见。"
              onChange={(event) => setNotes(event.target.value)}
            />
            {saveError ? (
              <p className={ui.error} role="alert">
                {saveError}
              </p>
            ) : null}
          </div>
        </div>
        <div className={ui.dialogFoot}>
          <span className={styles.footHint}>{model ? "slug 创建后不可修改" : "创建后可继续补充评分"}</span>
          <div className={ui.actions}>
            <Button onClick={onClose}>取消</Button>
            <Button type="submit" variant="primary" disabled={saving}>
              {saving ? "保存中…" : model ? "保存模型" : "创建模型"}
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
