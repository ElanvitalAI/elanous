// SIM-WORLD els · FEDERATION-ONE-SHOT-UP (대표 11-30 16:0x · 16:1x) — a seeded federation (services · loop bodies · seat tabs on
// three hosts) is rebooted, scattered or shrunk, then `federationUp` runs once through an in-memory els + trigger registry.
// Seeds 1–5 × two engines: `legacy` = one up · `graph` = dry-run plan first, then up (the applied steps must be the plan's).
// Expected layouts are literals of the declaration below, never re-derived from the planner.
import { describe, expect, test } from 'bun:test';
import { parseWorkspaceConfig } from '../../../els/workspace-config.js';
import { seededRandom } from '../fed-org/model.js';
import { federationUp, type UpPorts } from '../../../federation/up.js';
import type { Observed } from '../../../federation/up-plan.js';

const DECL = `version: 1
root: /hq
hosts: { m5: { ssh: m5 }, sb1: { ssh: sb1 } }
services: { els: { launchd: dev.elanous.els }, postoffice: { launchd: com.elanous.postoffice } }
loops:
  steward-mail: { space: OP }
  hand-steward: { space: OP }
  guardian: { space: SUP }
  land-steward: { space: SUP }
seats:
  OP: { provider: openai-codex, model: terra }
  BRD: {}
  TC: { provider: openai-codex, model: terra }
  MK: {}
  UX: {}
  ADMIN: {}
  JUD: {}
  JUD-B: {}
  REVIEW-1: {}
  HAND-01: {}
  HAND-02: {}
  HAND-17: { host: m5, remote: { allowed: true, hosts: [m5] } }
  HAND-25: { host: sb1, remote: { allowed: true, hosts: [sb1] } }
spaces:
  OP: { coordinator: OP, seats: [BRD, TC, MK, UX, ADMIN] }
  JUD: { coordinator: JUD, seats: [JUD-B, REVIEW-1] }
  HND: { seats: [HAND-01, HAND-02, HAND-17, HAND-25] }
`;
// The declared layout as literal (seat → host:space) and the loops' view spaces.
const LAYOUT: Record<string, string> = {
  OP: 'mac:OP', BRD: 'mac:OP', TC: 'mac:OP', MK: 'mac:OP', UX: 'mac:OP', ADMIN: 'mac:OP',
  JUD: 'mac:JUD', 'JUD-B': 'mac:JUD', 'REVIEW-1': 'mac:JUD',
  'HAND-01': 'mac:HND', 'HAND-02': 'mac:HND', 'HAND-17': 'm5:HND', 'HAND-25': 'sb1:HND',
};
const VIEWS: Record<string, string> = { 'steward-mail': 'OP', 'hand-steward': 'OP', guardian: 'SUP', 'land-steward': 'SUP' };
const LOOP_NAMES: Record<string, string[]> = { 'steward-mail': ['COS', 'STEWARD-MAIL'], 'hand-steward': ['HAND-STEWARD', 'DSP'], guardian: ['GUARDIAN'], 'land-steward': ['LAND-STEWARD'] };

type Pane = { host: string; workspace: string; tab: string; pane: string; seat: string | null; state: string; command: string[] | null };
class World {
  panes: Pane[] = []; spaces = new Set<string>(); registered = new Set<string>(); n = 0; opens = 0; registers = 0;
  constructor(readonly random: () => number) {}
  add(host: string, ws: string, seat: string | null, state: string, command: string[] | null = ['eln']) { this.spaces.add(ws); const k = ++this.n; this.panes.push({ host, workspace: ws, tab: `t${k}`, pane: `p${k}`, seat, state, command }); }
  view(agent: string, ws: string, state: string) { this.add('mac', ws, null, state, ['bun', 'elanous.mjs', 'loop', 'view', agent]); }
  observe(): Observed {
    const shuffled = [...this.panes].sort(() => this.random() - 0.5); // the els journal has no order a planner may lean on
    return {
      localHost: 'mac', services: { els: { up: true }, postoffice: { up: true } }, tickDriver: true,
      loops: Object.fromEntries(Object.keys(VIEWS).map(a => [a, { registered: this.registered.has(a), state: this.registered.has(a) ? 'alive' : 'never', ageMin: null, names: LOOP_NAMES[a]! }])),
      workspaces: [...this.spaces].map(s => ({ id: `ws-${s}`, name: s })), panes: shuffled,
    };
  }
  ports(log: string[]): UpPorts {
    return {
      observe: async () => this.observe(),
      registerLoop: async (a) => { this.registered.add(a); this.registers++; log.push(`register ${a}`); return null; },
      openLoopView: async (a, s) => { this.view(a, s, 'working'); log.push(`view ${a}`); return null; },
      openSeat: async (s) => { this.add(s.host === 'local' ? 'mac' : s.host, s.space, s.seat, 'working', [...s.command]); this.opens++; log.push(`open ${s.seat}`); return null; },
      moveTab: async (t, s) => { this.spaces.add(s); this.panes = this.panes.map(p => (p.tab === t ? { ...p, workspace: s } : p)); log.push(`move ${t}`); return null; },
      closePane: async (p) => { this.panes = this.panes.filter(x => x.pane !== p); log.push(`close ${p}`); return null; },
      closeSpace: async (id) => { const name = id.replace(/^ws-/, ''); this.spaces.delete(name); this.panes = this.panes.filter(p => p.workspace !== name || p.host !== 'mac'); log.push(`close-space ${name}`); return null; },
      print: () => {},
    };
  }
  layout() { return Object.fromEntries(this.panes.filter(p => p.seat && p.state !== 'exited').map(p => [p.seat!, `${p.host}:${p.workspace}`]).sort(([a], [b]) => a!.localeCompare(b!))); }
  views() { return Object.fromEntries(this.panes.filter(p => p.command?.[3] === 'view' && p.state !== 'exited').map(p => [p.command![4]!, p.workspace]).sort(([a], [b]) => a!.localeCompare(b!))); }
  liveSeatTabsOf(names: string[]) { return this.panes.filter(p => p.seat && names.includes(p.seat) && p.state !== 'exited').length; }
}
const sorted = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
const config = () => { const r = parseWorkspaceConfig(DECL, '/hq/.elanous/federation.yaml', '/h'); expect(r.errors).toEqual([]); return r.config!; };

async function run(w: World, engine: 'legacy' | 'graph') {
  const log: string[] = [];
  if (engine === 'graph') {
    const plan = await federationUp(config(), w.ports(log), { dryRun: true });
    expect(log).toEqual([]); // a plan changes nothing
    const applied = await federationUp(config(), w.ports(log));
    expect(applied.steps.map(s => s.kind)).toEqual(plan.steps.map(s => s.kind));
    return applied;
  }
  return federationUp(config(), w.ports(log));
}

/** The world as it was before the reboot: today's layout, live; the old tab rows of loops (COS · HAND-STEWARD) on the side. */
function before(seed: number): World {
  const w = new World(seededRandom(seed));
  for (const [seat, at] of Object.entries(LAYOUT)) { const [host, ws] = at.split(':'); w.add(host!, ws!, seat, 'working'); }
  for (const [agent, ws] of Object.entries(VIEWS)) { w.view(agent, ws, 'working'); w.registered.add(agent); }
  w.add('mac', 'OP', 'COS', 'exited'); w.add('mac', 'HQ', 'HAND-STEWARD', 'exited');
  return w;
}

for (const engine of ['legacy', 'graph'] as const) {
  describe(`federation up world · engine ${engine}`, () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      test(`seed ${seed} · reboot (every local tab exited · loop bodies lost) → one up → the declared layout · loops re-registered · loop-tab duplicates 0`, async () => {
        const w = before(seed);
        const rnd = seededRandom(seed * 7);
        // reboot: every local pane exits; the registry lost a seeded subset of loop bodies
        w.panes = w.panes.map(p => (p.host === 'mac' ? { ...p, state: 'exited' } : p));
        const lost = Object.keys(VIEWS).filter(() => rnd() < 0.6);
        for (const a of lost) w.registered.delete(a);
        const r = await run(w, engine);
        expect(r.failed).toBe(0);
        expect(w.layout()).toEqual(sorted(LAYOUT));
        expect(w.views()).toEqual(sorted(VIEWS));
        expect(w.registers).toBe(lost.length); // N loop bodies re-registered
        expect(w.opens).toBe(11); // M seat tabs = the 11 local seats (remote hands stayed alive)
        expect(w.liveSeatTabsOf(['COS', 'HAND-STEWARD', 'DSP', 'GUARDIAN', 'LAND-STEWARD'])).toBe(0); // loop ⊕ tab duplicate 0
        expect(w.panes.filter(p => p.state === 'exited')).toEqual([]);
        const again = await run(w, engine); // idempotent
        expect(again.changed).toBe(0);
      });

      test(`seed ${seed} · live seats are never touched`, async () => {
        const w = before(seed);
        const snapshot = JSON.stringify(w.panes.filter(p => p.state !== 'exited'));
        const r = await run(w, engine);
        expect(w.opens).toBe(0);
        expect(JSON.stringify(w.panes.filter(p => p.state !== 'exited'))).toBe(snapshot);
        expect(r.failed).toBe(0);
      });

      test(`seed ${seed} · tabs scattered to old home spaces (HQ · JUDGE · TC · MK · UX) move back · empty shells close`, async () => {
        const w = before(seed);
        const rnd = seededRandom(seed * 13);
        const old: Record<string, string> = { TC: 'TC', MK: 'MK', UX: 'UX', BRD: 'HQ', ADMIN: 'HQ', JUD: 'JUDGE', 'JUD-B': 'JUDGE', 'HAND-01': 'HQ' };
        const moved = Object.keys(old).filter(() => rnd() < 0.7);
        w.panes = w.panes.map(p => (p.seat && moved.includes(p.seat) ? { ...p, workspace: old[p.seat]! } : p));
        for (const s of moved) w.spaces.add(old[s]!);
        const r = await run(w, engine);
        expect(r.failed).toBe(0);
        expect(w.layout()).toEqual(sorted(LAYOUT));
        expect(w.opens).toBe(0);
        for (const shell of ['TC', 'MK', 'UX', 'JUDGE']) expect(w.spaces.has(shell)).toBe(false);
      });

      test(`seed ${seed} · S scale: a declaration with zero seats (loops only) works`, async () => {
        const r0 = parseWorkspaceConfig('version: 1\nloops: { guardian: { space: SUP } }\n', '/hq/.elanous/federation.yaml', '/h');
        expect(r0.errors).toEqual([]);
        const w = new World(seededRandom(seed));
        const log: string[] = [];
        const r = await federationUp(r0.config!, w.ports(log));
        expect(r.failed).toBe(0);
        expect(log).toEqual(['register guardian', 'view guardian']);
        expect(w.layout()).toEqual({});
        const empty = parseWorkspaceConfig('version: 1\n', '/hq/.elanous/federation.yaml', '/h');
        expect((await federationUp(empty.config!, w.ports(log))).steps).toEqual([]);
      });
    }
  });
}
