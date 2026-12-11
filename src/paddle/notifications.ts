// Notification destinations, webhook simulations and Paddle.js client token.

import { config } from "../config";
import type {
  NotificationSetting,
  PaddleEntity,
  PaddleList,
  SimulationRun,
  SimulationType,
} from "../shared/paddle-types";
import { paddle } from "./client";

let cachedClientToken = config.clientToken;

/** Uses PADDLE_CLIENT_TOKEN, otherwise the first active token (or a new one) — needs client_token.* permissions. */
export async function getClientToken(): Promise<string> {
  if (cachedClientToken) return cachedClientToken;
  const active = await paddle.get<PaddleList<{ token: string }>>("/client-tokens?status=active");
  cachedClientToken =
    active.data[0]?.token ??
    (await paddle.post<PaddleEntity<{ token: string }>>("/client-tokens", { name: "paddle-testing dashboard" })).data.token;
  return cachedClientToken;
}

export function listNotificationSettings() {
  return paddle.get<PaddleList<NotificationSetting>>("/notification-settings");
}

export function listSimulationTypes() {
  return paddle.get<PaddleList<SimulationType>>("/simulation-types");
}

export interface RunSimulationInput {
  notificationSettingId: string;
  /** Event name (e.g. payout.paid) or scenario (e.g. subscription_renewal). */
  type: string;
  /** Scenario config, e.g. { subscription_renewal: { entities, options } }. */
  config?: Record<string, unknown>;
  /** Single events only: custom entity sent as `data` (e.g. an adjustment with action=chargeback). */
  payload?: Record<string, unknown>;
}

/** Simulations only send webhooks; they never change real data. */
export async function runSimulation(input: RunSimulationInput) {
  const simulation = await paddle.post<PaddleEntity<{ id: string }>>("/simulations", {
    notification_setting_id: input.notificationSettingId,
    // Paddle limits simulation names to 50 characters.
    name: `pt ${input.type} ${new Date().toISOString().slice(0, 19)}`.slice(0, 50),
    type: input.type,
    config: input.config,
    payload: input.payload,
  });
  const run = await paddle.post<PaddleEntity<SimulationRun>>(`/simulations/${simulation.data.id}/runs`);
  return { simulationId: simulation.data.id, run: run.data };
}

export function getSimulationRun(simulationId: string, runId: string) {
  return paddle.get<PaddleEntity<SimulationRun>>(`/simulations/${simulationId}/runs/${runId}?include=events`);
}

export function replayNotification(notificationId: string) {
  return paddle.post<PaddleEntity<{ notification_id: string }>>(`/notifications/${notificationId}/replay`);
}
