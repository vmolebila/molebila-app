/** Fields a user record may carry. Only `name` and `email` exist today; the others are read if a profile ever has them. */
export interface NamedUser {
  displayName?: unknown;
  username?: unknown;
  name?: unknown;
  firstName?: unknown;
  email?: unknown;
}

const clean = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

/**
 * The name shown for a user, everywhere (Test API header and landing greeting):
 * display name / username / name -> first name -> email prefix -> null.
 */
export function displayName(user: NamedUser | null | undefined): string | null {
  if (!user) return null;
  const direct = clean(user.displayName) || clean(user.username) || clean(user.name);
  if (direct) return direct;
  const first = clean(user.firstName);
  if (first) return first;
  const prefix = clean(user.email).split('@')[0];
  return prefix || null;
}
