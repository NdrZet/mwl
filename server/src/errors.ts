export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const Errors = {
  validation: (message: string, details?: unknown) =>
    new AppError(400, 'VALIDATION_ERROR', message, details),
  unauthorized: (message = 'Authentication required') =>
    new AppError(401, 'UNAUTHORIZED', message),
  forbidden: (message = 'Forbidden') =>
    new AppError(403, 'FORBIDDEN', message),
  notFound: (message = 'Resource not found') =>
    new AppError(404, 'NOT_FOUND', message),
  conflict: (message: string) =>
    new AppError(409, 'CONFLICT', message),
  rateLimited: (message = 'Too many requests') =>
    new AppError(429, 'RATE_LIMITED', message),
  upstream: (message = 'Upstream service error') =>
    new AppError(502, 'UPSTREAM_ERROR', message),
  serviceUnavailable: (code: string, message: string) =>
    new AppError(503, code, message),
};
