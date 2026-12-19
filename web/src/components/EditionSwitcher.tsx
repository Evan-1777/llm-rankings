import { useId } from "react";
import type { Edition } from "../api/types";
import ui from "./ui.module.css";
import styles from "./EditionSwitcher.module.css";

interface EditionSwitcherProps {
  editions: Edition[];
  value: string | null | undefined;
  onChange: (slug: string) => void;
  showStatusTags?: boolean;
  disabled?: boolean;
  label?: string;
  hideLabel?: boolean;
}

export function EditionSwitcher({
  editions,
  value,
  onChange,
  showStatusTags = false,
  disabled = false,
  label = "期次",
  hideLabel = false,
}: EditionSwitcherProps) {
  const selectId = useId();
  if (editions.length === 0) return null;

  const active = editions.find((item) => item.slug === value) ?? editions[0];

  return (
    <div className={styles.wrap}>
      {hideLabel ? null : (
        <label htmlFor={selectId} className={styles.label}>
          {label}
        </label>
      )}
      <select
        id={selectId}
        aria-label={hideLabel ? label : undefined}
        className={styles.select}
        value={active.slug}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        {editions.map((ed) => {
          const tags: string[] = [];
          if (showStatusTags) {
            if (!ed.published) tags.push("草稿");
            if (ed.isDefault) tags.push("默认");
          }
          const suffix = tags.length > 0 ? `（${tags.join(" · ")}）` : "";
          return (
            <option key={ed.slug} value={ed.slug}>
              {ed.name}
              {suffix}
            </option>
          );
        })}
      </select>
      {showStatusTags && !active.published ? <span className={ui.draftBadge}>草稿</span> : null}
      {showStatusTags && active.isDefault ? <span className={styles.defaultTag}>默认</span> : null}
    </div>
  );
}
