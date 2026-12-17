// DR-FAILOVER-ARG — SimKit 엣지 장면 매트릭스(무인 비상 이전 · ARG 감독) · 정책 리더 · 실전 명령 어댑터.
// 장면 정본 = src/ux-sim/sim-world/ops/dr-failover-arg.ts (pack ops/dr-failover-arg-cases). 재부팅 장면만 자식 프로세스(SIGKILL)로 돈다.
// DRF_TABLE=1 이면 결과 표(장면 · 생존 · ARG 행동 · GREEN/RED)를 찍는다 — HQ-MOVE.md §11 표의 원천.
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { admitDrDecision, commandDrFailoverPorts, leaseMaybeMoved, type DrDecisionFile, loadDrFailoverHealPolicy, type DrReceipt, parseDrFailoverHealPolicy, resolveDrFailoverPolicyPath, runDrFailoverGraph } from './dr-failover.js';
import { createDrSimHarness } from './dr-failover-sim.js';
import { DR_FAILOVER_SCENES, formatDrSceneTable, judgeDrScene, runDrScene, type DrSceneVerdict } from '../ux-sim/sim-world/ops/dr-failover-arg.js';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';

const verdicts: DrSceneVerdict[] = [];

describe('DR-FAILOVER-ARG scenes — survive ⊕ the supervisor really triaged and healed', () => {
  for (const scene of DR_FAILOVER_SCENES.filter((s) => !s.rebootAt)) {
    test(`${scene.id} ${scene.title}`, async () => {
      const root = mkdtempSync(join(tmpdir(), `drf-${scene.id}-`));
      try {
        const v = await runDrScene(scene, root);
        verdicts.push(v);
        expect(v.problems).toEqual([]);
      } finally { rmSync(root, { recursive: true, force: true }); }
    }, 30_000);
  }

  test('DRF-U14 the cloud VM reboots mid-run (SIGKILL at f8-units) → resume from the checkpoint, lease taken once', async () => {
    const scene = DR_FAILOVER_SCENES.find((s) => s.id === 'DRF-U14')!;
    const root = mkdtempSync(join(tmpdir(), 'drf-reboot-'));
    try {
      const worldPath = join(root, 'world.json');
      const child = join(root, 'child.ts');
      writeFileSync(child, [
        `import { createDrSimHarness } from ${JSON.stringify(join(import.meta.dir, 'dr-failover-sim.ts'))};`,
        `import { runDrFailoverGraph } from ${JSON.stringify(join(import.meta.dir, 'dr-failover.ts'))};`,
        `import { DR_FAILOVER_SCENES } from ${JSON.stringify(join(import.meta.dir, '../ux-sim/sim-world/ops/dr-failover-arg.ts'))};`,
        `const scene = DR_FAILOVER_SCENES.find((s) => s.id === 'DRF-U14')!;`,
        `const h = createDrSimHarness(scene, ${JSON.stringify(worldPath)}, { allowReboot: true });`,
        `await runDrFailoverGraph({ ports: h.ports, brains: h.brains, runsRoot: ${JSON.stringify(root)}, runId: 'DRF-U14' });`,
      ].join('\n'));
      const run = spawnSync(process.execPath, [child], { encoding: 'utf8', timeout: 60_000 });
      expect(run.signal).toBe('SIGKILL');
      const before = JSON.parse(readFileSync(worldPath, 'utf8'));
      expect(before.rebooted).toBe(true);
      expect(before.leaseAcquires).toBe(1);
      const h = createDrSimHarness(scene, worldPath);
      const r = await runDrFailoverGraph({ ports: h.ports, brains: h.brains, runsRoot: root, resumeRunId: 'DRF-U14' });
      const v = judgeDrScene(scene, r, h.world());
      verdicts.push(v);
      expect(v.problems).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 90_000);

  // Every scene runs in-process above; the kernel path (pack → module → verdict) is proven on one scene per terminal kind —
  // a kernel call per scene costs ~6 s on a gate host (42 × 6 s timed out at 240 s on msb1 · #46104 pregate 12-14 02:0x).
  test('the pack runs through the SimKit kernel — one scene per terminal (survived · declined · held · rolled-back · degraded)', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'drf-kernel-'));
    try {
      for (const only of ['DRF-T11', 'DRF-U15', 'DRF-U07', 'DRF-U18', 'DRF-U17']) {
        const summary = await runSimWorlds({ stateRoot, runId: `drf-${only}`, worldId: 'ops', seed: 1, engine: 'graph', only, expectBaseFile: null, isolate: 'inline' });
        expect(summary.scenarios.map(({ scenario, verdict }) => ({ scenario, verdict }))).toEqual([{ scenario: only, verdict: 'pass' }]);
      }
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  }, 120_000);

  test('the pack registers every in-process scene (the SIGKILL scene runs as a child process here)', () => {
    const pack = parse(readFileSync(join(import.meta.dir, '../ux-sim/worlds/packs/ops/dr-failover-arg-cases.yaml'), 'utf8')) as { scenarios: { id: string }[] };
    expect(pack.scenarios.map((x) => x.id).sort()).toEqual(DR_FAILOVER_SCENES.filter((x) => !x.rebootAt).map((x) => x.id).sort());
    const expectRows = Object.keys((JSON.parse(readFileSync(join(import.meta.dir, '../ux-sim/worlds/expect/ops/dr-failover-arg.json'), 'utf8')) as { entries: Record<string, unknown> }).entries);
    expect(expectRows.sort()).toEqual(pack.scenarios.map((x) => `ops/${x.id}`).sort());
  });

  test('result table', () => {
    if (process.env.DRF_TABLE === '1') console.log(`\n${formatDrSceneTable([...verdicts].sort((a, b) => a.id.localeCompare(b.id)))}\n`);
    expect(verdicts.length).toBe(DR_FAILOVER_SCENES.length);
  });
});

describe('DR-FAILOVER-ARG lease-move journal', () => {
  test('the lease attempt is journaled before the effect (start receipt) and a run that moved the lease then ends held rolls back through the handback door', async () => {
    const root = mkdtempSync(join(tmpdir(), 'drf-killgap-'));
    try {
      const scene = { id: 'KILLGAP', title: 'kill gap', faults: [{ node: 'f13-hands', message: 'hands: 0/4 connected (wrapper refused, cause unknown)' }] };
      const h = createDrSimHarness(scene, join(root, 'w.json'));
      // The lease port «succeeds» but the receipt is lost: emulate by a port that moves the lease and then throws (no ok receipt).
      const ports = { ...h.ports, step: async (node: string, ctx: Parameters<typeof h.ports.step>[1]) => {
        const r = await h.ports.step(node, ctx);
        if (node === 'f7-lease' && ctx.attempt === 1) throw new Error('process killed after the lease moved');
        return r;
      } };
      const r = await runDrFailoverGraph({ ports, brains: [], runsRoot: root, runId: 'KILLGAP' });
      expect(r.receipts.some((x) => x.node === 'f7-lease' && x.status === 'start')).toBe(true);
      expect(r.terminal).toBe('rolled-back');
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 30_000);
});

describe('DR-FAILOVER-ARG lease-move journal — an unjournaled attempt is not masked by a later failure', () => {
  test('start (killed, no outcome) then start → fail still counts as maybe-moved; start → fail alone does not', () => {
    const r = (...st: DrReceipt['status'][]) => st.map((status) => ({ status }));
    expect(leaseMaybeMoved(r('start', 'start', 'fail'), false)).toBe(true);   // attempt 1 killed mid-effect, attempt 2 refused
    expect(leaseMaybeMoved(r('start'), false)).toBe(true);                    // killed and never resumed
    expect(leaseMaybeMoved(r('start', 'fail'), false)).toBe(false);           // a journaled refusal
    expect(leaseMaybeMoved(r('start', 'fail', 'start', 'ok'), false)).toBe(true);
    expect(leaseMaybeMoved([], true)).toBe(true);
  });
});

describe('DR-FAILOVER-ARG VM entry — the ladder decision alone starts the run (no old HQ)', () => {
  const T = Date.parse('2026-12-14T07:20:00+09:00'); // 출처: seat-state/OP/dr-1213/failover/RUN-0800.md (07:20 drill)
  const dec = (o: Partial<DrDecisionFile> = {}): DrDecisionFile => ({ decision_id: 'DEC-1', scenario: 'B_CLOUD', source: 'live', universe: 'ops', target: 'cloud-hq',
    decided_kst: '2026-12-14 07:15:00 KST', approval: { state: 'auto' }, fence: { demote: 'office-hq', lease_generation: 6 }, ...o });
  test('admit → the run starts and survives with the office HQ dead and no operator ports', async () => {
    const adm = admitDrDecision(dec(), { self: 'cloud-hq', nowMs: T, apply: true });
    expect(adm).toEqual({ ok: true, id: 'DEC-1' });
    const root = mkdtempSync(join(tmpdir(), 'drf-entry-'));
    try {
      const h = createDrSimHarness({ id: 'ENTRY', title: 'entry' }, join(root, 'w.json'));
      const r = await runDrFailoverGraph({ ports: h.ports, brains: [], runsRoot: root, runId: 'ENTRY', input: { decision: 'DEC-1', self: 'cloud-hq' } });
      expect(r.terminal).toBe('survived');
      expect(h.world().lease.holder).toBe('cloud-hq');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('refuse before any node: another target · unapproved · stale · test universe on apply · not B_CLOUD', () => {
    const at = { self: 'cloud-hq', nowMs: T, apply: true };
    expect(admitDrDecision(dec({ target: 'standby' }), at)).toMatchObject({ ok: false });
    expect(admitDrDecision(dec({ approval: { state: 'pending' } }), at)).toMatchObject({ ok: false });
    expect(admitDrDecision(dec({ decided_kst: '2026-12-14 06:00:00 KST' }), at)).toMatchObject({ ok: false, why: expect.stringMatching(/stale/) });
    expect(admitDrDecision(dec({ universe: 'test' }), at)).toMatchObject({ ok: false });
    expect(admitDrDecision(dec({ universe: 'test' }), { ...at, apply: false })).toMatchObject({ ok: true });
    expect(admitDrDecision(dec({ scenario: 'A_MSB1' }), at)).toMatchObject({ ok: false });
  });
});

describe('DR-FAILOVER-ARG survey honesty — a measured RED is never printed GREEN nor «survived» (12-14 07:00)', () => {
  test('a probe reporting SURVEY-RED is a red receipt and the run ends failed · DEFERRED is a deferred receipt', async () => {
    const root = mkdtempSync(join(tmpdir(), 'drf-survey-'));
    try {
      const h = createDrSimHarness({ id: 'SURVEY', title: 'survey' }, join(root, 'w.json'));
      const ports = { ...h.ports, step: async (node: string, ctx: Parameters<typeof h.ports.step>[1]) => {
        if (node === 'f0-decision') return { ok: true, measurement: 'f0-decision rc=0 · SURVEY-RED: GSM HQ_DR_DECISION_HMAC missing' };
        if (node === 'f4-runtime') return { ok: true, measurement: 'f4-runtime rc=0 · DEFERRED vm hq-cloud stopped — measured at apply' };
        return h.ports.step(node, ctx);
      } };
      const r = await runDrFailoverGraph({ ports, brains: [], runsRoot: root, runId: 'SURVEY' });
      expect(r.receipts.find((x) => x.node === 'f0-decision')?.status).toBe('red');
      expect(r.receipts.find((x) => x.node === 'f4-runtime')?.status).toBe('deferred');
      expect(r.surveyRed).toEqual(['f0-decision']);
      expect(r.terminal).toBe('failed');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('DR-FAILOVER-ARG policy — fail-closed reader', () => {
  const raw = () => parse(readFileSync(resolveDrFailoverPolicyPath(), 'utf8')) as Record<string, any>;
  test('the shipped policy loads: seven classes, every signature names an allowed recipe, the last one is the catch-all', () => {
    const p = loadDrFailoverHealPolicy();
    expect(new Set(p.signatures.map((s) => s.cls))).toEqual(new Set(['env', 'credential', 'path', 'service', 'brain', 'network', 'data']));
    expect(p.signatures.at(-1)!.id).toBe('unknown');
    expect(p.brain.chain).toEqual(['codex', 'openrouter']);
    expect(p.frozen).toContain('f7-lease');
    expect(new Set(Object.values(p.recipes).map((r) => r.action))).toEqual(new Set(['retry', 'substitute', 'ledger-fix', 'service-restart', 'rewind', 'stand-down']));
  });
  test('a Claude brain in the chain is refused at load', () => {
    const r = raw(); r.brain.chain = ['codex', 'claude-acp'];
    expect(() => parseDrFailoverHealPolicy(r)).toThrow(/forbidden provider/);
  });
  test('a signature naming a recipe outside the allowed list is refused', () => {
    const r = raw(); r.signatures.unshift({ id: 'x', class: 'env', recipe: 'rm-rf', match: 'x' });
    expect(() => parseDrFailoverHealPolicy(r)).toThrow(/not an allowed recipe/);
  });
  test('a rewind outside the checkpoints is refused', () => {
    const r = raw(); r.recipes['rewind-restore'].to = 'f9-telegram';
    expect(() => parseDrFailoverHealPolicy(r)).toThrow(/checkpoint/);
  });
});

describe('DR-FAILOVER-ARG live command adapter — no ports, no run; commands come from the host CFG', () => {
  test('without ports the run is refused before any node (live waits for the crown drill approval)', async () => {
    await expect(runDrFailoverGraph({ runsRoot: mkdtempSync(join(tmpdir(), 'drf-live-')) })).rejects.toThrow(/DR-FAILOVER-LIVE-DRILL/);
  });
  test('dry-run appends --dry-run, the last stdout line is the measurement, outcome= selects decline, a missing command fails', async () => {
    const calls: string[][] = [];
    const ports = commandDrFailoverPorts({ dryRun: true, commands: { 'f0-decision': ['dr-decision-pull'], 'door:backup-tail': ['tail-now'] },
      run: (argv) => { calls.push([...argv]); return argv[0] === 'dr-decision-pull' ? { status: 0, stdout: 'verified sig\noutcome=decline\ntarget mismatch\n', stderr: '' } : { status: 0, stdout: 'ok\n', stderr: '' }; } });
    const ctx = { node: 'f0-decision', attempt: 1, runId: 'r', dryRun: true };
    expect(await ports.step('f0-decision', ctx)).toEqual({ ok: true, measurement: 'f0-decision rc=0 · target mismatch', outcome: 'decline' });
    expect(calls[0]).toEqual(['dr-decision-pull', '--dry-run']);
    expect((await ports.step('f7-lease', ctx)).ok).toBe(false);
    expect((await ports.door('backup-tail', 'service-restart', ctx)).ok).toBe(true);
    expect(ports.sleep!(300)).toBeUndefined(); // dry-run never waits
  });
  test('apply waits the real backoff through the adapter (TTL 300s ladder reaches the sleep port)', async () => {
    const slept: number[] = [];
    const ports = commandDrFailoverPorts({ dryRun: false, commands: {}, run: () => ({ status: 0, stdout: '', stderr: '' }), sleep: (sec) => { slept.push(sec); } });
    await ports.sleep!(300); await ports.sleep!(300);
    expect(slept).toEqual([300, 300]);
  });
});

describe('DR-FAILOVER-ARG sim harness sanity', () => {
  test('an unfixed permanent fault never clears by itself (the supervisor cannot cheat)', () => {
    const root = mkdtempSync(join(tmpdir(), 'drf-h-'));
    const h = createDrSimHarness({ id: 'x', title: 'x', faults: [{ node: 'f4-runtime', message: 'node v18.1 boom' }] }, join(root, 'w.json'));
    const ctx = { node: 'f4-runtime', attempt: 1, runId: 'r', dryRun: true };
    expect((h.ports.step('f4-runtime', ctx) as { ok: boolean }).ok).toBe(false);
    h.ports.substitute('runtime-pin', ctx);
    expect((h.ports.step('f4-runtime', ctx) as { ok: boolean }).ok).toBe(false);
    rmSync(root, { recursive: true, force: true });
  });
});
