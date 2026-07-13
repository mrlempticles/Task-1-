/**
 * src/validators/identify.schema.ts
 *
 * Zod schema for POST /identify request body.
 *
 * Key decisions:
 *  - Both `email` and `phoneNumber` are individually optional (the spec allows
 *    providing only one), but the `.refine()` enforces that at least one is
 *    present and non-empty — giving a clear, actionable error message instead
 *    of a cryptic 500.
 *  - We use `z.string().trim()` so accidental leading/trailing whitespace from
 *    client bugs doesn't create phantom duplicate contacts.
 *  - `email` goes through `z.string().email()` for basic format validation,
 *    preventing obviously malformed values from entering the identity graph.
 */

import { z } from 'zod';

export const identifySchema = z.object({
  email: z
    .string({ invalid_type_error: 'email must be a string' })
    .trim()
    .email({ message: 'email must be a valid email address' })
    .optional()
    .nullable(),

  phoneNumber: z
    .string({ invalid_type_error: 'phoneNumber must be a string' })
    .trim()
    .min(1, { message: 'phoneNumber cannot be an empty string' })
    .optional()
    .nullable(),
}).refine(
  // At least one field must be a non-empty, non-null string
  (data) => {
    const hasEmail = typeof data.email === 'string' && data.email.length > 0;
    const hasPhone =
      typeof data.phoneNumber === 'string' && data.phoneNumber.length > 0;
    return hasEmail || hasPhone;
  },
  {
    message: 'At least one of email or phoneNumber must be provided',
    // Point the error at the top-level object, not a specific field
    path: [],
  }
);

export type IdentifyInput = z.infer<typeof identifySchema>;
