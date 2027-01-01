import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { decideThroughput, executeThroughput, type ThroughputSnapshot } from '../../../loops/throughput-controller.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

/** `~/.elanous` is a link at the HQ. The number of working hands, and with it every steward limit, must not depend on which of the two names a run got. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-CAPS-KNOW-THE-HOUSE', title: 'The steward counts the same working hands under either name of the operating house',
  run: async ({ universeRoot, recorder }) => {
    mkdirSync(join(universeRoot, 'home'), { recursive: true });
    const home = realpathSync(join(universeRoot, 'home')), link = join(home, '.elanous'), real = join(home, '.elanous-hqstate'), hands = Array.from({ length: 10 }, (_, i) => `HANDNUMBER${i}`);
    const put = (dir: string, name: string, value: unknown): void => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, name), JSON.stringify(value)); };
    const row = (role: string) => ({ runtime: 'shell', host: 'local', cwd: '/tmp', title: role });
    put(real, 'federation.json', { version: 1, seats: Object.fromEntries(['CHIEFSEAT', ...hands].map(s => [s, row(s)])), spaces: { main: { coordinator: 'CHIEFSEAT', seats: ['CHIEFSEAT', ...hands] } } });
    put(join(real, 'els'), 'journal.json', { workspaces: [], tabs: [], panes: [] }); symlinkSync(real, link);
    put(join(home, 'elanous-hq/seat-state'), 'seat-registry.json', { version: 1, seats: hands.map(address => ({ address, host: 'local', wake: 'none', replyBody: 'agent', optIn: false })) });
    const work = join(home, 'work'), probe = join(work, 'probe.ts');
    mkdirSync(work);
    writeFileSync(probe, `import { liveStewardCaps } from ${JSON.stringify(join(REPO, 'src/steward/live-caps.ts'))};
if (process.env.ELANOUS_STATE_DIR_SOURCE !== 'explicit') throw new Error('Missing explicit state directory provenance');
const caps = await liveStewardCaps(async () => ${JSON.stringify(hands.map((seat, i) => ({ seat, status: { state: i < 5 ? 'WORKING' : 'EXITED', since: 1 } })))} as never);
console.log('RESULT ' + JSON.stringify(caps)); process.exit(0);`);
    const ask = (stateDir: string): unknown => {
      const env: Record<string, string | undefined> = { ...process.env, HOME: home };
      for (const key of Object.keys(env)) if (/^(ELANOUS|ELS)_/u.test(key)) delete env[key];
      env.ELANOUS_STATE_DIR = stateDir;
      env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
      const run = Bun.spawnSync([process.execPath, probe], { cwd: work, env });
      const line = run.stdout.toString().split('\n').find(l => l.startsWith('RESULT '));
      return line ? JSON.parse(line.slice('RESULT '.length)) : run.stderr.toString().slice(-600);
    };
    const r = { link: ask(link), realFolder: ask(real) } as { link: { throughputCards?: number } | null; realFolder: unknown };
    recorder.event('caps', r);
    // The measured number lets the pulse send cards. CEO-bound work goes to OP; seat-bound work goes to the seat.
    const now = '2026-12-29T03:00:00.000Z', waits = (to: string) => Array.from({ length: 12 }, (_, i) => ({ seat: `${to}-WAITER-${i}`, waitingOn: to, ageMin: 90, reason: 'a decision', msgId: i + 1 }));
    const snapshot: ThroughputSnapshot = { now, version: '0.4.7', throughputCards: r.link?.throughputCards ?? null, targets: { landsPerH: 10, greensPerH: 10 }, landsLastHour: 0, graphLandsLastHour: 0, greensLastHour: 10,
      readyCells: 12, judgeReady: [], landsWithoutCell: 0, churn: [], hands: null, frozen: [], blockedHands: [...waits('CEO'), ...waits('CHIEFSEAT')], land: { readyToLand: 0, slots: 6, mode: 'live', lastTickAgeMin: 1, avgTickMin: 10 },
      pregateHosts: ['sim-runner'], receipts: [], awaitingPregate: [], openPrs: [] };
    const to: string[] = [];
    await executeThroughput(decideThroughput(snapshot), { card: seat => { to.push(seat); return String(to.length); }, sentKeys: () => new Set<string>(), record: () => {} }, 'live');
    recorder.event('cards', { to });
    if (to.join() !== 'OP,CHIEFSEAT') return { ok: false, diff: `cards went to [${to.join()}], wanted OP and the seat` };
    return { ok: (r.link?.throughputCards ?? 0) > 0 && JSON.stringify(r.link) === JSON.stringify(r.realFolder), diff: JSON.stringify(r) };
  },
}];
