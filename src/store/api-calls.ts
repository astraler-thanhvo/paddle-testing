import { db } from "../db";
import type { ApiCallLog } from "../shared/types";
import { getSettings } from "./settings";

type Row = Omit<ApiCallLog, "request" | "response"> & { request: string | null; response: string | null };

const insert = db.query<void, [string, string | null, string, string, string | null, number, string | null]>(
  "INSERT INTO api_calls (at, test_case, method, path, request, status, response) VALUES (?, ?, ?, ?, ?, ?, ?)",
);
const selectRecent = db.query<Row, []>("SELECT * FROM api_calls ORDER BY id DESC LIMIT 200");
const selectRecentByCase = db.query<Row, [string]>(
  "SELECT * FROM api_calls WHERE test_case = ? ORDER BY id DESC LIMIT 200",
);

const toJson = (v: unknown) => (v === undefined ? null : JSON.stringify(v));
const fromJson = (v: string | null): unknown => (v === null ? null : JSON.parse(v));

export function logApiCall(method: string, path: string, request: unknown, status: number, response: unknown) {
  insert.run(new Date().toISOString(), getSettings().testCase || null, method, path, toJson(request), status, toJson(response));
}

export function listApiCalls(testCase?: string | null): ApiCallLog[] {
  const rows = testCase ? selectRecentByCase.all(testCase) : selectRecent.all();
  return rows.map((r) => ({ ...r, request: fromJson(r.request), response: fromJson(r.response) }));
}
