import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { SettingsResponse, WebhookFilter } from "../shared/types";
import { api } from "./lib/api";
import { usePoll } from "./lib/hooks";
import { ApiLog } from "./tabs/ApiLog";
import { Coverage } from "./tabs/Coverage";
import { Simulator } from "./tabs/Simulator";
import { Subscriptions } from "./tabs/Subscriptions";
import { Transactions } from "./tabs/Transactions";
import { Webhooks } from "./tabs/Webhooks";

const TABS = ["Coverage", "Webhooks", "Subscriptions", "Transactions", "Simulator", "API log"] as const;
type Tab = (typeof TABS)[number];

function readStoredTab(): Tab {
  try {
    const stored = localStorage.getItem("pt_tab");
    return TABS.find((t) => t === stored) ?? "Coverage";
  } catch {
    return "Coverage";
  }
}

function Header() {
  const { data: settings, reload } = usePoll("settings", () => api.get<SettingsResponse>("/settings"), 0);
  const [testCase, setTestCase] = useState("");
  useEffect(() => {
    if (settings) setTestCase(settings.testCase);
  }, [settings?.testCase]);

  const save = async (patch: Partial<SettingsResponse>) => {
    await api.put("/settings", patch);
    reload();
  };

  return (
    <header className="header">
      <h1>Paddle Testing</h1>
      <span className={`badge ${settings?.env ?? ""}`}>{settings?.env ?? "…"}</span>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          save({ testCase });
        }}
      >
        <label>Test case label</label>
        <input value={testCase} onChange={(e) => setTestCase(e.target.value)} placeholder="e.g. renewal-success" />
        <button type="submit">Set</button>
        <span className="muted">
          {settings?.testCase ? (
            <>
              active: <b>{settings.testCase}</b>
            </>
          ) : (
            "no label (saved as _unlabeled)"
          )}
        </span>
      </form>
      <div className="row">
        <label>Webhook response</label>
        <select
          value={settings?.webhookResponseStatus ?? 200}
          onChange={(e) => save({ webhookResponseStatus: Number(e.target.value) })}
        >
          <option value={200}>200 OK</option>
          <option value={400}>400 (force Paddle retry)</option>
          <option value={500}>500 (force Paddle retry)</option>
        </select>
      </div>
    </header>
  );
}

function App() {
  const [tab, setTab] = useState<Tab>(readStoredTab);
  const [webhookFilter, setWebhookFilter] = useState<WebhookFilter>({});
  useEffect(() => {
    try {
      localStorage.setItem("pt_tab", tab);
    } catch {}
  }, [tab]);

  const openWebhooks = (filter: WebhookFilter) => {
    setWebhookFilter(filter);
    setTab("Webhooks");
  };

  return (
    <>
      <Header />
      <nav className="tabs">
        {TABS.map((t) => (
          <button key={t} className={t === tab ? "active" : ""} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </nav>
      <main>
        {tab === "Coverage" && <Coverage openWebhooks={openWebhooks} />}
        {tab === "Webhooks" && <Webhooks initialFilter={webhookFilter} />}
        {tab === "Subscriptions" && <Subscriptions openWebhooks={openWebhooks} />}
        {tab === "Transactions" && <Transactions />}
        {tab === "Simulator" && <Simulator />}
        {tab === "API log" && <ApiLog />}
      </main>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
