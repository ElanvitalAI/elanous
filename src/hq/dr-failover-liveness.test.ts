// DR-TRIGGER-LIVENESS-DAILY — `hq-failover liveness`: nine read-only rings · one scene per broken ring · unmeasured is never green ·
// all green = ledger row only (no card) · never a decision, a request or a VM start.
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { doorContext, type DoorPorts } from './dr-failover-door.js';
import { drLivenessMain, type GetMe } from './dr-failover-liveness.js';
import { kst, loadDrLadderPolicy } from './dr-ladder.js';

const lp = loadDrLadderPolicy();
const T = Math.floor(Date.now() / 1000);
const iso = (secAgo: number) => new Date((T - secAgo) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

interface Break {
  ladderAgeMin?: number; ladderProbes?: string; pollerInactive?: boolean; getMeFails?: boolean; vm?: string; hold?: boolean;
  goldenAgeH?: number; tailAgeMin?: number; credAgeMin?: number; standbyViewMin?: number; tailnetPeers?: string[]; noSystemctl?: boolean; noGcloud?: boolean;
}

function world(b: Break = {}) {
  const home = mkdtempSync(join(tmpdir(), 'dr-live-'));
  const cfg = join(home, 'cfg'); const dr = join(home, '.elanous-hq', 'dr');
  mkdirSync(join(dr, 'decisions'), { recursive: true }); mkdirSync(cfg, { recursive: true });
  writeFileSync(join(cfg, 'config.json'), JSON.stringify({ hq: { hostName: 'control-1', standby: 'standby-1' } }));
  writeFileSync(join(home, '.elanous-hq', 'lease.json'), JSON.stringify({ holder: 'office-hq', generation: 16, renewedAt: T - 30 }));
  if (b.hold) writeFileSync(join(dr, 'hold'), '{}\n');
  writeFileSync(join(dr, 'ledger.jsonl'), [
    JSON.stringify({ at: kst(T - 3600).full, source: 'live', runner: 'graph', obs: { hq: { host: 'office-hq' } } }),
    JSON.stringify({ at: kst(T - (b.ladderAgeMin ?? 3) * 60).full, source: 'live', runner: 'graph',
      obs: { hq: { host: b.ladderProbes ?? 'office-hq' }, standby: { ping: true, viewAgeSec: (b.standbyViewMin ?? 5) * 60 } } }),
    JSON.stringify({ at: kst(T).full, source: 'live', runner: 'crown-button', decision: 'x' }),   // not a ladder row
  ].join('\n') + '\n');
  const calls: string[][] = []; const sent: string[] = [];
  const peers = (b.tailnetPeers ?? [`${lp.promotion.cloudTarget}`, `${lp.promotion.cloudTarget}-w1`, 'office-hq'])
    .reduce<Record<string, unknown>>((acc, n, i) => { acc[`k${i}`] = { HostName: n, DNSName: `${n}.tn.example.`, Online: false, Created: new Date(Date.UTC(2026, 11, 1 + i)).toISOString() }; return acc; }, {});
  const ports: DoorPorts = {
    now: () => T, home, env: {},
    readText: (path) => readFileSync(path, 'utf8'),
    send: async (text) => { sent.push(text); return { sent: true }; },
    run: (cmd, args) => {
      calls.push([cmd, ...args]);
      if (cmd === 'tailscale' && args[0] === 'status') return { status: 0, stdout: JSON.stringify({ BackendState: 'Running', MagicDNSSuffix: 'tn.example', Peer: peers }), stderr: '' };
      if (cmd === 'tailscale' && args[0] === 'ping') return { status: 0, stdout: 'pong', stderr: '' };
      if (cmd === 'curl') return { status: 0, stdout: '200', stderr: '' };
      if (cmd === 'systemctl') return b.noSystemctl ? { status: 127, stdout: '', stderr: 'not found' } : b.pollerInactive ? { status: 3, stdout: 'inactive\n', stderr: '' } : { status: 0, stdout: 'active\n', stderr: '' };
      if (cmd === 'gcloud' && b.noGcloud) return { status: 1, stdout: '', stderr: 'denied' };
      if (cmd === 'gcloud' && args[1] === 'instances' && args[2] === 'describe') return { status: 0, stdout: `${b.vm ?? 'TERMINATED'}\n`, stderr: '' };
      if (cmd === 'gcloud' && args[1] === 'images') return { status: 0, stdout: `elanous-hq-golden-x\t${iso((b.goldenAgeH ?? 7) * 3600)}\n`, stderr: '' };
      if (cmd === 'gcloud' && args[0] === 'storage' && args[1] === 'cat') return { status: 0, stdout: JSON.stringify({ full_at: iso(10 * 3600), incr_at: iso(2 * 3600), tail_at: iso((b.tailAgeMin ?? 15) * 60) }), stderr: '' };
      if (cmd === 'gcloud' && args[0] === 'storage' && args[1] === 'ls') return { status: 0, stdout: `      4096  ${iso(5 * 3600)}  gs://b/old\n      4096  ${iso((b.credAgeMin ?? 20) * 60)}  gs://b/new\nTOTAL: 2 objects\n`, stderr: '' };
      return { status: 1, stdout: '', stderr: 'unexpected' };
    },
  };
  const getMe: GetMe = async () => (b.getMeFails ? { ok: false, why: 'telegram 401 Unauthorized' } : { ok: true });
  const lines: string[] = [];
  const { c, configDir, observe } = doorContext(['--config-dir', cfg], ports, (l) => lines.push(l));
  const run = (argv: string[] = ['liveness']) => drLivenessMain(argv, c, configDir, observe, getMe);
  return { home, calls, sent, lines, run, dr };
}

const report = (w: ReturnType<typeof world>) => JSON.parse(readFileSync(join(w.dr, 'liveness.jsonl'), 'utf8').trim().split('\n').at(-1)!);

describe('liveness — all green', () => {
  test('nine rings ok · rc 0 · no card · one ledger row · nothing written or started', async () => {
    const w = world();
    expect(await w.run()).toBe(0);
    const r = report(w);
    expect(r.rings.map((x: { id: string }) => x.id)).toEqual(['ladder-fresh', 'ladder-probes-holder', 'bot-poller', 'door-dry-run', 'golden', 'backup', 'cred-bundle', 'standby-view', 'tailnet-name']);
    expect(r.rings.filter((x: { state: string }) => x.state !== 'ok')).toEqual([]);
    expect(w.sent).toEqual([]);
    expect(r.card).toBeNull();
    expect(w.lines).toEqual([r.summary]);
    expect(w.lines[0]).toContain('9/9 ok');
    expect(readdirSync(join(w.dr, 'decisions'))).toEqual([]);
    expect(existsSync(join(w.dr, 'failover-request.json'))).toBe(false);
    expect(w.calls.some((c) => c[0] === 'gcloud' && c[3] === 'start')).toBe(false);
    expect(w.calls.some((c) => c[0] === 'python3')).toBe(false);
  });
  test('--json prints the report', async () => {
    const w = world();
    await w.run(['liveness', '--json']);
    expect(JSON.parse(w.lines.join('\n')).ok).toBe(true);
  });
});

describe('liveness — one scene per broken ring', () => {
  const scenes: [string, Break][] = [
    ['ladder-fresh', { ladderAgeMin: 40 }],
    ['ladder-probes-holder', { ladderProbes: lp.promotion.cloudTarget }],   // the 12-14 45h shape
    ['bot-poller', { pollerInactive: true }],
    ['bot-poller', { getMeFails: true }],
    ['door-dry-run', { hold: true }],
    ['door-dry-run', { vm: 'RUNNING' }],
    ['golden', { goldenAgeH: 50 }],
    ['backup', { tailAgeMin: 90 }],
    ['cred-bundle', { credAgeMin: 180 }],
    ['standby-view', { standbyViewMin: 90 }],
    ['tailnet-name', { tailnetPeers: [lp.promotion.cloudTarget, `${lp.promotion.cloudTarget}-stage-1797381052-71863`, `${lp.promotion.cloudTarget}-w1`] }],
  ];
  for (const [ring, b] of scenes) {
    test(`${ring} ← ${JSON.stringify(b)}`, async () => {
      const w = world(b);
      expect(await w.run()).toBe(1);
      const r = report(w);
      expect(r.broken).toEqual([ring]);
      expect(w.sent.length).toBe(1);
      expect(w.sent[0]).toContain(ring);
      expect(r.card).toEqual({ sent: true });
    });
  }
  test('getMe 401 with systemctl missing → broken (not unmeasured) · card sent (review s4)', async () => {
    const w = world({ noSystemctl: true, getMeFails: true });
    expect(await w.run()).toBe(1);
    expect(report(w).broken).toEqual(['bot-poller']);
    expect(w.sent.length).toBe(1);
  });
  test('--no-send keeps the ledger row but sends nothing', async () => {
    const w = world({ goldenAgeH: 50 });
    expect(await w.run(['liveness', '--no-send'])).toBe(1);
    expect(w.sent).toEqual([]);
    expect(report(w).broken).toEqual(['golden']);
  });
});

describe('the standby name (12-22)', () => {
  const t = lp.promotion.cloudTarget;
  const [stage, older] = [`${t}-stage-1797381052-71863`, `${t}-stage-1797380455-10918`];
  // listed oldest registration first
  const names = async (tailnetPeers: string[]) => {
    const w = world({ tailnetPeers }); await w.run();
    return report(w).rings.find((x: { id: string }) => x.id === 'tailnet-name') as { state: string; text: string };
  };
  test('candidates older than the holder of the name are gone provisioning runs, not contention', async () => {
    expect((await names([older, stage, t, `${t}-w1`, `${t}-old-1214`])).state).toBe('ok');
  });
  test('the current disk registered as a candidate is broken, with or without an older holder', async () => {
    const held = await names([older, t, stage]);
    expect(held.state).toBe('broken'); expect(held.text).toContain(stage); expect(held.text).not.toContain(older);
    expect((await names([older, stage])).state).toBe('broken');
  });
  test('a numbered duplicate is still contention', async () => { expect((await names([t, `${t}-1`])).state).toBe('broken'); });
});

describe('liveness — unmeasured is never green', () => {
  test('a peer without a usable name leaves standby contention unmeasured', async () => {
    const w = world({ tailnetPeers: [''] });
    await w.run();
    expect(report(w).unmeasured).toContain('tailnet-name');
  });

  test('no systemctl · gcloud denied → those rings unmeasured (not ok) · one combined card', async () => {
    const w = world({ noSystemctl: true, noGcloud: true });
    const rc = await w.run();
    const r = report(w);
    const st = Object.fromEntries(r.rings.map((x: { id: string; state: string }) => [x.id, x.state]));
    expect(st['bot-poller']).toBe('unmeasured');
    expect(st.golden).toBe('unmeasured'); expect(st.backup).toBe('unmeasured'); expect(st['cred-bundle']).toBe('unmeasured');
    expect(st['door-dry-run']).toBe('unmeasured');   // VM state unreadable
    // Contract correction: the former rc 0 contradicted “unmeasured is never green”.
    expect(r.broken).toEqual([]);
    expect(r.ok).toBe(false);
    expect(rc).toBe(1);
    expect(w.sent).toHaveLength(1);
    expect(w.lines[0]).toContain('unmeasured');
  });
});
