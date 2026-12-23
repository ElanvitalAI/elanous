// DR-FAILOVER-DOOR — the control host's one-line cloud move door: guards · dry-run plan · token refusal · apply side effects · crown card.
import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, symlinkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { admitDrDecision } from './dr-failover.js';
import { buildDecision, crownAnswer, drFailoverDoorMain, judgeDoor, kstSec, loadDoorPolicy, type DoorObservation, type DoorPorts } from './dr-failover-door.js';
import { kst, loadDrLadderPolicy } from './dr-ladder.js';

const lp = loadDrLadderPolicy();
const dp = loadDoorPolicy();
const T0 = Math.floor(Date.now() / 1000);

function obs(over: Partial<DoorObservation> = {}): DoorObservation {
  return {
    at: T0, tailnet: true, lease: { holder: 'office-hq', generation: 16, renewAgeSec: 3600 },
    hq: { host: 'office-hq', health: false, ping: false }, standby: { host: 'standby-1', ping: false }, target: lp.promotion.cloudTarget,
    vm: { status: 'TERMINATED' }, hold: false, latest: null, ...over,
  };
}

interface World { home: string; calls: string[][]; sent: string[]; ports: DoorPorts; lines: string[]; reads: string[] }
function world(o: { renewAgo: number; alive: boolean; vm?: string; env?: Record<string, string>; cardOk?: boolean; pongOnTry?: number; pingToolError?: boolean; curlRc?: number; generation?: number | null }): World {
  const home = mkdtempSync(join(tmpdir(), 'dr-door-'));
  const cfg = join(home, 'cfg');
  mkdirSync(join(home, '.elanous-hq', 'dr', 'decisions'), { recursive: true });
  mkdirSync(cfg, { recursive: true });
  writeFileSync(join(cfg, 'config.json'), JSON.stringify({ hq: { hostName: 'control-1', standby: 'standby-1' } }));
  writeFileSync(join(home, '.elanous-hq', 'lease.json'), JSON.stringify({ holder: 'office-hq', ...(o.generation === null ? {} : { generation: o.generation ?? 16 }), renewedAt: T0 - o.renewAgo }));
  const calls: string[][] = []; const sent: string[] = []; const lines: string[] = []; const reads: string[] = [];
  const ports: DoorPorts = {
    now: () => T0, home, env: o.env ?? {},
    readText: (path) => { reads.push(path); return readFileSync(path, 'utf8'); },
    send: async (text) => { sent.push(text); return { sent: true }; },
    run: (cmd, args) => {
      calls.push([cmd, ...args]);
      if (cmd === 'tailscale' && args[0] === 'status') return { status: 0, stdout: JSON.stringify({ BackendState: 'Running', MagicDNSSuffix: 'tn.example' }), stderr: '' };
      if (cmd === 'tailscale' && args[0] === 'ping') {
        const n = calls.filter((c) => c[0] === 'tailscale' && c[1] === 'ping' && c.at(-1) === args.at(-1)).length;
        const pong = o.alive || (o.pongOnTry !== undefined && n === o.pongOnTry);
        if (pong) return { status: 0, stdout: 'pong from x', stderr: '' };
        return o.pingToolError ? { status: 1, stdout: '', stderr: 'failed to connect to local tailscaled' } : { status: 1, stdout: '', stderr: 'ping "x" timed out' };
      }
      if (cmd === 'curl') return o.alive ? { status: 0, stdout: '200', stderr: '' } : { status: o.curlRc ?? 28, stdout: '000', stderr: '' };
      if (cmd === 'gcloud' && args[2] === 'describe') return { status: 0, stdout: `${o.vm ?? 'TERMINATED'}\n`, stderr: '' };
      if (cmd === 'gcloud' && args[2] === 'start') return { status: 0, stdout: '', stderr: '' };
      if (cmd === 'python3') return { status: 0, stdout: JSON.stringify({ ok: o.cardOk !== false, messageId: 7 }), stderr: '' };
      return { status: 1, stdout: '', stderr: 'unexpected' };
    },
  };
  return { home, calls, sent, ports, lines, reads };
}
const run = (w: World, argv: string[]) => drFailoverDoorMain([...argv, '--config-dir', join(w.home, 'cfg')], w.ports, (l) => w.lines.push(l));
const starts = (w: World) => w.calls.filter((c) => c[0] === 'gcloud' && c[3] === 'start');
const decisions = (w: World) => readdirSync(join(w.home, '.elanous-hq', 'dr', 'decisions'));

describe('judgeDoor — opens only on the ladder DOWN with a stopped VM', () => {
  test('HQ dead (renewal stale · nexus ✗ · ping ✗) and VM stopped → open', () => {
    expect(judgeDoor(obs(), lp, dp).open).toBe(true);
  });
  test('the lease is still renewed → closed (no two HQs)', () => {
    const j = judgeDoor(obs({ lease: { holder: 'office-hq', generation: 16, renewAgeSec: 60 } }), lp, dp);
    expect(j.open).toBe(false);
    expect(j.guards.find((g) => g.id === 'hq-down')?.ok).toBe(false);
  });
  test('renewal stale but the HQ still pings → closed', () => {
    expect(judgeDoor(obs({ hq: { host: 'office-hq', health: false, ping: true } }), lp, dp).open).toBe(false);
  });
  test('unmeasured evidence never opens: renewal time unknown · nexus not measured · ping not measured', () => {
    expect(judgeDoor(obs({ lease: { holder: 'office-hq', generation: 16, renewAgeSec: null } }), lp, dp).open).toBe(false);
    expect(judgeDoor(obs({ hq: { host: 'office-hq', health: null, ping: false } }), lp, dp).open).toBe(false);
    expect(judgeDoor(obs({ hq: { host: 'office-hq', health: false, ping: null } }), lp, dp).open).toBe(false);
  });
  test('hold file · running VM · unreadable VM · control host off tailnet → each closes', () => {
    expect(judgeDoor(obs({ hold: true }), lp, dp).open).toBe(false);
    expect(judgeDoor(obs({ vm: { status: 'RUNNING' } }), lp, dp).open).toBe(false);
    expect(judgeDoor(obs({ vm: { status: null, why: 'denied' } }), lp, dp).open).toBe(false);
    expect(judgeDoor(obs({ tailnet: false }), lp, dp).open).toBe(false);
  });
  test('a fresh approved B_CLOUD decision for the target is reused, a stale one is not', () => {
    const fresh = { id: 'DEC-1', scenario: 'B_CLOUD', approval: 'yes', target: lp.promotion.cloudTarget, ageMin: 5, fence: { demote: 'office-hq', generation: 16 },
      universe: 'ops', source: 'live', dryRun: false };
    expect(judgeDoor(obs({ latest: fresh }), lp, dp).reuse).toBe('DEC-1');
    expect(judgeDoor(obs({ latest: { ...fresh, ageMin: dp.decisionFreshMin + 1 } }), lp, dp).reuse).toBeNull();
    expect(judgeDoor(obs({ latest: { ...fresh, scenario: 'NONE' } }), lp, dp).reuse).toBeNull();
    // r1 ③: a fence from another lease (holder or generation moved) is never reused.
    expect(judgeDoor(obs({ latest: { ...fresh, fence: { demote: 'office-hq', generation: 15 } } }), lp, dp).reuse).toBeNull();
    expect(judgeDoor(obs({ latest: { ...fresh, fence: { demote: 'standby-1', generation: 16 } } }), lp, dp).reuse).toBeNull();
    expect(judgeDoor(obs({ latest: { ...fresh, fence: null } }), lp, dp).reuse).toBeNull();
    // r2 ③: only what the VM entry admits on apply — a live ops decision that is not a dry run.
    expect(judgeDoor(obs({ latest: { ...fresh, dryRun: true } }), lp, dp).reuse).toBeNull();
    expect(judgeDoor(obs({ latest: { ...fresh, universe: 'test' } }), lp, dp).reuse).toBeNull();
    expect(judgeDoor(obs({ latest: { ...fresh, source: 'synthetic' } }), lp, dp).reuse).toBeNull();
  });
});

describe('buildDecision — what the VM startup-script and dr-promote accept', () => {
  test('B_CLOUD · ops · approval yes · fence = lease holder ⊕ generation · admitted by the VM entry', () => {
    const d = buildDecision(obs(), lp, { id: 'DEC-20261216-060000', nowSec: T0, cardId: 'cli:control-1', reason: 'test', controlHost: 'control-1' });
    expect(d).toMatchObject({ scenario: 'B_CLOUD', universe: 'ops', source: 'live', target: lp.promotion.cloudTarget, dry_run: false,
      approval: { state: 'yes', by: 'CROWN' }, fence: { demote: 'office-hq', lease_generation: 16 } });
    expect(admitDrDecision({ ...d, fence: d.fence ?? undefined }, { self: lp.promotion.cloudTarget, nowMs: T0 * 1000 + 60_000, apply: true })).toEqual({ ok: true, id: 'DEC-20261216-060000' });
  });
});

describe('start — dry-run by default · apply only with the token on a dead HQ', () => {
  test('apply without the token is refused before any probe: no decision, no VM start', async () => {
    const w = world({ renewAgo: 3600, alive: false });
    expect(await run(w, ['start', '--apply'])).toBe(3);
    expect(w.calls).toEqual([]);
    expect(decisions(w)).toEqual([]);
    expect(w.lines.join('\n')).toContain(`${dp.confirm.env}=${dp.confirm.value} is required`);
    w.ports.env[dp.confirm.env] = '';
    expect(await run(w, ['start', '--apply', '--door-policy', join(w.home, 'missing.yaml')])).toBe(3);
    expect(w.reads).toEqual([]);
    expect(w.calls).toEqual([]);
    expect(w.sent).toEqual([]);
  });
  test('empty approval allows an audited preview outside the VM decision directory', async () => {
    const w = world({ renewAgo: 3600, alive: false, env: { [dp.confirm.env]: '' } });
    expect(await run(w, ['start'])).toBe(0);
    expect(starts(w)).toEqual([]);
    expect(decisions(w)).toEqual([]);
    const dir = join(w.home, lp.paths.stateDir);
    expect(JSON.parse(readFileSync(join(dir, 'failover-preview.json'), 'utf8'))).toMatchObject({ dry_run: true, open: true });
    expect(w.sent[0]).toContain('no VM start requested');
    for (const file of [dp.files.doorLedger, 'ledger.jsonl']) {
      expect(JSON.parse(readFileSync(join(dir, file), 'utf8'))).toMatchObject({ action: 'dry-run', telegram: true });
    }
  });
  test('unreadable latest decision blocks apply without replacing evidence', async () => {
    const w = world({ renewAgo: 3600, alive: false, env: { [dp.confirm.env]: dp.confirm.value } });
    const path = join(w.home, lp.paths.decisionsDir, 'bad.json');
    writeFileSync(path, '{');
    expect(await run(w, ['start', '--apply'])).toBe(3);
    expect(w.lines.join(' ')).toContain('STOP decision-readable');
    expect(starts(w)).toEqual([]);
    expect(decisions(w)).toEqual(['bad.json']);
  });
  test('either unwritable ledger leaves a failure in the other before approval publication', async () => {
    for (const [bad, good] of [[dp.files.doorLedger, 'ledger.jsonl'], ['ledger.jsonl', dp.files.doorLedger]] as const) {
      const w = world({ renewAgo: 3600, alive: false, env: { [dp.confirm.env]: dp.confirm.value } });
      const dir = join(w.home, lp.paths.stateDir);
      mkdirSync(join(dir, bad));
      expect(await run(w, ['start', '--apply'])).toBe(1);
      expect(readFileSync(join(dir, good), 'utf8')).toContain('"action":"ledger-failed"');
      expect(w.sent[0]).toContain('ledger write failed');
      expect(starts(w)).toEqual([]);
      expect(decisions(w)).toEqual([]);
    }
  });
  test('installed wrapper enters the repository tree from an unrelated working directory', () => {
    const w = world({ renewAgo: 3600, alive: false });
    const root = join(import.meta.dir, '../..');
    const hq = join(w.home, 'monad-agent', 'src', 'hq');
    mkdirSync(hq, { recursive: true });
    symlinkSync(join(root, 'src/hq/dr-failover-door.ts'), join(hq, 'dr-failover-door.ts'));
    const result = Bun.spawnSync([join(root, 'bin/hq-failover'), 'start', '--apply'], {
      cwd: w.home, env: { HOME: w.home, PATH: process.env.PATH, [dp.confirm.env]: '' },
    });
    expect(result.exitCode).toBe(3);
    expect(result.stdout.toString()).toContain('apply refused');
  });
  test('apply with the token on a living HQ is refused (no decision · no start)', async () => {
    const w = world({ renewAgo: 60, alive: true, env: { [dp.confirm.env]: dp.confirm.value } });
    expect(await run(w, ['start', '--apply'])).toBe(3);
    expect(starts(w)).toEqual([]);
    expect(decisions(w)).toEqual([]);
  });
  test('apply with the token on a dead HQ: one decision · one VM start · door ledger · DR telegram', async () => {
    const w = world({ renewAgo: 3600, alive: false, env: { [dp.confirm.env]: dp.confirm.value } });
    expect(await run(w, ['start', '--apply', '--reason', 'office power loss'])).toBe(0);
    expect(starts(w)).toHaveLength(1);
    const files = decisions(w);
    expect(files).toHaveLength(1);
    const d = JSON.parse(readFileSync(join(w.home, '.elanous-hq', 'dr', 'decisions', files[0]!), 'utf8'));
    expect(d).toMatchObject({ scenario: 'B_CLOUD', approval: { state: 'yes', card_id: 'cli:control-1' }, fence: { lease_generation: 16 } });
    expect(readFileSync(join(w.home, '.elanous-hq', 'dr', dp.files.doorLedger), 'utf8')).toContain('"action":"started"');
    expect(w.sent.join('\n')).toContain('Cloud HQ move started');
    expect(await run(w, ['start', '--apply'])).toBe(4);
    expect(starts(w)).toHaveLength(1);
    w.ports.now = () => T0 + dp.startRetrySec;
    expect(await run(w, ['start', '--apply'])).toBe(0);
    expect(decisions(w)).toHaveLength(1);
  });
});

describe('crown card — the DR bot YES is the other signature', () => {
  test('crownAnswer reads the last live answer for that card only', () => {
    const rows = [
      { event: 'card-sent', id: 'FOV-1' }, { event: 'crown-answer', id: 'FOV-0', answer: 'yes' },
      { event: 'crown-answer', id: 'FOV-1', answer: 'yes', sim: true }, { event: 'crown-answer', id: 'FOV-1', answer: 'no' },
    ].map((r) => JSON.stringify(r)).join('\n');
    expect(crownAnswer(rows, 'FOV-1')).toBe('no');
    expect(crownAnswer(rows, 'FOV-2')).toBeNull();
    expect(crownAnswer(`${JSON.stringify({ event: 'crown-answer', id: 'FOV-3', answer: 'yes', sim: true })}\n`, 'FOV-3')).toBeNull();
  });
  test('request on a living HQ sends no card', async () => {
    const w = world({ renewAgo: 60, alive: true });
    expect(await run(w, ['request', '--reason', 'x'])).toBe(3);
    expect(w.calls.some((c) => c[0] === 'python3')).toBe(false);
  });
  test('request → YES → tick applies without the typed token; NO → declined; nothing → pending', async () => {
    const w = world({ renewAgo: 3600, alive: false });
    expect(await run(w, ['request', '--reason', 'office dark'])).toBe(0);
    const req = JSON.parse(readFileSync(join(w.home, '.elanous-hq', 'dr', dp.files.request), 'utf8')) as { id: string };
    expect(await run(w, ['tick'])).toBe(0);
    expect(starts(w)).toEqual([]);
    writeFileSync(join(w.home, '.elanous-hq', 'dr', dp.files.crownAnswers), `${JSON.stringify({ at: kst(T0).full, event: 'crown-answer', id: req.id, answer: 'yes', sim: false })}\n`);
    expect(await run(w, ['tick'])).toBe(0);
    expect(starts(w)).toHaveLength(1);
    expect(existsSync(join(w.home, '.elanous-hq', 'dr', `failover-request.${req.id}.applied.json`))).toBe(true);
    const d = JSON.parse(readFileSync(join(w.home, '.elanous-hq', 'dr', 'decisions', decisions(w)[0]!), 'utf8'));
    expect(d.approval.card_id).toBe(`tg-dr:${req.id}`);

    const w2 = world({ renewAgo: 3600, alive: false });
    expect(await run(w2, ['request', '--reason', 'x'])).toBe(0);
    const r2 = JSON.parse(readFileSync(join(w2.home, '.elanous-hq', 'dr', dp.files.request), 'utf8')) as { id: string };
    writeFileSync(join(w2.home, '.elanous-hq', 'dr', dp.files.crownAnswers), `${JSON.stringify({ at: kst(T0).full, event: 'crown-answer', id: r2.id, answer: 'no' })}\n`);
    expect(await run(w2, ['tick'])).toBe(0);
    expect(starts(w2)).toEqual([]);
    expect(existsSync(join(w2.home, '.elanous-hq', 'dr', `failover-request.${r2.id}.declined.json`))).toBe(true);
  });
});

describe('cancel — stand-down before the VM acts', () => {
  test('a NONE decision becomes the newest and the pending card closes · no VM call', async () => {
    const w = world({ renewAgo: 3600, alive: false });
    expect(await run(w, ['request', '--reason', 'x'])).toBe(0);
    const before = w.calls.length;
    expect(await run(w, ['cancel', '--reason', 'office back'])).toBe(0);
    expect(w.calls.slice(before).filter((c) => c[0] === 'gcloud')).toEqual([]);
    const files = decisions(w);
    expect(files).toHaveLength(1);
    const d = JSON.parse(readFileSync(join(w.home, '.elanous-hq', 'dr', 'decisions', files[0]!), 'utf8'));
    expect(d).toMatchObject({ scenario: 'NONE', approval: { state: 'no' }, dry_run: true, fence: null });
    expect(existsSync(join(w.home, '.elanous-hq', 'dr', dp.files.request))).toBe(false);
    expect(await run(w, ['cancel'])).toBe(2);
  });
});

describe('review r1 (12-16) — fail closed on thin evidence and late answers', () => {
  test('one pong among the ping tries keeps the door closed (a lost packet never opens it)', async () => {
    const w = world({ renewAgo: 3600, alive: false, pongOnTry: dp.hqPingAttempts, env: { [dp.confirm.env]: dp.confirm.value } });
    expect(await run(w, ['start', '--apply'])).toBe(3);
    expect(starts(w)).toEqual([]);
  });
  test('a YES stamped after the request expired is no answer: the tick expires it and nothing starts', async () => {
    const w = world({ renewAgo: 3600, alive: false });
    expect(await run(w, ['request', '--reason', 'x'])).toBe(0);
    const req = JSON.parse(readFileSync(join(w.home, '.elanous-hq', 'dr', dp.files.request), 'utf8')) as { id: string; expiresAt: number };
    writeFileSync(join(w.home, '.elanous-hq', 'dr', dp.files.crownAnswers), `${JSON.stringify({ at: kst(req.expiresAt + 60).full, event: 'crown-answer', id: req.id, answer: 'yes' })}\n`);
    w.ports.now = () => req.expiresAt + 120;
    expect(await run(w, ['tick'])).toBe(0);
    expect(starts(w)).toEqual([]);
    expect(existsSync(join(w.home, '.elanous-hq', 'dr', `failover-request.${req.id}.expired.json`))).toBe(true);
    expect(crownAnswer(`${JSON.stringify({ event: 'crown-answer', id: 'FOV-9', answer: 'yes' })}\n`, 'FOV-9', T0)).toBeNull();
    expect(kstSec(kst(T0).full)).toBe(T0);
  });
  test('the NO notice says whether the hold file is really there', async () => {
    const w = world({ renewAgo: 3600, alive: false });
    expect(await run(w, ['request', '--reason', 'x'])).toBe(0);
    const req = JSON.parse(readFileSync(join(w.home, '.elanous-hq', 'dr', dp.files.request), 'utf8')) as { id: string };
    writeFileSync(join(w.home, '.elanous-hq', 'dr', dp.files.crownAnswers), `${JSON.stringify({ at: kst(T0).full, event: 'crown-answer', id: req.id, answer: 'no' })}\n`);
    expect(await run(w, ['tick'])).toBe(0);
    expect(w.sent.at(-1)).toContain('hold file absent');
  });
});

describe('review r1 (12-16) — one door action at a time · consumed requests · old approvals', () => {
  const lockPath = (w: World) => join(w.home, '.elanous-hq', 'dr', 'failover-door.lock');
  test('r5 transition: an old build\'s lock file (failover-door.lock) makes every new-door action busy — nothing done, the file is left alone', async () => {
    const w = world({ renewAgo: 3600, alive: false, env: { [dp.confirm.env]: dp.confirm.value } });
    mkdirSync(join(w.home, '.elanous-hq', 'dr'), { recursive: true });
    writeFileSync(lockPath(w), JSON.stringify({ pid: 1, what: 'tick' }));
    expect(await run(w, ['start', '--apply'])).toBe(4);
    expect(await run(w, ['tick'])).toBe(4);
    expect(await run(w, ['cancel', '--reason', 'x'])).toBe(4);
    expect(starts(w)).toEqual([]);
    expect(decisions(w)).toEqual([]);
    expect(existsSync(lockPath(w))).toBe(true);
    expect(w.lines.join('\n')).toContain('legacy lock present');
  });
  test('concurrent applies race (Promise.all): exactly one decision and one VM start, the other answers busy', async () => {
    const w = world({ renewAgo: 3600, alive: false, env: { [dp.confirm.env]: dp.confirm.value } });
    const rcs = (await Promise.all([run(w, ['start', '--apply']), run(w, ['start', '--apply']), run(w, ['start', '--apply'])])).sort();
    expect(rcs).toEqual([0, 4, 4]);
    expect(starts(w)).toHaveLength(1);
    expect(decisions(w)).toHaveLength(1);
  });
  test('tick and cancel racing on a YES (Promise.all): never both — either one start and a busy cancel, or a cancel and no start', async () => {
    for (const order of [['tick', 'cancel'], ['cancel', 'tick']] as const) {
      const w = world({ renewAgo: 3600, alive: false });
      expect(await run(w, ['request', '--reason', 'x'])).toBe(0);
      const req = JSON.parse(readFileSync(join(w.home, '.elanous-hq', 'dr', dp.files.request), 'utf8')) as { id: string };
      writeFileSync(join(w.home, '.elanous-hq', 'dr', dp.files.crownAnswers), `${JSON.stringify({ at: kst(T0).full, event: 'crown-answer', id: req.id, answer: 'yes' })}\n`);
      const argv = (k: string) => k === 'tick' ? ['tick'] : ['cancel', '--reason', 'race'];
      const [a, b] = await Promise.all([run(w, argv(order[0])), run(w, argv(order[1]))]);
      const rc = { [order[0]]: a, [order[1]]: b } as Record<string, number>;
      expect([rc.tick, rc.cancel].filter((x) => x === 4)).toHaveLength(1);
      if (rc.cancel === 0) expect(starts(w)).toEqual([]);
      else expect(starts(w)).toHaveLength(1);
      expect(await run(w, ['tick'])).toBe(0);
      expect(starts(w).length).toBeLessThanOrEqual(1);
    }
  });
  test('cancel before the tick: a YES on a cancelled request starts nothing', async () => {
    const w = world({ renewAgo: 3600, alive: false });
    expect(await run(w, ['request', '--reason', 'x'])).toBe(0);
    const req = JSON.parse(readFileSync(join(w.home, '.elanous-hq', 'dr', dp.files.request), 'utf8')) as { id: string };
    writeFileSync(join(w.home, '.elanous-hq', 'dr', dp.files.crownAnswers), `${JSON.stringify({ at: kst(T0).full, event: 'crown-answer', id: req.id, answer: 'yes' })}\n`);
    expect(await run(w, ['cancel', '--reason', 'office back'])).toBe(0);
    expect(await run(w, ['tick'])).toBe(0);
    expect(starts(w)).toEqual([]);
  });
  test('one YES runs once: the second tick finds the request consumed', async () => {
    const w = world({ renewAgo: 3600, alive: false });
    expect(await run(w, ['request', '--reason', 'x'])).toBe(0);
    const req = JSON.parse(readFileSync(join(w.home, '.elanous-hq', 'dr', dp.files.request), 'utf8')) as { id: string };
    writeFileSync(join(w.home, '.elanous-hq', 'dr', dp.files.crownAnswers), `${JSON.stringify({ at: kst(T0).full, event: 'crown-answer', id: req.id, answer: 'yes' })}\n`);
    expect(await run(w, ['tick'])).toBe(0);
    expect(await run(w, ['tick'])).toBe(0);
    expect(starts(w)).toHaveLength(1);
    expect(decisions(w)).toHaveLength(1);
  });
  test('r3 ②: expiry is judged first — even an in-time YES seen at or after expiry moves nothing', async () => {
    const w = world({ renewAgo: 3600, alive: false });
    expect(await run(w, ['request', '--reason', 'x'])).toBe(0);
    const req = JSON.parse(readFileSync(join(w.home, '.elanous-hq', 'dr', dp.files.request), 'utf8')) as { id: string; expiresAt: number };
    writeFileSync(join(w.home, '.elanous-hq', 'dr', dp.files.crownAnswers), `${JSON.stringify({ at: kst(T0).full, event: 'crown-answer', id: req.id, answer: 'yes' })}\n`);
    w.ports.now = () => req.expiresAt;
    expect(await run(w, ['tick'])).toBe(0);
    expect(starts(w)).toEqual([]);
    expect(existsSync(join(w.home, '.elanous-hq', 'dr', `failover-request.${req.id}.expired.json`))).toBe(true);
  });
});

describe('review r2 excerpt (12-16) — tool errors are not death · valid generation · the card approves one fence · unique cards', () => {
  test('a probe tool error (tailscaled down · curl DNS failure) is «not measured» and keeps the door closed', async () => {
    for (const w of [world({ renewAgo: 3600, alive: false, pingToolError: true, env: { [dp.confirm.env]: dp.confirm.value } }),
      world({ renewAgo: 3600, alive: false, curlRc: 6, env: { [dp.confirm.env]: dp.confirm.value } })]) {
      expect(await run(w, ['start', '--apply'])).toBe(3);
      expect(starts(w)).toEqual([]);
      expect(decisions(w)).toEqual([]);
    }
    const ok = world({ renewAgo: 3600, alive: false, curlRc: 7, env: { [dp.confirm.env]: dp.confirm.value } });
    expect(await run(ok, ['start', '--apply'])).toBe(0);   // refused connection = measured «nexus down»
  });
  test('a lease without a valid generation never opens the door (no fence to write)', async () => {
    const w = world({ renewAgo: 3600, alive: false, generation: null, env: { [dp.confirm.env]: dp.confirm.value } });
    expect(await run(w, ['start', '--apply'])).toBe(3);
    expect(starts(w)).toEqual([]);
    expect(w.lines.join('\n')).toContain('generation missing or invalid');
  });
  test('a YES approves the fence on the card: if the lease moved since, the tick refuses and starts nothing', async () => {
    const w = world({ renewAgo: 3600, alive: false });
    expect(await run(w, ['request', '--reason', 'x'])).toBe(0);
    const req = JSON.parse(readFileSync(join(w.home, '.elanous-hq', 'dr', dp.files.request), 'utf8')) as { id: string };
    writeFileSync(join(w.home, '.elanous-hq', 'lease.json'), JSON.stringify({ holder: 'office-hq', generation: 17, renewedAt: T0 - 3600 }));
    writeFileSync(join(w.home, '.elanous-hq', 'dr', dp.files.crownAnswers), `${JSON.stringify({ at: kst(T0).full, event: 'crown-answer', id: req.id, answer: 'yes' })}\n`);
    expect(await run(w, ['tick'])).toBe(3);
    expect(starts(w)).toEqual([]);
    expect(decisions(w)).toEqual([]);
    expect(existsSync(join(w.home, '.elanous-hq', 'dr', `failover-request.${req.id}.refused.json`))).toBe(true);
  });
  test('card ids are unique per request: request · cancel · request in the same second — the old YES does not move the new one', async () => {
    const w = world({ renewAgo: 3600, alive: false });
    expect(await run(w, ['request', '--reason', 'a'])).toBe(0);
    const first = JSON.parse(readFileSync(join(w.home, '.elanous-hq', 'dr', dp.files.request), 'utf8')) as { id: string };
    expect(await run(w, ['cancel', '--reason', 'b'])).toBe(0);
    expect(await run(w, ['request', '--reason', 'c'])).toBe(0);
    const second = JSON.parse(readFileSync(join(w.home, '.elanous-hq', 'dr', dp.files.request), 'utf8')) as { id: string };
    expect(second.id).not.toBe(first.id);
    writeFileSync(join(w.home, '.elanous-hq', 'dr', dp.files.crownAnswers), `${JSON.stringify({ at: kst(T0).full, event: 'crown-answer', id: first.id, answer: 'yes' })}\n`);
    expect(await run(w, ['tick'])).toBe(0);
    expect(starts(w)).toEqual([]);
  });
});

describe('review r4 (12-16) — the door lock is an OS lock: no reclaim, no rename/unlink window, real separate processes', () => {
  const FIXTURE = join(import.meta.dir, 'dr-failover-door.test-fixture.ts');
  const lockDb = (home: string) => join(home, '.elanous-hq', 'dr', 'failover-door.lock.db');
  const spawnDoor = (home: string, argv: string[], env: Record<string, string> = {}) =>
    Bun.spawn([process.execPath, FIXTURE, ...argv], { env: { ...process.env, DOOR_HOME: home, ...env }, stdout: 'pipe', stderr: 'pipe' });
  const rcOf = async (p: ReturnType<typeof spawnDoor>) => { const out = await new Response(p.stdout).text(); await p.exited; return Number(/rc=(\d+)/.exec(out)?.[1] ?? -1); };
  const fileCalls = (home: string) => { try { return readFileSync(join(home, 'calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { argv: string[] }); } catch { return []; } };
  const fileStarts = (home: string) => fileCalls(home).filter((c) => c.argv[0] === 'gcloud' && c.argv[3] === 'start');
  const ledgerRows = (home: string) => { try { return readFileSync(join(home, '.elanous-hq', 'dr', dp.files.doorLedger), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { action: string }); } catch { return []; } };

  test('fresh tick and watch processes report the persisted decision and ledger without replay', async () => {
    const w = world({ renewAgo: 3600, alive: false });
    expect(await rcOf(spawnDoor(w.home, ['start', '--apply'], { [dp.confirm.env]: dp.confirm.value }))).toBe(0);
    const id = decisions(w)[0]!.slice(0, -5);
    for (const command of ['tick', 'watch']) {
      const child = spawnDoor(w.home, [command]);
      expect(await new Response(child.stdout).text()).toContain(`decision ${id} · ledger started`);
      expect(await child.exited).toBe(0);
    }
    expect(fileStarts(w.home)).toHaveLength(1);
  });

  test('a held lock (another connection) answers busy and touches nothing; released, the same apply runs', async () => {
    const w = world({ renewAgo: 3600, alive: false, env: { [dp.confirm.env]: dp.confirm.value } });
    mkdirSync(join(w.home, '.elanous-hq', 'dr'), { recursive: true });
    const holder = new Database(lockDb(w.home), { create: true });
    holder.exec('BEGIN EXCLUSIVE');
    expect(await run(w, ['start', '--apply'])).toBe(4);
    expect(starts(w)).toEqual([]);
    expect(decisions(w)).toEqual([]);
    holder.exec('COMMIT'); holder.close();
    expect(await run(w, ['start', '--apply'])).toBe(0);
    expect(starts(w)).toHaveLength(1);
    expect(existsSync(lockDb(w.home))).toBe(true);   // the lock file is never moved or deleted
  });

  test('separate process: a holder blocks the door; killed (-9), the kernel releases its lock and the door runs — no reclaim step', async () => {
    const w = world({ renewAgo: 3600, alive: false, env: { [dp.confirm.env]: dp.confirm.value } });
    mkdirSync(join(w.home, '.elanous-hq', 'dr'), { recursive: true });
    const child = Bun.spawn([process.execPath, '-e',
      `const {Database}=require('bun:sqlite');const d=new Database(${JSON.stringify(lockDb(w.home))},{create:true});d.exec('BEGIN EXCLUSIVE');console.log('LOCKED');setInterval(()=>{},1000);`],
      { stdout: 'pipe', stderr: 'pipe' });
    const reader = child.stdout.getReader();
    let seen = '';
    while (!seen.includes('LOCKED')) { const { value, done } = await reader.read(); if (done) break; seen += new TextDecoder().decode(value); }
    expect(seen).toContain('LOCKED');
    expect(await run(w, ['start', '--apply'])).toBe(4);
    expect(starts(w)).toEqual([]);
    child.kill(9); await child.exited;
    expect(await run(w, ['start', '--apply'])).toBe(0);
    expect(starts(w)).toHaveLength(1);
  }, 30_000);

  test('three separate processes race start --apply: never two decisions, every VM start comes from a run that held the lock', async () => {
    const w = world({ renewAgo: 3600, alive: false });
    const env = { [dp.confirm.env]: dp.confirm.value, DOOR_HOLD_MS: '3000' };
    const rcs = (await Promise.all([0, 1, 2].map(() => rcOf(spawnDoor(w.home, ['start', '--apply'], env))))).sort();
    expect(rcs.every((r) => r === 0 || r === 4)).toBe(true);
    expect(rcs).toContain(4);                                    // they overlapped: the lock turned someone away
    expect(decisions(w)).toHaveLength(1);                         // one move · one decision
    expect(fileStarts(w.home)).toHaveLength(1);
    expect(ledgerRows(w.home).filter((r) => r.action === 'started')).toHaveLength(rcs.filter((r) => r === 0).length);
  }, 30_000);

  test('three separate processes: tick · tick · cancel race on one YES — a start never follows a cancel, and the YES starts at most once', async () => {
    for (let round = 0; round < 3; round++) {
      const w = world({ renewAgo: 3600, alive: false });
      expect(await run(w, ['request', '--reason', 'race'])).toBe(0);
      const req = JSON.parse(readFileSync(join(w.home, '.elanous-hq', 'dr', dp.files.request), 'utf8')) as { id: string };
      writeFileSync(join(w.home, '.elanous-hq', 'dr', dp.files.crownAnswers), `${JSON.stringify({ at: kst(Math.floor(Date.now() / 1000)).full, event: 'crown-answer', id: req.id, answer: 'yes' })}\n`);
      const env = { DOOR_HOLD_MS: '1500' };
      const [t1, t2, c] = await Promise.all([rcOf(spawnDoor(w.home, ['tick'], env)), rcOf(spawnDoor(w.home, ['tick'], env)), rcOf(spawnDoor(w.home, ['cancel', '--reason', 'race'], env))]);
      expect([0, 3, 4]).toContain(t1);
      expect([0, 3, 4]).toContain(t2);
      expect([0, 4]).toContain(c);
      const actions = ledgerRows(w.home).map((r) => r.action);
      const cancelled = actions.indexOf('cancelled');
      const started = actions.indexOf('started');
      if (cancelled >= 0 && started >= 0) expect(started).toBeLessThan(cancelled);   // a cancel may follow a start, never precede it
      expect(fileStarts(w.home).length).toBeLessThanOrEqual(1);
      expect(await rcOf(spawnDoor(w.home, ['tick']))).toBe(0);
      expect(fileStarts(w.home).length).toBeLessThanOrEqual(1);
    }
  }, 60_000);
});

describe('review r4 excerpt (12-16) — a NO before expiry whose first tick runs after expiry', () => {
  test('the tick closes it as expired · nothing starts · the door never creates or removes the hold (the card poller owns it) · a later apply is refused while the hold stands', async () => {
    const w = world({ renewAgo: 3600, alive: false, env: { [dp.confirm.env]: dp.confirm.value } });
    expect(await run(w, ['request', '--reason', 'x'])).toBe(0);
    const req = JSON.parse(readFileSync(join(w.home, '.elanous-hq', 'dr', dp.files.request), 'utf8')) as { id: string; expiresAt: number };
    writeFileSync(join(w.home, '.elanous-hq', 'dr', dp.files.crownAnswers), `${JSON.stringify({ at: kst(T0 + 60).full, event: 'crown-answer', id: req.id, answer: 'no' })}\n`);
    // The DR bot poller (dr-tg.py) writes the hold on a live NO — simulated here; the door must leave it exactly as it is.
    const hold = join(w.home, lp.paths.hold);
    writeFileSync(hold, JSON.stringify({ by: 'CROWN', card: req.id }));
    w.ports.now = () => req.expiresAt + 30;
    expect(await run(w, ['tick'])).toBe(0);
    expect(starts(w)).toEqual([]);
    expect(existsSync(join(w.home, '.elanous-hq', 'dr', `failover-request.${req.id}.expired.json`))).toBe(true);
    expect(readFileSync(hold, 'utf8')).toBe(JSON.stringify({ by: 'CROWN', card: req.id }));
    expect(await run(w, ['start', '--apply'])).toBe(3);   // the hold vetoes the typed door too
    expect(starts(w)).toEqual([]);
    expect(w.lines.join('\n')).toContain('hold file present');
  });
});

describe('DR-REQUEST-EVIDENCE-KEPT — malformed and empty request evidence', () => {
  test('two malformed request files in the same second retain separate quarantined evidence', async () => {
    const w = world({ renewAgo: 3600, alive: false });
    const drDir = join(w.home, '.elanous-hq', 'dr');
    const reqPath = join(drDir, dp.files.request);

    writeFileSync(reqPath, '{bad-json-1');
    expect(await run(w, ['tick'])).toBe(1);
    writeFileSync(reqPath, '{bad-json-2');
    expect(await run(w, ['tick'])).toBe(1);

    const quarantined = readdirSync(drDir).filter((f) => f.startsWith('failover-request.unreadable-')).sort();
    expect(quarantined.length).toBe(2);
    expect(quarantined.map((f) => readFileSync(join(drDir, f), 'utf8')).sort()).toEqual(['{bad-json-1', '{bad-json-2']);
    expect(existsSync(reqPath)).toBe(false);
    expect(starts(w)).toEqual([]);
    expect(w.sent.length).toBe(2);
    const ledger = readFileSync(join(drDir, dp.files.doorLedger), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { action?: string });
    expect(ledger.filter((r) => r.action === 'request-unreadable').length).toBe(2);
  });

  test('empty requests {} and [] are quarantined, logged, and alerted with exit code 1 and no failover', async () => {
    for (const payload of ['{}', '[]']) {
      const w = world({ renewAgo: 3600, alive: false });
      const drDir = join(w.home, '.elanous-hq', 'dr');
      const reqPath = join(drDir, dp.files.request);

      writeFileSync(reqPath, payload);
      expect(await run(w, ['tick'])).toBe(1);

      const quarantined = readdirSync(drDir).filter((f) => f.startsWith('failover-request.unreadable-'));
      expect(quarantined.length).toBe(1);
      expect(readFileSync(join(drDir, quarantined[0]!), 'utf8')).toBe(payload);
      expect(existsSync(reqPath)).toBe(false);
      expect(starts(w)).toEqual([]);
      expect(decisions(w)).toEqual([]);
      expect(w.sent.length).toBe(1);
      expect(w.sent[0]).toContain('unreadable');
      const ledger = readFileSync(join(drDir, dp.files.doorLedger), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { action?: string; setAside?: string });
      expect(ledger.filter((r) => r.action === 'request-unreadable').length).toBe(1);
      expect(ledger[0]?.setAside).toBe(quarantined[0]);
    }
  });
});
