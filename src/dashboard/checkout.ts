// Opens Paddle.js overlay checkout for a transaction.
// - /checkout?_ptxn=txn_xxx  → Paddle.js opens automatically (default payment link convention)
// - /checkout?txn=txn_xxx    → opened explicitly below
// Paddle.js events are also pushed to window.checkoutEvents so automated tests can wait on them.

interface PaddleEvent {
  name?: string;
  data?: unknown;
  error?: unknown;
}

declare const Paddle: {
  Environment: { set(env: string): void };
  Initialize(opts: { token: string; eventCallback: (e: PaddleEvent) => void }): void;
  Checkout: { open(opts: { transactionId: string }): void };
};

declare global {
  interface Window {
    checkoutEvents: PaddleEvent[];
  }
}

window.checkoutEvents = [];
const logEl = document.getElementById("log")!;

function log(data: PaddleEvent) {
  logEl.textContent = `${new Date().toLocaleTimeString()} ${JSON.stringify(data, null, 2)}\n\n` + logEl.textContent;
}

async function init() {
  const res = await fetch("/api/v1/paddle/client-token");
  const { token, env, error } = await res.json();
  if (error || !token) {
    log({ error: { message: "Could not get client token. Set PADDLE_CLIENT_TOKEN in .env", details: error } });
    return;
  }
  if (env === "sandbox") Paddle.Environment.set("sandbox");
  Paddle.Initialize({
    token,
    eventCallback: (e) => {
      const entry = { name: e.name, data: e.data, error: e.error };
      window.checkoutEvents.push(entry);
      log(entry);
    },
  });

  const params = new URLSearchParams(location.search);
  const txn = params.get("txn");
  const input = document.getElementById("txn") as HTMLInputElement;
  input.value = txn ?? params.get("_ptxn") ?? "";
  if (txn) Paddle.Checkout.open({ transactionId: txn });

  document.getElementById("open-form")!.addEventListener("submit", (ev) => {
    ev.preventDefault();
    if (input.value) Paddle.Checkout.open({ transactionId: input.value.trim() });
  });
}

init();
