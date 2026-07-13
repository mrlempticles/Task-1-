/**
 * src/controllers/identify.controller.ts
 *
 * HTTP layer for POST /identify.
 *
 * Responsibilities (and ONLY these):
 *   1. Validate the request body with Zod.
 *   2. Call the service layer.
 *   3. Return the HTTP response.
 *
 * All business logic lives in contact.service.ts.
 * Error handling (both validation and unexpected) is done by passing errors
 * to next() so the global error handler middleware deals with them uniformly.
 */

import type { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { identifySchema } from '../validators/identify.schema';
import { identifyContact } from '../services/contact.service';

export async function identifyHandler(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  // ── 1. Validate ───────────────────────────────────────────────────────────
  const parseResult = identifySchema.safeParse(req.body);

  if (!parseResult.success) {
    // Flatten Zod errors into a single human-readable message.
    // We pick the first issue for brevity; a production API might return the
    // full array so clients can surface all field errors at once.
    const firstIssue = parseResult.error.issues[0];
    const message = firstIssue?.message ?? 'Invalid request body';

    res.status(400).json({ error: message });
    return;
  }

  // ── 2. Delegate to service ────────────────────────────────────────────────
  try {
    const result = await identifyContact(parseResult.data);
    res.status(200).json(result);
  } catch (err) {
    // Pass unexpected errors to the global error handler.
    // The error handler will log the full detail and return a safe generic message.
    next(err);
  }
}
