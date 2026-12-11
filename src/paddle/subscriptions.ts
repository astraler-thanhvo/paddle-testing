// Subscription lifecycle actions, including the "time travel" fast-forward.

import { HttpError } from "../errors";
import type {
  EffectiveFrom,
  ItemInput,
  PaddleEntity,
  PaddleList,
  ProrationBillingMode,
  Subscription,
  Transaction,
} from "../shared/paddle-types";
import { paddle, query } from "./client";

type SubscriptionResponse = Promise<PaddleEntity<Subscription>>;

/** Paddle rejects a next_billed_at less than 30 minutes away (subscription_next_billed_at_too_soon). */
export const MIN_FAST_FORWARD_MINUTES = 30;
/** Extra seconds so the request isn't rejected because of clock skew / latency. */
const FAST_FORWARD_BUFFER_MS = 30_000;

const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

export function listSubscriptions(filter: { status?: string | null; customer_id?: string | null }) {
  return paddle.get<PaddleList<Subscription>>(`/subscriptions?${query({ ...filter, per_page: 50, order_by: "id[DESC]" })}`);
}

export function getSubscription(id: string): SubscriptionResponse {
  return paddle.get(`/subscriptions/${id}`);
}

/**
 * Moves next_billed_at to `minutes` from now so Paddle renews the subscription
 * for real (and applies any scheduled cancel/pause) soon after. do_not_bill
 * avoids a prorated charge/credit and is the only mode allowed for trials.
 */
export function fastForward(id: string, minutes: number): SubscriptionResponse {
  if (minutes < MIN_FAST_FORWARD_MINUTES) {
    throw new HttpError(400, `Paddle requires next_billed_at to be at least ${MIN_FAST_FORWARD_MINUTES} minutes away`);
  }
  const nextBilledAt = new Date(Date.now() + minutes * 60_000 + FAST_FORWARD_BUFFER_MS).toISOString();
  return paddle.patch(`/subscriptions/${id}`, { next_billed_at: nextBilledAt, proration_billing_mode: "do_not_bill" });
}

export function pauseSubscription(id: string, effectiveFrom: EffectiveFrom, resumeInMinutes?: number): SubscriptionResponse {
  return paddle.post(`/subscriptions/${id}/pause`, {
    effective_from: effectiveFrom,
    resume_at: resumeInMinutes ? minutesFromNow(resumeInMinutes) : undefined,
  });
}

/** Resumes immediately, or schedules the resume `inMinutes` from now. */
export function resumeSubscription(id: string, inMinutes?: number): SubscriptionResponse {
  return paddle.post(`/subscriptions/${id}/resume`, {
    effective_from: inMinutes ? minutesFromNow(inMinutes) : "immediately",
  });
}

export function cancelSubscription(id: string, effectiveFrom: EffectiveFrom): SubscriptionResponse {
  return paddle.post(`/subscriptions/${id}/cancel`, { effective_from: effectiveFrom });
}

/** Ends a trial early and charges now (automatically-collected subscriptions only). */
export function activateSubscription(id: string): SubscriptionResponse {
  return paddle.post(`/subscriptions/${id}/activate`);
}

/** The only update Paddle allows on a past_due subscription. */
export function removeScheduledChange(id: string): SubscriptionResponse {
  return paddle.patch(`/subscriptions/${id}`, { scheduled_change: null });
}

export interface UpdateItemsInput {
  /** Complete list of items; anything omitted is removed from the subscription. */
  items: ItemInput[];
  prorationBillingMode: ProrationBillingMode;
  onPaymentFailure: "prevent_change" | "apply_change";
  preview: boolean;
}

export function updateSubscriptionItems(id: string, input: UpdateItemsInput): SubscriptionResponse {
  return paddle.patch(input.preview ? `/subscriptions/${id}/preview` : `/subscriptions/${id}`, {
    items: input.items,
    proration_billing_mode: input.prorationBillingMode,
    on_payment_failure: input.onPaymentFailure,
  });
}

export function chargeSubscription(id: string, items: ItemInput[], effectiveFrom: EffectiveFrom): SubscriptionResponse {
  return paddle.post(`/subscriptions/${id}/charge`, { items, effective_from: effectiveFrom });
}

/** Transaction the customer pays through checkout to replace the card on file. */
export function getPaymentMethodChangeTransaction(id: string) {
  return paddle.get<PaddleEntity<Transaction>>(`/subscriptions/${id}/update-payment-method-transaction`);
}
