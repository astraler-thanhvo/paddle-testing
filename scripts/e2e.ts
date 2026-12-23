// End-to-end run that triggers every tracked webhook against the Paddle sandbox.
// Requires the server (`bun run dev`) running and Paddle delivering webhooks to it.
//
//   bun scripts/e2e.ts
//
// Order: create subscriptions via headless checkout → start the 30-minute timers
// (fast-forward renewals / scheduled changes) → run instant cases and simulations
// while waiting → wait for the timed webhooks → print coverage.

import { chromium, type Browser, type Page } from "playwright";
import type { CoverageResponse, WebhookSummary } from "../src/shared/types";
import type { PaddleEntity, PaddleList, NotificationSetting, SimulationRun, Subscription, Transaction } from "../src/shared/paddle-types";
import { CHARGEBACK_FEE_MINOR, signAmounts } from "../src/tester/bodies";

const BASE = `http://localhost:${process.env.PORT ?? 3000}`;
const RUN_ID = new Date().toISOString().slice(5, 16).replace(/[-:T]/g, ""); // MMDDHHmm

/** Prices from this sandbox account; override with env vars for another account. */
const PRICES = {
  monthly: process.env.E2E_PRICE_MONTHLY ?? "pri_01jyjypfts5zngzd3k5v7ry34q", // DMV 19.99/month
  trial: process.env.E2E_PRICE_TRIAL ?? "pri_01jyz9dqqtyb4e0mn1eftxqb0b", // DMV 7.99/week, 3-day trial
  oneTime: process.env.E2E_PRICE_ONE_TIME ?? "pri_01k0qxs10p01bkbmmt0fecs6wn", // one-time 19.99, tax included
  oneTimeTaxExcluded: process.env.E2E_PRICE_ONE_TIME_TAX_EXCLUDED ?? "pri_01m9hmxr073wxx5rdv37e1cwmm", // one-time 49.99 + tax
  weekly: process.env.E2E_PRICE_WEEKLY ?? "pri_01jyjyrtgbz8jkj363qhqmzsdw", // DMV 7.99/week, no trial
  paidTrial: process.env.E2E_PRICE_PAID_TRIAL ?? "pri_01m9hnv7bb6md8za9zff75k1nj", // 0.99 for 3 days, then 9.99/month
};
const CARDS = {
  success: "4242424242424242",
  declined: "4000000000000002",
  /** First payment succeeds, later ones (renewals) decline. */
  failsLater: "4000002760003184",
};
const FAST_FORWARD_MINUTES = 31;
/** Extra time Paddle sandbox may need after next_billed_at before webhooks arrive. */
const TIMER_GRACE_MINUTES = 25;

// ---------------------------------------------------------------- helpers

const log = (msg: string) => console.log(`[${new Date().toLocaleTimeString()}] ${msg}`);

async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${BASE}/api/v1${path}`, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(json)}`);
  return json as T;
}

/** Sets the global label and pins the given entities to it. */
async function label(testCase: string, ...entityIds: string[]) {
  await api("PUT", "/settings", { testCase });
  for (const id of entityIds) await api("PUT", `/entity-labels/${id}`, { test_case: testCase });
}

/** Id of the newest stored webhook; pass as `after` to only wait for webhooks caused by the next action. */
async function lastWebhookId(): Promise<number> {
  return (await api<WebhookSummary[]>("GET", "/webhooks?limit=1"))[0]?.id ?? 0;
}

async function waitForWebhook(
  eventType: string,
  filter: Record<string, string>,
  { timeoutMs = 90_000, after = 0 } = {},
): Promise<WebhookSummary> {
  const query = new URLSearchParams({ event_type: eventType, ...filter, limit: "50" });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const match = (await api<WebhookSummary[]>("GET", `/webhooks?${query}`)).find((w) => w.id > after);
    if (match) return match;
    await Bun.sleep(3000);
  }
  throw new Error(`timed out waiting for ${eventType} ${JSON.stringify(filter)}`);
}

/** Runs a subscription action and waits for the webhook it should cause. */
async function actAndExpect(subscriptionId: string, action: string, body: object, expectedEvent: string) {
  const after = await lastWebhookId();
  await subAction(subscriptionId, action, body);
  await waitForWebhook(expectedEvent, { subscription_id: subscriptionId }, { after });
}

const results: { step: string; ok: boolean; detail?: string }[] = [];

async function step<T>(name: string, fn: () => Promise<T>): Promise<T | undefined> {
  log(`▶ ${name}`);
  try {
    const value = await fn();
    results.push({ step: name, ok: true });
    return value;
  } catch (e) {
    const detail = (e as Error).message;
    results.push({ step: name, ok: false, detail });
    log(`  ✘ ${detail}`);
    return undefined;
  }
}

function createTransaction(key: string, priceId: string, mode: "checkout" | "invoice" = "checkout", discountId?: string) {
  return api<PaddleEntity<Transaction>>("POST", "/paddle/transactions", {
    email: `pt-auto+${RUN_ID}-${key}@example.com`,
    items: [{ price_id: priceId, quantity: 1 }],
    mode,
    ...(discountId ? { discountId } : {}),
  }).then((r) => r.data);
}

const subAction = (id: string, action: string, body: object = {}) =>
  api<PaddleEntity<Subscription>>("POST", `/paddle/subscriptions/${id}/${action}`, body);

// ---------------------------------------------------------------- headless checkout

const CHECKOUT_DONE = ["checkout.completed"];
const CHECKOUT_FAILED = ["checkout.payment.failed", "checkout.payment.error", "checkout.error"];

/** Some sandbox cards (e.g. 4000 0027 6000 3184) show a mock 3DS page in a nested iframe: approve it. */
async function approveMock3ds(page: Page) {
  for (const frame of page.frames()) {
    const approve = frame.getByRole("button", { name: "Approve", exact: true });
    if (await approve.isVisible().catch(() => false)) {
      await approve.click();
      return;
    }
  }
}

/** Pays a transaction through the Paddle.js overlay; returns the outcome reported by Paddle.js. */
async function payCheckout(browser: Browser, txnId: string, card: string): Promise<"completed" | "failed"> {
  const page = await browser.newPage();
  try {
    await page.goto(`${BASE}/checkout?txn=${txnId}`);
    const frame = page.frameLocator('iframe[src*="paddle.com"]').first();
    await frame.getByRole("textbox", { name: "Card number" }).fill(card, { timeout: 30_000 });
    await frame.getByRole("textbox", { name: "Card holder" }).fill("PT Auto");
    await frame.getByRole("textbox", { name: "Expiry" }).fill("12 / 30");
    await frame.getByRole("textbox", { name: "CVV" }).fill("100");
    // Anchored so it never matches the PayPal button.
    await frame.getByRole("button", { name: /^(subscribe now|start .*trial|pay now|pay \$.*|buy now)$/i }).click();

    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      const names = await page.evaluate(() => window.checkoutEvents.map((e) => e.name ?? ""));
      if (names.some((n) => CHECKOUT_DONE.includes(n))) return "completed";
      if (names.some((n) => CHECKOUT_FAILED.includes(n))) return "failed";
      await approveMock3ds(page);
      await Bun.sleep(1000);
    }
    throw new Error("checkout did not finish within 90s");
  } catch (e) {
    await page.screenshot({ path: `data/e2e-${RUN_ID}-${txnId}.png` }).catch(() => {});
    throw e;
  } finally {
    await page.close();
  }
}

/** Creates a checkout, pays it and returns the resulting subscription + checkout transaction. */
async function subscribe(browser: Browser, testCase: string, key: string, priceId: string, card: string) {
  const txn = await createTransaction(key, priceId);
  await label(testCase, txn.id);
  const outcome = await payCheckout(browser, txn.id, card);
  if (outcome !== "completed") throw new Error(`checkout ${txn.id} ${outcome}`);
  const created = await waitForWebhook("subscription.created", { transaction_id: txn.id });
  const subscriptionId = created.entity_id!;
  await label(testCase, subscriptionId);
  log(`  ${testCase}: ${subscriptionId} (checkout ${txn.id})`);
  return { subscriptionId, checkoutTxnId: txn.id };
}

// ---------------------------------------------------------------- chargebacks
// Chargeback adjustments are read-only in the API (only Paddle creates them when a card issuer
// reports a dispute) and sandbox has no dispute test card. So they are sent as single-event
// simulations whose payload is a real refund adjustment with the action changed (and the
// amounts negated for a reversal).

const randomId = (prefix: string) =>
  prefix + "_" + Array.from(crypto.getRandomValues(new Uint8Array(26)), (b) => "0123456789abcdefghjkmnpqrstvwxyz"[b % 32]).join("");

type AdjustmentPayload = Record<string, unknown> & {
  id: string;
  totals: Record<string, unknown>;
  payout_totals?: Record<string, unknown> | null;
};

/** Latest real adjustment.created payload (from a refund), used as the shape template. */
async function adjustmentTemplate(): Promise<AdjustmentPayload> {
  const [latest] = await api<WebhookSummary[]>("GET", "/webhooks?event_type=adjustment.created&limit=20").then((rows) =>
    rows.filter((r) => r.signature_valid && !r.test_case?.startsWith("auto-chargeback")),
  );
  if (!latest) throw new Error("no real adjustment.created webhook to use as template; run a refund first");
  const detail = await api<{ payload: { data: AdjustmentPayload } }>("GET", `/webhooks/${latest.id}`);
  return detail.payload.data;
}

function chargebackAdjustment(template: AdjustmentPayload, action: string, reason: string): AdjustmentPayload {
  const now = new Date().toISOString();
  const isChargeback = action === "chargeback" || action === "chargeback_warning";
  const adjustment = {
    ...template,
    id: randomId("adj"),
    action,
    type: "full",
    status: "approved",
    reason,
    created_at: now,
    updated_at: now,
    // As in production: Paddle keeps its fee, and only the chargeback itself carries a dispute fee.
    totals: { ...template.totals, retained_fee: template.totals.fee },
    payout_totals: template.payout_totals && {
      ...template.payout_totals,
      retained_fee: template.payout_totals.fee,
      chargeback_fee: { amount: isChargeback ? CHARGEBACK_FEE_MINOR : "0", original: null },
    },
  };
  return signAmounts(adjustment, action);
}

async function runChargebacks() {
  const destination = await findSimulationDestination();
  if (!destination) return;
  const template = await step("chargeback: load adjustment template", adjustmentTemplate);
  if (!template) return;

  const flows: [string, [action: string, reason: string][]][] = [
    ["auto-chargeback", [["chargeback", "fraudulent"]]],
    ["auto-chargeback-warning-then-chargeback", [["chargeback_warning", "fraudulent"], ["chargeback", "fraudulent"]]],
    ["auto-chargeback-warning-reversed", [["chargeback_warning", "fraudulent"], ["chargeback_warning_reverse", "warning withdrawn"]]],
    ["auto-chargeback-reversed", [["chargeback", "product_not_received"], ["chargeback_reverse", "won dispute"]]],
  ];
  for (const [testCase, adjustments] of flows) {
    for (const [action, reason] of adjustments) {
      await step(`simulate ${testCase}: ${action}`, () =>
        runSimulation(destination.id, testCase, "adjustment.created", { payload: chargebackAdjustment(template, action, reason) }));
    }
  }
  await label("");
}

// ---------------------------------------------------------------- scenarios

type Sub = { subscriptionId: string; checkoutTxnId: string };

async function runSimulation(
  destinationId: string,
  testCase: string,
  type: string,
  opts: { config?: object; payload?: { id: string } } = {},
) {
  // Pin the custom entity too, so its webhook is labeled even if its transaction_id is pinned elsewhere.
  await label(testCase, ...(opts.payload ? [opts.payload.id] : []));
  const { simulationId, run } = await api<{ simulationId: string; run: SimulationRun }>("POST", "/paddle/simulations", {
    notification_setting_id: destinationId,
    type,
    ...opts,
  });
  // Keep the label until every simulated event has been delivered.
  for (let i = 0; i < 40; i++) {
    const r = await api<PaddleEntity<SimulationRun>>("GET", `/paddle/simulations/${simulationId}/runs/${run.id}`);
    if (r.data.status !== "pending") {
      // "aborted" = destination isn't subscribed to that event (e.g. payment_method.saved): not a failure here.
      const failed = r.data.events?.filter((e) => e.status === "failed") ?? [];
      if (failed.length) throw new Error(`${failed.length} simulated events not delivered: ${failed.map((e) => e.event_type).join(", ")}`);
      return;
    }
    await Bun.sleep(3000);
  }
  throw new Error("simulation run still pending");
}

/** Manual invoice: billed (Paddle also creates a manually-collected subscription), then canceled. */
async function runInvoiceCase() {
  await step("manual invoice billed + canceled", async () => {
    const txn = await createTransaction("invoice", PRICES.monthly, "invoice");
    await label("auto-invoice-manual", txn.id);
    await waitForWebhook("transaction.billed", { transaction_id: txn.id });
    await api("POST", `/paddle/transactions/${txn.id}/cancel`);
    await waitForWebhook("transaction.canceled", { transaction_id: txn.id });
    const sub = await waitForWebhook("subscription.created", { transaction_id: txn.id }, { timeoutMs: 30_000 }).catch(() => null);
    if (sub?.entity_id) {
      await label("auto-invoice-manual", sub.entity_id);
      await subAction(sub.entity_id, "cancel", { effective_from: "immediately" });
    }
  });
}

/** Active destination pointing at this app that accepts simulated traffic. */
async function findSimulationDestination(): Promise<NotificationSetting | undefined> {
  const destinations = await api<PaddleList<NotificationSetting>>("GET", "/paddle/notification-settings");
  const destination = destinations.data.find(
    (d) => d.active && d.traffic_source !== "platform" && d.destination.endsWith("/api/v1/webhook"),
  );
  if (!destination) {
    results.push({ step: "simulations", ok: false, detail: "no active destination with traffic_source simulation/all" });
  }
  return destination;
}

/** Simulations use demo payloads (no entities), so they never mix with the real subscriptions. */
async function runSimulations() {
  const destination = await findSimulationDestination();
  if (!destination) return;
  for (const type of ["subscription.imported", "payout.created", "payout.paid"]) {
    await step(`simulate ${type}`, () => runSimulation(destination.id, `auto-sim-${type}`, type));
  }
  const renewals: [string, object][] = [
    ["failed-canceled", { payment_outcome: "failed", dunning_exhausted_action: "subscription_canceled" }],
    ["failed-paused", { payment_outcome: "failed", dunning_exhausted_action: "subscription_paused" }],
    ["recovered-existing", { payment_outcome: "recovered_existing_payment_method" }],
    ["recovered-updated", { payment_outcome: "recovered_updated_payment_method" }],
  ];
  for (const [name, options] of renewals) {
    await step(`simulate renewal ${name}`, () =>
      runSimulation(destination.id, `auto-sim-renewal-${name}`, "subscription_renewal", { config: { subscription_renewal: { options } } }));
  }
  await label("");
}

async function main() {
  log(`E2E run ${RUN_ID} against ${BASE}`);
  const browser = await chromium.launch({ headless: true });
  const subs: Partial<Record<"renew" | "cancelEnd" | "pauseEnd" | "failsLater" | "trial", Sub>> = {};

  // ---- 1. subscriptions that need the 30-minute timer, created first
  subs.renew = await step("checkout: renewal-success sub", () =>
    subscribe(browser, "auto-renewal-success", "renew", PRICES.monthly, CARDS.success));
  subs.cancelEnd = await step("checkout: cancel-at-period-end sub", () =>
    subscribe(browser, "auto-cancel-at-period-end", "cancel-end", PRICES.monthly, CARDS.success));
  subs.pauseEnd = await step("checkout: pause-at-period-end sub", () =>
    subscribe(browser, "auto-pause-at-period-end", "pause-end", PRICES.monthly, CARDS.success));
  subs.failsLater = await step("checkout: renewal-payment-failed sub (card 3184)", () =>
    subscribe(browser, "auto-renewal-payment-failed", "fails-later", PRICES.monthly, CARDS.failsLater));

  // ---- 2. start timers (schedule change first: nothing can change once renewal is <30 min away)
  if (subs.cancelEnd) {
    const id = subs.cancelEnd.subscriptionId;
    await step("schedule cancel at period end", () => subAction(id, "cancel", { effective_from: "next_billing_period" }));
    await step("fast-forward cancel-at-period-end", () => subAction(id, "fast-forward", { minutes: FAST_FORWARD_MINUTES }));
  }
  if (subs.pauseEnd) {
    const id = subs.pauseEnd.subscriptionId;
    await step("schedule pause at period end", () => subAction(id, "pause", { effective_from: "next_billing_period" }));
    await step("fast-forward pause-at-period-end", () => subAction(id, "fast-forward", { minutes: FAST_FORWARD_MINUTES }));
  }
  for (const key of ["renew", "failsLater"] as const) {
    const sub = subs[key];
    if (sub) await step(`fast-forward ${key}`, () => subAction(sub.subscriptionId, "fast-forward", { minutes: FAST_FORWARD_MINUTES }));
  }
  const timersDueAt = Date.now() + FAST_FORWARD_MINUTES * 60_000;
  const timersMark = await lastWebhookId();
  log(`timers due at ${new Date(timersDueAt).toLocaleTimeString()}`);

  // ---- 3. instant cases while waiting
  await step("checkout declined + cancel transaction", async () => {
    const txn = await createTransaction("declined", PRICES.monthly);
    await label("auto-checkout-declined", txn.id);
    const outcome = await payCheckout(browser, txn.id, CARDS.declined);
    if (outcome !== "failed") throw new Error(`expected decline, got ${outcome}`);
    await waitForWebhook("transaction.payment_failed", { transaction_id: txn.id });
    await api("POST", `/paddle/transactions/${txn.id}/cancel`);
    await waitForWebhook("transaction.canceled", { transaction_id: txn.id });
  });

  subs.trial = await step("checkout: trial sub", () =>
    subscribe(browser, "auto-trial-lifecycle", "trial", PRICES.trial, CARDS.success));
  if (subs.trial) {
    const id = subs.trial.subscriptionId;
    await step("trial: expect subscription.trialing", () => waitForWebhook("subscription.trialing", { subscription_id: id }));
    await step("trial: activate", () => actAndExpect(id, "activate", {}, "subscription.activated"));
    await step("trial: upgrade to monthly (prorated_immediately)", () =>
      actAndExpect(id, "items", { items: [{ price_id: PRICES.monthly, quantity: 1 }], proration_billing_mode: "prorated_immediately" }, "transaction.completed"));
    await step("one-time charge now", () =>
      actAndExpect(id, "charge", { items: [{ price_id: PRICES.oneTime, quantity: 1 }], effective_from: "immediately" }, "transaction.completed"));
    await step("pause now", () => actAndExpect(id, "pause", { effective_from: "immediately" }, "subscription.paused"));
    await step("resume now", () => actAndExpect(id, "resume", {}, "subscription.resumed"));
    await step("cancel now", () => actAndExpect(id, "cancel", { effective_from: "immediately" }, "subscription.canceled"));
  }

  if (subs.cancelEnd) {
    const txnId = subs.cancelEnd.checkoutTxnId;
    await step("full refund", async () => {
      await label("auto-refund-full", txnId);
      await api("POST", "/paddle/adjustments", { transactionId: txnId, action: "refund", type: "full", reason: "e2e full refund" });
      await waitForWebhook("adjustment.created", { transaction_id: txnId });
    });
  }
  if (subs.pauseEnd) {
    const txnId = subs.pauseEnd.checkoutTxnId;
    await step("partial refund", async () => {
      await label("auto-refund-partial", txnId);
      await api("POST", "/paddle/adjustments", { transactionId: txnId, action: "refund", type: "partial", amount: "100", reason: "e2e partial refund" });
      await waitForWebhook("adjustment.created", { transaction_id: txnId });
    });
  }
  if (subs.renew) {
    const txnId = subs.renew.checkoutTxnId;
    await step("revise transaction", async () => {
      await label("auto-revise", txnId);
      await api("POST", `/paddle/transactions/${txnId}/revise`, { customer_name: `E2E Revised ${RUN_ID}` });
      await waitForWebhook("transaction.revised", { transaction_id: txnId });
    });
  }

  await runInvoiceCase();
  await runPlanChanges(browser);
  await runSimulations();
  await runChargebacks();
  await label("");
  await browser.close();

  // ---- 5. wait for the timed webhooks
  const timeoutMs = Math.max(0, timersDueAt - Date.now()) + TIMER_GRACE_MINUTES * 60_000;
  const timed: Promise<unknown>[] = [];
  const waitTimed = (name: string, eventType: string, filter: Record<string, string>) =>
    timed.push(step(name, () => waitForWebhook(eventType, filter, { timeoutMs, after: timersMark })));
  log(`waiting up to ${Math.round(timeoutMs / 60_000)} minutes for renewals / scheduled changes / refund approval`);
  if (subs.renew) waitTimed("renewal completed", "transaction.completed", { subscription_id: subs.renew.subscriptionId });
  if (subs.cancelEnd) waitTimed("scheduled cancel applied", "subscription.canceled", { subscription_id: subs.cancelEnd.subscriptionId });
  if (subs.pauseEnd) waitTimed("scheduled pause applied", "subscription.paused", { subscription_id: subs.pauseEnd.subscriptionId });
  if (subs.failsLater) {
    waitTimed("renewal payment failed", "transaction.payment_failed", { subscription_id: subs.failsLater.subscriptionId });
    waitTimed("subscription past_due", "subscription.past_due", { subscription_id: subs.failsLater.subscriptionId });
  }
  waitTimed("refund approved (adjustment.updated)", "adjustment.updated", {});
  await Promise.all(timed);

  // ---- 6. cleanup: cancel subscriptions still billing (relabeled so they don't pollute scenarios)
  for (const key of ["renew", "failsLater"] as const) {
    const sub = subs[key];
    if (!sub) continue;
    await step(`cleanup: cancel ${key}`, async () => {
      await label("auto-cleanup", sub.subscriptionId);
      await subAction(sub.subscriptionId, "cancel", { effective_from: "immediately" });
    });
  }
  await label("");

  // ---- report
  const coverage = await api<CoverageResponse>("GET", "/coverage");
  const missing = coverage.tracked.filter((e) => e.count === 0).map((e) => e.type);
  const report = { runId: RUN_ID, subs, results, missing };
  await Bun.write(`data/e2e-report-${RUN_ID}.json`, JSON.stringify(report, null, 2));

  console.log("\n================ E2E REPORT ================");
  for (const r of results) console.log(`${r.ok ? "✔" : "✘"} ${r.step}${r.detail ? `  — ${r.detail}` : ""}`);
  console.log(`\nCoverage: ${coverage.tracked.length - missing.length}/${coverage.tracked.length}`);
  if (missing.length) console.log(`Missing: ${missing.join(", ")}`);
  console.log(`Report: data/e2e-report-${RUN_ID}.json`);
}

/** Only the real renewal-failure flow: checkout with the "fails later" card, fast-forward, wait for dunning. */
async function runFailsLaterOnly() {
  log(`E2E run ${RUN_ID} (fails-later only) against ${BASE}`);
  const browser = await chromium.launch({ headless: true });
  const sub = await step("checkout: renewal-payment-failed sub (card 3184)", () =>
    subscribe(browser, "auto-renewal-payment-failed", "fails-later", PRICES.monthly, CARDS.failsLater));
  await browser.close();
  if (sub) {
    const id = sub.subscriptionId;
    await step("fast-forward failsLater", () => subAction(id, "fast-forward", { minutes: FAST_FORWARD_MINUTES }));
    const after = await lastWebhookId();
    const timeoutMs = (FAST_FORWARD_MINUTES + TIMER_GRACE_MINUTES) * 60_000;
    await Promise.all([
      step("renewal payment failed", () => waitForWebhook("transaction.payment_failed", { subscription_id: id }, { timeoutMs, after })),
      step("subscription past_due", () => waitForWebhook("subscription.past_due", { subscription_id: id }, { timeoutMs, after })),
    ]);
    await step("cleanup: cancel failsLater", async () => {
      await api("PUT", `/entity-labels/${id}`, { test_case: "auto-cleanup" });
      await subAction(id, "cancel", { effective_from: "immediately" });
    });
  }
  console.log("\n================ E2E REPORT (fails-later) ================");
  for (const r of results) console.log(`${r.ok ? "✔" : "✘"} ${r.step}${r.detail ? `  — ${r.detail}` : ""}`);
}

/** Re-runs only the instant API cases that need no checkout. */
async function runInvoiceAndSimulationsOnly() {
  log(`E2E run ${RUN_ID} (invoice + simulations only) against ${BASE}`);
  await runInvoiceCase();
  await runSimulations();
  console.log("\n================ E2E REPORT (invoice + simulations) ================");
  for (const r of results) console.log(`${r.ok ? "✔" : "✘"} ${r.step}${r.detail ? `  — ${r.detail}` : ""}`);
}

/** Chargebacks only. Needs at least one real adjustment.created webhook (any refund) as a template. */
async function runChargebacksOnly() {
  log(`E2E run ${RUN_ID} (chargebacks only) against ${BASE}`);
  await runChargebacks();
  console.log("\n================ E2E REPORT (chargebacks) ================");
  for (const r of results) console.log(`${r.ok ? "✔" : "✘"} ${r.step}${r.detail ? `  — ${r.detail}` : ""}`);
}

// ---------------------------------------------------------------- plan changes
// Paddle has no upgrade/downgrade concept: a plan change replaces the subscription items, and
// subscription.updated carries only the new items. These cases record what actually arrives
// (order, the subscription_update transaction and its totals) for the mode the host uses.

/** Waits for `untilEvent`, then keeps collecting for `tailMs` so late webhooks of the same change land too. */
async function collectAfter(subscriptionId: string, after: number, untilEvent: string, tailMs = 60_000) {
  await waitForWebhook(untilEvent, { subscription_id: subscriptionId }, { after });
  await Bun.sleep(tailMs);
  const rows = await api<WebhookSummary[]>("GET", `/webhooks?subscription_id=${subscriptionId}&limit=100`);
  const events = rows.filter((w) => w.id > after).sort((a, b) => a.id - b.id);
  return events.map((w) => `${w.event_type}${w.entity_status ? `(${w.entity_status})` : ""}`).join(" → ");
}

type TotalsTransaction = Omit<Transaction, "details"> & { details?: { totals?: Record<string, string> } | null };

/** The transaction carried by a stored transaction.* webhook. */
async function webhookTransaction(webhookId: number): Promise<TotalsTransaction> {
  const detail = await api<{ payload: { data: TotalsTransaction } }>("GET", `/webhooks/${webhookId}`);
  return detail.payload.data;
}

function describeTransaction(txn: TotalsTransaction): string {
  const t = txn.details?.totals ?? {};
  return `${txn.id} origin=${txn.origin} total=${t.total} credit=${t.credit} credit_to_balance=${t.credit_to_balance} grand_total=${t.grand_total} earnings=${t.earnings}`;
}

/** origin + totals of the transaction a plan change created, or a note when there is none. */
async function planChangeTransaction(subscriptionId: string, after: number): Promise<string> {
  const rows = await api<WebhookSummary[]>("GET", `/webhooks?event_type=transaction.created&subscription_id=${subscriptionId}&limit=20`);
  const created = rows.find((w) => w.id > after);
  if (!created) return "no transaction created";
  return describeTransaction(await webhookTransaction(created.id));
}

async function changePlan(
  browser: Browser,
  testCase: string,
  from: string,
  to: string,
  { card = CARDS.success, expectEvent = "subscription.updated" } = {},
) {
  const sub = await step(`checkout: ${testCase} sub`, () => subscribe(browser, testCase, testCase, from, card));
  if (!sub) return;
  const id = sub.subscriptionId;
  await step(`${testCase}: change plan (prorated_immediately)`, async () => {
    const after = await lastWebhookId();
    await subAction(id, "items", { items: [{ price_id: to, quantity: 1 }], proration_billing_mode: "prorated_immediately" })
      // prevent_change makes Paddle reject the PATCH itself when the charge fails; the webhooks are what we record.
      .catch((e) => log(`  items update rejected: ${(e as Error).message}`));
    const sequence = await collectAfter(id, after, expectEvent);
    const txn = await planChangeTransaction(id, after);
    log(`  ${testCase}: ${sequence}`);
    log(`  ${testCase}: ${txn}`);
    results.push({ step: `${testCase}: webhooks`, ok: true, detail: `${sequence} | ${txn}` });
  });
  await step(`cleanup: cancel ${testCase}`, async () => {
    await label("auto-cleanup", id);
    await subAction(id, "cancel", { effective_from: "immediately" });
  });
}

async function runPlanChanges(browser: Browser) {
  // Recurring total per billing period goes up → Paddle's own portal treats this as an upgrade.
  await changePlan(browser, "auto-plan-upgrade", PRICES.weekly, PRICES.monthly);
  // Total goes down → downgrade; with prorated_immediately Paddle credits the unused time.
  await changePlan(browser, "auto-plan-downgrade", PRICES.monthly, PRICES.weekly);
  // Card 3184 pays the checkout, then declines the upgrade charge: on_payment_failure=prevent_change
  // should leave the plan unchanged, so no subscription.updated with the new price.
  await changePlan(browser, "auto-plan-upgrade-payment-failed", PRICES.weekly, PRICES.monthly, {
    card: CARDS.failsLater,
    expectEvent: "transaction.payment_failed",
  });
  await label("");
}

async function runPlanChangesOnly() {
  log(`E2E run ${RUN_ID} (plan changes only) against ${BASE}`);
  const browser = await chromium.launch({ headless: true });
  await runPlanChanges(browser);
  await browser.close();
  console.log("\n================ E2E REPORT (plan changes) ================");
  for (const r of results) console.log(`${r.ok ? "✔" : "✘"} ${r.step}${r.detail ? `  — ${r.detail}` : ""}`);
}

// ---------------------------------------------------------------- downgrade credit
// A prorated downgrade turns the unused time on the old plan into customer credit. Renewals of the
// cheaper plan draw that credit down (grand_total 0) until it runs out and the card is charged.

/** Most renewals to wait for; each is a real fast-forward (≥30 min), so the case can run for hours. */
const MAX_CREDIT_RENEWALS = 6;

/** Available credit per currency, in the lowest denomination (e.g. "USD 1199" = 11.99). */
async function creditBalance(customerId: string): Promise<string> {
  const res = await api<PaddleList<{ currency_code: string; balance: { available: string } }>>("POST", "/paddle/raw", {
    method: "GET",
    path: `/customers/${customerId}/credit-balances`,
  });
  return res.data.map((b) => `${b.currency_code} ${b.balance.available}`).join(", ") || "none";
}

/** Next renewal transaction (origin subscription_recurring); skips late webhooks of earlier changes. */
async function waitForRenewal(subscriptionId: string, after: number, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  let mark = after;
  for (;;) {
    const remainingMs = Math.max(0, deadline - Date.now());
    const hook = await waitForWebhook("transaction.completed", { subscription_id: subscriptionId }, { after: mark, timeoutMs: remainingMs });
    const txn = await webhookTransaction(hook.id);
    if (txn.origin === "subscription_recurring") return txn;
    mark = hook.id;
  }
}

async function runDowngradeCredit(browser: Browser) {
  const testCase = "auto-plan-downgrade-credit";
  const sub = await step(`checkout: ${testCase} sub`, () => subscribe(browser, testCase, testCase, PRICES.monthly, CARDS.success));
  if (!sub) return;
  const id = sub.subscriptionId;
  const customerId = (await api<PaddleEntity<Subscription>>("GET", `/paddle/subscriptions/${id}`)).data.customer_id;

  const downgraded = await step(`${testCase}: downgrade monthly → weekly (prorated_immediately)`, async () => {
    const after = await lastWebhookId();
    await subAction(id, "items", { items: [{ price_id: PRICES.weekly, quantity: 1 }], proration_billing_mode: "prorated_immediately" });
    const sequence = await collectAfter(id, after, "subscription.updated");
    const detail = `${sequence} | ${await planChangeTransaction(id, after)} | credit ${await creditBalance(customerId)}`;
    log(`  ${testCase}: ${detail}`);
    results.push({ step: `${testCase}: downgrade`, ok: true, detail });
    return true;
  });

  if (downgraded) {
    for (let n = 1; n <= MAX_CREDIT_RENEWALS; n++) {
      const renewal = await step(`${testCase}: renewal ${n}`, async () => {
        const after = await lastWebhookId();
        await subAction(id, "fast-forward", { minutes: FAST_FORWARD_MINUTES });
        const txn = await waitForRenewal(id, after, (FAST_FORWARD_MINUTES + TIMER_GRACE_MINUTES) * 60_000);
        const detail = `${describeTransaction(txn)} | credit left ${await creditBalance(customerId)}`;
        log(`  ${testCase}: renewal ${n}: ${detail}`);
        results.push({ step: `${testCase}: renewal ${n} totals`, ok: true, detail });
        return txn;
      });
      if (!renewal) break;
      if (Number(renewal.details?.totals?.grand_total ?? 0) > 0) {
        results.push({ step: `${testCase}: credit used up`, ok: true, detail: `card charged again on renewal ${n}` });
        break;
      }
      if (n === MAX_CREDIT_RENEWALS) {
        results.push({ step: `${testCase}: credit used up`, ok: false, detail: `card still not charged after ${n} renewals` });
      }
    }
  }

  await step(`cleanup: cancel ${testCase}`, async () => {
    await label("auto-cleanup", id);
    await subAction(id, "cancel", { effective_from: "immediately" });
  });
  await label("");
}

async function runDowngradeCreditOnly() {
  log(`E2E run ${RUN_ID} (downgrade credit) against ${BASE}`);
  const browser = await chromium.launch({ headless: true });
  await runDowngradeCredit(browser);
  await browser.close();
  console.log("\n================ E2E REPORT (downgrade credit) ================");
  for (const r of results) console.log(`${r.ok ? "✔" : "✘"} ${r.step}${r.detail ? `  — ${r.detail}` : ""}`);
}

// ---------------------------------------------------------------- paid trial
// A paid trial is a price whose trial_period carries a unit_price: checkout charges that amount
// right away for the trial period, then the subscription renews at the base unit_price.

/** trial_period + line item amounts of a transaction, to tell a paid trial from a free one. */
function describeTrialTransaction(txn: TotalsTransaction): string {
  const raw = txn as unknown as {
    billing_period?: { starts_at: string; ends_at: string } | null;
    items?: { price?: { trial_period?: unknown; unit_price?: { amount: string } } }[];
    details?: { line_items?: { unit_totals?: { subtotal: string }; totals?: { total: string } }[] };
  };
  const price = raw.items?.[0]?.price;
  const line = raw.details?.line_items?.[0];
  return [
    describeTransaction(txn),
    `billing_period=${raw.billing_period ? `${raw.billing_period.starts_at}..${raw.billing_period.ends_at}` : "null"}`,
    `price.unit_price=${price?.unit_price?.amount} price.trial_period=${JSON.stringify(price?.trial_period)}`,
    `line.unit_totals.subtotal=${line?.unit_totals?.subtotal} line.totals.total=${line?.totals?.total}`,
  ].join(" | ");
}

async function runPaidTrial(browser: Browser) {
  const testCase = "auto-paid-trial";
  const after = await lastWebhookId();
  const sub = await step(`checkout: ${testCase} sub`, () => subscribe(browser, testCase, testCase, PRICES.paidTrial, CARDS.success));
  if (!sub) return;
  const id = sub.subscriptionId;

  const checkedOut = await step(`${testCase}: checkout transaction + subscription.trialing`, async () => {
    const sequence = await collectAfter(id, after, "subscription.trialing");
    const hook = await waitForWebhook("transaction.completed", { transaction_id: sub.checkoutTxnId }, { after });
    const subscription = (await api<PaddleEntity<Subscription>>("GET", `/paddle/subscriptions/${id}`)).data as unknown as {
      status: string;
      items: { status: string; trial_dates: unknown }[];
      next_billed_at: string | null;
    };
    const detail = [
      sequence,
      await webhookTransaction(hook.id).then(describeTrialTransaction),
      `sub.status=${subscription.status} item.status=${subscription.items[0]?.status} trial_dates=${JSON.stringify(subscription.items[0]?.trial_dates)} next_billed_at=${subscription.next_billed_at}`,
    ].join(" | ");
    log(`  ${testCase}: ${detail}`);
    results.push({ step: `${testCase}: checkout`, ok: true, detail });
    return true;
  });

  if (checkedOut) {
    await step(`${testCase}: trial ends → first renewal at base price`, async () => {
      const mark = await lastWebhookId();
      await subAction(id, "fast-forward", { minutes: FAST_FORWARD_MINUTES });
      const txn = await waitForRenewal(id, mark, (FAST_FORWARD_MINUTES + TIMER_GRACE_MINUTES) * 60_000);
      const sequence = await collectAfter(id, mark, "subscription.updated", 30_000);
      const detail = `${sequence} | ${describeTrialTransaction(txn)}`;
      log(`  ${testCase}: renewal: ${detail}`);
      results.push({ step: `${testCase}: renewal`, ok: true, detail });
    });
  }

  await step(`cleanup: cancel ${testCase}`, async () => {
    await label("auto-cleanup", id);
    await subAction(id, "cancel", { effective_from: "immediately" });
  });
  await label("");
}

async function runPaidTrialOnly() {
  log(`E2E run ${RUN_ID} (paid trial) against ${BASE}`);
  const browser = await chromium.launch({ headless: true });
  await runPaidTrial(browser);
  await browser.close();
  console.log("\n================ E2E REPORT (paid trial) ================");
  for (const r of results) console.log(`${r.ok ? "✔" : "✘"} ${r.step}${r.detail ? `  — ${r.detail}` : ""}`);
}

// ---------------------------------------------------------------- non-subscription
// A one-time price (no billing_cycle) bought through checkout: the transaction completes with
// subscription_id null and no subscription.* webhooks. tax_mode decides whether the list price
// includes tax (internal) or tax is added on top (external), so the two cases differ in totals.

/** Webhooks of one transaction, in arrival order. */
async function transactionWebhooks(transactionId: string, after: number): Promise<string> {
  const rows = await api<WebhookSummary[]>("GET", `/webhooks?transaction_id=${transactionId}&limit=100`);
  const events = rows.filter((w) => w.id > after).sort((a, b) => a.id - b.id);
  return events.map((w) => `${w.event_type}${w.entity_status ? `(${w.entity_status})` : ""}`).join(" → ");
}

function describeOneTimeTransaction(txn: TotalsTransaction): string {
  const raw = txn as unknown as {
    subscription_id: string | null;
    billing_period: unknown;
    items?: { price?: { id: string; tax_mode?: string; billing_cycle?: unknown; unit_price?: { amount: string } } }[];
    details?: { totals?: Record<string, string>; line_items?: { totals?: Record<string, string> }[] };
  };
  const price = raw.items?.[0]?.price;
  const t = raw.details?.totals ?? {};
  return [
    `${txn.id} origin=${txn.origin} subscription_id=${raw.subscription_id} billing_period=${JSON.stringify(raw.billing_period)}`,
    `price=${price?.id} tax_mode=${price?.tax_mode} billing_cycle=${JSON.stringify(price?.billing_cycle)} unit_price=${price?.unit_price?.amount}`,
    `subtotal=${t.subtotal} tax=${t.tax} total=${t.total} grand_total=${t.grand_total} fee=${t.fee} earnings=${t.earnings}`,
  ].join(" | ");
}

async function runNonSubscription(browser: Browser) {
  const cases = [
    { testCase: "auto-non-subscription-tax-included", priceId: PRICES.oneTime },
    { testCase: "auto-non-subscription-tax-excluded", priceId: PRICES.oneTimeTaxExcluded },
  ];
  for (const { testCase, priceId } of cases) {
    await step(`${testCase}: checkout`, async () => {
      const after = await lastWebhookId();
      const txn = await createTransaction(testCase, priceId);
      await label(testCase, txn.id);
      const outcome = await payCheckout(browser, txn.id, CARDS.success);
      if (outcome !== "completed") throw new Error(`checkout ${txn.id} ${outcome}`);
      const hook = await waitForWebhook("transaction.completed", { transaction_id: txn.id }, { after });
      await Bun.sleep(30_000); // let late transaction.updated webhooks land
      const completed = await webhookTransaction(hook.id);
      const subscriptionHooks = (await api<WebhookSummary[]>("GET", `/webhooks?test_case=${testCase}&limit=100`))
        .filter((w) => w.id > after && w.event_type.startsWith("subscription."));
      if (subscriptionHooks.length > 0) throw new Error(`unexpected ${subscriptionHooks.map((w) => w.event_type).join(", ")}`);
      const detail = `${await transactionWebhooks(txn.id, after)} | ${describeOneTimeTransaction(completed)}`;
      log(`  ${testCase}: ${detail}`);
      results.push({ step: `${testCase}: transaction`, ok: true, detail });
    });
  }
  await label("");
}

async function runNonSubscriptionOnly() {
  log(`E2E run ${RUN_ID} (non-subscription) against ${BASE}`);
  const browser = await chromium.launch({ headless: true });
  await runNonSubscription(browser);
  await browser.close();
  console.log("\n================ E2E REPORT (non-subscription) ================");
  for (const r of results) console.log(`${r.ok ? "✔" : "✘"} ${r.step}${r.detail ? `  — ${r.detail}` : ""}`);
}

// ---------------------------------------------------------------- discount
// A discount on the checkout transaction. With `recur` it also applies to renewals, for
// `maximum_recurring_intervals` of them (null = forever); the first renewal without it is the
// web equivalent of an intro offer converting to the standard price.

const DISCOUNT_ID = process.env.E2E_DISCOUNT_ID ?? "dsc_01jzpf3a6b806ks3xm319sswb5";
/** Renewals to follow at most; each is a real fast-forward (≥30 min). */
const MAX_DISCOUNT_RENEWALS = 3;

interface Discount {
  id: string;
  type: string;
  amount: string;
  currency_code: string | null;
  recur: boolean;
  maximum_recurring_intervals: number | null;
  restrict_to: string[] | null;
  status: string;
}

function describeDiscountTransaction(txn: TotalsTransaction): string {
  const raw = txn as unknown as {
    discount_id: string | null;
    discount?: unknown;
    details?: { line_items?: { totals?: Record<string, string> }[] };
  };
  const line = raw.details?.line_items?.[0]?.totals ?? {};
  const t = txn.details?.totals ?? {};
  return `${describeTransaction(txn)} | discount_id=${raw.discount_id} totals.discount=${t.discount} subtotal=${t.subtotal} tax=${t.tax} | line.discount=${line.discount} line.subtotal=${line.subtotal}`;
}

async function runDiscount(browser: Browser) {
  const testCase = "auto-discount";
  const discount = await step(`${testCase}: read ${DISCOUNT_ID}`, async () => {
    const d = (await api<PaddleEntity<Discount>>("POST", "/paddle/raw", { method: "GET", path: `/discounts/${DISCOUNT_ID}` })).data;
    const detail = `type=${d.type} amount=${d.amount} currency=${d.currency_code} recur=${d.recur} maximum_recurring_intervals=${d.maximum_recurring_intervals} restrict_to=${JSON.stringify(d.restrict_to)} status=${d.status}`;
    log(`  ${testCase}: ${detail}`);
    results.push({ step: `${testCase}: discount`, ok: true, detail });
    return d;
  });
  if (!discount) return;

  // A discount restricted to prices/products only applies to those; use its first restricted price.
  const priceId = discount.restrict_to?.find((id) => id.startsWith("pri_")) ?? PRICES.monthly;
  const after = await lastWebhookId();
  const sub = await step(`checkout: ${testCase} sub (${priceId})`, async () => {
    const txn = await createTransaction(testCase, priceId, "checkout", discount.id);
    await label(testCase, txn.id);
    const outcome = await payCheckout(browser, txn.id, CARDS.success);
    if (outcome !== "completed") throw new Error(`checkout ${txn.id} ${outcome}`);
    const created = await waitForWebhook("subscription.created", { transaction_id: txn.id });
    const subscriptionId = created.entity_id!;
    await label(testCase, subscriptionId);
    const hook = await waitForWebhook("transaction.completed", { transaction_id: txn.id }, { after });
    const subscription = (await api<PaddleEntity<Subscription>>("GET", `/paddle/subscriptions/${subscriptionId}`)).data as unknown as {
      discount: unknown;
    };
    const detail = `${describeDiscountTransaction(await webhookTransaction(hook.id))} | subscription.discount=${JSON.stringify(subscription.discount)}`;
    log(`  ${testCase}: ${subscriptionId}: ${detail}`);
    results.push({ step: `${testCase}: checkout`, ok: true, detail });
    return subscriptionId;
  });
  if (!sub) return;

  // Follow renewals until one is billed without the discount, so the switch to full price is recorded.
  const renewals = discount.recur ? Math.min((discount.maximum_recurring_intervals ?? MAX_DISCOUNT_RENEWALS) + 1, MAX_DISCOUNT_RENEWALS) : 1;
  for (let n = 1; n <= renewals; n++) {
    const renewal = await step(`${testCase}: renewal ${n}`, async () => {
      const mark = await lastWebhookId();
      await subAction(sub, "fast-forward", { minutes: FAST_FORWARD_MINUTES });
      const txn = await waitForRenewal(sub, mark, (FAST_FORWARD_MINUTES + TIMER_GRACE_MINUTES) * 60_000);
      const detail = describeDiscountTransaction(txn);
      log(`  ${testCase}: renewal ${n}: ${detail}`);
      results.push({ step: `${testCase}: renewal ${n} totals`, ok: true, detail });
      return txn as unknown as { discount_id: string | null };
    });
    if (!renewal || renewal.discount_id == null) break;
  }

  await step(`cleanup: cancel ${testCase}`, async () => {
    await label("auto-cleanup", sub);
    await subAction(sub, "cancel", { effective_from: "immediately" });
  });
  await label("");
}

async function runDiscountOnly() {
  log(`E2E run ${RUN_ID} (discount) against ${BASE}`);
  const browser = await chromium.launch({ headless: true });
  await runDiscount(browser);
  await browser.close();
  console.log("\n================ E2E REPORT (discount) ================");
  for (const r of results) console.log(`${r.ok ? "✔" : "✘"} ${r.step}${r.detail ? `  — ${r.detail}` : ""}`);
}

const MODES: Record<string, () => Promise<void>> = {
  chargebacks: runChargebacksOnly,
  "fails-later": runFailsLaterOnly,
  "invoice-sims": runInvoiceAndSimulationsOnly,
  "plan-change": runPlanChangesOnly,
  "downgrade-credit": runDowngradeCreditOnly,
  "paid-trial": runPaidTrialOnly,
  "non-subscription": runNonSubscriptionOnly,
  discount: runDiscountOnly,
};
await (MODES[process.argv[2] ?? ""] ?? main)();
