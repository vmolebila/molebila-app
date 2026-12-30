import { describe, expect, it } from 'vitest';
import { clampEditorHeight } from '../src/components/litedba/SqlEditorPane';
describe('SQL editor resize limits', () => {
  it('keeps the editor at least 120 px tall', () => {
    expect(clampEditorHeight(10, 900)).toBe(120);
    expect(clampEditorHeight(-50, null)).toBe(120);
  });
  it('leaves the results card at least 160 px (plus 120 px for the tab bar, toolbar and handle)', () => {
    expect(clampEditorHeight(5000, 900)).toBe(900 - 160 - 120);
    expect(clampEditorHeight(300, 900)).toBe(300);
  });
  it('a small window still allows the minimum editor height', () => {
    expect(clampEditorHeight(500, 300)).toBe(120);
  });
  it('rounds to whole pixels and has no upper limit before the pane is measured', () => {
    expect(clampEditorHeight(250.6, null)).toBe(251);
    expect(clampEditorHeight(9000, null)).toBe(9000);
  });
});
