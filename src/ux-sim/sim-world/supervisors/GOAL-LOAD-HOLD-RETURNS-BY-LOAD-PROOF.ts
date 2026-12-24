// LOAD-HOLD-RETURNS-BY-LOAD · HOST-HOLD-NOTICE-STAYS-WITH-COS · test universe: the shipped playbooks, the real registry and the real
// message rule. Only the measurements, the clock and the relief commands are synthetic.
// S: 12-23 07:23 two busy servers were closed for load, and each closing went to the CEO's phone. The message said «back below 85%».
//    That 85% was the disk: the disk check opened every host whose disk had room, busy or not, and nothing ever looked at the load again.
// Q: does a busy server stay open, does one that was closed for load come back at once, and does a person hear only about a server
//    that stays closed for its disk?
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { kitPorts, sendCard } from '../../../kit/homeostasis/live.js';
import { runPlaybook, type KitPorts } from '../../../kit/homeostasis/playbook.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { cpuRow, loadCapacityPolicy } from '../../../kit/resource-facts/capacity.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const DIR = 'graphs/loop-agents/guardian/homeostasis/', MIN = 60_000; // not-policy: a minute in ms

function world(root: string) {
  mkdirSync(join(root, 'homeostasis'), { recursive: true });
  const ledgerPath = resourceLedgerPath(root), start = Date.now(), load: Record<string, number> = {}, disk: Record<string, number> = {};
  let minute = 0; const now = () => new Date(start + minute * MIN);
  const ports: KitPorts = { ...kitPorts(root), now, reachable: () => true, runDoor: () => ({ ok: true, line: 'ok' }), knowhow: () => null, brief: () => {},
    loadRatio: h => load[h] ?? null, diskSpace: h => ({ totalGb: 1000, freeGb: disk[h] ?? 500 }), // not-policy: half full
    card: (key, line) => { sendCard(root, key, line, 240, now(), 'COS'); } }; // not-policy: the shipped repeat, minutes
  const run = (file: string, duty: string, onlyHost?: string) => runPlaybook(DIR + file, null, ports, { by: 'GUARDIAN', degraded: false, forbidArgv: [], owner: 'guardian', duty, ...(onlyHost ? { onlyHost } : {}) });
  const lines = (name: string) => { const f = join(root, 'homeostasis', name); return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').map(l => JSON.parse(l).line as string) : []; };
  return { load, disk, at: (m: number) => { minute = m; },
    add: (host: string, capacity?: Record<string, number>) => {
      const r = writeHost({ host, op: 'add', kind: 'host', health: 'ready', by: 'loop:guardian', reason: 'sim', addTags: ['role:gate'], ...(capacity ? { capacity } : {}) }, { ledgerPath });
      assert.equal(r.result, 'applied', r.why);
    },
    /** What the version before this one left behind. */
    oldHold: (host: string) => {
      assert.ok(ports.setHealth(host, 'unhealthy', 'homeostasis:move-heavy-work 208% (by GUARDIAN)'));
      const s = ports.readState(); ports.writeState({ ...s, excluded: [...s.excluded, host] });
    },
    shed: (host: string) => run('load-shed.yaml', 'move-heavy-work', host), sweep: () => run('disk-pressure.yaml', 'disk-pressure'),
    open: (host: string) => resourceFacts({ ledgerPath, fresh: true }).hosts.find(h => h.host === host)?.health === 'healthy',
    told: () => lines('cards.jsonl').filter(l => !l.includes('레시피')), ledger: () => lines('digest.jsonl').filter(l => !l.includes('레시피')) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LOAD-HOLD-RETURNS-BY-LOAD-PROOF', title: 'A busy server is not closed, and a person hears only about one that stays closed for its disk',
  async run(ctx) {
    const quiet = process.env.ELANOUS_HOMEOSTASIS_NO_NOTIFY; process.env.ELANOUS_HOMEOSTASIS_NO_NOTIFY = '1';
    try {
      const w = world(ctx.universeRoot);
      for (const h of ['busy', 'old-hold', 'full', 'both']) w.add(h);
      w.add('by-use', { cpu_by_use: 1 });
      Object.assign(w.load, { busy: 3, 'by-use': 2.08, 'old-hold': 3, full: 0.2, both: 3 });
      // C1 the 12-23 case: servers at three times their cores get the load prescription → none is closed, nobody is messaged
      for (const h of ['busy', 'by-use']) w.shed(h);
      const open = [w.open('busy'), w.open('by-use'), w.told().length];
      // C2 servers an older version closed for load: open on the next pass, still busy, one ledger line; with a full disk it stays closed
      for (const h of ['old-hold', 'both']) w.oldHold(h);
      w.disk.both = 10; w.disk.full = 10;
      const before = [w.open('old-hold'), w.open('both')]; w.sweep();
      const after = [w.open('old-hold'), w.open('both'), w.open('full')];
      ctx.recorder.event('hold.load', { open, before, after, ledger: w.ledger() });
      assert.deepEqual([open, before, after, w.told()], [[true, true, 0], [false, false], [true, false, false], []]);
      assert.equal(w.ledger().filter(l => l.includes('old-hold 복귀')).length, 1);

      // C3 a full disk closes, a low load does not open it; one message for a hold of any length, then one ledger line when it returns
      const long: number[] = []; for (let m = 10; m <= 330; m += 10) { w.at(m); w.sweep(); if ([20, 30, 330].includes(m)) long.push(w.told().length); } // not-policy: minutes, past the 240-minute repeat
      w.shed('full'); const shut = [w.open('full'), w.open('both')];
      w.disk.full = 400; w.disk.both = 400; w.at(340); w.sweep();
      const back = ['full', 'both'].map(h => [w.open(h), w.ledger().filter(l => l.includes(`${h} 복귀`)).length]);
      ctx.recorder.event('hold.disk', { long, shut, back, line: w.told()[0] });
      assert.deepEqual([long, shut, back], [[0, 2, 2], [false, false], [[true, 1], [true, 1]]]);
      assert.match(w.told()[0]!, /^\[사고\] .*30분째.*10 GB free/);

      // E3 six pulses in a minute: the last CPU answer stays readable until the next full reading
      const policy = loadCapacityPolicy()!, t = Date.now(), ticks = (sec: number, total: number, idle: number) => ({ at: new Date(t + sec * 1000).toISOString(), total, idle }); // not-policy: s to ms
      const first = cpuRow({ cpuTicks: ticks(0, 0, 0) }, ticks(60, 48_000, 12_000), 8, policy), soon = cpuRow(first, ticks(62, 49_600, 12_100), 8, policy);
      ctx.recorder.event('hold.cpu', { first: first?.cpuUsed, soon: soon?.cpuUsed });
      assert.deepEqual([first?.cpuUsed, soon], [6, first]);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { if (quiet === undefined) delete process.env.ELANOUS_HOMEOSTASIS_NO_NOTIFY; else process.env.ELANOUS_HOMEOSTASIS_NO_NOTIFY = quiet; }
  },
}];
