import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Command } from 'commander';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { registerFleetUnion } from '../../cli/fleet-union-cli.js';
import { dispatchWorkTogether } from '../../skills/tools/work-together.js';
import { listUnionRuns } from './run-book.js';
import { runUnionDocument } from './document.js';

const context = { surface: 'chat', agentDepth: 0 } as const;
test('chat saves and opens every debate word and the decision; the CLI opens the same profile only', async () => {
  const root = mkdtempSync(join(tmpdir(), 'union-open-'));
  const other = mkdtempSync(join(tmpdir(), 'union-other-'));
  const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
  try {
    setElanousConfigDir(root);
    const replies = [
      { answer: 'first side', newFacts: ['first fact'] },
      { answer: 'second side', newFacts: ['second fact'] },
      { answer: 'chair words', newFacts: [], decision: { choice: 'choose A', evidence: 'the evidence', openDoubt: 'B remains possible' } },
    ];
    let i = 0;
    const result = await dispatchWorkTogether({ way: 'group-chat', question: 'Which cause?', sides: ['A', 'B'], why: 'person-chose' }, context, { async launch() { return { ok: true, output: JSON.stringify(replies[i++]) }; } });
    expect(result.ok).toBe(true);
    const listing = await dispatchWorkTogether({ runs: true }, context);
    expect(listing.ok).toBe(true);
    const runs = (listing as { runs: ReturnType<typeof listUnionRuns> }).runs;
    expect(runs).toHaveLength(1);
    const id = runs[0]!.id;
    const opened = await dispatchWorkTogether({ show: id }, context);
    expect(opened.ok).toBe(true);
    const run = (opened as { run: ReturnType<typeof listUnionRuns>[number] }).run;
    expect(run.spec.spec.goal).toBe('Which cause?');
    expect(run.record!.attempts.map(a => JSON.parse(a.words!).answer)).toEqual(['first side', 'second side', 'chair words']);
    expect(run.record!.debate!.decision).toEqual({ choice: 'choose A', evidence: 'the evidence', openDoubt: 'B remains possible' });
    const output: unknown[] = [];
    const fleet = new Command();
    registerFleetUnion(fleet, { root: () => root, execute: (() => { throw Error('unexpected'); }) as never, print: row => output.push(row) });
    await fleet.parseAsync(['union', 'show', id], { from: 'user' });
    expect(output).toEqual([{ ok: true, run }]);
    setElanousConfigDir(other);
    expect((await dispatchWorkTogether({ runs: true }, context) as { runs: unknown[] }).runs).toEqual([]);
    expect((await dispatchWorkTogether({ show: id }, context)).ok).toBe(false);
    expect((await dispatchWorkTogether({ show: '../outside' }, context)).ok).toBe(false);
    expect((await dispatchWorkTogether({ show: id, runs: true }, context)).ok).toBe(false);
  } finally {
    if (previous === undefined) resetElanousConfigDir(); else setElanousConfigDir(previous, source);
    rmSync(root, { recursive: true, force: true }); rmSync(other, { recursive: true, force: true });
  }
});

test('saved runs accept the required why argument', async () => {
  const root = mkdtempSync(join(tmpdir(), 'union-why-'));
  const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
  try {
    setElanousConfigDir(root);
    expect(await dispatchWorkTogether({ runs: true, why: 'person-chose' }, context)).toEqual({ ok: true, runs: [] });
  } finally {
    if (previous === undefined) resetElanousConfigDir(); else setElanousConfigDir(previous, source);
    rmSync(root, { recursive: true, force: true });
  }
});

test('handoff preserves each member response and its reported open point', async () => {
  const root = mkdtempSync(join(tmpdir(), 'union-handoff-'));
  try {
    const handoffLimit = 2;
    const document = JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'handoff' }, spec: {
      goal: 'resolve issue', bodies: { maker: { needs: { verbs: ['make'] } } },
      topology: { pattern: 'handoff', agents: [{ name: 'one', body: 'maker', scope: 'triage' }, { name: 'two', body: 'maker', scope: 'repair' }], first: 'one', maxHandoffs: handoffLimit },
    } });
    const answers = [{ done: 'diagnosed', open: 'repair', to: 'two', refusal: 'repair is outside scope' }, { done: 'repaired', open: 'monitor', result: 'restart service' }];
    let i = 0;
    const result = await runUnionDocument(document, { now: Date.now, record() {}, async launch() { return { ok: true, output: JSON.stringify(answers[i++]) }; } }, root);
    expect(result.record.endReason).toBe('done');
    const saved = listUnionRuns(root)[0]!;
    expect(saved.record!.attempts.map(a => JSON.parse(a.words!).done)).toEqual(['diagnosed', 'repaired']);
    expect(saved.record!.detail!.result).toBe('restart service');
    expect(saved.record!.detail!.openChecks).toEqual([{ check: 'open', evidence: 'monitor' }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('document run is saved and reopened in both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'union-document-proof-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-LAND-REPAIR-62849-PROOF',
      stateRoot: root, runId: 'document-proof', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(({ engine, verdict }) => ({ engine, verdict }))).toEqual([
      { engine: 'legacy', verdict: 'pass' },
      { engine: 'graph', verdict: 'pass' },
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
// source: #62849
}, 120_000);

test('a malformed saved run is not silently listed as success', () => {
  const root = mkdtempSync(join(tmpdir(), 'union-broken-'));
  try {
    const dir = join(root, 'union-runs');
    mkdirSync(dir);
    writeFileSync(join(dir, '00000000-0000-4000-8000-000000000000.json'), '{');
    expect(() => listUnionRuns(root)).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
