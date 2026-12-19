import { useCallback, useState } from "react";
import { ApiError, errorMessage } from "../api/client";

/** Shared submit lock, field validation errors, and ApiError mapping for form dialogs. */
export function useDialogForm() {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState(false);

  const reset = useCallback(() => {
    setErrors({});
    setFormError("");
  }, []);

  const clearFieldError = useCallback((key: string) => {
    setErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

  const runSubmit = useCallback(async (validate: () => Record<string, string>, action: () => Promise<void>) => {
    const nextErrors = validate();
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    setBusy(true);
    setFormError("");
    try {
      await action();
    } catch (caught) {
      if (caught instanceof ApiError && caught.fields) setErrors(caught.fields);
      setFormError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }, []);

  return { errors, formError, busy, reset, clearFieldError, runSubmit };
}
