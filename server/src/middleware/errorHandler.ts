import type { ErrorRequestHandler, RequestHandler } from 'express';
import { AppError, type ErrorBody } from '../lib/errors.js';

export const notFound: RequestHandler = (_req, _res, next) => {
  next(new AppError(404, 'NOT_FOUND', 'Route not found'));
};

// Errors raised by Express's body parser, mapped to messages we control.
const PARSER_ERRORS: Record<string, [number, string, string]> = {
  'entity.parse.failed': [400, 'INVALID_JSON', 'Request body is not valid JSON'],
  'entity.too.large': [413, 'PAYLOAD_TOO_LARGE', 'Request body is too large'],
  'encoding.unsupported': [415, 'UNSUPPORTED_ENCODING', 'Unsupported content encoding'],
  'charset.unsupported': [415, 'UNSUPPORTED_CHARSET', 'Unsupported charset'],
};

function hasType(err: unknown): err is { type: string } {
  return typeof err === 'object' && err !== null && typeof (err as { type?: unknown }).type === 'string';
}

/**
 * Turns any error into a JSON response. Only AppErrors and known parser
 * errors are described to the client; everything else becomes a generic 500
 * and is logged with its stack trace. Stack traces, SQL and library messages
 * never reach the client.
 */
export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }

  let status = 500;
  let code = 'INTERNAL_ERROR';
  let message = 'Something went wrong. Please try again.';
  let details: unknown;

  if (err instanceof AppError) {
    ({ status, code, message, details } = err);
  } else if (hasType(err) && PARSER_ERRORS[err.type]) {
    [status, code, message] = PARSER_ERRORS[err.type]!;
  } else {
    req.log.error({ err }, 'unhandled error');
  }

  if (status === 429 && !res.getHeader('Retry-After')) {
    res.setHeader('Retry-After', '60');
  }

  const body: ErrorBody = { error: { code, message, requestId: String(req.id) } };
  if (details !== undefined) body.error.details = details;
  res.status(status).json(body);
};
