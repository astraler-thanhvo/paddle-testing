import React, { useState } from "react";
import {
  PRORATION_BILLING_MODES,
  type PaddleEntity,
  type PaddleList,
  type Subscription,
  type Transaction,
} from "../../shared/paddle-types";
import type { WebhookFilter, WebhookSummary } from "../../shared/types";
import { api } from "../lib/api";
import { useAction, usePoll } from "../lib/hooks";
import { ActionResult, formatDate, Json, NumberInput, PriceSelect, relativeTime, Status } from "../lib/ui";

/** Paddle rejects next_billed_at less than 30 minutes away. */
const MIN_FAST_FORWARD_MINUTES = 30;

const STATUS_FILTERS = [
  { value: "active,trialing,past_due,paused", label: "active / trialing / past_due / paused" },
  { value: "active", label: "active" },
  { value: "trialing", label: "trialing" },
  { value: "past_due", label: "past_due" },
  { value: "paused", label: "paused" },
  { value: "canceled", label: "canceled" },
  { value: "", label: "all" },
];

export function Subscriptions({ openWebhooks }: { openWebhooks: (filter: WebhookFilter) => void }) {
  const [status, setStatus] = useState(STATUS_FILTERS[0]!.value);
  const [selected, setSelected] = useState<string | null>(null);
  const [manualId, setManualId] = useState("");
  const { data, error, reload } = usePoll(
    `subs-${status}`,
    () => api.get<PaddleList<Subscription>>(`/paddle/subscriptions?status=${status}`),
    15_000,
  );

  return (
    <div className="split">
      <div>
        <div className="row">
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            {STATUS_FILTERS.map((f) => (
              <option key={f.label} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
          <button onClick={reload}>Refresh</button>
          <input placeholder="sub_..." value={manualId} onChange={(e) => setManualId(e.target.value.trim())} />
          <button disabled={!manualId} onClick={() => setSelected(manualId)}>
            Open
          </button>
        </div>
        {error ? <Json value={error} /> : null}
        <table className="clickable">
          <thead>
            <tr>
              <th>ID</th>
              <th>Status</th>
              <th>Items</th>
              <th>Next billed</th>
              <th>Scheduled</th>
            </tr>
          </thead>
          <tbody>
            {data?.data.map((s) => (
              <tr key={s.id} className={selected === s.id ? "selected" : ""} onClick={() => setSelected(s.id)}>
                <td className="mono small">{s.id}</td>
                <td>
                  <Status value={s.status} />
                </td>
                <td className="small">{s.items.map((i) => i.price.description).join(", ")}</td>
                <td className="small" title={s.next_billed_at ?? ""}>
                  {relativeTime(s.next_billed_at)}
                </td>
                <td className="small">{s.scheduled_change?.action ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div>
        {selected ? (
          <SubscriptionPanel id={selected} openWebhooks={openWebhooks} />
        ) : (
          <p className="muted">Select a subscription.</p>
        )}
      </div>
    </div>
  );
}

function SubscriptionPanel({ id, openWebhooks }: { id: string; openWebhooks: (filter: WebhookFilter) => void }) {
  const { data, reload } = usePoll(`sub-${id}`, () => api.get<PaddleEntity<Subscription>>(`/paddle/subscriptions/${id}`), 10_000);
  const { data: hooks } = usePoll(`sub-hooks-${id}`, () =>
    api.get<WebhookSummary[]>(`/webhooks?subscription_id=${id}&limit=100`),
  );
  const sub = data?.data;
  if (!sub) return <p>Loading…</p>;

  const change = sub.scheduled_change;
  return (
    <div className="detail">
      <h3 className="row">
        <span className="mono">{sub.id}</span> <Status value={sub.status} />
        <button onClick={reload}>Refresh</button>
      </h3>
      <table className="kv">
        <tbody>
          <tr>
            <td>Items</td>
            <td>{sub.items.map((i) => `${i.price.description} ×${i.quantity} (${i.price.id})`).join(", ")}</td>
          </tr>
          <tr>
            <td>Customer</td>
            <td className="mono">{sub.customer_id}</td>
          </tr>
          <tr>
            <td>Current period</td>
            <td>
              {formatDate(sub.current_billing_period?.starts_at)} → {formatDate(sub.current_billing_period?.ends_at)}
            </td>
          </tr>
          <tr>
            <td>Next billed at</td>
            <td>
              {formatDate(sub.next_billed_at)} ({relativeTime(sub.next_billed_at)})
            </td>
          </tr>
          <tr>
            <td>Scheduled change</td>
            <td>{change ? `${change.action} @ ${formatDate(change.effective_at)} (${relativeTime(change.effective_at)})` : "-"}</td>
          </tr>
          <tr>
            <td>Paused / canceled at</td>
            <td>
              {formatDate(sub.paused_at)} / {formatDate(sub.canceled_at)}
            </td>
          </tr>
        </tbody>
      </table>

      <SubscriptionActions id={sub.id} onDone={() => setTimeout(reload, 500)} />

      <h4>
        Webhook timeline{" "}
        <button className="link" onClick={() => openWebhooks({ subscription_id: id })}>
          open in log
        </button>
      </h4>
      <table>
        <tbody>
          {hooks?.map((h) => (
            <tr key={h.id}>
              <td title={h.received_at}>{relativeTime(h.received_at)}</td>
              <td>{h.event_type}</td>
              <td>
                <Status value={h.entity_status} />
              </td>
              <td className="mono small">{h.entity_id}</td>
              <td className="small">{h.test_case}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <details>
        <summary>Raw subscription</summary>
        <Json value={sub} />
      </details>
    </div>
  );
}

function SubscriptionActions({ id, onDone }: { id: string; onDone: () => void }) {
  const { busy, run, state } = useAction();
  const [ffMinutes, setFfMinutes] = useState(MIN_FAST_FORWARD_MINUTES);
  const [resumeIn, setResumeIn] = useState(0);
  const [newPrice, setNewPrice] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [proration, setProration] = useState<string>("prorated_immediately");
  const [onPaymentFailure, setOnPaymentFailure] = useState("prevent_change");
  const [chargePrice, setChargePrice] = useState("");

  /** POST /paddle/subscriptions/:id/<action> then refresh the panel. */
  const btn: ActProps = {
    busy,
    act: (action, body = {}) => run(() => api.post(`/paddle/subscriptions/${id}/${action}`, body), onDone),
  };

  const openPaymentMethodCheckout = () =>
    run(async () => {
      const res = await api.post<PaddleEntity<Transaction>>(`/paddle/subscriptions/${id}/payment-method-transaction`);
      window.open(`/checkout?txn=${res.data.id}`, "_blank");
      return res;
    });

  return (
    <div className="actions">
      <fieldset>
        <legend>⏩ Fast-forward renewal (time travel)</legend>
        <p className="small muted">
          Sets <code>next_billed_at</code> to now + N minutes (do_not_bill). Paddle needs it at least{" "}
          {MIN_FAST_FORWARD_MINUTES} minutes away, and blocks other changes once renewal is &lt;30 minutes away. When it
          comes due Paddle renews for real and applies scheduled cancel/pause.
        </p>
        <div className="row">
          <NumberInput min={MIN_FAST_FORWARD_MINUTES} value={ffMinutes} onChange={setFfMinutes} /> minutes
          <ActionButton {...btn} label={`Renew in ${ffMinutes}m`} action="fast-forward" body={{ minutes: ffMinutes }} />
        </div>
      </fieldset>

      <fieldset>
        <legend>Lifecycle</legend>
        <div className="row">
          <ActionButton {...btn} label="Cancel now" action="cancel" body={{ effective_from: "immediately" }} />
          <ActionButton {...btn} label="Cancel at period end" action="cancel" body={{ effective_from: "next_billing_period" }} />
          <ActionButton {...btn} label="Remove scheduled change" action="remove-scheduled-change" />
          <ActionButton {...btn} label="Activate (end trial)" action="activate" />
        </div>
        <div className="row">
          <ActionButton {...btn} label="Pause now" action="pause" body={{ effective_from: "immediately", resume_in_minutes: resumeIn || undefined }} />
          <ActionButton {...btn}
            label="Pause at period end"
            action="pause"
            body={{ effective_from: "next_billing_period", resume_in_minutes: resumeIn || undefined }}
          />
          <ActionButton {...btn} label="Resume now" action="resume" />
          <ActionButton {...btn} label={`Resume in ${resumeIn}m`} action="resume" body={{ in_minutes: resumeIn }} disabled={!resumeIn} />
          <label>schedule resume in</label>
          <NumberInput value={resumeIn} onChange={setResumeIn} /> min
        </div>
      </fieldset>

      <fieldset>
        <legend>Change plan (upgrade / downgrade)</legend>
        <div className="row">
          <PriceSelect kind="recurring" value={newPrice} onChange={setNewPrice} />
          qty <NumberInput min={1} value={quantity} onChange={setQuantity} />
        </div>
        <div className="row">
          <select value={proration} onChange={(e) => setProration(e.target.value)}>
            {PRORATION_BILLING_MODES.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
          <select value={onPaymentFailure} onChange={(e) => setOnPaymentFailure(e.target.value)}>
            <option>prevent_change</option>
            <option>apply_change</option>
          </select>
          {[true, false].map((preview) => (
            <ActionButton {...btn}
              key={String(preview)}
              label={preview ? "Preview" : "Apply (replaces all items)"}
              action="items"
              disabled={!newPrice}
              body={{
                items: [{ price_id: newPrice, quantity }],
                proration_billing_mode: proration,
                on_payment_failure: onPaymentFailure,
                preview,
              }}
            />
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend>One-time charge</legend>
        <div className="row">
          <PriceSelect kind="one-time" value={chargePrice} onChange={setChargePrice} />
          {(["immediately", "next_billing_period"] as const).map((effective_from) => (
            <ActionButton {...btn}
              key={effective_from}
              label={effective_from === "immediately" ? "Charge now" : "Charge next period"}
              action="charge"
              disabled={!chargePrice}
              body={{ items: [{ price_id: chargePrice, quantity: 1 }], effective_from }}
            />
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend>Payment method</legend>
        <p className="small muted">
          Opens checkout for a payment-method-change transaction. Pay with <code>4000 0027 6000 3184</code> to make
          future renewals fail, or <code>4242 4242 4242 4242</code> to fix a failing card.
        </p>
        <button disabled={busy} onClick={openPaymentMethodCheckout}>
          Update payment method → open checkout
        </button>
      </fieldset>

      <ActionResult state={state} />
    </div>
  );
}

interface ActProps {
  busy: boolean;
  act: (action: string, body?: object) => void;
}

function ActionButton(props: ActProps & { label: string; action: string; body?: object; disabled?: boolean }) {
  return (
    <button disabled={props.busy || props.disabled} onClick={() => props.act(props.action, props.body)}>
      {props.label}
    </button>
  );
}
