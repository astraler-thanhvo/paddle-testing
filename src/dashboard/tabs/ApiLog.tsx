import React, { useState } from "react";
import type { ApiCallLog } from "../../shared/types";
import { api } from "../lib/api";
import { useAction, usePoll } from "../lib/hooks";
import { ActionResult, formatDate, Json } from "../lib/ui";

export function ApiLog() {
  const { data: calls } = usePoll("api-calls", () => api.get<ApiCallLog[]>("/api-calls"));
  return (
    <div>
      <RawRequest />
      <h4>Mutating calls made through this tool</h4>
      <table>
        <thead>
          <tr>
            <th>At</th>
            <th>Case</th>
            <th>Call</th>
            <th>Status</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {calls?.map((c) => (
            <tr key={c.id}>
              <td className="small">{formatDate(c.at)}</td>
              <td className="small">{c.test_case}</td>
              <td className="mono small">
                {c.method} {c.path}
              </td>
              <td className={(c.status ?? 0) >= 400 ? "warn" : ""}>{c.status}</td>
              <td>
                <details>
                  <summary>body</summary>
                  <Json value={{ request: c.request, response: c.response }} />
                </details>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RawRequest() {
  const { busy, run, state } = useAction();
  const [method, setMethod] = useState("GET");
  const [path, setPath] = useState("/events?per_page=20");
  const [bodyText, setBodyText] = useState("");

  const send = () =>
    run(() => api.post("/paddle/raw", { method, path, body: method !== "GET" && bodyText ? JSON.parse(bodyText) : undefined }));

  return (
    <fieldset>
      <legend>Raw Paddle API call</legend>
      <div className="row">
        <select value={method} onChange={(e) => setMethod(e.target.value)}>
          {["GET", "POST", "PATCH", "DELETE"].map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
        <input value={path} onChange={(e) => setPath(e.target.value)} size={60} />
        <button disabled={busy} onClick={send}>
          Send
        </button>
      </div>
      {method !== "GET" && (
        <textarea rows={6} className="mono" placeholder="JSON body" value={bodyText} onChange={(e) => setBodyText(e.target.value)} />
      )}
      <ActionResult state={state} />
    </fieldset>
  );
}
