import { db } from "../db";
import { TRACKED_EVENTS } from "../webhooks/events";
import {
  UNLABELED,
  type CoverageResponse,
  type TestCaseSummary,
  type WebhookDetail,
  type WebhookFilter,
  type WebhookSummary,
} from "../shared/types";

type SqlValue = string | number | null;

interface Row extends Omit<WebhookSummary, "signature_valid"> {
  signature_valid: number;
}
interface FullRow extends Row {
  headers: string;
  body: string;
}

export type NewWebhook = Omit<WebhookSummary, "id"> & { headers: Record<string, string>; body: string };

const SUMMARY_COLUMNS = `id, received_at, event_id, event_type, occurred_at, notification_id, entity_id, entity_status,
  subscription_id, transaction_id, customer_id, signature_valid, response_status, test_case, file_path`;

const insertStmt = db.query<void, SqlValue[]>(
  `INSERT INTO webhooks (received_at, event_id, event_type, occurred_at, notification_id, entity_id, entity_status,
     subscription_id, transaction_id, customer_id, signature_valid, response_status, test_case, file_path, headers, body)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
);
const selectById = db.query<FullRow, [number]>("SELECT * FROM webhooks WHERE id = ?");
const updateTestCase = db.query<void, [string | null, number]>("UPDATE webhooks SET test_case = ? WHERE id = ?");

function parseBody(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}

const toSummary =({ signature_valid, ...rest }: Row): WebhookSummary => ({ ...rest, signature_valid: signature_valid === 1 });

/** `_unlabeled` matches webhooks received while no test case label was set. */
function testCaseClause(testCase: string): [string, SqlValue[]] {
  return testCase === UNLABELED ? ["test_case IS NULL", []] : ["test_case = ?", [testCase]];
}

export function insertWebhook(w: NewWebhook) {
  insertStmt.run(
    w.received_at,
    w.event_id,
    w.event_type,
    w.occurred_at,
    w.notification_id,
    w.entity_id,
    w.entity_status,
    w.subscription_id,
    w.transaction_id,
    w.customer_id,
    w.signature_valid ? 1 : 0,
    w.response_status,
    w.test_case,
    w.file_path,
    JSON.stringify(w.headers),
    w.body,
  );
}

export function listWebhooks(filter: WebhookFilter, limit = 200): WebhookSummary[] {
  const where: string[] = [];
  const args: SqlValue[] = [];
  for (const column of ["event_type", "subscription_id", "transaction_id", "customer_id"] as const) {
    const value = filter[column];
    if (value) {
      where.push(`${column} = ?`);
      args.push(value);
    }
  }
  if (filter.test_case) {
    const [clause, clauseArgs] = testCaseClause(filter.test_case);
    where.push(clause);
    args.push(...clauseArgs);
  }
  if (filter.q) {
    where.push("body LIKE ?");
    args.push(`%${filter.q}%`);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  return db
    .query<Row, SqlValue[]>(`SELECT ${SUMMARY_COLUMNS} FROM webhooks ${whereSql} ORDER BY id DESC LIMIT ?`)
    .all(...args, Math.min(Math.max(limit, 1), 1000))
    .map(toSummary);
}

export function getWebhook(id: number): WebhookDetail | null {
  const row = selectById.get(id);
  if (!row) return null;
  const { headers, body, ...summary } = row;
  return { ...toSummary(summary), headers: JSON.parse(headers), payload: parseBody(body) };
}

export function setWebhookTestCase(id: number, testCase: string | null) {
  updateTestCase.run(testCase || null, id);
}

/** Deletes rows from the DB only; JSON files on disk are kept. */
export function deleteWebhooks(testCase?: string | null): number {
  if (!testCase) return db.query("DELETE FROM webhooks").run().changes;
  const [clause, args] = testCaseClause(testCase);
  return db.query<void, SqlValue[]>(`DELETE FROM webhooks WHERE ${clause}`).run(...args).changes;
}

export function getCoverage(): CoverageResponse {
  const rows = db
    .query<{ event_type: string; count: number; valid: number; last_received_at: string; test_cases: string | null }, []>(
      `SELECT event_type, COUNT(*) AS count, SUM(signature_valid) AS valid, MAX(received_at) AS last_received_at,
              GROUP_CONCAT(DISTINCT COALESCE(test_case, '${UNLABELED}')) AS test_cases
       FROM webhooks GROUP BY event_type`,
    )
    .all();
  const byType = new Map(rows.map((r) => [r.event_type, r]));

  return {
    tracked: TRACKED_EVENTS.map((event) => {
      const r = byType.get(event.type);
      return {
        ...event,
        count: r?.count ?? 0,
        invalid_signature_count: r ? r.count - r.valid : 0,
        last_received_at: r?.last_received_at ?? null,
        test_cases: r?.test_cases?.split(",") ?? [],
      };
    }),
    others: rows
      .filter((r) => !TRACKED_EVENTS.some((e) => e.type === r.event_type))
      .map(({ event_type, count }) => ({ event_type, count })),
  };
}

export function listTestCases(): TestCaseSummary[] {
  return db
    .query<Omit<TestCaseSummary, "event_types"> & { event_types: string }, []>(
      `SELECT COALESCE(test_case, '${UNLABELED}') AS test_case, COUNT(*) AS count,
              MIN(received_at) AS first_at, MAX(received_at) AS last_at,
              GROUP_CONCAT(DISTINCT event_type) AS event_types
       FROM webhooks GROUP BY test_case ORDER BY last_at DESC`,
    )
    .all()
    .map((r) => ({ ...r, event_types: r.event_types.split(",") }));
}

/** Webhooks in received order, ready to be used as test fixtures. */
export function exportWebhooks(testCase?: string | null) {
  const [clause, args] = testCase ? testCaseClause(testCase) : ["1 = 1", []];
  return db
    .query<FullRow, SqlValue[]>(`SELECT * FROM webhooks WHERE ${clause} ORDER BY id`)
    .all(...args)
    .map((r) => ({
      id: r.id,
      received_at: r.received_at,
      test_case: r.test_case,
      signature_valid: r.signature_valid === 1,
      payload: parseBody(r.body),
    }));
}
