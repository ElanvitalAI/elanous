import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkCommands, extractElanousCommands, type HelpRunner } from './docs-cli-check.js';

export const manualPath = 'docs/manual/MANUAL-subagent-fleet-ladder.md';
const root = resolve(import.meta.dir, '..');
export const readManual = () => readFileSync(resolve(root, manualPath), 'utf8');

// This page's executable examples allow scoped variable/placeholder host arguments,
// never a literal endpoint. This is a doc guard, not a general secret detector.
export function checkFleetManual(text: string, help?: HelpRunner): string[] {
  const refs = extractElanousCommands(manualPath, text);
  const errors = checkCommands(refs, help).map(f => `${f.kind}:${f.ref.line}:${f.detail}`);
  const runs = refs.filter(r => r.cmd === 'fleet' && r.sub === 'pool' && r.subsub === 'run'
    && !r.flags.includes('--help'));
  if (!runs.length || runs.some(r => !r.flags.includes('--tasks'))) errors.push('missing-pool-example');
  if (runs.some(r => !r.flags.includes('--hosts'))) errors.push('missing-pool-hosts');
  if (!refs.some(r => r.cmd === 'fleet' && r.sub === 'ws' && r.subsub === 'ls' && r.flags.includes('--json'))) {
    errors.push('missing-snapshot-inventory');
  }
  // Check the whole shell word, including any suffix after a closing quote.
  for (const match of text.matchAll(/--hosts?(?:=|[ \t]+)([^\s`]+)/g)) {
    const value = match[1]!;
    if (!/^(?:("?)\$(?:[A-Z_][A-Z_0-9]*|\{[A-Z_][A-Z_0-9]*\})\1|<[a-z-]+>)$/.test(value)) {
      errors.push('literal-host');
    }
  }
  for (const level of ['L0', 'L1', 'L2a', 'L2b', 'L3']) {
    if (!text.includes(`| ${level} |`)) errors.push(`missing-level:${level}`);
  }
  const entry = readFileSync(resolve(root, 'docs/handbook/ENTRY-MAP-2026-10-15.md'), 'utf8');
  if (!entry.includes('../manual/MANUAL-subagent-fleet-ladder.md')) errors.push('missing-entry-link');
  return errors;
}

if (import.meta.main) {
  const errors = checkFleetManual(readManual());
  console.log(JSON.stringify({ ok: errors.length === 0, errors }));
  process.exitCode = errors.length ? 1 : 0;
}
