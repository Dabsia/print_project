import { z } from 'zod';

export const emailField = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, 'must be at most 254 characters')
  .pipe(z.email('must be a valid email address'));

/**
 * Matches the rules shown on the reset password screen. The upper limit
 * stops someone sending a huge "password" to tie up the server hashing it.
 */
export const passwordField = z
  .string()
  .min(8, 'must be at least 8 characters')
  .max(128, 'must be at most 128 characters')
  .regex(/[A-Z]/, 'must contain an uppercase letter')
  .regex(/\d/, 'must contain a number');

/** Letters (any language), spaces, apostrophes, hyphens and dots. */
const NAME = /^[\p{L}\p{M}][\p{L}\p{M}' .-]*$/u;

export const nameField = z.string().trim().min(1, 'is required').max(60, 'must be at most 60 characters').regex(NAME, 'contains characters that are not allowed');

/**
 * Accepts "+234 812 345 6789", "08123456789", "2348123456789" and other
 * international numbers, and stores them as E.164 ("+2348123456789").
 */
export const phoneField = z
  .string()
  .max(32, 'must be at most 32 characters')
  .transform((value) => {
    const compact = value.replace(/[\s().-]/g, '');
    if (/^0\d{10}$/.test(compact)) return `+234${compact.slice(1)}`;
    if (/^234\d{10}$/.test(compact)) return `+${compact}`;
    return compact;
  })
  .pipe(z.string().regex(/^\+[1-9]\d{7,14}$/, 'must be a valid phone number'));

const fullNameField = z
  .string()
  .trim()
  .min(1, 'is required')
  .max(121, 'is too long')
  .transform((value, ctx) => {
    const [first = '', ...rest] = value.split(/\s+/);
    const parsed = z.object({ firstName: nameField, lastName: nameField.or(z.literal('')) }).safeParse({
      firstName: first,
      lastName: rest.join(' '),
    });
    if (!parsed.success) {
      ctx.addIssue({ code: 'custom', message: 'contains characters that are not allowed' });
      return z.NEVER;
    }
    return parsed.data;
  });

export const signupBody = z.strictObject({
  fullName: fullNameField,
  email: emailField,
  phone: phoneField,
  password: passwordField,
  acceptTerms: z.literal(true, 'you must accept the Terms of Service and Privacy Policy'),
});

// Login only checks the shape. Applying the password rules here would reveal
// them to attackers and lock out anyone whose password predates a rule change.
export const loginBody = z.strictObject({
  email: emailField,
  password: z.string().min(1, 'is required').max(128, 'must be at most 128 characters'),
});

export const forgotPasswordBody = z.strictObject({ email: emailField });

export const resetPasswordBody = z.strictObject({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'is not a valid reset token'),
  password: passwordField,
});

export const changePasswordBody = z.strictObject({
  currentPassword: z.string().min(1, 'is required').max(128, 'must be at most 128 characters'),
  newPassword: passwordField,
});

export type SignupInput = z.infer<typeof signupBody>;
