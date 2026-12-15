import { describe, expect, test } from 'bun:test';
import { pickCssText, pickStyleRows, pickTokensText } from './browser-pick-style.js';

const tokens = { '--fg': '#111827', '--surface': '#f6f7f9', '--font-body': 'Inter, sans-serif', '--text-base': '16px' };
const styles = { color: 'rgb(17, 24, 39)', 'background-color': 'rgb(246, 247, 249)', 'font-family': 'Inter, sans-serif', 'font-size': '16px', padding: '12px' };

describe('picked style inspection', () => {
  test('shows computed values and existing matching tokens', () => {
    const rows = pickStyleRows(styles, tokens);
    expect(rows.find(row => row.property === 'color')?.token).toBe('--fg');
    expect(rows.find(row => row.property === 'background-color')?.token).toBe('--surface');
    expect(rows.find(row => row.property === 'font-family')?.token).toBe('--font-body');
    expect(rows.find(row => row.property === 'padding')).toMatchObject({ value: '12px', token: null });
  });
  test('keeps unsupported properties raw even when an unrelated token has the same value', () => {
    const input = { 'font-weight': '700', padding: '16px' };
    const unrelated = { '--some-number': '700', '--text-base': '16px' };
    expect(pickTokensText(input, unrelated)).toBe('font-weight: 700;\npadding: 16px;');
  });
  test('copies all panel properties, including when each is the only style', () => {
    for (const [property, value] of Object.entries({ 'border-radius': '6px', margin: '10px', 'text-align': 'center' })) {
      expect(pickCssText({ [property]: value })).toBe(`${property}: ${value};`);
      expect(pickCssText({ [property]: value })).toBe(pickTokensText({ [property]: value }, {}));
    }
  });
  test('copies CSS or mapped tokens without inventing an unmatched token', () => {
    expect(pickCssText(styles)).toContain('color: rgb(17, 24, 39);\n');
    const text = pickTokensText(styles, tokens);
    expect(text).toContain('color: var(--fg);');
    expect(text).toContain('font-size: var(--text-base);');
    expect(text).toContain('padding: 12px;');
    expect(pickTokensText(styles, {})).toBe(pickCssText(styles));
  });
});
