import type {
  Bootstrap,
  Dimension,
  DimensionInput,
  DisplaySettings,
  Edition,
  EditionCopyInput,
  EditionInput,
  EditionModelEntry,
  EditionModelsSyncInput,
  EditionPatch,
  EditionSummary,
  ErrorEnvelope,
  ModelDetail,
  ModelInput,
  ModelPatch,
  ModelResponse,
  ModelSummary,
  Rankings,
  ScoreResponse,
} from "./types";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields?: Record<string, string>;

  constructor(status: number, code: string, message: string, fields?: Record<string, string>) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (import.meta.env.DEV && "__A_CODE_DEMO_CONFIG__" in window) {
    // Let StrictMode cancel its first effect before the preview proxy sees a request.
    await Promise.resolve();
    init.signal?.throwIfAborted();
    // Native mocks match paths only, not edition query parameters.
    if (new URL(path, location.origin).searchParams.get("edition") === "previous") {
      path = path.replace("/api/", "/api/previous/");
    }
  }
  if (init.body != null) headers.set("Content-Type", "application/json");
  const response = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers,
  });
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  let payload: unknown = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  if (!response.ok) {
    if (response.status === 401) {
      window.dispatchEvent(new Event("llmrank:unauthorized"));
    }
    const envelope = payload as ErrorEnvelope | null;
    throw new ApiError(
      response.status,
      envelope?.error?.code ?? "error",
      envelope?.error?.message ?? "请求失败，请稍后重试",
      envelope?.error?.fields,
    );
  }
  return payload as T;
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const fieldMessage = error.fields ? Object.values(error.fields)[0] : undefined;
    return fieldMessage ?? error.message;
  }
  if (error instanceof Error && error.name === "AbortError") return "";
  return "请求失败，请稍后重试";
}

export const api = {
  bootstrap: (signal?: AbortSignal) => request<Bootstrap>("/api/bootstrap", { signal }),
  login: (password: string) =>
    request<{ authenticated: boolean }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ password }),
    }),
  logout: () => request<{ authenticated: boolean }>("/api/auth/logout", { method: "POST" }),

  rankings: (
    includeHidden: boolean,
    signal?: AbortSignal,
    edition?: string,
    dimensionId?: number,
  ) => {
    const params = new URLSearchParams();
    if (includeHidden) params.set("includeHidden", "1");
    if (edition) params.set("edition", edition);
    if (dimensionId != null && Number.isFinite(dimensionId) && dimensionId > 0) {
      params.set("dimensionId", String(dimensionId));
    }
    const qs = params.toString();
    return request<Rankings>(`/api/rankings${qs ? `?${qs}` : ""}`, { signal });
  },

  editions: (signal?: AbortSignal) =>
    request<{ editions: EditionSummary[]; defaultEditionSlug: string | null }>("/api/editions", { signal }),
  createEdition: (input: EditionInput) =>
    request<Edition>("/api/editions", { method: "POST", body: JSON.stringify(input) }),
  updateEdition: (slug: string, patch: EditionPatch) =>
    request<Edition>(`/api/editions/${encodeURIComponent(slug)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  reorderEditions: (ids: number[]) =>
    request<void>("/api/editions/order", { method: "PUT", body: JSON.stringify({ ids }) }),
  copyEdition: (slug: string, input: EditionCopyInput) =>
    request<Edition>(`/api/editions/${encodeURIComponent(slug)}/copy`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  deleteEdition: (slug: string) =>
    request<void>(`/api/editions/${encodeURIComponent(slug)}`, { method: "DELETE" }),
  editionModels: (slug: string, signal?: AbortSignal) =>
    request<{ edition: Edition; models: EditionModelEntry[] }>(
      `/api/editions/${encodeURIComponent(slug)}/models`,
      { signal },
    ),
  syncEditionModels: (slug: string, input: EditionModelsSyncInput) =>
    request<{ edition: Edition; models: EditionModelEntry[] }>(
      `/api/editions/${encodeURIComponent(slug)}/models`,
      { method: "PUT", body: JSON.stringify(input) },
    ),

  displaySettings: (signal?: AbortSignal) => request<DisplaySettings>("/api/display-settings", { signal }),
  updateDisplaySettings: (input: DisplaySettings) =>
    request<DisplaySettings>("/api/display-settings", { method: "PUT", body: JSON.stringify(input) }),

  dimensions: (includeArchived: boolean, signal?: AbortSignal, edition?: string) => {
    const params = new URLSearchParams();
    if (includeArchived) params.set("includeArchived", "1");
    if (edition) params.set("edition", edition);
    const qs = params.toString();
    return request<{ edition: Edition | null; dimensions: Dimension[] }>(
      `/api/dimensions${qs ? `?${qs}` : ""}`,
      { signal },
    );
  },
  createDimension: (input: DimensionInput) =>
    request<Dimension>("/api/dimensions", { method: "POST", body: JSON.stringify(input) }),
  updateDimension: (id: number, input: Partial<Omit<DimensionInput, "editionSlug">>) =>
    request<Dimension>(`/api/dimensions/${id}`, { method: "PATCH", body: JSON.stringify(input) }),
  setDimensionArchived: (id: number, archived: boolean) =>
    request<Dimension>(`/api/dimensions/${id}/${archived ? "archive" : "restore"}`, { method: "POST" }),
  deleteDimension: (id: number) => request<void>(`/api/dimensions/${id}`, { method: "DELETE" }),
  reorderDimensions: (editionSlug: string, ids: number[]) =>
    request<void>("/api/dimensions/order", {
      method: "PUT",
      body: JSON.stringify({ editionSlug, ids }),
    }),

  models: (includeArchived: boolean, signal?: AbortSignal) =>
    request<{ models: ModelSummary[] }>(
      `/api/models${includeArchived ? "?includeArchived=1" : ""}`,
      { signal },
    ),
  model: (slug: string, signal?: AbortSignal, edition?: string) => {
    const params = new URLSearchParams();
    if (edition) params.set("edition", edition);
    const qs = params.toString();
    return request<ModelDetail>(
      `/api/models/${encodeURIComponent(slug)}${qs ? `?${qs}` : ""}`,
      { signal },
    );
  },
  createModel: (input: ModelInput) =>
    request<ModelResponse>("/api/models", { method: "POST", body: JSON.stringify(input) }),
  updateModel: (slug: string, patch: ModelPatch) =>
    request<ModelResponse>(`/api/models/${encodeURIComponent(slug)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteModel: (slug: string) =>
    request<void>(`/api/models/${encodeURIComponent(slug)}`, { method: "DELETE" }),
  setModelArchived: (slug: string, archived: boolean) =>
    request<ModelResponse>(
      `/api/models/${encodeURIComponent(slug)}/${archived ? "archive" : "restore"}`,
      { method: "POST" },
    ),
  putModelText: (slug: string, dimensionId: number, text: string) =>
    request<void>(`/api/models/${encodeURIComponent(slug)}/texts/${dimensionId}`, {
      method: "PUT",
      body: JSON.stringify({ text }),
    }),

  putScore: (slug: string, dimensionId: number, value: number, note?: string) =>
    request<ScoreResponse>(`/api/models/${encodeURIComponent(slug)}/scores/${dimensionId}`, {
      method: "PUT",
      body: JSON.stringify(note === undefined ? { value } : { value, note }),
    }),
  deleteScore: (slug: string, dimensionId: number) =>
    request<void>(`/api/models/${encodeURIComponent(slug)}/scores/${dimensionId}`, {
      method: "DELETE",
    }),
  putSkip: (slug: string, dimensionId: number) =>
    request<void>(`/api/models/${encodeURIComponent(slug)}/skips/${dimensionId}`, {
      method: "PUT",
    }),
  deleteSkip: (slug: string, dimensionId: number) =>
    request<void>(`/api/models/${encodeURIComponent(slug)}/skips/${dimensionId}`, {
      method: "DELETE",
    }),
};
