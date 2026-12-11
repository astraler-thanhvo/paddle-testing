import { timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { config } from "../config";
import { UNLABELED } from "../shared/types";
import { resolveEntityLabel } from "../store/entity-labels";
import { getSettings } from "../store/settings";
import { insertWebhook } from "../store/webhooks";

interface EventPayload {
  event_id?: string;
  event_type?: string;
  occurred_at?: string;
  notification_id?: string;
  data?: Record<string, unknown>;
}

/** Same tolerance as Paddle's SDKs: reject signatures older/newer than 5 seconds (replay protection). */
const MAX_SIGNATURE_AGE_SECONDS = 5;
let deliverySeq = 0;

/**
 * Verifies `Paddle-Signature: ts=<unix>;h1=<hex>` where h1 = HMAC-SHA256(secret, `${ts}:${rawBody}`).
 * Implemented directly because the SDK's validator only works after `new Paddle()` registers its runtime.
 */
function isSignatureValid(body: string, header: string | null): boolean {
  if (!config.webhookSecret || !header) return false;
  const parts = new Map(header.split(";").map((part) => part.split("=", 2) as [string, string]));
  const ts = Number(parts.get("ts"));
  const h1 = parts.get("h1");
  if (!Number.isInteger(ts) || !h1) return false;
  if (Math.abs(Date.now() / 1000 - ts) > MAX_SIGNATURE_AGE_SECONDS) return false;

  const expected = new Bun.CryptoHasher("sha256", config.webhookSecret).update(`${ts}:${body}`).digest("hex");
  return h1.length === expected.length && timingSafeEqual(Buffer.from(h1), Buffer.from(expected));
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

const str = (v: unknown) => (typeof v === "string" ? v : null);

/** Pulls the ids used for filtering out of `data`, which differs per entity type. */
function extractIds(eventType: string, data: Record<string, unknown> = {}) {
  const group = eventType.split(".")[0];
  return {
    entity_id: str(data.id),
    entity_status: str(data.status),
    subscription_id: group === "subscription" ? str(data.id) : str(data.subscription_id),
    transaction_id: group === "transaction" ? str(data.id) : str(data.transaction_id),
    customer_id: str(data.customer_id),
  };
}

const safeSegment = (s: string) => s.replace(/[^a-zA-Z0-9._-]+/g, "-") || "_";
// 2026-12-11T07:43:26.772Z → 20261211-074326.772
const fileStamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace("T", "-").replace("Z", "");

/** POST /api/v1/webhook — verifies, stores (DB + JSON file) and answers with the configured status. */
export async function receiveWebhook(req: Request): Promise<Response> {
  const receivedAt = new Date();
  const body = await req.text();
  const signature = req.headers.get("paddle-signature");
  const signatureValid = isSignatureValid(body, signature);
  const json = parseJson(body);
  const payload: EventPayload = json && typeof json === "object" ? json : {};
  const eventType = payload.event_type ?? "unknown";
  const ids = extractIds(eventType, payload.data);
  const settings = getSettings();
  const { webhookResponseStatus } = settings;
  const testCase =
    resolveEntityLabel([ids.entity_id, ids.transaction_id, ids.subscription_id]) ?? settings.testCase;

  const dir = `${config.webhookDir}/${safeSegment(testCase || UNLABELED)}`;
  const filePath = `${dir}/${fileStamp(receivedAt)}-${++deliverySeq}_${safeSegment(eventType)}_${safeSegment(payload.event_id ?? "noid")}.json`;
  mkdirSync(dir, { recursive: true });
  await Bun.write(
    filePath,
    JSON.stringify(
      {
        received_at: receivedAt.toISOString(),
        test_case: testCase || null,
        signature_valid: signatureValid,
        response_status: webhookResponseStatus,
        payload: json ?? body, // non-JSON bodies are kept raw
      },
      null,
      2,
    ),
  );

  insertWebhook({
    received_at: receivedAt.toISOString(),
    event_id: payload.event_id ?? null,
    event_type: eventType,
    occurred_at: payload.occurred_at ?? null,
    notification_id: payload.notification_id ?? null,
    ...ids,
    signature_valid: signatureValid,
    response_status: webhookResponseStatus,
    test_case: testCase || null,
    file_path: filePath,
    headers: Object.fromEntries(req.headers.entries()),
    body,
  });

  console.log(
    `[webhook] ${eventType.padEnd(28)} ${ids.entity_id ?? ""} status=${ids.entity_status ?? "-"} ` +
      `sig=${signatureValid ? "ok" : "INVALID"} case=${testCase || "-"} → ${webhookResponseStatus}`,
  );

  // Non-2xx makes Paddle retry (sandbox: 3 attempts within ~2 minutes).
  return new Response(webhookResponseStatus < 300 ? "ok" : "simulated failure", { status: webhookResponseStatus });
}
