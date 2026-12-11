import { HttpError, PaddleApiError } from "../errors";
import type { ApiErrorBody } from "../shared/types";

type RouteRequest = Request & { params?: Record<string, string> };

export interface Ctx {
  req: Request;
  params: Record<string, string>;
  query: URLSearchParams;
  /** Parsed JSON body as an untyped record; read fields with the helpers below. */
  body: () => Promise<Record<string, unknown>>;
}

/** Wraps a JSON handler: serializes the result and maps errors to JSON error responses. */
export function handle(fn: (ctx: Ctx) => unknown) {
  return async (req: RouteRequest): Promise<Response> => {
    const ctx: Ctx = {
      req,
      params: req.params ?? {},
      query: new URL(req.url).searchParams,
      body: async () => {
        const text = await req.text();
        if (!text) return {};
        const parsed: unknown = JSON.parse(text);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new HttpError(400, "Body must be a JSON object");
        return parsed as Record<string, unknown>;
      },
    };
    try {
      return Response.json(await fn(ctx));
    } catch (e) {
      return errorResponse(e);
    }
  };
}

function errorResponse(e: unknown): Response {
  const error = (body: ApiErrorBody, status: number) => Response.json(body, { status });
  if (e instanceof PaddleApiError) return error({ error: "paddle_api_error", status: e.status, paddle: e.body }, 502);
  if (e instanceof HttpError) return error({ error: e.message }, e.status);
  if (e instanceof SyntaxError) return error({ error: `Invalid JSON: ${e.message}` }, 400);
  console.error(e);
  return error({ error: (e as Error).message ?? String(e) }, 500);
}

// ---------- body field readers (throw 400 on invalid input) ----------

export function str(body: Record<string, unknown>, key: string): string {
  const v = body[key];
  if (typeof v !== "string" || !v.trim()) throw new HttpError(400, `"${key}" must be a non-empty string`);
  return v.trim();
}

export function optStr(body: Record<string, unknown>, key: string): string | undefined {
  return body[key] === undefined || body[key] === null || body[key] === "" ? undefined : str(body, key);
}

export function optNum(body: Record<string, unknown>, key: string): number | undefined {
  const v = body[key];
  if (v === undefined || v === null || v === "") return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new HttpError(400, `"${key}" must be a non-negative number`);
  return n;
}

export function oneOf<const T extends string>(body: Record<string, unknown>, key: string, allowed: readonly T[], fallback?: T): T {
  const v = body[key] ?? fallback;
  if (!allowed.includes(v as T)) throw new HttpError(400, `"${key}" must be one of ${allowed.join(", ")}`);
  return v as T;
}

export function optObject(body: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
  const v = body[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "object" || Array.isArray(v)) throw new HttpError(400, `"${key}" must be an object`);
  return v as Record<string, unknown>;
}

export function items(body: Record<string, unknown>, key = "items") {
  const v = body[key];
  if (!Array.isArray(v) || v.length === 0) throw new HttpError(400, `"${key}" must be a non-empty array`);
  return v.map((item: Record<string, unknown>) => ({
    price_id: str(item, "price_id"),
    quantity: optNum(item, "quantity") ?? 1,
  }));
}
