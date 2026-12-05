import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError, errorMessage } from "../api/client";
import type { Edition } from "../api/types";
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

export function EditionDialog({ open, edition = null, onClose, onSaved }: EditionDialogProps) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [rankingNotes, setRankingNotes] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const toast = useToast();

  useEffect(() => {
    if (!open) return;
    setName(edition?.name ?? "");
    setSlug(edition?.slug ?? "");
    setRankingNotes(edition?.rankingNotes ?? "");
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
    if ([...rankingNotes].length > 20000) {
      next.rankingNotes = "榜单备注不能超过 20000 个字符";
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
      if (edition) {
        const updated = await api.updateEdition(edition.slug, {
          name: name.trim(),
          rankingNotes,
        });
        toast("期次已更新");
        onSaved(updated.slug);
      } else {
        const created = await api.createEdition({
          name: name.trim(),
          slug: slug.trim().toLowerCase(),
          rankingNotes,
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
      <form onSubmit={(event) => void submit(event)}>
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
