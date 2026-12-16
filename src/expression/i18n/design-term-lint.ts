import type { Messages } from './types.js';

// Reject retired Weave terminology in message values, including newly added keys.
export function lintWeaveTerms(bundle: Readonly<Messages> | Readonly<Record<string, unknown>>): string[] {
  return Object.entries(bundle)
    .filter(([, value]) => typeof value === 'string' && value.includes('캔버스'))
    .map(([key]) => key);
}
