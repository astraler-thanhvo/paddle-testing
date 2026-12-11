/** Error with an HTTP status that route handlers return as-is to the client. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Non-2xx response from the Paddle API; `body` is Paddle's error payload. */
export class PaddleApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(`Paddle API ${status}: ${JSON.stringify(body)}`);
  }
}
