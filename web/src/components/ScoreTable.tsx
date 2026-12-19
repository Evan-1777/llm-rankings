import type { ComponentPropsWithoutRef, PointerEvent } from "react";
import styles from "./ScoreTable.module.css";

// Highlight the column on the table itself, without re-rendering all the scores.
function followColumn(event: PointerEvent<HTMLTableElement>) {
  if (event.pointerType !== "mouse") return;
  const cell = event.target instanceof Element ? event.target.closest("td, th") : null;
  if (!(cell instanceof HTMLTableCellElement)) return;
  const table = event.currentTarget;
  table.style.setProperty("--column-x", `${cell.offsetLeft}px`);
  table.style.setProperty("--column-width", `${cell.offsetWidth}px`);
}

export function ScoreTable({ className, ...props }: ComponentPropsWithoutRef<"table">) {
  return <table {...props} className={`${styles.table} ${className}`} onPointerOver={followColumn} />;
}
