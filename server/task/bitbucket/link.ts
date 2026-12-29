import type { BranchLink, PrLink } from '../../../shared/task.js';
import { JIRA_KEY_IN_TEXT } from '../../../shared/taskNet.js';

type Obj = Record<string, any>;
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, max) : '');
const httpUrl = (v: unknown): string => (typeof v === 'string' && /^https?:\/\//i.test(v) && v.length <= 500 ? v : '');

/** Jira keys found in `text` that are in `known` (case-insensitive match, upper-case result). */
export function matchKeys(text: string, known: Set<string>): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(JIRA_KEY_IN_TEXT)) {
    const k = m[0].toUpperCase();
    if (known.has(k)) found.add(k);
  }
  return [...found];
}

const STATES = new Set(['OPEN', 'MERGED', 'DECLINED', 'SUPERSEDED']);

export function mapPr(repo: string, pr: Obj): PrLink | null {
  const id = Number(pr?.id);
  if (!Number.isInteger(id) || id <= 0) return null;
  const state = typeof pr.state === 'string' && STATES.has(pr.state) ? (pr.state as PrLink['state']) : 'OPEN';
  // `participants` carries the approval flag; `reviewers` is the fallback.
  const participants: Obj[] = Array.isArray(pr.participants) ? pr.participants : [];
  let reviewers = participants
    .filter((p) => p?.role === 'REVIEWER')
    .map((p) => ({ name: str(p?.user?.display_name, 120) || 'Reviewer', approved: p?.approved === true }));
  if (!reviewers.length && Array.isArray(pr.reviewers)) reviewers = pr.reviewers.map((u: Obj) => ({ name: str(u?.display_name, 120) || 'Reviewer', approved: false }));
  return {
    id,
    repo,
    title: str(pr.title, 300) || `PR #${id}`,
    state,
    ...(pr.author?.display_name ? { author: str(pr.author.display_name, 120) } : {}),
    reviewers: reviewers.slice(0, 20),
    sourceBranch: str(pr.source?.branch?.name, 200),
    destinationBranch: str(pr.destination?.branch?.name, 200),
    updatedAt: str(pr.updated_on, 40),
    url: httpUrl(pr.links?.html?.href),
    commits: [],
  };
}

export function mapBranch(repo: string, b: Obj): BranchLink | null {
  const name = str(b?.name, 200);
  if (!name) return null;
  return { repo, name, url: httpUrl(b.links?.html?.href) };
}

export function mapCommits(list: Obj[]): PrLink['commits'] {
  return list.flatMap((c) => {
    const hash = str(c?.hash, 64);
    if (!/^[0-9a-f]{7,64}$/i.test(hash)) return [];
    const first = str(c.message, 2000).split('\n')[0].slice(0, 200);
    return [{ hash: hash.slice(0, 12), message: first, ...(c.author?.user?.display_name || c.author?.raw ? { author: str(c.author?.user?.display_name ?? String(c.author?.raw).replace(/\s*<.*>\s*$/, ''), 120) } : {}), date: str(c.date, 40) }];
  }).slice(0, 20);
}
