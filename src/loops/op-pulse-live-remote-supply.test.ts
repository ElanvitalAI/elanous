// BRAIN-SUPPLIER-BYPASS (대표 12-18 18:2x · #47993 r1 ②③): the hands lane's remote launch takes its brain from the implement
// supply pick (real resolveHandSupplyModel → real pickHandModel over the live hands plan · a fixed mix row) and the real
// openRemoteHand argv carries it — only the ssh / els boundary (deps.run) is replaced. No pick = the launch is refused.
import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchRemoteHandOnSupply, liveBurstActuators } from './op-pulse-live.js';
import { liveBurstActuatorPolicy } from './op-pulse-burst-actuate.js';
import { openRemoteHand } from '../kit/remote-hand/index.js';
import { enforceHandModelPolicy, resolveHandSupplyModel } from '../seat/hand-model-enforce.js';
import { pickHandModel } from '../seat/model-by-difficulty.js';

// fixed draw of the four-way mix by seat seed (plan order alone would give gpt-6.1-terra × 8)
const PICKS = ['grok-4.7', 'glm-5.3', 'glm-5.3', 'grok-4.7', 'grok-4.7', 'gpt-6.1-terra', 'gpt-6.1-terra', 'gpt-6-luna'];
const MIX = { terra: 25, glm: 25, grok: 25, luna: 25 } as const;
const share = () => 0.1;
// the hands.yaml shape (id = the models key = the mix member) — the plan order puts codex terra first, as live does.
const USES = { implementation: true, review: true, judge: true, chat: true, authoring: true };
const row = (id: string, provider: string, model: string, accounts: string) => ({ id, provider, model, accounts, uses: USES });
const TIER = [row('terra', 'openai-codex', 'gpt-6.1-terra', 'openai-codex'), row('glm', 'glm', 'glm-5.3', 'zai'), row('grok', 'grok', 'grok-4.7', 'grok'), row('luna', 'openai-codex', 'gpt-6-luna', 'openai-codex')];
const PLAN = { tiers: { hard: TIER, medium: TIER, easy: TIER }, fallback: ['subscription-headroom'], source: 'pack', protect: null } as unknown as NonNullable<Parameters<typeof pickHandModel>[2]>['plan'];
const pick = ((t: Parameters<typeof pickHandModel>[0], s: Parameters<typeof pickHandModel>[1], o: Parameters<typeof pickHandModel>[2]) =>
  pickHandModel(t, s, { ...o, plan: PLAN, mix: MIX, paysBySubscription: () => true, creditsAllowed: () => false, paceOf: () => null })) as typeof pickHandModel;
const supply = (root: string) => (seat: string) => resolveHandSupplyModel(seat, { root, usedShare: share, pick });
const INPUT = { host: 'hostb', ws: 'HND', seatsRoot: '/Users/x/hq/seats', hqSsh: 'hqhost', elsBin: '/bin/els', timeoutSec: liveBurstActuatorPolicy().lanes.hands.timeoutSec! }; // the lane's own timeout (burst-actuators.yaml)

function fakeOpen(argvs: string[][]) {
  return (input: Parameters<typeof openRemoteHand>[0]) => openRemoteHand({ ...input, gateDomain: null }, {
    run: (argv: string[]) => { argvs.push(argv); return argv[0] === 'ssh' ? { status: 0, stdout: '', stderr: '' } : { status: 0, stdout: JSON.stringify({ address: 'w1/t1/p1', pane: 'p1' }), stderr: '' }; },
  } as unknown as Parameters<typeof openRemoteHand>[1]);
}

test('remote hand launch: argv and unit carry the supply pick (seeded by the seat)', () => {
  const root = mkdtempSync(join(tmpdir(), 'remote-supply-'));
  const argvs: string[][] = [];
  const out = launchRemoteHandOnSupply({ seat: 'HAND-01', ...INPUT }, { supply: supply(root), open: fakeOpen(argvs) });
  expect('unit' in out && out.unit).toEqual({ id: 'hostb:w1/t1/p1', host: 'HAND-01', provider: 'grok' });
  expect(argvs[1]!.at(-1)).toEndWith('ELANOUS_PROVIDER=grok ELANOUS_MODEL=grok-4.7; exec eln --provider grok --model grok-4.7');
});

test('the seat seed spreads new hands over the mix row (not the plan first entry)', () => {
  const root = mkdtempSync(join(tmpdir(), 'remote-supply-'));
  const picks = ['HAND-01', 'HAND-02', 'HAND-03', 'HAND-04', 'HAND-05', 'HAND-06', 'HAND-07', 'HAND-08'].map((s) => resolveHandSupplyModel(s, { root, usedShare: share, pick })?.model);
  expect(picks).toEqual(PICKS);
});

test('the enforce sweep keeps the launched model (same seed) — never re-draws the plan first entry', () => {
  const root = mkdtempSync(join(tmpdir(), 'remote-supply-'));
  const launched = resolveHandSupplyModel('HAND-05', { root, usedShare: share, pick })!;
  const r = enforceHandModelPolicy([{ seat: 'HAND-05', runtime: 'eln', model: launched.model }], { root, usedShare: share, pick, opSeat: 'OP', claudeLaunchModel: 'opus', now: new Date('2026-12-18T10:00:00Z'), dry: true });
  expect(r.verdicts.map((v) => v.kind)).toEqual(['ok']);
});

test('no pick or a failed pick = refused (never the host default brain)', () => {
  const argvs: string[][] = [];
  expect(launchRemoteHandOnSupply({ seat: 'HAND-32', ...INPUT }, { supply: () => null, open: fakeOpen(argvs) })).toEqual({ refused: 'no brain supply — the implement pick returned none (every subscription and credit route refused)' });
  expect(launchRemoteHandOnSupply({ seat: 'HAND-33', ...INPUT }, { supply: () => { throw new Error('pack unreadable'); }, open: fakeOpen(argvs) })).toEqual({ refused: 'no brain supply — pick failed: pack unreadable' });
  expect(argvs).toEqual([]);
});

// [core scene=remote-actuator-supply] (#47993 r1 ③): the REAL hands-lane actuator (liveBurstActuators().up.hands · the live
// burst-actuators.yaml · the real pickBurstHands placement · the real supply pick · the real openRemoteHand argv) — only the
// outside boundaries are ports: els list · host ledgers · ssh / els new · the registry row.
test('remote-actuator-supply: the actuator opens remote hands on the supply pick and names its provider', async () => {
  const base = mkdtempSync(join(tmpdir(), 'remote-actuator-'));
  const stateRoot = join(base, 'seat-state');
  const argvs: string[][] = []; const bound: string[] = [];
  const run = (argv: string[]) => {
    argvs.push(argv);
    if (argv[0] === 'ssh') return { status: 0, stdout: '', stderr: '' };
    const seat = argv[argv.indexOf('--title') + 1];
    return { status: 0, stdout: JSON.stringify({ address: `w-hnd/t-${seat}/p-${seat}`, pane: `p-${seat}` }), stderr: '' };
  };
  const act = liveBurstActuators(liveBurstActuatorPolicy(), undefined, {
    stateRoot: () => stateRoot,
    elsList: async () => ({ panes: [], workspaces: [{ name: 'HND', id: 'w-hnd' }] }),
    placement: async (p) => ({ ...p, localMax: 0, remoteHosts: ['hostb'], hqSsh: 'hqhost' }),
    remotePlaces: async () => ({}),
    newWorkHold: () => null,
    remoteRun: { run } as unknown as NonNullable<Parameters<typeof liveBurstActuators>[2]>['remoteRun'],
    bindRemote: ((seat: string, host: string, target: string) => { bound.push(`${seat}@${host}=${target}`); }) as unknown as NonNullable<Parameters<typeof liveBurstActuators>[2]>['bindRemote'],
    supply: (seat, o) => resolveHandSupplyModel(seat, { ...o, usedShare: share, pick }),
  });
  const out = await act.up.hands!({ lane: 'hands', count: 2, state: {} as never, now: new Date('2026-12-18T10:00:00Z') });
  expect(out.units).toEqual([
    { id: 'hostb:w-hnd/t-HAND-01/p-HAND-01', host: 'HAND-01', provider: 'grok' },
    { id: 'hostb:w-hnd/t-HAND-02/p-HAND-02', host: 'HAND-02', provider: 'glm' },
  ]);
  const launches = argvs.filter((a) => a[0] === '/bin/els' || a.includes('new')).filter((a) => a[0] !== 'ssh').map((a) => a.at(-1)!.split('; ').at(-1));
  expect(launches).toEqual(['exec eln --provider grok --model grok-4.7', 'exec eln --provider glm --model glm-5.3']);
  expect(bound).toEqual(['HAND-01@hostb=els:w-hnd/t-HAND-01/p-HAND-01', 'HAND-02@hostb=els:w-hnd/t-HAND-02/p-HAND-02']);
});

test('remote-actuator-supply: no supply pick = no remote tab, the reason in the note', async () => {
  const base = mkdtempSync(join(tmpdir(), 'remote-actuator-'));
  const argvs: string[][] = [];
  const act = liveBurstActuators(liveBurstActuatorPolicy(), undefined, {
    stateRoot: () => join(base, 'seat-state'),
    elsList: async () => ({ panes: [], workspaces: [{ name: 'HND', id: 'w-hnd' }] }),
    placement: async (p) => ({ ...p, localMax: 0, remoteHosts: ['hostb'], hqSsh: 'hqhost' }),
    remotePlaces: async () => ({}),
    newWorkHold: () => null,
    remoteRun: { run: (a: string[]) => { argvs.push(a); return { status: 0, stdout: '', stderr: '' }; } } as unknown as NonNullable<Parameters<typeof liveBurstActuators>[2]>['remoteRun'],
    bindRemote: (() => {}) as unknown as NonNullable<Parameters<typeof liveBurstActuators>[2]>['bindRemote'],
    supply: () => null,
  });
  const out = await act.up.hands!({ lane: 'hands', count: 1, state: {} as never, now: new Date('2026-12-18T10:00:00Z') });
  expect(out.units).toEqual([]);
  expect(out.note).toBe('picked 1/1 · skipped HAND-01@hostb (no brain supply — the implement pick returned none (every subscription and credit route refused))');
  expect(argvs).toEqual([]);
});
