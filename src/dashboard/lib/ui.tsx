import React from "react";
import type { Price } from "../../shared/paddle-types";
import { usePrices, type ActionState } from "./hooks";

export const formatDate = (iso?: string | null) => (iso ? new Date(iso).toLocaleString() : "-");

export function relativeTime(iso?: string | null): string {
  if (!iso) return "-";
  const seconds = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  const [value, unit] =
    Math.abs(seconds) < 60 ? [seconds, "s"] : Math.abs(seconds) < 3600 ? [Math.round(seconds / 60), "m"] : [Math.round(seconds / 3600), "h"];
  return value >= 0 ? `${value}${unit} ago` : `in ${-value}${unit}`;
}

export const formatMoney = (minorUnits: string, currency: string) => `${(Number(minorUnits) / 100).toFixed(2)} ${currency}`;

export function Json({ value }: { value: unknown }) {
  return <pre className="json">{JSON.stringify(value, null, 2)}</pre>;
}

export function Status({ value }: { value?: string | null }) {
  return <span className={`status status-${value ?? "none"}`}>{value ?? "-"}</span>;
}

export function ActionResult({ state }: { state: ActionState }) {
  if (!state.result) return null;
  const { ok, data } = state.result;
  return (
    <details open className={`result ${ok ? "ok" : "err"}`}>
      <summary>
        {ok ? "✔ Success" : "✘ Error"}{" "}
        <button className="link" onClick={state.clear}>
          clear
        </button>
      </summary>
      <Json value={data} />
    </details>
  );
}

export function priceLabel(p: Price): string {
  const cycle = p.billing_cycle ? `/${p.billing_cycle.frequency} ${p.billing_cycle.interval}` : " one-time";
  const trial = p.trial_period ? ` (trial ${p.trial_period.frequency} ${p.trial_period.interval})` : "";
  return `${p.product?.name ?? p.product_id} — ${p.description} — ${formatMoney(p.unit_price.amount, p.unit_price.currency_code)}${cycle}${trial} [${p.id}]`;
}

export function PriceSelect(props: { value: string; onChange: (id: string) => void; kind?: "recurring" | "one-time" }) {
  const prices = usePrices().filter((p) =>
    props.kind === "recurring" ? p.billing_cycle : props.kind === "one-time" ? !p.billing_cycle : true,
  );
  return (
    <select value={props.value} onChange={(e) => props.onChange(e.target.value)}>
      <option value="">— select price —</option>
      {prices.map((p) => (
        <option key={p.id} value={p.id}>
          {priceLabel(p)}
        </option>
      ))}
    </select>
  );
}

export function NumberInput(props: { value: number; onChange: (n: number) => void; min?: number }) {
  return (
    <input type="number" min={props.min ?? 0} value={props.value} onChange={(e) => props.onChange(Number(e.target.value))} />
  );
}
