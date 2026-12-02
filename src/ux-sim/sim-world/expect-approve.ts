// Build a reviewable expectation update from measured results; never demote green.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readSimWorldExpectTable } from './expect-load.js';
import { lookupSimWorldExpectation, parseSimWorldExpectTable } from './expect.js';
import type { SimWorldSummary, SimWorldExpectEntry } from './types.js';
import { discoverSimWorldIds } from './world-registry.js';

export function prepareSimWorldApproval(expectFile: string, summary: SimWorldSummary): { diff: string; commit: () => void } {
  if (!summary.scenarios.length || summary.events.some((e) => e.kind.includes('error') || e.kind.includes('refus'))) throw new Error('cannot approve an empty or failed simulation');
  const current = readSimWorldExpectTable(expectFile);
  const legacy = existsSync(expectFile);
  const changes = new Map<string, { before: string; after: string }>();
  for (const result of summary.scenarios) {
    if (result.actual !== 'pass' && result.actual !== 'fail') throw new Error(`cannot approve ${result.world}/${result.scenario}@${result.engine}: ${result.actual}`);
    if (result.verdict === 'contract-violation') throw new Error('cannot approve a device contract violation');
    const previous = lookupSimWorldExpectation(current, result.world, result.scenario, result.engine)?.entry;
    if (result.actual === 'fail' && previous?.expect === 'green') throw new Error(`cannot demote green ${result.world}/${result.scenario}@${result.engine}`);
    if (result.actual === 'fail' && !result.observedReason?.trim()) throw new Error(`failure requires a reason: ${result.world}/${result.scenario}@${result.engine}`);
    const file = legacy ? expectFile : join(dirname(expectFile), 'expect', `${result.world}.json`);
    if (!changes.has(file)) changes.set(file, { before: existsSync(file) ? readFileSync(file, 'utf8') : '', after: '' });
    const change = changes.get(file)!;
    const table = change.after ? JSON.parse(change.after) : change.before ? JSON.parse(change.before) : { schema: 1, entries: {} };
    const key = `${result.world}/${result.scenario}@${result.engine}`;
    const entry: SimWorldExpectEntry = result.actual === 'pass'
      ? { expect: 'green', reason: previous?.reason ?? 'Approved observed pass', greenSince: previous?.greenSince ?? new Date().toISOString().slice(0, 10) }
      : { expect: 'red', reason: previous?.reason ?? 'Approved observed failure', redReason: result.observedReason! };
    table.entries[key] = entry;
    change.after = `${JSON.stringify(table, null, 2)}\n`;
  }
  const knownWorlds = new Set<string>([...discoverSimWorldIds(), ...discoverSimWorldIds(dirname(expectFile))]);
  for (const { after } of changes.values()) parseSimWorldExpectTable(after, { knownWorlds });
  const diff = [...changes].map(([file, { before, after }]) => `--- ${file} (before)\n${before || '(new file)\n'}+++ ${file} (after)\n${after}`).join('');
  return { diff, commit: () => {
    for (const [file, change] of changes) if ((existsSync(file) ? readFileSync(file, 'utf8') : '') !== change.before) throw new Error(`expectation changed since review: ${file}`);
    for (const [file, change] of changes) writeFileSync(file, change.after, { encoding: 'utf8' });
  } };
}
