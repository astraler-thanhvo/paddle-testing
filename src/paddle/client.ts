// Thin REST client for the Paddle Billing API. Uses raw fetch instead of the
// SDK's camelCase entities so API responses keep the same snake_case shape as
// webhook payloads, which makes comparing them easier.

import { config } from "../config";
import { HttpError, PaddleApiError } from "../errors";
import type { PaddleList } from "../shared/paddle-types";
import { logApiCall } from "../store/api-calls";

export type HttpMethod = "GET" | "POST" | "PATCH" | "DELETE";

export async function paddleRequest<T>(method: HttpMethod, path: string, body?: unknown): Promise<T> {
  if (!config.apiKey) throw new HttpError(503, "PADDLE_API_KEY is not set: the internal dashboard is disabled (use /tester)");
  const res = await fetch(config.paddleApiBase + path, {
    method,
    headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }

  // Only mutating calls are logged: they are the "actions" of a test case.
  if (method !== "GET") logApiCall(method, path, body, res.status, json);

  if (!res.ok) throw new PaddleApiError(res.status, json);
  return json as T;
}

export const paddle = {
  get: <T>(path: string) => paddleRequest<T>("GET", path),
  post: <T>(path: string, body: unknown = {}) => paddleRequest<T>("POST", path, body),
  patch: <T>(path: string, body: unknown) => paddleRequest<T>("PATCH", path, body),
};

/** Fetches every page of a list endpoint by following meta.pagination.next. */
export async function paddleListAll<T>(path: string, maxPages = 5): Promise<T[]> {
  const items: T[] = [];
  let next: string | null = path;
  for (let page = 0; next && page < maxPages; page++) {
    const res: PaddleList<T> = await paddle.get<PaddleList<T>>(next);
    items.push(...res.data);
    const pagination = res.meta?.pagination;
    next = pagination?.has_more ? pagination.next.replace(config.paddleApiBase, "") : null;
  }
  return items;
}

export function query(params: Record<string, string | number | null | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") q.set(k, String(v));
  return q.toString();
}
