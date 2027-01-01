import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from './fleet-union-cli.js';
import type { MemberGrid } from '../kit/grid/member.js';
import type { liveUnionImplementation } from '../kit/elan-organ/union-impl-live.js';

for (const kind of ['debate', 'board'] as const) test(`union run prints retained ${kind} progress after a person stops it`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'union-stop-')), file = join(root, 'union.json'), output: any[] = [];
  const topology = kind === 'debate'
    ? { pattern: 'group-chat', members: [{ name: 'a', body: 'maker' }, { name: 'b', body: 'maker' }], chair: 'a', maxTurns: 6, decide: 'evidence' } // 출처: 내부 문서 `UNION-SPEC` — stop during the third turn
    : { pattern: 'blackboard', tasks: ['one', 'two', 'three', 'four'], workers: [{ name: 'w', body: 'maker' }], claimFor: '2s' };
  writeFileSync(file, JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'stop' }, spec: {
    goal: 'Compare', bodies: { maker: { needs: { verbs: ['make'] } } }, topology,
    budgets: { wall: '5s', members: 1, gbHours: 1, pace: { maxShare: 1 } }, failure: { retry: 0, ladderUp: 0 }, // 출처: 내부 문서 `UNION-SPEC` — bounded test fixture
  } }));
  let calls = 0, interrupted = false;
  const memberGrid = (): MemberGrid => ({ now: Date.now, base: () => ({ no: 'test device' }),
    rules: { place_min: 1, minutes: 1, round_sec: 1, here: 1, captains: 1, places: 1 }, bodies: [], never: [], // 출처: 내부 문서 `UNION-SPEC` — one fake local member
    carry: () => { throw new Error('unexpected remote'); },
    async here(_task, signal) {
      calls++;
      if (calls === 3) { signal?.addEventListener('abort', () => { interrupted = true; }, { once: true }); (process.listeners('SIGINT').at(-1) as (() => void))(); return new Promise(() => {}); }
      return { ok: true, output: JSON.stringify({ answer: calls === 1 ? 'first statement' : 'second statement', newFacts: [`fact ${calls}`] }) };
    },
  });
  const fleet = new Command(), oldExit = process.exitCode;
  registerFleetUnion(fleet, { root: () => root, execute: (() => { throw new Error('unexpected'); }) as typeof liveUnionImplementation, print: value => output.push(value), memberGrid });
  try {
    await fleet.parseAsync(['union', 'run', `--file=${file}`], { from: 'user' });
    expect(calls).toBe(3); expect(interrupted).toBe(true);
    expect(output[0].ok).toBe(false); expect(output[0].record.endReason).toBe('cancelled');
    expect(output[0].final.answer).toContain('first statement'); expect(output[0].final.answer).toContain('second statement');
    if (kind === 'board') expect(output[0].record.board.tasks).toEqual([{ name: 'one', state: 'done' }, { name: 'two', state: 'done' }, { name: 'three', state: 'pending' }, { name: 'four', state: 'pending' }]);
  } finally { process.exitCode = oldExit ?? 0; rmSync(root, { recursive: true, force: true }); }
});
