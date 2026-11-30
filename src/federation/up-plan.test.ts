import { describe, expect, test } from 'bun:test';
import { parseWorkspaceConfig } from '../els/workspace-config.js';
import { planFederationUp, seatCommand, stepLine, type Observed } from './up-plan.js';
import { federationUp } from './up.js';

// Independent literal declaration (not derived from the planner): OP space with a codex seat, JUD space, a remote hand, two loops.
const YAML = `version: 1
root: /hq
hosts: { m5: { ssh: m5 } }
services: { els: { launchd: dev.elanous.els } }
loops:
  steward-mail: { space: OP }
  guardian: { space: SUP }
seats:
  OP: { runtime: eln, provider: openai-codex, model: terra }
  TC: { runtime: codex, profile: seat }
  JUD: {}
  COS: {}
  HAND-01: {}
  HAND-17: { host: m5, remote: { allowed: true, hosts: [m5] } }
spaces:
  OP: { coordinator: OP, seats: [TC, COS] }
  JUD: { coordinator: JUD }
  HND: { seats: [HAND-01, HAND-17] }
`;
const config = () => { const r = parseWorkspaceConfig(YAML, '/hq/.elanous/federation.yaml', '/home'); expect(r.errors).toEqual([]); return r.config!; };
const pane = (seat: string | null, workspace: string, state: string, extra: Partial<Observed['panes'][number]> = {}) =>
  ({ host: 'mac', workspace, tab: `t-${seat ?? extra.pane}-${workspace}-${state}`, pane: `p-${seat ?? extra.pane}-${workspace}-${state}`, seat, state, ...extra });
const view = (agent: string, workspace: string, state: string) => pane(null, workspace, state, { pane: `v-${agent}-${state}`, tab: `tv-${agent}-${state}`, command: ['bun', 'elanous.mjs', 'loop', 'view', agent] });
const world = (panes: Observed['panes'], extra: Partial<Observed> = {}): Observed => ({
  localHost: 'mac', services: { els: { up: true } }, tickDriver: true,
  loops: { 'steward-mail': { registered: true, state: 'alive', ageMin: 2, names: ['COS', 'STEWARD-MAIL'] }, guardian: { registered: true, state: 'alive', ageMin: 3, names: ['GUARDIAN'] } },
  workspaces: [{ id: 'w1', name: 'OP' }, { id: 'w2', name: 'JUD' }, { id: 'w3', name: 'HND' }, { id: 'w4', name: 'SUP' }, { id: 'w5', name: 'HQ' }], panes, ...extra,
});

describe('federation up planner', () => {
  test('launch commands per runtime', () => {
    expect(seatCommand({ runtime: 'eln', provider: 'openai-codex', model: 'terra' })).toEqual(['eln', '--provider', 'openai-codex', '--model', 'terra']);
    expect(seatCommand({ runtime: 'codex', profile: 'seat' })).toEqual(['codex', '-p', 'seat']);
    expect(seatCommand({ runtime: 'claude' })).toEqual(['claude']);
  });

  test('after a reboot (every tab exited) the plan reopens in order OP → coordinators → local → remote, loop seat COS never opens', () => {
    const steps = planFederationUp(config(), world([
      pane('OP', 'OP', 'exited'), pane('TC', 'HQ', 'exited'), pane('JUD', 'JUDGE', 'exited'), pane('COS', 'OP', 'exited'),
      pane('HAND-01', 'HND', 'exited'), view('steward-mail', 'OP', 'exited'), view('guardian', 'SUP', 'exited'),
    ]));
    expect(steps.map(stepLine)).toEqual([
      '= service els up',
      '= loop tick driver (crontab graph-trigger-tick) present',
      '= loop steward-mail alive · last tick 2m',
      '+ open loop view steward-mail in OP · close 1 exited',
      '= loop guardian alive · last tick 3m',
      '+ open loop view guardian in SUP · close 1 exited',
      '- COS is loop steward-mail — no seat tab · close 1 exited',
      '+ reopen OP (eln · local) in OP · close 1 exited',
      '+ reopen JUD (eln · local) in JUD · close 1 exited',
      '+ reopen HAND-01 (eln · local) in HND · close 1 exited',
      '+ reopen TC (codex · local) in OP · close 1 exited',
      '+ open HAND-17 (eln · m5) in HND',
      '- close empty space HQ',
    ]);
  });

  test('a live seat is untouched; a live seat in the wrong space moves; a remote one is only reported', () => {
    const steps = planFederationUp(config(), world([
      pane('OP', 'OP', 'idle'), pane('TC', 'HQ', 'working'), pane('JUD', 'JUD', 'working'), pane('HAND-01', 'HND', 'idle'),
      { ...pane('HAND-17', 'HQ', 'working'), host: 'm5' }, view('steward-mail', 'OP', 'working'), view('guardian', 'OP', 'working'),
    ]));
    const lines = steps.map(stepLine);
    expect(lines).toContain('= ok OP in OP');
    expect(lines).toContain('~ move TC → OP');
    expect(lines).toContain('~ move loop view guardian → SUP');
    expect(lines).toContain('! HAND-17 on m5 sits outside HND — remote tabs are not moved');
    expect(lines).toContain('- close empty space HQ');
  });

  test('a dead loop body is registered again; a missing tick driver and a down service need a person', () => {
    const w = world([pane('OP', 'OP', 'idle')], {
      services: { els: { up: false, detail: 'dev.elanous.els not loaded' } }, tickDriver: false,
      loops: { 'steward-mail': { registered: false, state: 'never', ageMin: null, names: ['COS'] }, guardian: { registered: true, state: 'stalled', ageMin: 90, names: [] } },
    });
    const lines = planFederationUp(config(), w).map(stepLine);
    expect(lines[0]).toStartWith('! service els down');
    expect(lines[1]).toStartWith('! loop tick driver missing');
    expect(lines).toContain('↻ register loop steward-mail (never)');
    expect(lines).toContain('! loop guardian stalled (stalled · last tick 90m)');
  });

  test('two live tabs of one seat are a duplicate (reported, never closed)', () => {
    const lines = planFederationUp(config(), world([pane('OP', 'OP', 'idle'), { ...pane('OP', 'HQ', 'idle'), pane: 'p2', tab: 't2' }])).map(stepLine);
    expect(lines).toContain('! OP has more than one live tab — close one by hand');
  });

  test('federationUp applies changes, writes nothing on --dry-run, and a second run is all no-op', async () => {
    const calls: string[] = [];
    let panes: Observed['panes'] = [pane('OP', 'OP', 'exited'), pane('TC', 'HQ', 'working')];
    const ports = {
      observe: async () => world(panes, { loops: { 'steward-mail': { registered: true, state: 'alive', ageMin: 1, names: ['COS'] }, guardian: { registered: true, state: 'alive', ageMin: 1, names: [] } } }),
      registerLoop: async (a: string) => { calls.push(`register ${a}`); return null; },
      openLoopView: async (a: string, s: string) => { calls.push(`view ${a} ${s}`); panes = [...panes, view(a, s, 'working')]; return null; },
      openSeat: async (s: { seat: string; space: string; host: string }) => { calls.push(`open ${s.seat} ${s.space} ${s.host}`); panes = [...panes, { ...pane(s.seat, s.space, 'working'), host: s.host === 'local' ? 'mac' : s.host }]; return null; },
      moveTab: async (t: string, s: string) => { calls.push(`move ${t} ${s}`); panes = panes.map(p => p.tab === t ? { ...p, workspace: s } : p); return null; },
      closePane: async (p: string) => { calls.push(`close ${p}`); panes = panes.filter(x => x.pane !== p); return null; },
      closeSpace: async (id: string) => { calls.push(`close-space ${id}`); return null; },
      print: () => {},
    };
    const dry = await federationUp(config(), ports, { dryRun: true });
    expect(calls).toEqual([]);
    expect(dry.exitCode).toBe(0);
    const first = await federationUp(config(), ports);
    expect(first.failed).toBe(0);
    expect(calls).toContain('close p-OP-OP-exited');
    expect(calls).toContain('open OP OP local');
    expect(calls).toContain('move t-TC-HQ-working OP');
    expect(calls).toContain('open HAND-17 HND m5');
    calls.length = 0;
    const second = await federationUp(config(), { ...ports, observe: async () => ({ ...(await ports.observe()), workspaces: [{ id: 'w1', name: 'OP' }, { id: 'w2', name: 'JUD' }, { id: 'w3', name: 'HND' }, { id: 'w4', name: 'SUP' }] }) });
    expect(second.changed).toBe(0);
    expect(calls).toEqual([]);
  });

  test('a failed step does not stop the rest; the exit code says so', async () => {
    const r = await federationUp(config(), {
      observe: async () => world([]), registerLoop: async () => null, openLoopView: async () => 'refused',
      openSeat: async () => null, moveTab: async () => null, closePane: async () => null, closeSpace: async () => null, print: () => {},
    });
    expect(r.failed).toBe(2);
    expect(r.changed).toBeGreaterThan(3);
    expect(r.exitCode).toBe(1);
  });
});
