import { describe, expect, it } from 'vitest';
import { pickSql, scopeLabel } from '../src/components/litedba/SqlEditorPane';
const all = 'SELECT 1 AS a;\nSELECT 2 AS b;\n\nSELECT 3 AS c;';
describe('what Execute runs', () => {
  it('without a selection: only the line the cursor is on', () => {
    const r = pickSql({ selection: '', cursorLine: { number: 2, text: '  SELECT 2 AS b;  ' }, all });
    expect(r).toEqual({ sql: 'SELECT 2 AS b;', scope: { kind: 'line', line: 2 } });
    expect(scopeLabel(r.scope)).toBe('line 2');
  });
  it('a selection wins over the cursor line', () => {
    const r = pickSql({ selection: '\n SELECT 1 AS a;\nSELECT 2 AS b; ', cursorLine: { number: 4, text: 'SELECT 3 AS c;' }, all });
    expect(r.sql).toBe('SELECT 1 AS a;\nSELECT 2 AS b;');
    expect(r.scope).toEqual({ kind: 'selection' });
    expect(scopeLabel(r.scope)).toBe('selection');
  });
  it('a whitespace-only selection counts as no selection', () => {
    expect(pickSql({ selection: '   \n ', cursorLine: { number: 1, text: 'SELECT 1 AS a;' }, all }).scope).toEqual({ kind: 'line', line: 1 });
  });
  it('a cursor on an empty line gives an empty sql (the editor then explains it)', () => {
    const r = pickSql({ selection: '', cursorLine: { number: 3, text: '   ' }, all });
    expect(r.sql).toBe('');
    expect(r.scope).toEqual({ kind: 'line', line: 3 });
  });
  it('"run all" always uses the whole editor, selection or not', () => {
    const r = pickSql({ selection: 'SELECT 1', cursorLine: { number: 1, text: 'x' }, all }, true);
    expect(r.sql).toBe(all.trim());
    expect(scopeLabel(r.scope)).toBe('all');
  });
  it('before the editor is ready there is no cursor: everything is used', () => {
    expect(pickSql({ selection: '', cursorLine: null, all })).toEqual({ sql: all.trim(), scope: { kind: 'all' } });
    expect(scopeLabel(null)).toBe('');
  });
});
