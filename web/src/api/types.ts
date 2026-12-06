export interface Counts {
  models: number;
  scoredModels: number;
  dimensions: number;
}

export interface Dimension {
  id: number;
  name: string;
  description: string;
  weight: number;
  textMode: boolean;
  /** Dimensions sharing a name form one board column; empty means no group. */
  groupName: string;
  /** Fixed percentage baseline; null means the current highest score is used. */
  baselineMax: number | null;
  /** Baseline used by the current snapshot; only the list and export fill it. */
  effectiveBaselineMax?: number | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type ImputationMode = "exclude" | "median_pct" | "mean_pct";

export interface EditionImputation {
  skipPolicy: ImputationMode;
  skipPercent: number;
  unratedPolicy: ImputationMode;
  unratedPercent: number;
}

export interface EditionInput {
  name: string;
  slug: string;
  rankingNotes?: string;
  skipPolicy?: ImputationMode;
  skipPercent?: number;
  unratedPolicy?: ImputationMode;
  unratedPercent?: number;
}

export interface EditionPatch {
  name?: string;
  rankingNotes?: string;
  published?: boolean;
  isDefault?: boolean;
  skipPolicy?: ImputationMode;
  skipPercent?: number;
  unratedPolicy?: ImputationMode;
  unratedPercent?: number;
}

export interface EditionCopyInput {
  name: string;
  slug: string;
  copyDimensions: boolean;
  copyModels: boolean;
  copyScores: boolean;
  copyNotes: boolean;
}

export interface EditionModelEntry {
  modelSlug: string;
  name: string;
  vendor: string;
  joined: boolean;
  hidden: boolean;
  scoreCount: number;
  scoredDimensions: number;
}

export interface EditionModelsSyncInput {
  add?: string[];
  remove?: string[];
  hidden?: Record<string, boolean>;
}

export interface Bootstrap {
  authenticated: boolean;
  editions: EditionSummary[];
  defaultEditionSlug: string | null;
  dimensions: Dimension[];
  counts: Counts;
  totalWeight: number;
  now: string;
}

export interface RankingDimension {
  id: number;
  name: string;
  weight: number;
  /** Dimensions sharing a name form one board column; empty means no group. */
  groupName: string;
  baselineMax: number | null;
  effectiveBaselineMax: number | null;
  /** Converted value a skip contributes to the composite; null when excluded or text. */
  skipMedian: number | null;
  /** Converted value an unrated dimension contributes to a participating model; null when excluded or text. */
  unratedValue: number | null;
}

export interface RankingModel {
  slug: string;
  name: string;
  vendor: string;
  hidden: boolean;
  score: number | null;
  rank: number | null;
  /** Rated dimensions with a positive weight; skipped ones are not counted. */
  scoredCount: number;
  scores: Record<string, number>;
  /** Dimensions this model does not use; the composite imputes their median. */
  skips: number[];
}

export interface Edition {
  id: number;
  slug: string;
  name: string;
  published: boolean;
  isDefault: boolean;
  position: number;
  rankingNotes: string;
  skipPolicy: ImputationMode;
  skipPercent: number;
  unratedPolicy: ImputationMode;
  unratedPercent: number;
  createdAt: string;
  updatedAt: string;
}

export interface EditionSummary extends Edition {
  dimensionCount: number;
  modelCount: number;
}

export interface Rankings {
  edition: Edition | null;
  totalWeight: number;
  updatedAt: string | null;
  dimensions: RankingDimension[];
  models: RankingModel[];
}

export interface ModelSummary {
  slug: string;
  name: string;
  vendor: string;
  notes?: string;
  commentary?: string;
  commentaryPublic?: boolean;
  commentaryAt?: string;
  archivedAt: string | null;
  editionCount: number;
  /** Every stored score, including archived and zero-weight dimensions. */
  scoreCount: number;
  /** Scores on enabled dimensions with a positive weight. */
  scoredDimensions: number;
  updatedAt: string;
}

/** Full model row returned by create/update/archive; notes stay admin-only by route. */
export interface ModelResponse {
  slug: string;
  name: string;
  vendor: string;
  notes: string;
  archivedAt: string | null;
  commentary: string;
  commentaryPublic: boolean;
  commentaryAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface ModelDimension {
  id: number;
  name: string;
  weight: number;
  textMode: boolean;
  /** Dimensions sharing a name form one board column; empty means no group. */
  groupName: string;
  value: number | null;
  baselineMax: number | null;
  effectiveBaselineMax: number | null;
  /** Converted value a skip contributes to the composite; null when excluded or text. */
  skipMedian: number | null;
  /** Converted value an unrated dimension contributes to a participating model; null when excluded or text. */
  unratedValue: number | null;
  text?: string;
  note?: string;
}

export interface ModelDetail {
  slug: string;
  name: string;
  vendor: string;
  notes?: string;
  hidden: boolean;
  edition: Edition | null;
  editions: Edition[];
  commentary?: string;
  commentaryPublic?: boolean;
  commentaryAt?: string;
  score: number | null;
  rank: number | null;
  dimensions: ModelDimension[];
  scoredCount: number;
  dimensionCount: number;
  /** Dimensions this model does not use; the composite imputes their median. */
  skips: number[];
  updatedAt: string;
}

export interface DimensionInput {
  editionSlug: string;
  name: string;
  description: string;
  weight: number;
  textMode: boolean;
  baselineMax: number | null;
  /** null clears the group; omitted keeps the stored value. */
  groupName?: string | null;
}

export interface ModelInput {
  name: string;
  slug: string;
  vendor: string;
  notes: string;
  editionSlug?: string;
}

export interface ModelPatch {
  name?: string;
  vendor?: string;
  notes?: string;
  commentary?: string;
  commentaryPublic?: boolean;
  commentaryAt?: string;
}

export interface DisplaySettings {
  scorePercentageMode: boolean;
  scorePercentageMaxMode: boolean;
  maintenanceMode: boolean;
}

export interface ScoreResponse {
  modelSlug: string;
  dimensionId: number;
  value: number;
  note: string;
  updatedAt: string;
}

export interface ErrorEnvelope {
  error: {
    code: string;
    message: string;
    fields?: Record<string, string>;
  };
}
