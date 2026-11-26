export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public extra?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export const badRequest = (msg: string, extra?: Record<string, unknown>) => new HttpError(400, "bad_request", msg, extra);
export const unauthorized = () => new HttpError(401, "unauthorized", "Sign in required");
export const forbidden = (msg = "Not allowed") => new HttpError(403, "forbidden", msg);
export const notFound = (what = "Resource") => new HttpError(404, "not_found", `${what} not found`);
export const conflict = (code: string, msg: string, extra?: Record<string, unknown>) => new HttpError(409, code, msg, extra);
