import { describe, expect, test } from "bun:test";
import { chargebackAdjustment, createSimulation, fastForward, pause, refund, type TesterTransaction } from "./bodies";

const NOW = Date.parse("2026-12-21T00:00:00.000Z");

const txn: TesterTransaction = {
  id: "txn_1",
  status: "completed",
  customer_id: "ctm_1",
  subscription_id: "sub_1",
  currency_code: "USD",
  details: {
    totals: { subtotal: "917", tax: "82", total: "999", fee: "100", earnings: "817", currency_code: "USD" },
    payout_totals: { subtotal: "917", tax: "82", total: "999", fee: "100", earnings: "817", currency_code: "USD" },
    line_items: [{ id: "txnitm_1", tax_rate: "0.08875", totals: { subtotal: "917", tax: "82", total: "999" } }],
  },
};

describe("fastForward", () => {
  test("sets next_billed_at N minutes (+30s buffer) ahead without billing", () => {
    expect(fastForward("sub_1", 45, NOW)).toEqual({
      method: "PATCH",
      path: "/subscriptions/sub_1",
      body: { next_billed_at: "2026-12-21T00:45:30.000Z", proration_billing_mode: "do_not_bill" },
    });
  });

  test("raises anything under Paddle's 30-minute minimum", () => {
    expect(fastForward("sub_1", 5, NOW).body!.next_billed_at).toBe("2026-12-21T00:30:30.000Z");
  });
});

test("pause omits resume_at unless asked", () => {
  expect(pause("sub_1", "immediately", undefined, NOW).body).toEqual({ effective_from: "immediately" });
  expect(pause("sub_1", "immediately", 60, NOW).body!.resume_at).toBe("2026-12-21T01:00:00.000Z");
});

describe("refund", () => {
  test("full refund has no items", () => {
    expect(refund(txn, "full", "r").body).toEqual({ action: "refund", type: "full", transaction_id: "txn_1", reason: "r" });
  });

  test("partial refund keeps only filled line items", () => {
    expect(refund(txn, "partial", "r", { txnitm_1: " 100 ", txnitm_2: "" }).body!.items).toEqual([
      { item_id: "txnitm_1", type: "partial", amount: "100" },
    ]);
  });
});

describe("chargebackAdjustment", () => {
  test("mirrors a full refund of the transaction and adds the fee to payout totals", () => {
    const adj = chargebackAdjustment(txn, "chargeback", "fraudulent", new Date(NOW), "adj_x");
    expect(adj).toMatchObject({
      id: "adj_x",
      action: "chargeback",
      type: "full",
      status: "approved",
      transaction_id: "txn_1",
      subscription_id: "sub_1",
      customer_id: "ctm_1",
      totals: { total: "999", fee: "100", earnings: "817", retained_fee: "100", currency_code: "USD" },
      payout_totals: { total: "999", chargeback_fee: { amount: "2000", original: null } },
      items: [{ item_id: "txnitm_1", type: "full", amount: "999" }],
    });
  });

  test("reversals carry a zero chargeback fee", () => {
    const adj = chargebackAdjustment(txn, "chargeback_reverse", "won", new Date(NOW));
    expect(adj.payout_totals).toMatchObject({ chargeback_fee: { amount: "0", original: null } });
  });

  test.each(["chargeback_reverse", "chargeback_warning_reverse"] as const)("%s sends every amount negative", (action) => {
    const negative = { subtotal: "-917", tax: "-82", total: "-999" };
    expect(chargebackAdjustment(txn, action, "won", new Date(NOW))).toMatchObject({
      totals: { ...negative, fee: "-100", earnings: "-817", retained_fee: "-100", currency_code: "USD" },
      payout_totals: { ...negative, fee: "-100", earnings: "-817", retained_fee: "-100" },
      items: [{ amount: "-999", totals: negative }],
      tax_rates_used: [{ tax_rate: "0.08875", totals: negative }],
    });
  });

  test("rejects a transaction without details", () => {
    expect(() => chargebackAdjustment({ ...txn, details: null }, "chargeback", "x")).toThrow("no details");
  });
});

test("simulation name stays within Paddle's 50-character limit", () => {
  const call = createSimulation("ntfset_1", { action: "chargeback_warning_reverse" }, new Date(NOW));
  expect((call.body!.name as string).length).toBeLessThanOrEqual(50);
  expect(call.body).toMatchObject({ notification_setting_id: "ntfset_1", type: "adjustment.created" });
});
