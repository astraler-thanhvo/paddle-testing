// Scratch script: print all prices of a product as JSON.
// Usage: bun paddle.ts [productId]

import { Environment, LogLevel, Paddle, type Price } from "@paddle/paddle-node-sdk";

const apiKey = process.env.PADDLE_API_KEY;
if (!apiKey) throw new Error("PADDLE_API_KEY is not set");

const paddle = new Paddle(apiKey, {
  environment: Environment.sandbox,
  logLevel: LogLevel.error,
});

const productId = process.argv[2] ?? "pro_01jzm2754tddxfkwp8ec61fpgq";

const prices: Price[] = [];
for await (const price of paddle.prices.list({ productId: [productId] })) {
  prices.push(price);
}
console.log(JSON.stringify(prices, null, 2));
