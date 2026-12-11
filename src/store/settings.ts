import { db } from "../db";
import { HttpError } from "../errors";
import type { Settings } from "../shared/types";

const DEFAULTS: Settings = { testCase: "", webhookResponseStatus: 200 };
const ALLOWED_RESPONSE_STATUSES = new Set([200, 400, 500]);

const selectAll = db.query<{ key: string; value: string }, []>("SELECT key, value FROM settings");
const upsert = db.query<void, [string, string]>(
  "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
);

export function getSettings(): Settings {
  const stored = new Map(selectAll.all().map((r) => [r.key, r.value]));
  return {
    testCase: stored.get("testCase") ?? DEFAULTS.testCase,
    webhookResponseStatus: Number(stored.get("webhookResponseStatus") ?? DEFAULTS.webhookResponseStatus),
  };
}

export function updateSettings(patch: Partial<Settings>): Settings {
  if (patch.testCase !== undefined) upsert.run("testCase", patch.testCase.trim());
  if (patch.webhookResponseStatus !== undefined) {
    if (!ALLOWED_RESPONSE_STATUSES.has(patch.webhookResponseStatus)) {
      throw new HttpError(400, `webhookResponseStatus must be one of ${[...ALLOWED_RESPONSE_STATUSES].join(", ")}`);
    }
    upsert.run("webhookResponseStatus", String(patch.webhookResponseStatus));
  }
  return getSettings();
}
