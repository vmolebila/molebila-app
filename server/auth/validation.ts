import { HttpError } from '../fsutil.js';
import type { NewUser } from '../storage/types.js';

export const E164_RE = /^\+[1-9]\d{6,14}$/;
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
export const MAX_FIELD = 200;

export const normalizeEmailInput = (v: unknown): string => (typeof v === 'string' ? v.trim().toLowerCase() : '');

export function isValidEmail(email: string): boolean {
  if (email.length > 254) return false;
  const [local] = email.split('@');
  return local.length >= 1 && local.length <= 64 && EMAIL_RE.test(email) && !email.includes('..');
}

export function isValidPhone(phone: string, custom?: RegExp): boolean {
  return custom ? custom.test(phone) : E164_RE.test(phone);
}

function text(body: Record<string, unknown>, field: string, label: string): string {
  const v = body[field];
  if (typeof v !== 'string' || !v.trim()) throw new HttpError(400, `"${field}" is required (${label}).`);
  const t = v.trim();
  if (t.length > MAX_FIELD) throw new HttpError(400, `"${field}" must be at most ${MAX_FIELD} characters.`);
  if (CONTROL_RE.test(t)) throw new HttpError(400, `"${field}" contains invalid characters.`);
  return t;
}

/** Validates the four registration fields. Unknown fields are ignored. */
export function validateRegistration(input: unknown, opts: { phoneRegex?: RegExp } = {}): NewUser {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new HttpError(400, 'Body must be a JSON object.');
  const b = input as Record<string, unknown>;
  const name = text(b, 'name', 'full name');
  const expertise = text(b, 'expertise', 'area of expertise');
  const email = normalizeEmailInput(b.email);
  if (!isValidEmail(email)) throw new HttpError(400, '"email" is not a valid email address.');
  const phoneNo = typeof b.phoneNo === 'string' ? b.phoneNo.trim() : '';
  if (!isValidPhone(phoneNo, opts.phoneRegex)) {
    throw new HttpError(400, opts.phoneRegex ? '"phoneNo" does not match the required format.' : '"phoneNo" must be in E.164 format, for example +628123456789.');
  }
  return { name, email, phoneNo, expertise };
}
