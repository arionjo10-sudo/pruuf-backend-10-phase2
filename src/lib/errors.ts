export class AppError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public extra: Record<string, unknown> = {},
    public retryAfter?: number,
  ) {
    super(message);
  }
}
export const badRequest = (code: string, msg: string, extra?: Record<string, unknown>) => new AppError(400, code, msg, extra);
export const unauthorized = (msg = 'Sign in again to continue.') => new AppError(401, 'UNAUTHENTICATED', msg);
export const forbidden = (code: string, msg: string) => new AppError(403, code, msg);
export const notFound = (what = 'Not found') => new AppError(404, 'NOT_FOUND', what);
export const conflict = (code: string, msg: string) => new AppError(409, code, msg);
export const tooMany = (code: string, msg: string, retryAfter: number) => new AppError(429, code, msg, { retryAfterSec: retryAfter }, retryAfter);
