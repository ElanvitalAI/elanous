// CHILD-HARNESS-CONTINUE sim scenes — the child-harness fleet driver over a fake host (no real git, no real eln).
// 12-02 22:2x capsule measure: CH-2 ended on a 53s interim report, CH-2b on the tool-call cap. Scenes:
//   ① turn1 «중간 보고» → turn2 tool cap → turn3 CHILD_HARNESS_END done ⇒ done · 3 turns · same session pinned
//   ② never finishes ⇒ cap spent ⇒ incomplete budget with the reason, result ok:false
//   ③ budget-sized cap: wallClockMs 1.5 × per-turn wall ⇒ 1 continue (2 turns) even though the policy allows 4
//   ④ stop mid-turn ⇒ no further turn, blocked «stopped: …»
// Expectations are literals, never built from the product's constants or render functions.
import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from './fleet-child-harness.js';
import type { FleetDriverPolicy } from './fleet.js';
import type { WorkerOwnEvent } from './contract.js';

const POLICY: FleetDriverPolicy = {
  id: 'child-harness', label: 'child harness', contractKind: 'pane-agent', receives: ['cli'], operations: ['spawn', 'collect', 'stop'],
  collectTailLines: 5, defaultRuntime: 'eln', runtimes: { eln: ['eln', 'agent', '--json', '{goal}'] },
  cost: { rssMb: null, minutes: null, source: 'test' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
};
// 출처: 내부 문서 `WORKER-UNIFY` §19-3 rule 5 — a fixture policy (4 continues · 15-minute turns), not the live YAML
const SETTINGS = { maxContinues: 4, perTurnWallMs: 900_000 };

interface FakeTurn { readonly reply: string; readonly sessionId?: string; readonly exitCode?: number; readonly hold?: boolean }

function fakeHost(script: FakeTurn[], prExists?: (ref: string) => boolean | null) {
  const starts: { argv: string[]; env: Record<string, string> | undefined }[] = [];
  const gitCalls: string[] = [];
  let held: EventEmitter | null = null;
  const host: ChildHarnessHost = {
    git(_cwd, args) {
      gitCalls.push(args.join(' '));
      return args[0] === 'rev-parse' ? 'base0\n' : '';
    },
    start(argv, _cwd, env) {
      starts.push({ argv: [...argv], env: env ? { ...env } : undefined });
      const turn = script.shift() ?? { reply: '중간 보고', sessionId: 'S1' };
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; pid?: number; kill: (s?: string) => boolean };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => { setTimeout(() => child.emit('close', null), 1); return true; };
      // A real process says it started. The driver's spawn waits for that word.
      if (turn.hold) { held = child; setTimeout(() => child.emit('spawn'), 1); }
      else {
        setTimeout(() => {
          child.stdout.emit('data', Buffer.from(`${JSON.stringify({ sessionId: turn.sessionId ?? null, reply: turn.reply })}\n`));
          child.emit('close', turn.exitCode ?? 0);
        }, 1);
      }
      return child as unknown as ChildProcess;
    },
    rssBytes: () => null,
    ...(prExists ? { prExists: (ref: string) => prExists(ref) } : {}),
  };
  return { host, starts, gitCalls, heldChild: () => held };
}

async function runScene(script: FakeTurn[], budget?: string, prExists?: (ref: string) => boolean | null) {
  const fake = fakeHost(script, prExists);
  const driver = createChildHarnessFleetDriver(fake.host, {
    continueSettings: SETTINGS,
    afterDone: null,
    env: { ...process.env, ELANOUS_UNIVERSE_HEAD_SHA: undefined },
  });
  const events: WorkerOwnEvent[] = [];
  const spawned = await driver.spawn({ goal: 'close the cell', owner: 'TC', ...(budget ? { budget } : {}), params: { repo: '/sim/repo' } }, POLICY, (e) => events.push(e));
  await driver.cleanup!(spawned.ref, POLICY);
  return { fake, driver, events, ref: spawned.ref };
}

test('① interim → tool cap → end line done: done after 3 turns in ONE session', async () => {
  const { fake, driver, events, ref } = await runScene([
    { reply: '중간 보고 — 다음 턴에 이어서', sessionId: 'S1' },
    { reply: '도구 호출 상한에 닿았습니다', sessionId: 'S1' },
    { reply: 'tests pass\nCHILD_HARNESS_END done PR #42003 sha 0123456789abcdef0123456789abcdef01234567 receipt /sim/receipt.json', sessionId: 'S1' },
  ], undefined, () => true);
  const end = driver.end(ref);
  expect(end?.state).toBe('done');
  expect(end?.turns).toBe(3);
  expect(end?.sessionId).toBe('S1');
  expect(end?.reason).toBe('PR #42003 sha 0123456789abcdef0123456789abcdef01234567 receipt /sim/receipt.json · PR 42003');
  // ELAN-WORKDIR-CONTRACT: `eln` is the parent's own entry (bun + this tree's bin/elanous.mjs + --config-dir in a test universe),
  // never a PATH lookup — the subcommand argv after it is unchanged
  const tree = join(import.meta.dir, '..', '..', 'bin', 'elanous.mjs');
  expect(fake.starts.map((s) => s.argv[1])).toEqual([tree, tree, tree]);
  expect(fake.starts.map((s) => s.argv.slice(s.argv.indexOf('agent'), s.argv.indexOf('agent') + 4))).toEqual([
    ['agent', '--json', expect.stringMatching(/^close the cell\n\n<!-- verify_how -->\n[\s\S]+\n<!-- \/verify_how -->$/u)],
    ['agent', '--session', 'S1', '--json'],
    ['agent', '--session', 'S1', '--json'],
  ]);
  // every turn's child is told to print the end line (harness policy env), the goal argv stays the goal
  expect(fake.starts.every((s) => (s.env?.ELANOUS_HARNESS_POLICY ?? '').includes('CHILD_HARNESS_END done'))).toBe(true);
  const result = events.find((e) => e.kind === 'result');
  expect(result).toEqual({ kind: 'result', ok: true, summary: 'tests pass\nCHILD_HARNESS_END done PR #42003 sha 0123456789abcdef0123456789abcdef01234567 receipt /sim/receipt.json' });
  const collected = await driver.collect(ref, POLICY, 'done');
  expect(collected.result?.ok).toBe(true);
  // 7bde638fe1e42f9c7363530ec82a33a0c79131de introduced a snapshot and no-checkout attempt before
  // falling back when this fake host does not materialize a snapshot. The final worktree is still added once.
  const adds = fake.gitCalls.filter((c) => c.startsWith('worktree add'));
  expect(adds.length).toBe(3);
  expect(adds.filter((c) => c.includes('/snapshot-')).length).toBe(1);
  expect(adds.filter((c) => c.startsWith('worktree add --no-checkout ')).length).toBe(1);
  expect(adds.filter((c) => !c.includes('/snapshot-') && !c.startsWith('worktree add --no-checkout ')).length).toBe(1);
});

test('② cap spent while interim ⇒ incomplete budget with reason, never ok with a partial reply', async () => {
  const { fake, driver, events, ref } = await runScene(Array.from({ length: 9 }, () => ({ reply: '중간 보고', sessionId: 'S2' })));
  expect(fake.starts.length).toBe(5);
  const end = driver.end(ref);
  expect(end?.state).toBe('budget');
  expect(end?.reason).toBe('continue cap 4 spent · last exit 0 · still interim');
  const result = events.find((e) => e.kind === 'result');
  expect(result).toEqual({
    kind: 'result', ok: false,
    summary: 'incomplete budget · continue cap 4 spent · last exit 0 · still interim · turns 5 · session S2 · last reply: 중간 보고',
  });
});

test('③ budget-sized cap: wallClockMs 1.5 × per-turn wall ⇒ 1 continue', async () => {
  const { fake, driver, ref } = await runScene(Array.from({ length: 9 }, () => ({ reply: '중간 보고', sessionId: 'S3' })), JSON.stringify({ wallClockMs: 1_350_000 }));
  expect(fake.starts.length).toBe(2);
  expect(driver.end(ref)?.state).toBe('budget');
  expect(driver.end(ref)?.reason).toBe('continue cap 1 spent · last exit 0 · still interim');
});

test('④ stop mid-turn ⇒ no further turn · blocked «stopped: …»', async () => {
  const fake = fakeHost([{ reply: '', hold: true }]);
  const driver = createChildHarnessFleetDriver(fake.host, {
    continueSettings: SETTINGS,
    env: { ...process.env, ELANOUS_UNIVERSE_HEAD_SHA: undefined },
  });
  const events: WorkerOwnEvent[] = [];
  const spawned = await driver.spawn({ goal: 'long one', owner: 'TC', params: { repo: '/sim/repo' } }, POLICY, (e) => events.push(e));
  // the fake child has no pid — stop falls back to child.kill, which closes it with a signal (exit null)
  const said = await driver.stop(spawned.ref, 'cell moved');
  expect(said).toBe(`child harness ${spawned.ref} stopped: cell moved`);
  expect(fake.starts.length).toBe(1);
  expect(driver.end(spawned.ref)?.state).toBe('blocked');
  expect(driver.end(spawned.ref)?.reason).toBe('stopped: cell moved');
  await Promise.resolve();
  expect(events.find((e) => e.kind === 'result')).toEqual({
    kind: 'result', ok: false, summary: 'incomplete blocked · stopped: cell moved · turns 1 · session none',
  });
});
