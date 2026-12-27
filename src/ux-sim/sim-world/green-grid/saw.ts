import { AssertionError } from 'node:assert/strict';
const short = (value: unknown): string => { const text = value instanceof Error ? value.message : typeof value === 'string' ? value : JSON.stringify(value) ?? String(value); return text.replace(/\s+/gu, ' ').slice(0, 500); };
/** The line of a red scene: where it stopped, what was seen there, and what was wanted. */
export function saw(error: unknown): string {
  const at = /([\w-]+\.ts:\d+)/u.exec(error instanceof Error ? (error.stack ?? '').split('\n').slice(1).filter(l => !l.includes('assert')).join('\n') : '')?.[1] ?? '';
  return error instanceof AssertionError ? `${at} saw ${short(error.actual)} · wanted ${error.operator} ${short(error.expected)} · ${short(error.message)}` : `${at} ${short(error)}`;
}
