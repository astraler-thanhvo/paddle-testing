import React, { useEffect, useState } from "react";
import type { WebhookDetail, WebhookFilter, WebhookSummary } from "../../shared/types";
import { api, qs } from "../lib/api";
import { useAction, usePoll } from "../lib/hooks";
import { ActionResult, Json, relativeTime, Status } from "../lib/ui";

const FILTER_FIELDS: { key: keyof WebhookFilter; placeholder: string }[] = [
  { key: "event_type", placeholder: "event_type" },
  { key: "test_case", placeholder: "test_case" },
  { key: "subscription_id", placeholder: "sub_..." },
  { key: "transaction_id", placeholder: "txn_..." },
  { key: "q", placeholder: "search body" },
];

export function Webhooks({ initialFilter }: { initialFilter: WebhookFilter }) {
  const [filter, setFilter] = useState(initialFilter);
  const [selected, setSelected] = useState<number | null>(null);
  useEffect(() => setFilter(initialFilter), [initialFilter]);

  const query = qs(filter);
  const { data: rows, reload } = usePoll(`webhooks${query}`, () => api.get<WebhookSummary[]>(`/webhooks${query}`));
  const caseQuery = qs({ test_case: filter.test_case });

  const deleteRows = async () => {
    const scope = filter.test_case ? `test case "${filter.test_case}"` : "ALL webhooks";
    if (!window.confirm(`Delete ${scope} from the DB? (JSON files on disk are kept)`)) return;
    await api.delete(`/webhooks${caseQuery}`);
    reload();
  };

  return (
    <div className="split">
      <div>
        <div className="row filters">
          {FILTER_FIELDS.map(({ key, placeholder }) => (
            <input
              key={key}
              placeholder={placeholder}
              value={filter[key] ?? ""}
              onChange={(e) => setFilter({ ...filter, [key]: e.target.value })}
            />
          ))}
          <button onClick={() => setFilter({})}>Reset</button>
          <a href={`/api/v1/export${caseQuery}`}>Export</a>
          <button className="danger" onClick={deleteRows}>
            Delete
          </button>
        </div>
        <table className="clickable">
          <thead>
            <tr>
              <th>#</th>
              <th>Received</th>
              <th>Event</th>
              <th>Entity</th>
              <th>Status</th>
              <th>Sub / Txn</th>
              <th>Case</th>
              <th>Sig</th>
            </tr>
          </thead>
          <tbody>
            {rows?.map((w) => (
              <tr key={w.id} className={selected === w.id ? "selected" : ""} onClick={() => setSelected(w.id)}>
                <td>{w.id}</td>
                <td title={w.received_at}>{relativeTime(w.received_at)}</td>
                <td>{w.event_type}</td>
                <td className="mono small">{w.entity_id}</td>
                <td>
                  <Status value={w.entity_status} />
                </td>
                <td className="mono small">
                  {w.subscription_id}
                  <br />
                  {w.transaction_id}
                </td>
                <td className="small">{w.test_case}</td>
                <td>{w.signature_valid ? "✔" : <span className="warn">✘</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows?.length === 0 && <p className="muted">No webhooks yet.</p>}
      </div>
      <div>{selected ? <WebhookPanel id={selected} /> : <p className="muted">Select a webhook to view its payload.</p>}</div>
    </div>
  );
}

function WebhookPanel({ id }: { id: number }) {
  const { data: webhook } = usePoll(`webhook-${id}`, () => api.get<WebhookDetail>(`/webhooks/${id}`), 0);
  const replay = useAction();
  if (!webhook) return <p>Loading…</p>;

  return (
    <div className="detail">
      <div className="row">
        <b>#{webhook.id}</b> {webhook.event_type} <Status value={webhook.entity_status} />
        {webhook.signature_valid ? <span className="ok">signature ok</span> : <span className="warn">signature INVALID</span>}
        <span className="muted small">{webhook.file_path}</span>
        {webhook.notification_id && (
          <button
            disabled={replay.busy}
            onClick={() => replay.run(() => api.post(`/paddle/notifications/${webhook.notification_id}/replay`))}
          >
            Ask Paddle to replay
          </button>
        )}
      </div>
      <ActionResult state={replay.state} />
      <Json value={webhook.payload} />
      <details>
        <summary>Headers</summary>
        <Json value={webhook.headers} />
      </details>
    </div>
  );
}
