// Stateless proxy for the /tester page. Paddle's API rejects browser calls (no CORS),
// so the tester's own key rides in X-Paddle-Api-Key and is forwarded as-is. Nothing
// is logged or stored: the key and the responses belong to the tester's account.

import { HttpError } from "../errors";
import { handle, oneOf, str } from "./http";

const SANDBOX_API = "https://sandbox-api.paddle.com";
const SANDBOX_KEY = /^pdl_sdbx_apikey_[A-Za-z0-9_]+$/;

const ID = "[a-z]+_[a-z0-9]+";
/** Only the calls the tester page makes; this is not a general-purpose proxy. */
const ALLOWED: Record<string, RegExp[]> = {
  GET: [
    new RegExp(`^/subscriptions/${ID}$`),
    new RegExp(`^/transactions/${ID}(\\?include=[a-z_,]+)?$`),
    new RegExp(`^/adjustments\\?transaction_id=${ID}$`),
    /^\/notification-settings$/,
    new RegExp(`^/simulations/${ID}/runs/${ID}\\?include=events$`),
  ],
  POST: [
    new RegExp(`^/subscriptions/${ID}/(cancel|pause|resume)$`),
    /^\/adjustments$/,
    /^\/simulations$/,
    new RegExp(`^/simulations/${ID}/runs$`),
  ],
  PATCH: [new RegExp(`^/subscriptions/${ID}$`)],
};

export const testerRoutes = {
  "/api/v1/tester/paddle": {
    POST: handle(async ({ req, body }) => {
      const key = req.headers.get("x-paddle-api-key")?.trim() ?? "";
      if (!SANDBOX_KEY.test(key)) throw new HttpError(400, "A Paddle sandbox API key (pdl_sdbx_apikey_…) is required");

      const b = await body();
      const method = oneOf(b, "method", ["GET", "POST", "PATCH"] as const);
      const path = str(b, "path");
      if (!ALLOWED[method]!.some((re) => re.test(path))) throw new HttpError(400, `${method} ${path} is not allowed here`);

      const res = await fetch(SANDBOX_API + path, {
        method,
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: method === "GET" ? undefined : JSON.stringify(b.body ?? {}),
      });
      const text = await res.text();
      let json: unknown = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = { raw: text };
      }
      // Paddle's status is returned in the body so the page can show 4xx details as-is.
      return { status: res.status, ok: res.ok, body: json };
    }),
  },
};
