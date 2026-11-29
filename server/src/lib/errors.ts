/**
 * An error that is safe to show to the client. Anything thrown that is not an
 * AppError is treated as a bug: it is logged in full and the client only gets
 * a generic 500 response.
 */
export class AppError extends Error {
  override name = 'AppError';

  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export interface ErrorBody {
  error: {
    code: string;
    message: string;
    requestId?: string;
    details?: unknown;
  };
}
