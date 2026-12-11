// Paddle Billing webhook events this tool tracks, with how to trigger each one
// from the dashboard (real API action, test card, or simulation).
//
// Sandbox test cards: 4242 4242 4242 4242 success · 4000 0000 0000 0002 declined ·
// 4000 0027 6000 3184 first payment succeeds, later ones decline · 4000 0038 0000 0446 3DS.

import type { EventInfo } from "../shared/types";

const RENEWAL_FAILURE_HINT =
  "Real: checkout with card 4000 0027 6000 3184 (later payments decline), then Fast-forward renewal. Or Simulator: renewal with payment_outcome=failed.";

export const TRACKED_EVENTS: EventInfo[] = [
  // ---- transaction.* ----
  {
    type: "transaction.created",
    group: "transaction",
    description: "Transaction created (checkout, API, renewal, one-time charge, subscription change).",
    howToTrigger: "Transactions → Create transaction, or any renewal / charge.",
  },
  {
    type: "transaction.ready",
    group: "transaction",
    description: "Transaction has customer, address and items, so it can be paid.",
    howToTrigger: "Transactions → Create transaction (customer + address are attached).",
  },
  {
    type: "transaction.updated",
    group: "transaction",
    description: "Any change to a transaction (status, payments, invoice number...).",
    howToTrigger: "Sent alongside almost every other transaction.* event.",
  },
  {
    type: "transaction.billed",
    group: "transaction",
    description: "Transaction marked billed (manual invoice issued, or renewal transaction created).",
    howToTrigger: "Create transaction in 'manual invoice' mode, or a renewal.",
  },
  {
    type: "transaction.paid",
    group: "transaction",
    description: "Payment captured; Paddle has not finished processing yet.",
    howToTrigger: "Pay a checkout with 4242 4242 4242 4242, or a successful renewal.",
  },
  {
    type: "transaction.completed",
    group: "transaction",
    description: "Transaction fully processed (subscription created/renewed if recurring).",
    howToTrigger: "Successful checkout or renewal (Fast-forward renewal).",
  },
  {
    type: "transaction.payment_failed",
    group: "transaction",
    description: "A payment attempt failed (checkout decline or renewal failure).",
    howToTrigger: `Checkout with 4000 0000 0000 0002. ${RENEWAL_FAILURE_HINT}`,
  },
  {
    type: "transaction.past_due",
    group: "transaction",
    description: "Renewal payment failed (subscription in dunning) or manual invoice overdue.",
    howToTrigger: RENEWAL_FAILURE_HINT,
  },
  {
    type: "transaction.canceled",
    group: "transaction",
    description: "Draft/ready/billed transaction canceled.",
    howToTrigger: "Transactions → Cancel on a ready or billed transaction.",
  },
  {
    type: "transaction.revised",
    group: "transaction",
    description: "Customer/address/business info revised on a billed or completed transaction.",
    howToTrigger: "Transactions → Revise (only once per transaction, and not after an adjustment).",
  },

  // ---- subscription.* ----
  {
    type: "subscription.created",
    group: "subscription",
    description: "Subscription created after paying for a recurring price.",
    howToTrigger: "Pay a checkout transaction containing a recurring price.",
  },
  {
    type: "subscription.trialing",
    group: "subscription",
    description: "Subscription created in trial (price has trial_period).",
    howToTrigger: "Checkout a price that has a trial period.",
  },
  {
    type: "subscription.activated",
    group: "subscription",
    description: "Subscription became active (first payment, or trial ended / activated).",
    howToTrigger: "Checkout a non-trial price, or Subscriptions → Activate on a trialing sub.",
  },
  {
    type: "subscription.updated",
    group: "subscription",
    description: "Any change to a subscription (renewal, items, scheduled change, billing date...).",
    howToTrigger: "Fast-forward, change plan, schedule cancel/pause, renewals...",
  },
  {
    type: "subscription.past_due",
    group: "subscription",
    description: "Renewal payment failed; subscription is in dunning.",
    howToTrigger: RENEWAL_FAILURE_HINT,
  },
  {
    type: "subscription.paused",
    group: "subscription",
    description: "Subscription paused (immediately or at end of period).",
    howToTrigger: "Subscriptions → Pause now (or Pause at period end + Fast-forward).",
  },
  {
    type: "subscription.resumed",
    group: "subscription",
    description: "Paused subscription resumed.",
    howToTrigger: "Subscriptions → Resume on a paused sub.",
  },
  {
    type: "subscription.canceled",
    group: "subscription",
    description: "Subscription canceled (immediately or at end of period).",
    howToTrigger: "Subscriptions → Cancel now (or Cancel at period end + Fast-forward).",
  },
  {
    type: "subscription.imported",
    group: "subscription",
    description: "Subscription imported from another billing platform.",
    howToTrigger: "Simulator only: single event subscription.imported.",
  },

  // ---- adjustment.* ----
  {
    type: "adjustment.created",
    group: "adjustment",
    description: "Refund or credit created against a transaction.",
    howToTrigger: "Transactions → Full/Partial refund on a completed transaction.",
  },
  {
    type: "adjustment.updated",
    group: "adjustment",
    description: "Adjustment status changed (pending_approval → approved/rejected).",
    howToTrigger: "Sandbox auto-approves refunds every ~10 minutes after creating one.",
  },

  // ---- payout.* ----
  {
    type: "payout.created",
    group: "payout",
    description: "Payout to the seller created.",
    howToTrigger: "Simulator only (sandbox has no payouts).",
  },
  {
    type: "payout.paid",
    group: "payout",
    description: "Payout to the seller paid.",
    howToTrigger: "Simulator only (sandbox has no payouts).",
  },
];
