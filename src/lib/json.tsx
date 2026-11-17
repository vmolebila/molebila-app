import type { ReactNode } from 'react';

const TOKEN = /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(?:true|false)\b|\bnull\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g;

/** Syntax-highlight pretty-printed JSON as React nodes (no innerHTML). */
export function highlightJson(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const m of text.matchAll(TOKEN)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push(text.slice(last, idx));
    const tok = m[0];
    let cls = 'json-num';
    if (tok.startsWith('"')) cls = m[2] ? 'json-key' : 'json-str';
    else if (tok === 'true' || tok === 'false') cls = 'json-bool';
    else if (tok === 'null') cls = 'json-null';
    out.push(
      <span key={n++} className={cls}>
        {tok}
      </span>,
    );
    last = idx + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
