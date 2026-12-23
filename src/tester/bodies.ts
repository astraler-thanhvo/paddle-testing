// Pure builders for the Paddle requests the tester page sends. Each returns the exact
// method/path/body so the page can show it before sending.

export type Method = "GET" | "POST" | "PATCH";
export interface PaddleCall {
  method: Method;
  path: string;
  body?: Record<string, unknown>;
}

/** Paddle rejects a next_billed_at less than 30 minutes away (subscription_next_billed_at_too_soon). */
export const MIN_FAST_FORWARD_MINUTES = 30;
/** Keeps the request valid despite clock skew and latency. */
const FAST_FORWARD_BUFFER_MS = 30_000;

export type EffectiveFrom = "immediately" | "next_billing_period";

/** Moves next_billed_at close so Paddle renews for real; do_not_bill is the only mode allowed for trials. */
export function fastForward(subId: string, minutes: number, now = Date.now()): PaddleCall {
  const safeMinutes = Math.max(minutes, MIN_FAST_FORWARD_MINUTES);
  return {
    method: "PATCH",
    path: `/subscriptions/${subId}`,
    body: {
      next_billed_at: new Date(now + safeMinutes * 60_000 + FAST_FORWARD_BUFFER_MS).toISOString(),
      proration_billing_mode: "do_not_bill",
    },
  };
}

export const cancel = (subId: string, effectiveFrom: EffectiveFrom): PaddleCall => ({
  method: "POST",
  path: `/subscriptions/${subId}/cancel`,
  body: { effective_from: effectiveFrom },
});

export function pause(subId: string, effectiveFrom: EffectiveFrom, resumeInMinutes?: number, now = Date.now()): PaddleCall {
  return {
    method: "POST",
    path: `/subscriptions/${subId}/pause`,
    body: {
      effective_from: effectiveFrom,
      ...(resumeInMinutes ? { resume_at: new Date(now + resumeInMinutes * 60_000).toISOString() } : {}),
    },
  };
}

export const resume = (subId: string): PaddleCall => ({
  method: "POST",
  path: `/subscriptions/${subId}/resume`,
  body: { effective_from: "immediately" },
});

/** The only update Paddle allows on a past_due subscription. */
export const removeScheduledChange = (subId: string): PaddleCall => ({
  method: "PATCH",
  path: `/subscriptions/${subId}`,
  body: { scheduled_change: null },
});

// ---------- transactions ----------

interface Totals {
  subtotal: string;
  tax: string;
  total: string;
  [key: string]: unknown;
}
export interface TesterTransaction {
  id: string;
  status: string;
  customer_id: string | null;
  subscription_id: string | null;
  currency_code: string;
  details: {
    totals: Totals & { fee?: string | null; earnings?: string | null; currency_code?: string };
    payout_totals: (Totals & Record<string, unknown>) | null;
    line_items: { id: string; tax_rate: string; totals: Totals }[];
  } | null;
}

/** Partial amounts are minor units (tax inclusive), keyed by line item id; blank items are skipped. */
export function refund(
  txn: TesterTransaction,
  type: "full" | "partial",
  reason: string,
  partialAmounts: Record<string, string> = {},
): PaddleCall {
  const items =
    type === "partial"
      ? Object.entries(partialAmounts)
          .filter(([, amount]) => amount.trim() !== "")
          .map(([item_id, amount]) => ({ item_id, type: "partial", amount: amount.trim() }))
      : undefined;
  return {
    method: "POST",
    path: "/adjustments",
    body: { action: "refund", type, transaction_id: txn.id, reason, ...(items ? { items } : {}) },
  };
}

// ---------- chargebacks (simulated) ----------

export const CHARGEBACK_ACTIONS = [
  "chargeback",
  "chargeback_warning",
  "chargeback_reverse",
  "chargeback_warning_reverse",
] as const;
export type ChargebackAction = (typeof CHARGEBACK_ACTIONS)[number];
/** Dispute fee (minor units): production varies between 1500 and 2000; a simulation bills nothing. */
export const CHARGEBACK_FEE_MINOR = "2000";

const ID_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
export const randomId = (prefix: string) =>
  `${prefix}_${Array.from(crypto.getRandomValues(new Uint8Array(26)), (b) => ID_ALPHABET[b % 32]).join("")}`;

const AMOUNT_KEYS = new Set(["amount", "subtotal", "tax", "total", "fee", "earnings", "retained_fee"]);

/**
 * Paddle signs adjustment amounts: positive for a refund or chargeback, negative for its reversal
 * (see the credit_reverse example in https://developer.paddle.com/api-reference/adjustments/list-adjustments/).
 * Returns `payload` with its amounts negated when `action` is a `*_reverse`, else unchanged.
 */
export function signAmounts<T extends Record<string, unknown>>(payload: T, action: string): T {
  return action.endsWith("_reverse") ? (negateAmounts(payload) as T) : payload;
}

function negateAmounts(value: unknown, key = ""): unknown {
  if (Array.isArray(value)) return value.map((v) => negateAmounts(v));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, negateAmounts(v, k)]));
  }
  if (typeof value !== "string" || !AMOUNT_KEYS.has(key) || Number(value) === 0) return value;
  return value.startsWith("-") ? value.slice(1) : `-${value}`;
}

/**
 * Chargebacks are read-only in the API and sandbox has no dispute card, so they can only be
 * sent as an adjustment.created simulation. The adjustment mirrors a full refund of `txn`,
 * with negative amounts for a reversal.
 */
export function chargebackAdjustment(
  txn: TesterTransaction,
  action: ChargebackAction,
  reason: string,
  now = new Date(),
  id = randomId("adj"),
): Record<string, unknown> {
  if (!txn.details) throw new Error(`Transaction ${txn.id} has no details (is it completed?)`);
  const { totals, payout_totals, line_items } = txn.details;
  const pick = (t: Totals) => ({ subtotal: t.subtotal, tax: t.tax, total: t.total });
  const adjustmentTotals = (t: Totals & Record<string, unknown>) => ({
    ...pick(t),
    fee: t.fee ?? "0",
    earnings: t.earnings ?? "0",
    // Paddle keeps its fee on a chargeback (production: retained_fee = fee).
    retained_fee: t.fee ?? "0",
    currency_code: t.currency_code ?? txn.currency_code,
  });
  const addsFee = action === "chargeback" || action === "chargeback_warning";
  const iso = now.toISOString();
  const adjustment = {
    id,
    action,
    type: "full",
    status: "approved",
    reason,
    transaction_id: txn.id,
    subscription_id: txn.subscription_id,
    customer_id: txn.customer_id,
    currency_code: txn.currency_code,
    items: line_items.map((li) => ({
      id: randomId("adjitm"),
      item_id: li.id,
      type: "full",
      amount: li.totals.total,
      proration: null,
      totals: pick(li.totals),
    })),
    totals: adjustmentTotals(totals),
    payout_totals: payout_totals && {
      ...adjustmentTotals(payout_totals),
      chargeback_fee: { amount: addsFee ? CHARGEBACK_FEE_MINOR : "0", original: null },
    },
    tax_rates_used: line_items.map((li) => ({ tax_rate: li.tax_rate, totals: pick(li.totals) })),
    credit_applied_to_balance: null,
    created_at: iso,
    updated_at: iso,
  };
  return signAmounts(adjustment, action);
}

export const createSimulation = (destinationId: string, payload: Record<string, unknown>, now = new Date()): PaddleCall => ({
  method: "POST",
  path: "/simulations",
  body: {
    notification_setting_id: destinationId,
    // Paddle limits simulation names to 50 characters.
    name: `tester ${String(payload.action)} ${now.toISOString().slice(0, 19)}`.slice(0, 50),
    type: "adjustment.created",
    payload,
  },
});
