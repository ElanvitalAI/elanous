import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveConsumeProposals, proposalKey } from './host-proposals.js';
import { hostRowOf, writeHost } from './host-registry.js';
import { readResourceLedger } from './resource-ledger.js';
import { foldWorld } from './world-registry.js';
import type { WorldHostProposalEvent } from './world-ledger-events.js';

const dirs: string[] = [];
const now = new Date('2026-12-22T12:00:00Z');
const setup = () => { const d = mkdtempSync(join(tmpdir(), 'proposal-safety-')); dirs.push(d); return join(d, 'ledger.jsonl'); };
const row = (path: string) => hostRowOf(foldWorld(readResourceLedger(path), now).actors, 'example-a');
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('a stop after an applied write does not replay it over a later change', () => {
  const path = setup();
  writeHost({ op: 'add', host: 'example-a', by: 'GUARDIAN', reason: 'fixture' }, { ledgerPath: path, now });
  writeHost({ op: 'tag', host: 'example-a', by: 'OP', reason: 'fixture', addTags: ['os:linux'] }, { ledgerPath: path, now });
  const proposal = readResourceLedger(path).find(e => e.event === 'world-host-proposal') as WorldHostProposalEvent;
  expect(writeHost({ op: 'tag', host: 'example-a', by: 'loop:guardian', reason: 'first pass', addTags: ['os:linux'] },
    { ledgerPath: path, now, proposalSafety: true, proposalKey: proposalKey(proposal) }).result).toBe('applied');
  writeHost({ op: 'tag', host: 'example-a', by: 'GUARDIAN', reason: 'later change', removeTags: ['os:linux'] }, { ledgerPath: path, now });
  expect(liveConsumeProposals(now, { ledgerPath: path })?.answered[0]?.verdict).toBe('applied');
  expect(row(path)?.tags).not.toContain('os:linux');
  expect(liveConsumeProposals(now, { ledgerPath: path })?.answered).toEqual([]);
});

test('concurrent guardian passes preserve two different pending tags and answer each once', async () => {
  const path = setup();
  writeHost({ op: 'add', host: 'example-a', by: 'GUARDIAN', reason: 'fixture' }, { ledgerPath: path, now });
  writeHost({ op: 'tag', host: 'example-a', by: 'OP', reason: 'first', addTags: ['os:linux'] }, { ledgerPath: path, now });
  writeHost({ op: 'tag', host: 'example-a', by: 'OP', reason: 'second', addTags: ['arch:arm64'] }, { ledgerPath: path, now });
  const source = `import { liveConsumeProposals } from './src/resource-ledger/host-proposals.ts'; liveConsumeProposals(new Date('2026-12-22T12:01:00Z'), {ledgerPath: process.argv[1]});`;
  const procs = [0, 1].map(() => Bun.spawn([process.execPath, '-e', source, path], { cwd: process.cwd(), stdout: 'pipe', stderr: 'pipe' }));
  const exits = await Promise.all(procs.map(p => p.exited));
  const errors = await Promise.all(procs.map(p => new Response(p.stderr).text()));
  expect({ exits, errors }).toEqual({ exits: [0, 0], errors: ['', ''] });
  expect(row(path)?.tags).toEqual(expect.arrayContaining(['os:linux', 'arch:arm64']));
  const answers = readResourceLedger(path).filter(e => e.event === 'world-host-cognition' && e.changeKey.startsWith('host-proposal:') && !e.changeKey.endsWith(':written'));
  expect(answers).toHaveLength(2);
  expect(liveConsumeProposals(new Date(now.getTime() + 120_000), { ledgerPath: path })?.answered).toEqual([]);
});

test('a broken ledger cannot be reported as a completed pass', () => {
  const path = setup(); writeFileSync(path, '{broken\n');
  expect(() => liveConsumeProposals(now, { ledgerPath: path })).toThrow();
});

test('resetting an explicit eligibility override cannot remove the last host for that purpose', () => {
  const path = setup();
  writeHost({ op: 'add', host: 'example-a', by: 'GUARDIAN', reason: 'fixture' }, { ledgerPath: path, now });
  writeHost({ op: 'set', host: 'example-a', by: 'GUARDIAN', reason: 'fixture', health: 'ready', capacity: { 'eligible.ta-launch': 1 } }, { ledgerPath: path, now });
  writeHost({ op: 'set', host: 'example-a', by: 'OP', reason: 'reset', capacity: { 'eligible.ta-launch': null } }, { ledgerPath: path, now });
  const answer = liveConsumeProposals(now, { ledgerPath: path })?.answered[0];
  expect(answer?.verdict).toBe('refused');
  expect(answer?.why).toContain('ta-launch');
  expect(row(path)?.guardian.capacity).toEqual({ 'eligible.ta-launch': 1 });
});
