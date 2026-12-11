import { useCallback, useEffect, useRef, useState } from "react";
import type { Price } from "../../shared/paddle-types";
import { api } from "./api";

/**
 * Loads data and refreshes it every `intervalMs` (0 = load once).
 * Reloads from scratch whenever `key` changes (e.g. a filter query string).
 */
export function usePoll<T>(key: string, fetcher: () => Promise<T>, intervalMs = 3000) {
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);

  const reload = useCallback(async () => {
    try {
      setData(await fetcherRef.current());
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, []);

  useEffect(() => {
    setData(null);
    reload();
    if (!intervalMs) return;
    const timer = setInterval(reload, intervalMs);
    return () => clearInterval(timer);
  }, [key, intervalMs, reload]);

  return { data, error, reload };
}

export interface ActionState {
  busy: boolean;
  result: { ok: boolean; data: unknown } | null;
  clear: () => void;
}

/** Runs one user action at a time and keeps its result/error for display. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ActionState["result"]>(null);

  const run = useCallback(async (fn: () => Promise<unknown>, onSuccess?: () => void) => {
    setBusy(true);
    try {
      setResult({ ok: true, data: await fn() });
      onSuccess?.();
    } catch (e) {
      setResult({ ok: false, data: e instanceof Error && "body" in e ? e.body : String(e) });
    } finally {
      setBusy(false);
    }
  }, []);

  const state: ActionState = { busy, result, clear: () => setResult(null) };
  return { busy, run, state };
}

let pricesPromise: Promise<Price[]> | null = null;

/** Active prices, fetched once per page load and shared by every price picker. */
export function usePrices(): Price[] {
  const [prices, setPrices] = useState<Price[]>([]);
  useEffect(() => {
    pricesPromise ??= api.get<Price[]>("/paddle/prices");
    pricesPromise.then(setPrices, () => (pricesPromise = null));
  }, []);
  return prices;
}
