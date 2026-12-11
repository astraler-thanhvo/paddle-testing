import React, { useState } from "react";
import type { Adjustment, PaddleEntity, PaddleList, Transaction } from "../../shared/paddle-types";
import { api, qs } from "../lib/api";
import { useAction, usePoll } from "../lib/hooks";
import { ActionResult, formatMoney, Json, NumberInput, PriceSelect, relativeTime, Status } from "../lib/ui";

export function Transactions() {
  const [subscriptionId, setSubscriptionId] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const query = qs({ subscription_id: subscriptionId });
  const { data, reload } = usePoll(
    `txns${query}`,
    () => api.get<PaddleList<Transaction>>(`/paddle/transactions${query}`),
    15_000,
  );
  const { data: adjustments } = usePoll("adjustments", () => api.get<PaddleList<Adjustment>>("/paddle/adjustments"), 15_000);
  const selected = data?.data.find((t) => t.id === selectedId);

  return (
    <div>
      <CreateTransaction onCreated={reload} />
      <div className="split">
        <div>
          <div className="row">
            <input placeholder="filter by sub_..." value={subscriptionId} onChange={(e) => setSubscriptionId(e.target.value.trim())} />
            <button onClick={reload}>Refresh</button>
          </div>
          <table className="clickable">
            <thead>
              <tr>
                <th>ID</th>
                <th>Status</th>
                <th>Origin</th>
                <th>Total</th>
                <th>Sub</th>
                <th>Created</th>
              </tr>
            </thead>
            <tbody>
              {data?.data.map((t) => (
                <tr key={t.id} className={selectedId === t.id ? "selected" : ""} onClick={() => setSelectedId(t.id)}>
                  <td className="mono small">{t.id}</td>
                  <td>
                    <Status value={t.status} />
                  </td>
                  <td className="small">
                    {t.origin}
                    {t.collection_mode === "manual" && " (manual)"}
                  </td>
                  <td className="small">{t.details && formatMoney(t.details.totals.grand_total, t.currency_code)}</td>
                  <td className="mono small">{t.subscription_id}</td>
                  <td className="small">{relativeTime(t.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div>
          {selected ? (
            <div className="detail">
              <h3 className="row">
                <span className="mono">{selected.id}</span> <Status value={selected.status} />
              </h3>
              <TransactionActions txn={selected} onDone={() => setTimeout(reload, 500)} />
              <details>
                <summary>Raw transaction</summary>
                <Json value={selected} />
              </details>
            </div>
          ) : (
            <p className="muted">Select a transaction.</p>
          )}
          <h4>Recent adjustments</h4>
          <p className="small muted">Sandbox auto-approves refunds every ~10 minutes → adjustment.updated.</p>
          <table>
            <tbody>
              {adjustments?.data.map((adj) => (
                <tr key={adj.id}>
                  <td className="mono small">{adj.id}</td>
                  <td>
                    {adj.action} / {adj.type}
                  </td>
                  <td>
                    <Status value={adj.status} />
                  </td>
                  <td className="mono small">{adj.transaction_id}</td>
                  <td className="small">{relativeTime(adj.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function CreateTransaction({ onCreated }: { onCreated: () => void }) {
  const { busy, run, state } = useAction();
  const [email, setEmail] = useState(() => localStorage.getItem("pt_email") ?? "tester+1@example.com");
  const [priceId, setPriceId] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [mode, setMode] = useState<"checkout" | "invoice">("checkout");
  const [countryCode, setCountryCode] = useState("US");
  const [postalCode, setPostalCode] = useState("10021");

  const create = () =>
    run(async () => {
      localStorage.setItem("pt_email", email);
      const res = await api.post<PaddleEntity<Transaction>>("/paddle/transactions", {
        email,
        items: [{ price_id: priceId, quantity }],
        mode,
        countryCode,
        postalCode,
      });
      if (mode === "checkout") window.open(`/checkout?txn=${res.data.id}`, "_blank");
      return res;
    }, onCreated);

  return (
    <fieldset>
      <legend>Create transaction</legend>
      <div className="row">
        <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="customer email" size={28} />
        <PriceSelect value={priceId} onChange={setPriceId} />
        qty <NumberInput min={1} value={quantity} onChange={setQuantity} />
      </div>
      <div className="row">
        <select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
          <option value="checkout">automatic (pay via checkout)</option>
          <option value="invoice">manual invoice (billed)</option>
        </select>
        country <input value={countryCode} onChange={(e) => setCountryCode(e.target.value)} size={3} />
        postal <input value={postalCode} onChange={(e) => setPostalCode(e.target.value)} size={8} />
        <button disabled={busy || !priceId} onClick={create}>
          {mode === "checkout" ? "Create & open checkout" : "Create invoice"}
        </button>
      </div>
      <p className="small muted">
        Tip: a fresh <code>tester+N@example.com</code> per test case keeps webhooks easy to tell apart. Card{" "}
        <code>4000 0027 6000 3184</code> pays now but fails on renewal (real past_due flow).
      </p>
      <ActionResult state={state} />
    </fieldset>
  );
}

function TransactionActions({ txn, onDone }: { txn: Transaction; onDone: () => void }) {
  const { busy, run, state } = useAction();
  const [amount, setAmount] = useState("100");
  const post = (path: string, body: object = {}) => run(() => api.post(path, body), onDone);
  const adjust = (body: object) => post("/paddle/adjustments", { transactionId: txn.id, ...body });

  const payable = ["draft", "ready", "billed", "past_due"].includes(txn.status);
  const cancelable = ["draft", "ready", "billed"].includes(txn.status);
  const revisable = ["billed", "completed"].includes(txn.status);

  return (
    <div className="actions">
      <div className="row">
        {payable && <button onClick={() => window.open(`/checkout?txn=${txn.id}`, "_blank")}>Pay (checkout)</button>}
        {cancelable && (
          <button disabled={busy} onClick={() => post(`/paddle/transactions/${txn.id}/cancel`)}>
            Cancel
          </button>
        )}
        {revisable && (
          <button
            disabled={busy}
            title="Only once per transaction, and not after an adjustment"
            onClick={() =>
              post(`/paddle/transactions/${txn.id}/revise`, { customer_name: `Revised ${new Date().toLocaleTimeString()}` })
            }
          >
            Revise customer name
          </button>
        )}
      </div>
      {txn.status === "completed" && (
        <div className="row">
          <button disabled={busy} onClick={() => adjust({ action: "refund", type: "full", reason: "test full refund" })}>
            Full refund
          </button>
          <input value={amount} onChange={(e) => setAmount(e.target.value)} size={6} /> minor units
          <button
            disabled={busy}
            onClick={() => adjust({ action: "refund", type: "partial", amount, reason: "test partial refund" })}
          >
            Partial refund
          </button>
        </div>
      )}
      {txn.status === "billed" && txn.collection_mode === "manual" && (
        <div className="row">
          <button disabled={busy} onClick={() => adjust({ action: "credit", type: "full", reason: "test credit" })}>
            Credit (full)
          </button>
        </div>
      )}
      <ActionResult state={state} />
    </div>
  );
}
