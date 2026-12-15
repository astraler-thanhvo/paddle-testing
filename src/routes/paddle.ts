// Routes that drive the Paddle API (sandbox by default).

import { config } from "../config";
import { HttpError } from "../errors";
import { paddleRequest, type HttpMethod } from "../paddle/client";
import * as notifications from "../paddle/notifications";
import * as subs from "../paddle/subscriptions";
import * as txns from "../paddle/transactions";
import { PRORATION_BILLING_MODES } from "../shared/paddle-types";
import { handle, items, oneOf, optNum, optObject, optStr, str } from "./http";

const EFFECTIVE_FROM = ["immediately", "next_billing_period"] as const;

export const paddleRoutes = {
  // ---------- catalog / checkout ----------
  "/api/v1/paddle/prices": { GET: handle(() => txns.listPrices()) },
  "/api/v1/paddle/client-token": {
    GET: handle(async () => ({ token: await notifications.getClientToken(), env: config.paddleEnv })),
  },

  // ---------- transactions & adjustments ----------
  "/api/v1/paddle/transactions": {
    GET: handle(({ query }) =>
      txns.listTransactions({ subscription_id: query.get("subscription_id"), status: query.get("status") }),
    ),
    POST: handle(async ({ body }) => {
      const b = await body();
      return txns.createTransaction({
        email: str(b, "email"),
        items: items(b),
        mode: oneOf(b, "mode", ["checkout", "invoice"], "checkout"),
        countryCode: optStr(b, "countryCode") ?? "US",
        postalCode: optStr(b, "postalCode") ?? "10021",
        ...(optStr(b, "discountId") ? { discountId: optStr(b, "discountId") } : {}),
      });
    }),
  },
  "/api/v1/paddle/transactions/:id/cancel": { POST: handle(({ params }) => txns.cancelTransaction(params.id!)) },
  "/api/v1/paddle/transactions/:id/revise": {
    POST: handle(async ({ params, body }) =>
      txns.reviseTransaction(params.id!, optStr(await body(), "customer_name") ?? "Revised Name"),
    ),
  },
  "/api/v1/paddle/adjustments": {
    GET: handle(({ query }) =>
      txns.listAdjustments({ transaction_id: query.get("transaction_id"), subscription_id: query.get("subscription_id") }),
    ),
    POST: handle(async ({ body }) => {
      const b = await body();
      return txns.createAdjustment({
        transactionId: str(b, "transactionId"),
        action: oneOf(b, "action", ["refund", "credit"]),
        type: oneOf(b, "type", ["full", "partial"]),
        reason: optStr(b, "reason") ?? "testing",
        amount: optStr(b, "amount"),
      });
    }),
  },

  // ---------- subscriptions ----------
  "/api/v1/paddle/subscriptions": {
    GET: handle(({ query }) => subs.listSubscriptions({ status: query.get("status"), customer_id: query.get("customer_id") })),
  },
  "/api/v1/paddle/subscriptions/:id": { GET: handle(({ params }) => subs.getSubscription(params.id!)) },
  "/api/v1/paddle/subscriptions/:id/fast-forward": {
    POST: handle(async ({ params, body }) =>
      subs.fastForward(params.id!, optNum(await body(), "minutes") ?? subs.MIN_FAST_FORWARD_MINUTES),
    ),
  },
  "/api/v1/paddle/subscriptions/:id/pause": {
    POST: handle(async ({ params, body }) => {
      const b = await body();
      return subs.pauseSubscription(params.id!, oneOf(b, "effective_from", EFFECTIVE_FROM), optNum(b, "resume_in_minutes"));
    }),
  },
  "/api/v1/paddle/subscriptions/:id/resume": {
    POST: handle(async ({ params, body }) => subs.resumeSubscription(params.id!, optNum(await body(), "in_minutes"))),
  },
  "/api/v1/paddle/subscriptions/:id/cancel": {
    POST: handle(async ({ params, body }) =>
      subs.cancelSubscription(params.id!, oneOf(await body(), "effective_from", EFFECTIVE_FROM)),
    ),
  },
  "/api/v1/paddle/subscriptions/:id/activate": { POST: handle(({ params }) => subs.activateSubscription(params.id!)) },
  "/api/v1/paddle/subscriptions/:id/remove-scheduled-change": {
    POST: handle(({ params }) => subs.removeScheduledChange(params.id!)),
  },
  "/api/v1/paddle/subscriptions/:id/items": {
    POST: handle(async ({ params, body }) => {
      const b = await body();
      return subs.updateSubscriptionItems(params.id!, {
        items: items(b),
        prorationBillingMode: oneOf(b, "proration_billing_mode", PRORATION_BILLING_MODES),
        onPaymentFailure: oneOf(b, "on_payment_failure", ["prevent_change", "apply_change"], "prevent_change"),
        preview: b.preview === true,
      });
    }),
  },
  "/api/v1/paddle/subscriptions/:id/charge": {
    POST: handle(async ({ params, body }) => {
      const b = await body();
      return subs.chargeSubscription(params.id!, items(b), oneOf(b, "effective_from", EFFECTIVE_FROM));
    }),
  },
  "/api/v1/paddle/subscriptions/:id/payment-method-transaction": {
    POST: handle(({ params }) => subs.getPaymentMethodChangeTransaction(params.id!)),
  },

  // ---------- notifications & simulations ----------
  "/api/v1/paddle/notification-settings": { GET: handle(() => notifications.listNotificationSettings()) },
  "/api/v1/paddle/simulation-types": { GET: handle(() => notifications.listSimulationTypes()) },
  "/api/v1/paddle/simulations": {
    POST: handle(async ({ body }) => {
      const b = await body();
      return notifications.runSimulation({
        notificationSettingId: str(b, "notification_setting_id"),
        type: str(b, "type"),
        config: optObject(b, "config"),
        payload: optObject(b, "payload"),
      });
    }),
  },
  "/api/v1/paddle/simulations/:simId/runs/:runId": {
    GET: handle(({ params }) => notifications.getSimulationRun(params.simId!, params.runId!)),
  },
  "/api/v1/paddle/notifications/:id/replay": {
    POST: handle(({ params }) => notifications.replayNotification(params.id!)),
  },

  /** Escape hatch for any Paddle endpoint, e.g. { "method": "GET", "path": "/events?per_page=10" }. */
  "/api/v1/paddle/raw": {
    POST: handle(async ({ body }) => {
      const b = await body();
      const path = str(b, "path");
      if (!path.startsWith("/")) throw new HttpError(400, '"path" must start with /');
      const method = oneOf<HttpMethod>(b, "method", ["GET", "POST", "PATCH", "DELETE"], "GET");
      return paddleRequest(method, path, b.body);
    }),
  },
};
