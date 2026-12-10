// TRIGGER-MEMO-SKIP-HIDES-FAILURE — replays:
// "같은 결과 3회 건너뛰기(memo-skipped)가 실패를 숨김 — 실패 결과는 메모 건너뛰기 대상에서 제외·주인 통지"
// Drives REAL trigger registry (`openTriggerRegistry`, `registerTrigger`, `tickTriggers`, `finishLaunch`, `readMemory`):
//   1) Failing cron trigger repeats same failure 3x (m=0,2,4) -> NEVER memo-skipped on m=6,8 (fires keep running)
//   2) Owner notification row (`postCard` to owner + `outcome-alarm` tick event) written once per failure fingerprint
//   3) Immune antigen row (`loops.trigger-retry-storm` via `recordMemory`) written to guardian immune memory ledger
//   4) Control: identical `done` trigger (3x) STILL memo-skips cleanly at m=6 with zero alarms or antigens
import { mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readMemory } from '../../../kit/immune/memory-ledger.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { finishLaunch } from '../../../loops/trigger-launch.js';
import { RETRY_STORM_ANTIGEN } from '../../../loops/trigger-tick-immune.js';
import { resultFingerprint } from '../../../loops/trigger-memo.js';
import {
  listFires,
  openTriggerRegistry,
  parseTriggerRegistryPolicy,
  registerTrigger,
  tickTriggers,
  triggerDeclDefaults,
  triggerRegistryPolicyPath,
  type TriggerDecl,
  type TriggerTickDeps,
} from '../../../loops/trigger-registry.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const MINUTE = 60_000;

async function runSeed(root: string, seed: number): Promise<Record<string, unknown> | SimWorldScenarioOutcome> {
  const stateRoot = join(root, 'state');
  const failId = `memo-fail-${seed}`;
  const okId = `memo-ok-${seed}`;
  const failFile = `graphs/triggers/${failId}.yaml`;
  const okFile = `graphs/triggers/${okId}.yaml`;
  mkdirSync(join(root, 'graphs/triggers'), { recursive: true });

  const start = Date.parse('2026-12-09T01:00:00Z') + seed * 60_000;
  writeFileSync(join(root, failFile), `graph_id: ${failId}\n`);
  writeFileSync(join(root, okFile), `graph_id: ${okId}\n`);
  utimesSync(join(root, failFile), new Date(start - MINUTE), new Date(start - MINUTE));
  utimesSync(join(root, okFile), new Date(start - MINUTE), new Date(start - MINUTE));

  const db = openTriggerRegistry(stateRoot, root);
  const policy = triggerDeclDefaults().memo;
  const memoPolicy = parseTriggerRegistryPolicy(
    readFileSync(triggerRegistryPolicyPath(), 'utf8').replace(/^  k: \d+$/m, '  k: 3'),
  ).memo;

  const failNode = ['recipe', 'fail', String(seed)].join('-');
  const okNode = ['recipe', 'ok', String(seed)].join('-');
  const failFp = resultFingerprint({ path: [failNode], nodes: [{ nodeId: failNode, ok: false, exit: 1, executed: true, output: '{"outcome":"fail","why":"push rejected"}' }] }, policy?.ignoreFields ?? new Set());
  const okFp = resultFingerprint({ path: [okNode], nodes: [{ nodeId: okNode, ok: true, exit: 0, executed: true, output: '{"outcome":"ok"}' }] }, policy?.ignoreFields ?? new Set());
  const goalFile = join(root, 'goal');

  const baseDecl = (graphId: string, file: string, owner: string): TriggerDecl => ({
    graphId,
    file,
    owner,
    timeZone: 'UTC',
    cron: '*/2 * * * *',
    goal: { kind: 'file-mtime', path: goalFile },
    goalDeadlineMin: 5,
    maxAttempts: 2,
    backoffSec: [3600],
    cutoverAfter: 0,
    staleAfterMin: 10,
  });

  // Keep notifications in this seed's isolated ledger, not the live seat inbox.
  const msg = openMsgStore(join(root, 'messages.db'));
  let clock = start;
  const now = () => new Date(clock);
  const noopProbes = {
    now,
    mtimeMs: () => null,
    watch: async () => null,
    readJson: () => null,
    readLines: () => [],
    cells: async () => [],
    idleSeats: async () => [],
    landedCount: async () => 0,
    handsUpCount: async () => 0,
    publishedVersions: async () => [],
    installedVersion: async () => null,
  };

  const failIds = new Set([failId]);
  const okIds = new Set([okId]);
  const deps: TriggerTickDeps = {
    now,
    vars: { stateRoot, seatState: root },
    memoPolicy,
    runGraph: async () => { throw new Error('expected detached launch'); },
    postCard: async (to, body) => String(msg.post({ from: 'RUN-DOCTOR', to, body, kind: 'alert' }).id),
    scheduleAction: async () => {},
    probes: noopProbes,
    launcher: {
      root,
      timeouts: { defaultSec: 120, perGraph: {}, lagWarnSec: 60, deferSec: 30, hqMax: 12 },
      start: async (launch) => {
        const isFail = failIds.has(launch.graphId);
        finishLaunch(db, launch.runId, isFail ? 'failed' : 'done', now().toISOString(), isFail ? 'push rejected' : null, isFail ? failFp : okFp);
        return { pid: 1, pidStartedAt: now().toISOString() };
      },
      alive: () => false,
      stop: () => 'stopped',
    },
  };

  const events: Awaited<ReturnType<typeof tickTriggers>> = [];
  try {
    registerTrigger(db, baseDecl(failId, failFile, 'RUN-DOCTOR'), { now: now(), packageRoot: root });
    registerTrigger(db, baseDecl(okId, okFile, 'SIM-OK-OWNER'), { now: now(), packageRoot: root });
    for (let minute = 0; minute <= 8; minute++) {
      clock = start + minute * MINUTE;
      events.push(...await tickTriggers(db, deps));
    }
    const failFires = listFires(db, failId);
    const okFires = listFires(db, okId);
    const failSkipped = events.filter((e) => failIds.has(e.graphId) && e.event === 'memo-skipped');
    const okSkipped = events.filter((e) => okIds.has(e.graphId) && e.event === 'memo-skipped');
    const failAlarms = events.filter((e) => failIds.has(e.graphId) && e.event === 'outcome-alarm');
    const ownerCards = msg.list('RUN-DOCTOR').filter((c) => c.to === 'RUN-DOCTOR' && c.body.includes(failId));
    const failLaunched = events.filter((e) => failIds.has(e.graphId) && e.event === 'launched').length;
    const immuneRows = readMemory(stateRoot).filter((r) => {
      const sig = r.body.signature as { antigen?: string; target?: string } | undefined;
      return r.kind === 't-memory' && sig?.antigen === RETRY_STORM_ANTIGEN && sig?.target === failId;
    });

    if (failLaunched < 3 || failSkipped.length > 0 || failFires.some((f) => f.status === 'memo-skipped')) {
      return fail('three identical failures must launch without memo-skipping', JSON.stringify({ failLaunched, failSkipped, failFires }));
    }
    if (failAlarms.length !== 1 || ownerCards.length !== 1) {
      return fail('expected exactly one owner alarm notification row for 3 identical failures', JSON.stringify({ failAlarms, ownerCards }));
    }
    if (immuneRows.length !== 1) {
      return fail('expected one immune antigen row in memory.jsonl for repeated trigger failure', JSON.stringify({ immuneRows }));
    }
    if (okSkipped.length === 0 || !okFires.some((f) => f.status === 'memo-skipped')) {
      return fail('control done trigger did not memo-skip as expected', JSON.stringify({ okSkipped, okFires }));
    }

    return {
      seed,
      failSkipped: failSkipped.length,
      failLaunched,
      ownerCards: ownerCards.length,
      immuneAntigens: immuneRows.length,
      okSkipped: okSkipped.length,
    };
  } finally {
    msg.close();
    db.close();
  }
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const rows: Record<string, unknown>[] = [];
  for (let k = 0; k < 5; k++) {
    const seed = ctx.seed + k;
    const dir = join(ctx.universeRoot, `s${seed}`);
    rmSync(dir, { recursive: true, force: true });
    const out = await runSeed(dir, seed);
    if ('ok' in out && out.ok === false) return out as SimWorldScenarioOutcome;
    rows.push(out as Record<string, unknown>);
  }
  ctx.recorder.event('trigger-memo-skip-hides-failure', { rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TRIGGER-MEMO-SKIP-HIDES-FAILURE',
    title: 'Repeated identical trigger failures never memo-skip, notify owner, and record immune antigen',
    run,
  },
];
