import { config } from "./config";
import checkout from "./dashboard/checkout.html";
import dashboard from "./dashboard/index.html";
import { collectorRoutes } from "./routes/collector";
import { paddleRoutes } from "./routes/paddle";
import { testerRoutes } from "./routes/tester";
import tester from "./tester/index.html";

const server = Bun.serve({
  port: config.port,
  idleTimeout: 60, // some Paddle calls (immediate charges) take a while
  routes: {
    "/": dashboard,
    "/checkout": checkout,
    ...collectorRoutes,
    ...paddleRoutes,
    "/tester": tester,
    ...testerRoutes,
  },
  fetch: () => Response.json({ error: "not found" }, { status: 404 }),
  development: process.env.NODE_ENV !== "production" && { hmr: true, console: true },
});

console.log(`Paddle testing dashboard (${config.paddleEnv}) → ${server.url}`);
console.log(`Webhook endpoint → ${server.url}api/v1/webhook`);
console.log(`Tester console (own sandbox key) → ${server.url}tester`);
if (!config.apiKey) console.warn("PADDLE_API_KEY is not set: only /tester works (each tester brings their own key)");
if (!config.webhookSecret) console.warn("PADDLE_WEBHOOK_SECRET is not set: every webhook will be marked signature INVALID");
