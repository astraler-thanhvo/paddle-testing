// Types shared between the API (src/routes) and the dashboard.

export type PaddleEnv = "sandbox" | "production";

/** Label used (in DB filters and folder names) for webhooks received with no test case set. */
export const UNLABELED = "_unlabeled";

export interface Settings {
  testCase: string;
  webhookResponseStatus: number;
}

export interface SettingsResponse extends Settings {
  env: PaddleEnv;
}

export type EventGroup = "transaction" | "subscription" | "adjustment" | "payout";

export interface EventInfo {
  type: string;
  group: EventGroup;
  description: string;
  howToTrigger: string;
}

export interface WebhookSummary {
  id: number;
  received_at: string;
  event_id: string | null;
  event_type: string;
  occurred_at: string | null;
  notification_id: string | null;
  entity_id: string | null;
  entity_status: string | null;
  subscription_id: string | null;
  transaction_id: string | null;
  customer_id: string | null;
  signature_valid: boolean;
  response_status: number;
  test_case: string | null;
  file_path: string;
}

export interface WebhookDetail extends WebhookSummary {
  headers: Record<string, string>;
  payload: unknown;
}

export const WEBHOOK_FILTER_KEYS = ["event_type", "test_case", "subscription_id", "transaction_id", "customer_id", "q"] as const;
export type WebhookFilter = Partial<Record<(typeof WEBHOOK_FILTER_KEYS)[number], string>>;

export interface CoverageItem extends EventInfo {
  count: number;
  invalid_signature_count: number;
  last_received_at: string | null;
  test_cases: string[];
}

export interface CoverageResponse {
  tracked: CoverageItem[];
  /** Received event types outside the tracked set (e.g. customer.*). */
  others: { event_type: string; count: number }[];
}

export interface TestCaseSummary {
  test_case: string;
  count: number;
  first_at: string;
  last_at: string;
  event_types: string[];
}

export interface ApiCallLog {
  id: number;
  at: string;
  test_case: string | null;
  method: string;
  path: string;
  status: number | null;
  request: unknown;
  response: unknown;
}

export interface EntityLabel {
  entity_id: string;
  test_case: string;
  updated_at: string;
}

export interface ApiErrorBody {
  error: string;
  status?: number;
  paddle?: unknown;
}
