export type Vars = Record<string, string>;

/** Replace {{name}} with variable values. Unknown variables are left untouched. */
export function substitute(input: string, vars: Vars): string {
  if (!input || !input.includes('{{')) return input;
  return input.replace(/\{\{\s*([^{}\s]+)\s*\}\}/g, (m, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? vars[name] : m,
  );
}

export function unresolved(input: string, vars: Vars): string[] {
  const out = new Set<string>();
  for (const m of input.matchAll(/\{\{\s*([^{}\s]+)\s*\}\}/g)) {
    if (!Object.prototype.hasOwnProperty.call(vars, m[1])) out.add(m[1]);
  }
  return [...out];
}

export function varsFromCollection(doc: { variable?: { key?: string; value?: unknown; disabled?: boolean }[] } | undefined): Vars {
  const out: Vars = {};
  for (const v of doc?.variable ?? []) {
    if (v && typeof v.key === 'string' && v.key && !v.disabled) out[v.key] = v.value == null ? '' : String(v.value);
  }
  return out;
}
