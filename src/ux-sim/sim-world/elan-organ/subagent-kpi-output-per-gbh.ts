import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import assert from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';

const H = 3_600_000;

function row(id: string | null, level: string, body: string, memoryGb: number, diskGb: number, now: number) {
  return JSON.stringify({
    id, level, body, startedAt: now - H, endedAt: now, memoryGb, diskGb,
  });
}

/** Synthetic capsule ledger + accepted-output facts, then the real `eln fed kpi` entry. */
async function fedLine(root: string, ledger: string, outputs: number | readonly (string | null)[], nowMs?: number): Promise<string> {
  mkdirSync(join(root, 'capsule-ws'), { recursive: true });
  mkdirSync(join(root, 'fed-state'), { recursive: true });
  writeFileSync(join(root, 'capsule-ws', 'ledger.jsonl'), ledger.endsWith('\n') ? ledger : `${ledger}\n`);
  const validIds = ledger.split('\n').flatMap((line) => {
    if (!line.trim()) return [];
    try {
      const row = JSON.parse(line) as { id?: unknown };
      return typeof row.id === 'string' && row.id.trim() ? [row.id.trim()] : [];
    } catch { return []; }
  });
  const ids = typeof outputs === 'number'
    ? Array.from({ length: outputs }, (_, i) => validIds[i % Math.max(1, validIds.length)] ?? `s${i}`)
    : outputs;
  const ts = new Date(nowMs ?? Date.now()).toISOString();
  const facts = ids.map((capsuleId, i) =>
    JSON.stringify({ ts, type: i % 2 === 0 ? 'land' : 'receipt', state: 'green', ref: `s${i}`, ...(capsuleId !== null ? { capsuleId } : {}) }));
  writeFileSync(join(root, 'fed-state', 'facts.jsonl'), facts.length ? `${facts.join('\n')}\n` : '');
  const previous = process.env.ELANOUS_STATE_DIR;
  const log = console.log;
  const lines: string[] = [];
  console.log = (output: unknown) => {
    for (const line of String(output).split('\n')) if (line.startsWith('output/GB·h:')) lines.push(line);
  };
  try {
    process.env.ELANOUS_STATE_DIR = root;
    const code = await runFedKpiCli(
      { window: '1h' },
      { observeIdle: async () => null, ...(nowMs !== undefined ? { now: () => new Date(nowMs) } : {}) },
    );
    if (code !== 0 || lines.length !== 1) throw new Error(JSON.stringify({ code, lines }));
    return lines[0]!;
  } finally {
    console.log = log;
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previous;
  }
}

// Exercise the capsule-outcome reader through the same real CLI, not the separate
// output/GBh ledger measured by the original scenarios below.
async function checkCapsuleOutput(root: string, scenario: 'proof' | 'empty' | 'excluded'): Promise<void> {
  const previous = process.env.ELANOUS_STATE_DIR;
  const previousSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  process.env.ELANOUS_STATE_DIR = root;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
  resetEffectiveInstanceRoot();
  try {
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const good = { goal: 'ok', class: 'pr', body: 'subagent', level: 'L1', wallMin: 60, peakRssMb: 512, diskMb: 256 };
    const outcomes = scenario === 'empty'
      ? [{ ...good, class: 'agent-fail' }]
      : scenario === 'excluded' ? [good, { ...good, goal: 'missing-disk', diskMb: null }] : [good];
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ batches: { b: {
      at: '2026-12-20T11:10:00.000Z', finishedAt: '2026-12-20T11:30:00.000Z', executionPath: 'subagent', outcomes,
    } } }));
    const output: string[] = [];
    const deps = { now: () => new Date('2026-12-20T12:00:00.000Z'), observeIdle: async () => null, print: (s: string) => output.push(s) };
    assert.equal(await runFedKpiCli({ window: '1h', json: true }, deps), 0);
    const json = JSON.parse(output.pop()!);
    assert.equal(json.capsuleOutput.provenance, 'available');
    assert.equal(json.capsuleOutput.excluded, scenario === 'excluded' ? 1 : 0);
    assert.deepEqual(json.capsuleOutput.total, scenario === 'empty'
      ? { rows: 1, usableOutputs: 0, memoryGbHours: 0.5, diskGbHours: 0.25, outputPerMemoryGbHour: 0, outputPerDiskGbHour: 0 }
      : { rows: 1, usableOutputs: 1, memoryGbHours: 0.5, diskGbHours: 0.25, outputPerMemoryGbHour: 2, outputPerDiskGbHour: 4 });
    assert.equal(await runFedKpiCli({ window: '1h' }, deps), 0);
    const text = output.pop()!;
    assert.ok(text.includes(scenario === 'empty'
      ? 'Usable output per GB·h: mem=0 (0/0.5) · disk=0 (0/0.25)'
      : 'Usable output per GB·h: mem=2 (1/0.5) · disk=4 (1/0.25)'));
    if (scenario === 'empty') assert.ok(text.includes('note=no usable output in window'));
    if (scenario === 'excluded') assert.ok(text.includes('excluded=1'));
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous;
    if (previousSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = previousSource;
    resetEffectiveInstanceRoot();
  }
}

const proofScene: SimWorldScenario = {
  id: 'SUBAGENT-KPI-OUTPUT-PER-GBH',
  title: 'Capsule output per GB hour via real fed KPI',
  async run(ctx) {
    const now = Date.now();
    const original = await fedLine(join(ctx.universeRoot, 'existing-output'), row('original', 'L0', 'subagent', 0.16, 0, now), 1);
    assert.ok(original.includes('L0/subagent'));
    assert.ok(original.includes('output=1'));
    await checkCapsuleOutput(join(ctx.universeRoot, 'capsule-proof'), 'proof');
    await checkCapsuleOutput(join(ctx.universeRoot, 'capsule-empty'), 'empty');
    await checkCapsuleOutput(join(ctx.universeRoot, 'capsule-excluded'), 'excluded');
    // Promised per-bucket attribution: each level/body reports its own matched output & rates,
    // unmatched outputs are excluded, and missing capsule evidence is distinguished from no output.
    const attributed = await fedLine(
      join(ctx.universeRoot, 'attributed-output'),
      [
        row('cap-l0', 'L0', 'subagent', 0.5, 0.25, now),
        row('cap-l2b', 'L2b', 'subagent', 1, 0.5, now),
        row('cap-l3', 'L3', 'child-harness', 2, 1, now),
      ].join('\n'),
      ['cap-l0', 'cap-l0', 'cap-l3', 'unmatched-cap'],
      now,
    );
    assert.ok(attributed.includes('output=3'), attributed);
    assert.ok(attributed.includes('excluded=1'), attributed);
    assert.ok(attributed.includes('L0/subagent memory 4 disk 8'), attributed);
    assert.ok(attributed.includes('L2b/subagent memory 0 disk 0'), attributed);
    assert.ok(attributed.includes('L3/child-harness memory 0.5 disk 1'), attributed);
    const missingCapsule = await fedLine(join(ctx.universeRoot, 'missing-capsule'), '', ['no-such-cap']);
    assert.ok(missingCapsule.includes('output=0'), missingCapsule);
    assert.ok(missingCapsule.includes('excluded=1'), missingCapsule);
    assert.ok(missingCapsule.includes('note: missing capsule evidence'), missingCapsule);
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  proofScene,
  {
    id: 'GOAL-SUBAGENT-KPI-OUTPUT-PER-GBH-PROOF',
    title: 'fed kpi shows usable output per memory and disk GB·h by level and body',
    async run(ctx) {
      const now = Date.now();
      const root = join(ctx.universeRoot, 'gbh');
      const ledger = [
        row('a', 'L0', 'subagent', 0.16, 0, now),
        row('b', 'L2b', 'subagent', 0.5, 0.04, now),
        row('c', 'L3', 'child-harness', 2, 3, now),
      ].join('\n');
      const line = await fedLine(root, ledger, 2);
      ctx.recorder.event('fed.kpi.output-per-gbh', { line });
      if (!line.includes('L0/subagent') || !line.includes('L2b/subagent') || !line.includes('L3/child-harness')) {
        throw new Error(line);
      }
      if (!line.includes('output=2')) throw new Error(line);
      await checkCapsuleOutput(root, 'proof');
      return { ok: true };
    },
  },
  {
    id: 'GOAL-SUBAGENT-KPI-OUTPUT-PER-GBH-NO-OUTPUT',
    title: 'no accepted output in the window is 0 with a note',
    async run(ctx) {
      const now = Date.now();
      const root = join(ctx.universeRoot, 'gbh-empty');
      const line = await fedLine(root, row('a', 'L1', 'subagent', 0.2, 0.01, now), 0);
      ctx.recorder.event('fed.kpi.output-per-gbh', { line });
      if (!line.includes('output=0') || !line.includes('note: no output in window')) throw new Error(line);
      await checkCapsuleOutput(root, 'empty');
      return { ok: true };
    },
  },
  {
    id: 'GOAL-SUBAGENT-KPI-OUTPUT-PER-GBH-EXCLUDED',
    title: 'a capsule row missing its id is excluded and not charged',
    async run(ctx) {
      const now = Date.now();
      const root = join(ctx.universeRoot, 'gbh-excluded');
      const ledger = [
        row(null, 'L2a', 'subagent', 9, 9, now),
        row('ok', 'L0', 'subagent', 0.1, 0, now),
      ].join('\n');
      const line = await fedLine(root, ledger, 1);
      ctx.recorder.event('fed.kpi.output-per-gbh', { line });
      if (!line.includes('excluded=1')) throw new Error(line);
      if (line.includes('L2a/subagent')) throw new Error(line);
      await checkCapsuleOutput(root, 'excluded');
      return { ok: true };
    },
  },
];
