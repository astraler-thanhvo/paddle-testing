import type { PaddleEnv } from "./shared/types";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required env var ${name} (see README)`);
  return value;
}

const paddleEnv: PaddleEnv = process.env.PADDLE_ENV === "production" ? "production" : "sandbox";

export const config = {
  port: Number(process.env.PORT ?? 3000),
  paddleEnv,
  paddleApiBase: paddleEnv === "production" ? "https://api.paddle.com" : "https://sandbox-api.paddle.com",
  apiKey: requireEnv("PADDLE_API_KEY"),
  /** Secret of the notification destination that points at /api/v1/webhook. */
  webhookSecret: process.env.PADDLE_WEBHOOK_SECRET ?? "",
  /** Paddle.js client-side token; fetched/created via API when empty. */
  clientToken: process.env.PADDLE_CLIENT_TOKEN ?? "",
  dataDir: "data",
  webhookDir: "webhooks",
} as const;
