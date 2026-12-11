// Minimal snake_case shapes of the Paddle entities this tool reads.
// Only the fields the dashboard uses are declared; payloads carry more.

export interface PaddleEntity<T> {
  data: T;
}

export interface PaddleList<T> {
  data: T[];
  meta?: { pagination?: { next: string; has_more: boolean } };
}

export interface Money {
  amount: string;
  currency_code: string;
}

export interface Duration {
  interval: "day" | "week" | "month" | "year";
  frequency: number;
}

export interface Price {
  id: string;
  product_id: string;
  description: string;
  billing_cycle: Duration | null;
  trial_period: Duration | null;
  unit_price: Money;
  product?: { id: string; name: string };
}

export interface ItemInput {
  price_id: string;
  quantity: number;
}

export type EffectiveFrom = "immediately" | "next_billing_period";

export const PRORATION_BILLING_MODES = [
  "prorated_immediately",
  "prorated_next_billing_period",
  "full_immediately",
  "full_next_billing_period",
  "do_not_bill",
] as const;
export type ProrationBillingMode = (typeof PRORATION_BILLING_MODES)[number];

export interface Subscription {
  id: string;
  status: "active" | "canceled" | "past_due" | "paused" | "trialing";
  customer_id: string;
  collection_mode: "automatic" | "manual";
  next_billed_at: string | null;
  paused_at: string | null;
  canceled_at: string | null;
  current_billing_period: { starts_at: string; ends_at: string } | null;
  scheduled_change: { action: "cancel" | "pause" | "resume"; effective_at: string; resume_at: string | null } | null;
  items: { quantity: number; price: Price }[];
}

export interface Transaction {
  id: string;
  status: "draft" | "ready" | "billed" | "paid" | "completed" | "canceled" | "past_due";
  origin: string;
  collection_mode: "automatic" | "manual";
  subscription_id: string | null;
  currency_code: string;
  created_at: string;
  details: { totals: { grand_total: string }; line_items: { id: string }[] } | null;
}

export interface Adjustment {
  id: string;
  action: string;
  type: "full" | "partial";
  status: string;
  transaction_id: string;
  created_at: string;
}

export interface NotificationSetting {
  id: string;
  description: string;
  destination: string;
  active: boolean;
  /** Only "simulation" or "all" destinations receive simulated events. */
  traffic_source?: "platform" | "simulation" | "all";
}

export interface SimulationType {
  name: string;
  label: string;
  type: "single_event" | "scenario";
  events: string[];
}

export interface SimulationRun {
  id: string;
  status: "pending" | "completed" | "canceled";
  events?: {
    id: string;
    status: "pending" | "success" | "failed" | "aborted";
    event_type: string;
    response: { status_code: number; body: string } | null;
  }[];
}
