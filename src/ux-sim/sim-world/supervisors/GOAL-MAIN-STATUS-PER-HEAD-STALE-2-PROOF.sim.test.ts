// E2–E7 N/A: no new process primitive (setsid, double-fork, sync-busy, reaper, Windows, inherited fd).
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLandTrain } from '../../../land-graph/train/body.js';
import { loadLandTrainPolicyFile, mainRatchetGate, splitGates } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { mainStatus, recordFastMain, watchMainStatus } from '../../../land-graph/train/main-status.js';
import { serveMainStatus, refreshMain } from '../../../land-graph/train/main-refresh.js';
import type { MainVerifier } from '../../../land-graph/train/main-red-kpi.js';
import { defaultSilenceSourcesPolicy } from '../../../kit/silence-sources/index.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { createBody } from '../../../loop-agent/bodies/silence-watch.js';
import { readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';

test('GOAL-MAIN-STATUS-PER-HEAD-STALE-2-PROOF', async () => {
  const root = mkdtempSync(join(tmpdir(), 'main-head-'));
  let stop: (() => Promise<void>) | undefined;
  try {
    const key = 'main-red.yaml#poll_sec';
    expect((await setOpsValue({ key, value: 1, by: 'OP', why: 'burst' }, { stateRoot: root })).ok).toBeTrue();
    const base = 'a'.repeat(40);
    let head = base;
    let now = new Date('2026-12-21T06:46Z');
    const clock = () => now;
    const gate = mainRatchetGate(root, () => head, async () => [], undefined, undefined, undefined, clock);
    const green = { rc: 0, out: '' };
    await gate.measured(base, green);
    now = new Date(+now + 60_000);
    const checks: string[] = [];
    const verifier: MainVerifier = { gate, ready: () => true, clock, check: async h => { checks.push(h); return green; } };
    const status = () => mainStatus(root, now, head);
    stop = serveMainStatus(root, verifier);
    await Bun.sleep(0); // Let the initial poll observe the measured base.
    for (let i = 1; i <= 13; i++) {
      const parent = head;
      head = i.toString(16).padStart(40, '0');
      expect(status().stale).toBeTrue();
      recordFastMain(root, head, parent);
      expect(status()).toMatchObject({ status: 'green-at-ancestor', age: 1, stale: false });
    }
    const car = { pr: 42, head: 'car', files: ['src/demo.ts'], changedLines: 1, priorRefusals: 0, receipt: 'GREEN' };
    let combined = 0;
    const train = await runLandTrain([car], {
      now: () => +now, main: async () => head, ledger() {}, predictor: () => ({ cars: {}, paths: {} }),
      build: async () => ({ commit: 'combined', merged: [car], conflicts: [] }),
      check: async () => { combined++; return { verdict: 'green', detail: 'checked' }; },
      land: async () => ({ landed: true, detail: 'landed' }),
      freshness: { mainStatus: status, inspect: async () => ({ base, behind: 13, touched: 1, ageH: 1, conflict: false }),
        pretsc: async () => ({ verdict: 'unmeasured', detail: 'no host' }), divert() {} },
    }, parseLandTrainPolicy(loadLandTrainPolicyFile(undefined, root)), { root });
    expect(train.landed.map(c => c.pr)).toEqual([42]);
    expect(combined).toBe(1);
    await Bun.sleep(1200);
    await stop();
    expect(checks).toEqual([head]);
    expect(status().row?.head).toBe(head);
    expect(JSON.parse(readFileSync(join(root, 'land-rail/main-age.json'), 'utf8')).p95).toBe(1);

    // MAIN-STATUS-LIVE-WIRING: a newer tip no longer cancels the run; its GREEN lands on the measured ancestor.
    const measuredHead = 'b'.repeat(40);
    head = measuredHead;
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    let aborted = false;
    const pending = refreshMain(root, { ...verifier, async check(_, __, signal) {
      started.resolve();
      signal!.addEventListener('abort', () => { aborted = true; }, { once: true });
      await finish.promise;
      return green;
    } });
    await started.promise;
    head = 'c'.repeat(40);
    await refreshMain(root, verifier); // the lock is held: no second run
    finish.resolve();
    await pending;
    expect(aborted).toBeFalse();
    expect(status().row?.head).toBe(measuredHead);
    expect(status().stale).toBeTrue();
    recordFastMain(root, head, measuredHead);
    expect(status().status).toBe('green-at-ancestor');
    expect(failures(root)).toHaveLength(0);
    head = 'd'.repeat(40); // a tip with no fast-main edge is stale again
    // #49544 treats a fresh ancestor GREEN as info; #50468 escalates after the silence policy window.
    expect(watchMainStatus(root, now, head)?.silent).toBeFalse();
    expect(failures(root)).toHaveLength(0);
    now = new Date(+now + defaultSilenceSourcesPolicy().sources.mainRed.silenceMin * 60_000);
    expect(watchMainStatus(root, now, head)?.silent).toBeTrue();

    const card = readGraphBody('silence-watch-agent').card;
    const body = createBody({ stateRoot: root, card }, {
      overdue: () => [], readers: () => new Map(), stalled: () => [], post: () => null, ring: () => false,
      mainRed: () => watchMainStatus(root, now, head),
      refreshMain: () => refreshMain(root, { ...verifier, check: async () => undefined }),
    });
    await tickAgent(card, body, { memory: fileAgentMemory(root, card.id, card.supervisor),
      post: () => null, beat() {}, speak() {}, llm: null }, now);
    expect(failures(root)).toMatchObject([{ kind: 'host', status: 'new', by: 'TRAIN-MANAGER',
      line: 'Main verification gate result unmeasured', ref: 'main-unmeasured:dddddddddddddddddddddddddddddddddddddddd',
      evidence: '{"head":"dddddddddddddddddddddddddddddddddddddddd","reason":"No measured gate result"}' }]);
    expect(failures(root)[0]?.routed).toBeUndefined();
    await refreshMain(root, verifier);
    expect(status()).toMatchObject({ status: 'green', stale: false });
    expect(failures(root)[0]?.closed).toBeUndefined();
    recordFastMain(root, base, head);
    head = base;
    now = new Date(+now + status().limit * 60_000 + 1);
    expect(status().stale).toBeTrue();
    const gates = splitGates(root, ['one', 'two']);
    expect(gates.main).toHaveLength(1);
    expect(gates.train).not.toContain(gates.main[0]!);
  } finally { await stop?.(); rmSync(root, { recursive: true, force: true }); }
}, 15000);
