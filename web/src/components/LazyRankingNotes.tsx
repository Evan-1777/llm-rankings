import { lazy, Suspense } from "react";

const AsyncRankingNotes = lazy(() =>
  import("./RankingNotes").then((module) => ({ default: module.RankingNotes })),
);

interface LazyRankingNotesProps {
  content: string;
  className?: string;
}

/** Defers loading react-markdown until the current edition actually has notes. */
export function LazyRankingNotes({ content, className }: LazyRankingNotesProps) {
  if (!content.trim()) return null;
  return (
    <Suspense fallback={null}>
      <AsyncRankingNotes content={content} className={className} />
    </Suspense>
  );
}
