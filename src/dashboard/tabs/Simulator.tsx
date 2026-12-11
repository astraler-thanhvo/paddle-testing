import React, { useEffect, useState } from "react";
import type { NotificationSetting, PaddleEntity, PaddleList, SimulationRun, SimulationType } from "../../shared/paddle-types";
import { api } from "../lib/api";
import { useAction, usePoll } from "../lib/hooks";
import { ActionResult, Status } from "../lib/ui";

type Preset = { label: string; options?: Record<string, unknown> };

/** Option presets per scenario; config = { [scenario]: { entities, options } }. */
const SCENARIO_PRESETS: Record<string, Preset[]> = {
  subscription_renewal: [
    { label: "renewal success", options: { payment_outcome: "success" } },
    { label: "failed → dunning → canceled", options: { payment_outcome: "failed", dunning_exhausted_action: "subscription_canceled" } },
    { label: "failed → dunning → paused", options: { payment_outcome: "failed", dunning_exhausted_action: "subscription_paused" } },
    { label: "failed → recovered (existing card)", options: { payment_outcome: "recovered_existing_payment_method" } },
    { label: "failed → recovered (updated card)", options: { payment_outcome: "recovered_updated_payment_method" } },
  ],
  subscription_resume: [
    { label: "resume success", options: { payment_outcome: "success" } },
    { label: "failed → canceled", options: { payment_outcome: "failed", dunning_exhausted_action: "subscription_canceled" } },
    { label: "failed → recovered", options: { payment_outcome: "recovered_existing_payment_method" } },
  ],
  subscription_pause: [
    { label: "pause immediately", options: { effective_from: "immediately", has_past_due_transaction: false } },
    { label: "pause at period end", options: { effective_from: "next_billing_period", has_past_due_transaction: false } },
    { label: "pause with past_due transaction", options: { effective_from: "immediately", has_past_due_transaction: true } },
  ],
  subscription_cancellation: [
    { label: "cancel immediately", options: { effective_from: "immediately", has_past_due_transaction: false } },
    { label: "cancel at period end", options: { effective_from: "next_billing_period", has_past_due_transaction: false } },
    { label: "cancel with past_due transaction", options: { effective_from: "immediately", has_past_due_transaction: true } },
  ],
  subscription_creation: [
    { label: "new customer", options: { customer_simulated_as: "new" } },
    {
      label: "existing customer + new business",
      options: { customer_simulated_as: "existing_details_prefilled", business_simulated_as: "new" },
    },
  ],
};

const TRACKED_GROUPS = /^(transaction|subscription|adjustment|payout)\./;

function buildConfig(scenario: string, preset: Preset | undefined, subscriptionId: string) {
  const entities = scenario !== "subscription_creation" && subscriptionId ? { subscription_id: subscriptionId } : undefined;
  return { [scenario]: { entities, options: preset?.options } };
}

export function Simulator() {
  const { busy, run, state } = useAction();
  const { data: destinations } = usePoll("ntfset", () => api.get<PaddleList<NotificationSetting>>("/paddle/notification-settings"), 0);
  const { data: types } = usePoll("simtypes", () => api.get<PaddleList<SimulationType>>("/paddle/simulation-types"), 0);
  const [destinationId, setDestinationId] = useState("");
  const [type, setType] = useState("subscription_renewal");
  const [presetIndex, setPresetIndex] = useState(0);
  const [subscriptionId, setSubscriptionId] = useState("");
  const [configText, setConfigText] = useState("");
  const [lastRun, setLastRun] = useState<{ simulationId: string; runId: string } | null>(null);

  const presets = SCENARIO_PRESETS[type];
  const canSimulate = (s: NotificationSetting) => s.active && s.traffic_source !== "platform";

  useEffect(() => {
    const first = destinations?.data.find(canSimulate);
    if (first && !destinationId) setDestinationId(first.id);
  }, [destinations]);

  useEffect(() => {
    setConfigText(presets ? JSON.stringify(buildConfig(type, presets[presetIndex], subscriptionId), null, 2) : "");
  }, [type, presetIndex, subscriptionId]);

  const { data: runDetail, reload: reloadRun } = usePoll(
    `simrun-${lastRun?.runId}`,
    async () =>
      lastRun ? api.get<PaddleEntity<SimulationRun>>(`/paddle/simulations/${lastRun.simulationId}/runs/${lastRun.runId}`) : null,
    lastRun ? 4000 : 0,
  );

  const start = () =>
    run(async () => {
      const res = await api.post<{ simulationId: string; run: SimulationRun }>("/paddle/simulations", {
        notification_setting_id: destinationId,
        type,
        config: presets && configText ? JSON.parse(configText) : undefined,
      });
      setLastRun({ simulationId: res.simulationId, runId: res.run.id });
      return res;
    });

  return (
    <div>
      <p className="small muted">
        Paddle Simulations send realistic webhooks to a destination <b>without changing real data</b>. Use them for
        cases that are slow or impossible to produce for real: dunning outcomes, <code>subscription.imported</code>,{" "}
        <code>payout.*</code>. Scenarios given a real <code>sub_</code> id use that subscription's data. The destination
        must have traffic source <code>simulation</code> or <code>all</code>.
      </p>
      <fieldset>
        <legend>Run simulation</legend>
        <div className="row">
          <label>Destination</label>
          <select value={destinationId} onChange={(e) => setDestinationId(e.target.value)}>
            <option value="">— notification destination —</option>
            {destinations?.data.map((s) => (
              <option key={s.id} value={s.id} disabled={!canSimulate(s)}>
                {s.description} — {s.destination} [{s.traffic_source ?? "?"}
                {s.active ? "" : ", inactive"}]
              </option>
            ))}
          </select>
        </div>
        <div className="row">
          <label>Type</label>
          <select
            value={type}
            onChange={(e) => {
              setType(e.target.value);
              setPresetIndex(0);
            }}
          >
            <optgroup label="Scenarios">
              {types?.data
                .filter((t) => t.type === "scenario")
                .map((t) => (
                  <option key={t.name} value={t.name}>
                    {t.label} ({t.name})
                  </option>
                ))}
            </optgroup>
            <optgroup label="Single events">
              {types?.data
                .filter((t) => t.type === "single_event" && TRACKED_GROUPS.test(t.name))
                .map((t) => (
                  <option key={t.name} value={t.name}>
                    {t.name}
                  </option>
                ))}
            </optgroup>
          </select>
          {presets && (
            <select value={presetIndex} onChange={(e) => setPresetIndex(Number(e.target.value))}>
              {presets.map((p, i) => (
                <option key={p.label} value={i}>
                  {p.label}
                </option>
              ))}
            </select>
          )}
          {presets && type !== "subscription_creation" && (
            <input
              placeholder="sub_... (optional)"
              value={subscriptionId}
              onChange={(e) => setSubscriptionId(e.target.value.trim())}
            />
          )}
        </div>
        {presets && <textarea rows={8} className="mono" value={configText} onChange={(e) => setConfigText(e.target.value)} />}
        <div className="row">
          <button disabled={busy || !destinationId} onClick={start}>
            Create & run
          </button>
          <span className="small muted">Set the test case label first (e.g. sim-renewal-failed-canceled).</span>
        </div>
      </fieldset>
      <ActionResult state={state} />

      {runDetail && (
        <section>
          <h4 className="row">
            Last run <Status value={runDetail.data.status} /> <button onClick={reloadRun}>Refresh</button>
          </h4>
          <table>
            <tbody>
              {runDetail.data.events?.map((ev) => (
                <tr key={ev.id}>
                  <td>{ev.event_type}</td>
                  <td>
                    <Status value={ev.status} />
                  </td>
                  <td className="small">{ev.response?.status_code}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
