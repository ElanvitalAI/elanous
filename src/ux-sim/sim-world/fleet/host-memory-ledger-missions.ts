// HOST-MEMORY-LEDGER-MISSIONS — missions and hand tabs take their memory from the same ledger as bodies and type checks.
// Real: the ledger file and its lock, the mission store and its worker, the launch script of a hand tab and its shell, HQ's harvest. Synthetic: the agents, the host's memory.
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createMissionOutStore, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { HAND_SEAT_FULL, launchScript } from '../../../kit/hand-spawn/index.js';
import { loadHandSpawnPolicy } from '../../../kit/hand-spawn/policy.js';
import { fileSlotPorts, loadTscRadiusPolicy } from '../../../kit/tsc-radius/live.js';
import { BODY_SEATS_ENV, missionSeat, takeBodySeats, type HeldSeat } from '../../../worker/body-seat.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SIZES = JSON.stringify({ 'child-harness': 3, 'codex-mission': 8, check: 14 }), REPO = resolve(import.meta.dir, '../../../..');

/** One server of 40 GB: 10 stay for the system, 14 for a type check, 16 for bodies: two missions of 8. */
function server(root: string) {
  const slots = { ...loadTscRadiusPolicy().slots, dir: join(root, 'slots') };
  const ports = { ...fileSlotPorts(slots, () => {}, true), memory: () => ({ totalGb: 40, availableGb: 40 }) };
  const seats = () => takeBodySeats({ [BODY_SEATS_ENV]: SIZES }, { slots, ports })!;
  return { slots, ports, seats, rows: () => ports.read().map(r => `${r.kind} ${r.gb}`) };
}

const CASES: Record<string, { title: string; run(root: string): Promise<unknown>; want: unknown }> = {
  '': { title: 'A mission takes its seat before its agent starts and gives it back when its processes are gone. With no seat in time the agent never starts and HQ sends the goal to another server without counting a try',
    want: [['body:codex-mission 8'], 'completed', 'failed', 0, 'verified', 0, ['one']],
    run: async root => {
      const host = server(root), store = createMissionOutStore(root), wait = { maxMs: 40, tickMs: 10 };
      const mission = (name: string) => store.create({ agent: 'codex', prompt: name, cwd: root, outputPath: join(root, `${name}.tmp`), targetOutputPath: join(root, `${name}.md`) });
      let during: string[] = [], started = 0;
      const seat = (id: string, stopped: () => boolean): Promise<HeldSeat | null> => missionSeat(id, stopped, { seats: host.seats(), wait });
      const one = mission('one');
      await runMissionOutWorker(root, one.missionId, async m => { during = host.rows(); writeFileSync(m.outputPath, 'ok'); return { code: 0 }; }, { seat });
      host.ports.write([1, 2].map(n => ({ id: `m${n}`, pid: process.pid, kind: 'body:codex-mission', gb: 8, startedAt: Date.now(), owner: `mission:${n}` })));
      const two = mission('two');
      await runMissionOutWorker(root, two.missionId, async () => { started += 1; return { code: 0 }; }, { seat });
      const said = store.read(two.missionId)!;
      const dir = join(root, 'hq'), now = new Date('2026-12-23T05:00:00Z'), at = '2026-12-23T04:30:00Z';
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
        goals: { G: { id: 'G', version: '0.4.27', kind: 'code', world: '', priority: 'P1', title: 'G', done: 'G', route: 'fleet', why: '', status: 'placed', attempts: 0, at, goal: 'G', batch: 'b1', host: 'one', triedHosts: [], files: [] } },
        batches: { b1: { id: 'b1', host: 'one', goals: ['G'], at, state: 'placed', executionPath: 'mission', missionId: two.missionId, missionVerifiedAt: at } } }));
      const ports = { readMission: () => ({ status: 'failed', id: two.missionId, summary: said.error ?? '' }) } as unknown as ConductorPorts;
      const d = { dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
      nodeHarvest(d as never);
      const g = readLedger(d as never).goals.G!;
      return [during, store.read(one.missionId)!.status, said.status, started, g.status, g.attempts, g.triedHosts];
    } },
  '-HAND': { title: 'A hand tab takes its seat as the process that becomes its agent. On a full server it says so and never starts; where the installed eln cannot answer, it starts as before',
    want: [['hand:codex 0.2', true], 0, ['refused', false], ['ok', true], false],
    run: async root => {
      const host = server(root), home = join(root, 'home'), bin = join(home, '.local/share/elanous/bin'), dir = join(root, 'seat');
      mkdirSync(bin, { recursive: true }); mkdirSync(join(dir, '.hq-bin'), { recursive: true }); mkdirSync(join(home, '.bun/bin'), { recursive: true });
      const put = (path: string, text: string) => { writeFileSync(path, `#!/bin/sh\n${text}\n`); chmodSync(path, 0o755); };
      // the installed eln of that server: this tree's command on the scene's ledger and memory
      writeFileSync(join(root, 'seat.ts'), `import { handSeatRefusal } from ${JSON.stringify(join(REPO, 'src/worker/body-seat.ts'))}; import { fileSlotPorts, loadTscRadiusPolicy } from ${JSON.stringify(join(REPO, 'src/kit/tsc-radius/live.ts'))};
const v = (n) => process.argv[process.argv.indexOf(n) + 1]; const slots = { ...loadTscRadiusPolicy().slots, dir: ${JSON.stringify(host.slots.dir)} };
const why = handSeatRefusal({ owner: v('--owner'), kind: v('--kind'), mb: Number(v('--mb')), pid: Number(v('--pid')) }, process.env, { slots, ports: { ...fileSlotPorts(slots, () => {}, true), memory: () => ({ totalGb: 40, availableGb: 40 }) } });
if (why) { console.log(why); process.exit(${HAND_SEAT_FULL}); }`);
      const answers = `exec ${process.execPath} ${join(root, 'seat.ts')} "$@"`;
      const policy = loadHandSpawnPolicy(), agent = join(root, 'agent');
      const go = async (eln: string, bodySeats?: string) => {
        put(join(bin, 'eln'), eln);
        const text = launchScript({ seat: 'HAND-T1', host: 'w', dir, home, platform: process.platform === 'darwin' ? 'darwin' : 'linux', plan: { word: 'terra', runtime: 'codex', model: 'm' } as never, account: 'default', ...(bodySeats ? { bodySeats } : {}) }, policy);
        // the agent of the tab is a sleeping process here
        const script = join(root, 'launch.sh'); writeFileSync(script, text.replace(/^exec .*$/mu, 'exec sleep 60').replace(' -l', ''));
        const tab = spawn(process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash', [script], { stdio: 'ignore', detached: true }), gone = new Promise(done => tab.once('exit', done));
        const gate = /^GATE=(.*)$/mu.exec(text)![1]!; spawnSync('rm', ['-f', gate]);
        for (let i = 0; i < 200 && !existsSync(gate); i += 1) await new Promise(done => setTimeout(done, 100));
        await new Promise(done => setTimeout(done, 200));
        const said = existsSync(gate) ? readFileSync(gate, 'utf8').split(' ')[0]!.trim() : 'none', alive = tab.exitCode === null, rows = host.rows(), own = host.ports.read().some(r => r.pid === tab.pid);
        try { process.kill(-tab.pid!, 'SIGKILL'); } catch { /* already ended */ } await gone;
        return { said, alive, rows, own, text };
      };
      const first = await go(answers, SIZES);
      host.seats().take({ owner: 'x', kind: 'child-harness' });   // any claim drops the seats of processes that are gone
      const after = host.ports.read().filter(r => r.kind.startsWith('hand:')).length;
      host.ports.write([{ id: 'full', pid: process.pid, kind: 'body:codex-mission', gb: 16, startedAt: Date.now(), owner: 'mission:1' }]);
      const full = await go(answers, SIZES), old = await go('exit 1', SIZES), off = await go('exit 1');
      return [[first.rows[0]!.replace(/0\.19\d*/u, '0.2'), first.own], after, [full.said, full.alive], [old.said, old.alive], off.text.includes('hand-seat')];
    } },
};
export const CASE_NAMES = Object.keys(CASES);
export async function redOf(name: string, root: string): Promise<string | null> {
  const got = JSON.stringify(await CASES[name]!.run(root)), want = JSON.stringify(CASES[name]!.want);
  return got === want ? null : JSON.stringify({ got, want });
}
export const simWorldScenarios: readonly SimWorldScenario[] = CASE_NAMES.map(name => ({ id: `HOST-MEMORY-LEDGER-MISSIONS${name}`, title: CASES[name]!.title, async run(ctx) {
  const red = await redOf(name, ctx.universeRoot); ctx.recorder.event('body-seat', { ok: !red }); return red ? simWorldFailure('missions and hands on the server memory ledger differ', red) : { ok: true }; } }));
