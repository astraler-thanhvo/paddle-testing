// Tester console: drives a tester's own Paddle sandbox with their own API key, like the
// Apple / Google sandboxes but every step is a manual action. Webhooks go wherever the
// tester's notification destinations point (their host server), not to this app.

import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { Json, Status, formatDate, formatMoney, relativeTime } from "../dashboard/lib/ui";
import {
  CHARGEBACK_ACTIONS,
  MIN_FAST_FORWARD_MINUTES,
  cancel,
  chargebackAdjustment,
  createSimulation,
  fastForward,
  pause,
  refund,
  removeScheduledChange,
  resume,
  type ChargebackAction,
  type EffectiveFrom,
  type PaddleCall,
  type TesterTransaction,
} from "./bodies";

const KEY_STORAGE = "pt_tester_api_key";
/** `/tester?dev` also shows pause/resume, which host apps don't support yet, and immediate cancel. */
const DEV_MODE = new URLSearchParams(location.search).has("dev");

function readKey(): string {
  try {
    return localStorage.getItem(KEY_STORAGE) ?? "";
  } catch {
    return "";
  }
}

interface ProxyResult {
  status: number;
  ok: boolean;
  body: unknown;
}

async function callPaddle(apiKey: string, call: PaddleCall): Promise<ProxyResult> {
  const res = await fetch("/api/v1/tester/paddle", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Paddle-Api-Key": apiKey },
    body: JSON.stringify(call),
  });
  const json = await res.json();
  // A non-2xx here is the proxy refusing the call (bad key, disallowed path), not Paddle.
  if (!res.ok) return { status: res.status, ok: false, body: json };
  return json as ProxyResult;
}

const KeyContext = React.createContext("");

// ---------- request card: shows the exact call, lets the tester edit it, then sends ----------

function RequestCard(props: {
  title: string;
  hint?: React.ReactNode;
  build: () => PaddleCall | null;
  /** Inputs the call depends on; changing them discards manual edits. */
  deps: unknown[];
  onResult?: (r: ProxyResult) => void;
  children?: React.ReactNode;
}) {
  const apiKey = React.useContext(KeyContext);
  const [stamp, setStamp] = useState(0);
  const built = useMemo(() => {
    try {
      return { call: props.build(), error: null };
    } catch (e) {
      return { call: null, error: (e as Error).message };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...props.deps, stamp]);
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ProxyResult | null>(null);
  useEffect(() => setDraft(null), [built]);

  const shownBody = draft ?? (built.call?.body === undefined ? "" : JSON.stringify(built.call.body, null, 2));

  const send = async () => {
    if (!built.call) return;
    setBusy(true);
    try {
      // An untouched body is rebuilt at send time so time-based fields (next_billed_at) stay fresh.
      const call = draft === null ? props.build()! : { ...built.call, body: draft.trim() ? JSON.parse(draft) : undefined };
      const r = await callPaddle(apiKey, call);
      setResult(r);
      props.onResult?.(r);
    } catch (e) {
      setResult({ status: 0, ok: false, body: { error: (e as Error).message } });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="request">
      <div className="row">
        <b>{props.title}</b>
        {built.call && (
          <span className="endpoint">
            {built.call.method} {built.call.path}
          </span>
        )}
      </div>
      {props.hint && <div className="hint">{props.hint}</div>}
      {props.children}
      {built.error && <div className="warn">{built.error}</div>}
      {built.call && built.call.method !== "GET" && built.call.body !== undefined && (
        <textarea value={shownBody} onChange={(e) => setDraft(e.target.value)} rows={Math.min(18, shownBody.split("\n").length + 1)} />
      )}
      <div className="row">
        <button onClick={send} disabled={!apiKey || !built.call || busy}>
          {busy ? "Sending…" : "Send"}
        </button>
        <button className="link" onClick={() => setStamp((s) => s + 1)} disabled={!built.call}>
          ↻ recompute body
        </button>
        {!apiKey && <span className="warn">Save an API key first</span>}
      </div>
      {result && (
        <details open className={`result ${result.ok ? "ok" : "err"}`}>
          <summary>
            {result.ok ? "✔" : "✘"} HTTP {result.status}{" "}
            <button className="link" onClick={() => setResult(null)}>
              clear
            </button>
          </summary>
          <Json value={result.body} />
        </details>
      )}
    </div>
  );
}

/** Loads one entity by id; returns its `data` once fetched. */
function useLoader<T>(path: (id: string) => string) {
  const apiKey = React.useContext(KeyContext);
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const load = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      const r = await callPaddle(apiKey, { method: "GET", path: path(id.trim()) });
      if (r.ok) setData((r.body as { data: T }).data);
      else {
        setData(null);
        setError(r.body);
      }
    } finally {
      setBusy(false);
    }
  };
  return { data, error, busy, load };
}

// ---------- sections ----------

function ApiKeySection(props: { apiKey: string; setApiKey: (k: string) => void }) {
  const [value, setValue] = useState(props.apiKey);
  const [shown, setShown] = useState(false);
  const save = (k: string) => {
    try {
      if (k) localStorage.setItem(KEY_STORAGE, k);
      else localStorage.removeItem(KEY_STORAGE);
    } catch {}
    props.setApiKey(k);
  };
  const looksSandbox = /^pdl_sdbx_apikey_/.test(value.trim());
  return (
    <section>
      <h2>1. Paddle sandbox API key</h2>
      <div className="hint">
        Stored only in this browser's localStorage. Each request carries it to this server, which forwards it to{" "}
        <code>sandbox-api.paddle.com</code> without logging or saving it. Live keys are refused. Needs permissions for
        subscriptions, transactions, adjustments, notification settings and simulations.
      </div>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          save(value.trim());
        }}
      >
        <input
          className="key mono"
          type={shown ? "text" : "password"}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="pdl_sdbx_apikey_…"
          autoComplete="off"
        />
        <button type="button" className="link" onClick={() => setShown((s) => !s)}>
          {shown ? "hide" : "show"}
        </button>
        <button type="submit" disabled={!looksSandbox}>
          Save
        </button>
        <button
          type="button"
          className="danger"
          onClick={() => {
            setValue("");
            save("");
          }}
        >
          Clear
        </button>
        {props.apiKey ? <span className="ok">key saved</span> : <span className="muted">no key</span>}
        {value && !looksSandbox && <span className="warn">not a sandbox key</span>}
      </form>
    </section>
  );
}

const CARDS: [string, string][] = [
  ["4242 4242 4242 4242", "Always succeeds"],
  ["4000 0000 0000 0002", "Always declined (checkout / payment method update fails)"],
  ["4000 0027 6000 3184", "First payment OK, every later charge declined → renewal fails → past_due, transaction.payment_failed"],
  ["4000 0038 0000 0446", "Requires 3DS challenge (approve or fail it in the popup)"],
];

function CardsSection() {
  return (
    <section>
      <h2>2. Test cards</h2>
      <div className="hint">Any future expiry date, any CVC, any name. Use them in your app's Paddle checkout.</div>
      <table className="cards">
        <tbody>
          {CARDS.map(([card, effect]) => (
            <tr key={card}>
              <td>{card}</td>
              <td>{effect}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="hint">
        Renewal failure for real: buy with <code>4000 0027 6000 3184</code>, then fast-forward the subscription below.
      </div>
    </section>
  );
}

interface TesterSubscription {
  id: string;
  status: string;
  next_billed_at: string | null;
  current_billing_period: { starts_at: string; ends_at: string } | null;
  scheduled_change: { action: string; effective_at: string } | null;
  items: { price: { id: string; description: string } }[];
}

function SubscriptionSection() {
  const [subId, setSubId] = useState("");
  const [minutes, setMinutes] = useState(MIN_FAST_FORWARD_MINUTES);
  const [cancelFrom, setCancelFrom] = useState<EffectiveFrom>("next_billing_period");
  const [pauseFrom, setPauseFrom] = useState<EffectiveFrom>("next_billing_period");
  const [resumeIn, setResumeIn] = useState(0);
  const sub = useLoader<TesterSubscription>((id) => `/subscriptions/${id}`);
  const id = subId.trim();
  const need = () => {
    if (!/^sub_[a-z0-9]+$/.test(id)) throw new Error("Enter a subscription id (sub_…)");
    return id;
  };
  const reload = (r: ProxyResult) => r.ok && sub.load(id);

  return (
    <section>
      <h2>3. Subscription</h2>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (id) sub.load(id);
        }}
      >
        <input className="id mono" value={subId} onChange={(e) => setSubId(e.target.value)} placeholder="sub_…" />
        <button type="submit" disabled={!id || sub.busy}>
          Load
        </button>
      </form>
      {sub.error != null && <Json value={sub.error} />}
      {sub.data && (
        <table className="kv">
          <tbody>
            <tr>
              <td>status</td>
              <td>
                <Status value={sub.data.status} />
              </td>
            </tr>
            <tr>
              <td>next_billed_at</td>
              <td>
                {formatDate(sub.data.next_billed_at)} <span className="muted">({relativeTime(sub.data.next_billed_at)})</span>
              </td>
            </tr>
            <tr>
              <td>current period</td>
              <td>
                {formatDate(sub.data.current_billing_period?.starts_at)} → {formatDate(sub.data.current_billing_period?.ends_at)}
              </td>
            </tr>
            <tr>
              <td>scheduled_change</td>
              <td>
                {sub.data.scheduled_change
                  ? `${sub.data.scheduled_change.action} at ${formatDate(sub.data.scheduled_change.effective_at)}`
                  : "-"}
              </td>
            </tr>
            <tr>
              <td>items</td>
              <td>{sub.data.items.map((i) => `${i.price.description} [${i.price.id}]`).join(", ")}</td>
            </tr>
          </tbody>
        </table>
      )}

      <RequestCard
        title="Fast-forward renewal"
        hint={
          <>
            Moves <code>next_billed_at</code> to now + N minutes; Paddle then renews for real and applies any scheduled
            cancel/pause. Paddle's minimum is {MIN_FAST_FORWARD_MINUTES} minutes and it refuses the change while the
            subscription is <code>past_due</code> or renewal is less than 30 minutes away.
          </>
        }
        build={() => fastForward(need(), minutes)}
        deps={[id, minutes]}
        onResult={reload}
      >
        <div className="row">
          <label>Renew in (minutes)</label>
          <input type="number" min={MIN_FAST_FORWARD_MINUTES} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} />
          {minutes < MIN_FAST_FORWARD_MINUTES && <span className="warn">raised to {MIN_FAST_FORWARD_MINUTES}</span>}
        </div>
      </RequestCard>

      <RequestCard title="Cancel" build={() => cancel(need(), cancelFrom)} deps={[id, cancelFrom]} onResult={reload}>
        <EffectiveFromSelect value={cancelFrom} onChange={setCancelFrom} />
      </RequestCard>

      {DEV_MODE && (
        <>
          <RequestCard
            title="Pause"
            build={() => pause(need(), pauseFrom, resumeIn || undefined)}
            deps={[id, pauseFrom, resumeIn]}
            onResult={reload}
          >
            <div className="row">
              <EffectiveFromSelect value={pauseFrom} onChange={setPauseFrom} />
              <label>auto-resume in (minutes, 0 = never)</label>
              <input type="number" min={0} value={resumeIn} onChange={(e) => setResumeIn(Number(e.target.value))} />
            </div>
          </RequestCard>

          <RequestCard title="Resume now" build={() => resume(need())} deps={[id]} onResult={reload} />
        </>
      )}

      <RequestCard
        title="Remove scheduled change"
        hint="Undoes a scheduled cancel/pause. The only update Paddle allows on a past_due subscription."
        build={() => removeScheduledChange(need())}
        deps={[id]}
        onResult={reload}
      />
    </section>
  );
}

function EffectiveFromSelect(props: { value: EffectiveFrom; onChange: (v: EffectiveFrom) => void }) {
  return (
    <select value={props.value} onChange={(e) => props.onChange(e.target.value as EffectiveFrom)}>
      <option value="next_billing_period">at period end (next_billing_period)</option>
      {DEV_MODE && <option value="immediately">immediately</option>}
    </select>
  );
}

interface NotificationSetting {
  id: string;
  description: string;
  destination: string;
  active: boolean;
  traffic_source?: "platform" | "simulation" | "all";
}

function TransactionSection() {
  const apiKey = React.useContext(KeyContext);
  const [txnId, setTxnId] = useState("");
  const txn = useLoader<TesterTransaction>((id) => `/transactions/${id}`);
  const id = txnId.trim();
  const t = txn.data;

  const [refundType, setRefundType] = useState<"full" | "partial">("full");
  const [refundReason, setRefundReason] = useState("testing refund");
  const [partial, setPartial] = useState<Record<string, string>>({});

  const [destinations, setDestinations] = useState<NotificationSetting[] | null>(null);
  const [destinationId, setDestinationId] = useState("");
  const [cbAction, setCbAction] = useState<ChargebackAction>("chargeback");
  const [cbReason, setCbReason] = useState("fraudulent");
  const [simulationId, setSimulationId] = useState("");
  const [runId, setRunId] = useState("");

  const loadDestinations = async () => {
    const r = await callPaddle(apiKey, { method: "GET", path: "/notification-settings" });
    if (!r.ok) return setDestinations([]);
    const list = (r.body as { data: NotificationSetting[] }).data;
    setDestinations(list);
    const usable = list.find((d) => d.active && d.traffic_source !== "platform");
    if (usable && !destinationId) setDestinationId(usable.id);
  };
  const destination = destinations?.find((d) => d.id === destinationId);
  const needTxn = () => {
    if (!t) throw new Error("Load a transaction (txn_…) first");
    return t;
  };

  return (
    <section>
      <h2>4. Transaction: refund &amp; chargeback</h2>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (id) txn.load(id);
        }}
      >
        <input className="id mono" value={txnId} onChange={(e) => setTxnId(e.target.value)} placeholder="txn_…" />
        <button type="submit" disabled={!id || txn.busy}>
          Load
        </button>
      </form>
      {txn.error != null && <Json value={txn.error} />}
      {t && (
        <table className="kv">
          <tbody>
            <tr>
              <td>status</td>
              <td>
                <Status value={t.status} /> {t.status !== "completed" && <span className="warn">refunds need a completed transaction</span>}
              </td>
            </tr>
            <tr>
              <td>subscription / customer</td>
              <td className="mono">
                {t.subscription_id ?? "(one-time)"} · {t.customer_id}
              </td>
            </tr>
            <tr>
              <td>total</td>
              <td>{t.details ? formatMoney(t.details.totals.total, t.currency_code) : "-"}</td>
            </tr>
            {t.details?.line_items.map((li) => (
              <tr key={li.id}>
                <td className="mono">{li.id}</td>
                <td>
                  {formatMoney(li.totals.total, t.currency_code)} (subtotal {li.totals.subtotal}, tax {li.totals.tax})
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <RequestCard
        title="Refund"
        hint="Real adjustment. Sandbox approves refunds automatically after roughly 10 minutes (adjustment.updated)."
        build={() => refund(needTxn(), refundType, refundReason, partial)}
        deps={[t, refundType, refundReason, partial]}
      >
        <div className="row">
          <select value={refundType} onChange={(e) => setRefundType(e.target.value as "full" | "partial")}>
            <option value="full">full</option>
            <option value="partial">partial</option>
          </select>
          <label>reason</label>
          <input value={refundReason} onChange={(e) => setRefundReason(e.target.value)} />
        </div>
        {refundType === "partial" &&
          t?.details?.line_items.map((li) => (
            <div className="row" key={li.id}>
              <label className="mono">{li.id}</label>
              <input
                placeholder={`minor units, ≤ ${li.totals.total}`}
                value={partial[li.id] ?? ""}
                onChange={(e) => setPartial({ ...partial, [li.id]: e.target.value })}
              />
              <span className="muted">tax inclusive, e.g. 100 = 1.00 {t.currency_code}</span>
            </div>
          ))}
      </RequestCard>

      <RequestCard
        title="List adjustments"
        build={() => ({ method: "GET", path: `/adjustments?transaction_id=${needTxn().id}` })}
        deps={[t]}
      />

      <h3>Chargeback (simulated)</h3>
      <div className="hint">
        Paddle has no API or test card for disputes, so a chargeback is sent as an <code>adjustment.created</code>{" "}
        simulation built from this transaction. It only delivers a webhook: no real adjustment exists, so{" "}
        <code>GET /adjustments/{"{id}"}</code> on it returns 404, and the fee is an assumed value. The destination must
        accept simulation traffic (<code>simulation</code> or <code>all</code>).
      </div>
      <div className="row">
        <button onClick={loadDestinations} disabled={!apiKey}>
          Load destinations
        </button>
        {destinations && (
          <select value={destinationId} onChange={(e) => setDestinationId(e.target.value)}>
            <option value="">— notification destination —</option>
            {destinations.map((d) => (
              <option key={d.id} value={d.id}>
                {d.description || d.id} → {d.destination} [{d.traffic_source ?? "?"}
                {d.active ? "" : ", inactive"}]
              </option>
            ))}
          </select>
        )}
        {destination?.traffic_source === "platform" && <span className="warn">this destination ignores simulations</span>}
        {destinations?.length === 0 && <span className="warn">no destinations (or missing permission)</span>}
      </div>
      <RequestCard
        title="Step 1: create simulation"
        build={() => {
          if (!destinationId) throw new Error("Pick a notification destination");
          return createSimulation(destinationId, chargebackAdjustment(needTxn(), cbAction, cbReason));
        }}
        deps={[t, destinationId, cbAction, cbReason]}
        onResult={(r) => {
          if (r.ok) setSimulationId((r.body as { data: { id: string } }).data.id);
          setRunId("");
        }}
      >
        <div className="row">
          <select value={cbAction} onChange={(e) => setCbAction(e.target.value as ChargebackAction)}>
            {CHARGEBACK_ACTIONS.map((a) => (
              <option key={a}>{a}</option>
            ))}
          </select>
          <label>reason</label>
          <input value={cbReason} onChange={(e) => setCbReason(e.target.value)} />
        </div>
      </RequestCard>
      <RequestCard
        title="Step 2: run it (sends the webhook)"
        build={() => {
          if (!simulationId) throw new Error("Create the simulation first");
          return { method: "POST", path: `/simulations/${simulationId}/runs`, body: {} };
        }}
        deps={[simulationId]}
        onResult={(r) => r.ok && setRunId((r.body as { data: { id: string } }).data.id)}
      />
      <RequestCard
        title="Step 3: check delivery"
        hint="Shows the run's events and your server's response to each one."
        build={() => {
          if (!runId) throw new Error("Run the simulation first");
          return { method: "GET", path: `/simulations/${simulationId}/runs/${runId}?include=events` };
        }}
        deps={[simulationId, runId]}
      />
    </section>
  );
}

function App() {
  const [apiKey, setApiKey] = useState(readKey);
  return (
    <KeyContext.Provider value={apiKey}>
      <header className="header">
        <h1>Paddle Sandbox Tester</h1>
        <span className="badge">sandbox</span>
        <span className="muted">
          Your actions run against your own Paddle sandbox; webhooks go to your notification destinations.
        </span>
      </header>
      <main className="tester">
        <ApiKeySection apiKey={apiKey} setApiKey={setApiKey} />
        <CardsSection />
        <SubscriptionSection />
        <TransactionSection />
      </main>
    </KeyContext.Provider>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
