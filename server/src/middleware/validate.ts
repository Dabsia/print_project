import type { RequestHandler } from 'express';
import { z } from 'zod';
import { AppError } from '../lib/errors.js';

interface Schemas {
  body?: z.ZodType;
  query?: z.ZodType;
  params?: z.ZodType;
}

export interface Validated {
  body?: unknown;
  query?: unknown;
  params?: unknown;
}

declare module 'express-serve-static-core' {
  interface Locals {
    validated?: Validated;
  }
}

/**
 * Checks request input against Zod schemas before a handler runs. Use
 * z.strictObject so unexpected fields are rejected rather than ignored.
 * Parsed values are put on res.locals.validated; handlers should read input
 * from there, never from req.body directly.
 */
export function validate(schemas: Schemas): RequestHandler {
  return (req, res, next) => {
    const validated: Validated = {};
    const issues: { location: string; path: string; message: string }[] = [];

    for (const location of ['params', 'query', 'body'] as const) {
      const schema = schemas[location];
      if (!schema) continue;
      const result = schema.safeParse(req[location]);
      if (result.success) {
        validated[location] = result.data;
      } else {
        for (const issue of result.error.issues) {
          issues.push({ location, path: issue.path.join('.'), message: issue.message });
        }
      }
    }

    if (issues.length > 0) {
      next(new AppError(400, 'VALIDATION_FAILED', 'Some fields are missing or invalid', issues));
      return;
    }

    res.locals.validated = validated;
    next();
  };
}
