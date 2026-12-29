/** Atlassian Document Format to plain text. Output is text only, never HTML (R8.5). */

type Node = { type?: string; text?: string; content?: Node[]; attrs?: Record<string, unknown> };

const MAX_DEPTH = 40;

/** Children that are real nodes. Remote data may hold anything. */
const kidsOf = (n: Node): Node[] => (Array.isArray(n.content) ? n.content.filter((c): c is Node => typeof c === 'object' && c !== null) : []);

function inline(n: Node, depth: number): string {
  if (depth > MAX_DEPTH) return '';
  switch (n.type) {
    case 'text':
      return typeof n.text === 'string' ? n.text : '';
    case 'hardBreak':
      return '\n';
    case 'mention':
      return String(n.attrs?.text ?? '@pengguna');
    case 'emoji':
      return String(n.attrs?.text ?? n.attrs?.shortName ?? '');
    case 'inlineCard':
      return String(n.attrs?.url ?? '');
    case 'mediaInline':
    case 'media':
    case 'mediaSingle':
    case 'mediaGroup':
      return '[lampiran]';
    default:
      return kidsOf(n).map((c) => inline(c, depth + 1)).join('');
  }
}

function block(n: Node, depth: number, indent: string): string {
  if (depth > MAX_DEPTH) return '';
  const kids = kidsOf(n);
  switch (n.type) {
    case 'doc':
    case 'blockquote':
    case 'panel':
    case 'expand':
    case 'tableCell':
    case 'tableHeader':
    case 'listItem':
      return kids.map((c) => block(c, depth + 1, indent)).filter(Boolean).join('\n\n');
    case 'paragraph':
    case 'heading':
      return indent + inline(n, depth);
    case 'codeBlock':
      return kids.map((c) => `    ${inline(c, depth + 1)}`).join('\n');
    case 'rule':
      return '---';
    case 'media':
    case 'mediaSingle':
    case 'mediaGroup':
      return '[lampiran]';
    case 'bulletList':
    case 'orderedList': {
      const ordered = n.type === 'orderedList';
      return kids
        .map((li, i) => {
          const body = block(li, depth + 1, '').split('\n\n').join('\n').split('\n');
          const mark = ordered ? `${i + 1}. ` : '- ';
          return indent + mark + body[0] + body.slice(1).map((l) => `\n${indent}  ${l}`).join('');
        })
        .join('\n');
    }
    case 'table':
      return kids.map((row) => kidsOf(row).map((c) => block(c, depth + 2, '').replace(/\n+/g, ' ')).join(' | ')).join('\n');
    default:
      return typeof n.text === 'string' ? n.text : (kids.length ? kids.map((c) => block(c, depth + 1, indent)).join('\n') : '');
  }
}

/** Converts an ADF document (or a plain string) to text, capped at `max` characters. */
export function adfToText(doc: unknown, max = 20_000): string {
  let out = '';
  if (typeof doc === 'string') out = doc;
  else if (doc && typeof doc === 'object') out = block(doc as Node, 0, '');
  out = out.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
}
