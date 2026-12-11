// Routes for the collected webhooks, settings and the API call log.

import { config } from "../config";
import { HttpError } from "../errors";
import { WEBHOOK_FILTER_KEYS, type SettingsResponse, type WebhookFilter } from "../shared/types";
import { listApiCalls } from "../store/api-calls";
import { deleteEntityLabel, listEntityLabels, setEntityLabel } from "../store/entity-labels";
import { getSettings, updateSettings } from "../store/settings";
import * as webhooks from "../store/webhooks";
import { receiveWebhook } from "../webhooks/receiver";
import { handle, optNum, optStr, str } from "./http";

const settingsResponse = (): SettingsResponse => ({ ...getSettings(), env: config.paddleEnv });

function webhookId(params: Record<string, string>): number {
  const id = Number(params.id);
  if (!Number.isInteger(id)) throw new HttpError(400, "invalid webhook id");
  return id;
}

export const collectorRoutes = {
  "/api/v1/webhook": { POST: receiveWebhook },

  "/api/v1/webhooks": {
    GET: handle(({ query }) => {
      const filter: WebhookFilter = {};
      for (const key of WEBHOOK_FILTER_KEYS) filter[key] = query.get(key) ?? undefined;
      return webhooks.listWebhooks(filter, Number(query.get("limit") ?? 200));
    }),
    DELETE: handle(({ query }) => ({ deleted: webhooks.deleteWebhooks(query.get("test_case")) })),
  },

  "/api/v1/webhooks/:id": {
    GET: handle(({ params }) => {
      const webhook = webhooks.getWebhook(webhookId(params));
      if (!webhook) throw new HttpError(404, "webhook not found");
      return webhook;
    }),
    PATCH: handle(async ({ params, body }) => {
      webhooks.setWebhookTestCase(webhookId(params), optStr(await body(), "test_case") ?? null);
      return { ok: true };
    }),
  },

  "/api/v1/coverage": { GET: handle(() => webhooks.getCoverage()) },
  "/api/v1/test-cases": { GET: handle(() => webhooks.listTestCases()) },

  "/api/v1/export": {
    GET: (req: Request) => {
      const testCase = new URL(req.url).searchParams.get("test_case");
      return new Response(JSON.stringify(webhooks.exportWebhooks(testCase), null, 2), {
        headers: {
          "Content-Type": "application/json",
          "Content-Disposition": `attachment; filename="webhooks-${testCase || "all"}.json"`,
        },
      });
    },
  },

  "/api/v1/settings": {
    GET: handle(settingsResponse),
    PUT: handle(async ({ body }) => {
      const b = await body();
      updateSettings({
        testCase: typeof b.testCase === "string" ? b.testCase : undefined,
        webhookResponseStatus: optNum(b, "webhookResponseStatus"),
      });
      return settingsResponse();
    }),
  },

  "/api/v1/api-calls": { GET: handle(({ query }) => listApiCalls(query.get("test_case"))) },

  "/api/v1/entity-labels": { GET: handle(() => listEntityLabels()) },
  "/api/v1/entity-labels/:entityId": {
    PUT: handle(async ({ params, body }) => {
      setEntityLabel(params.entityId!, str(await body(), "test_case"));
      return { ok: true };
    }),
    DELETE: handle(({ params }) => {
      deleteEntityLabel(params.entityId!);
      return { ok: true };
    }),
  },
};
