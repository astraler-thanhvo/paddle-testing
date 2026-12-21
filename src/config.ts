import type { PaddleEnv } from "./shared/types";

const paddleEnv: PaddleEnv = process.env.PADDLE_ENV === "production" ? "production" : "sandbox";

export const config = {
  port: Number(process.env.PORT ?? 3000),
  paddleEnv,
  paddleApiBase: paddleEnv === "production" ? "https://api.paddle.com" : "https://sandbox-api.paddle.com",
  /** Server-side key for the internal dashboard; empty disables it (the /tester page uses each tester's own key). */
  apiKey: process.env.PADDLE_API_KEY ?? "",
  /** Secret of the notification destination that points at /api/v1/webhook. */
  webhookSecret: process.env.PADDLE_WEBHOOK_SECRET ?? "",
  /** Paddle.js client-side token; fetched/created via API when empty. */
  clientToken: process.env.PADDLE_CLIENT_TOKEN ?? "",
  dataDir: "data",
  webhookDir: "webhooks",
} as const;
