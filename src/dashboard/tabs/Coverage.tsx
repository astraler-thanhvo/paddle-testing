import React from "react";
import type { CoverageItem, CoverageResponse, EventGroup, TestCaseSummary, WebhookFilter } from "../../shared/types";
import { api } from "../lib/api";
import { usePoll } from "../lib/hooks";
import { formatDate, relativeTime } from "../lib/ui";

const GROUPS: EventGroup[] = ["transaction", "subscription", "adjustment", "payout"];

export function Coverage({ openWebhooks }: { openWebhooks: (filter: WebhookFilter) => void }) {
  const { data: coverage } = usePoll("coverage", () => api.get<CoverageResponse>("/coverage"));
  const { data: testCases } = usePoll("test-cases", () => api.get<TestCaseSummary[]>("/test-cases"));
  if (!coverage) return <p>Loading…</p>;

  const covered = coverage.tracked.filter((e) => e.count > 0).length;
  return (
    <div>
      <p>
        Covered <b>{covered}</b> / {coverage.tracked.length} tracked event types.
      </p>

      {GROUPS.map((group) => (
        <section key={group}>
          <h3>{group}.*</h3>
          <EventTable events={coverage.tracked.filter((e) => e.group === group)} openWebhooks={openWebhooks} />
        </section>
      ))}

      {coverage.others.length > 0 && (
        <section>
          <h3>Other events received</h3>
          <ul>
            {coverage.others.map((o) => (
              <li key={o.event_type}>
                {o.event_type}: {o.count}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h3>Test cases</h3>
        <table>
          <thead>
            <tr>
              <th>Label</th>
              <th>Webhooks</th>
              <th>Period</th>
              <th>Events</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {testCases?.map((c) => (
              <tr key={c.test_case}>
                <td>
                  <button className="link" onClick={() => openWebhooks({ test_case: c.test_case })}>
                    {c.test_case}
                  </button>
                </td>
                <td>{c.count}</td>
                <td className="small">
                  {formatDate(c.first_at)} → {formatDate(c.last_at)}
                </td>
                <td className="small">{c.event_types.join(", ")}</td>
                <td>
                  <a href={`/api/v1/export?test_case=${encodeURIComponent(c.test_case)}`}>export JSON</a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

function EventTable({ events, openWebhooks }: { events: CoverageItem[]; openWebhooks: (f: WebhookFilter) => void }) {
  return (
    <table>
      <thead>
        <tr>
          <th>Event</th>
          <th>Count</th>
          <th>Last received</th>
          <th>Test cases</th>
          <th>How to trigger</th>
        </tr>
      </thead>
      <tbody>
        {events.map((e) => (
          <tr key={e.type} className={e.count ? "covered" : "missing"}>
            <td>
              <button className="link" onClick={() => openWebhooks({ event_type: e.type })}>
                {e.count ? "✔" : "○"} {e.type}
              </button>
              <div className="muted small">{e.description}</div>
            </td>
            <td>
              {e.count}
              {e.invalid_signature_count > 0 && <span className="warn"> ({e.invalid_signature_count} bad sig)</span>}
            </td>
            <td>{relativeTime(e.last_received_at)}</td>
            <td className="small">{e.test_cases.join(", ")}</td>
            <td className="small">{e.howToTrigger}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
