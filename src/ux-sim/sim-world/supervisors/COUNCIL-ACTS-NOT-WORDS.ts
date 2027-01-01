// COUNCIL-ACTS-NOT-WORDS: on 12-22 thirteen hourly meetings ordered the same lever, which answered each time that the jam was not its own.
// Every meeting and every check is a run of the shipped graph through its own command, so the order row, the ops value, the repair cell and
// their ledgers are the real ones in the universe. Made by the scene: the stage numbers, the answers of the owners' levers, the judge's
// signature, and the hour between two meetings (the ledgers are set back instead of waiting).
import { Database } from 'bun:sqlite';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { shareKey } from '../../../kit/fleet-conductor/stage-share.js';
import { barred, readActs, type Act } from '../../../kit/pipeline-council/acts.js';
import { loadElanLedgerPolicy, rxPath } from '../../../kit/elan-ledger/index.js';
import { resolveOpsValues } from '../../../kit/ops-values/reader.js';
import { COUNCIL_ACTS_KEY, councilExecutes } from '../../../kit/council-acts/index.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import type { SimWorldScenario } from '../types.js';

const MIN = 60_000, HOUR = 60 * MIN;
const stage = (id: string, owner: string, lever: string, red: boolean, value: number, queue: number) =>
  ({ id, label: id, owner, lever, red, value, target: 50, queue, queueNeed: 5, queueAgeMin: 30, starved: false, why: `${value} of 50`, action: lever, below: red });
/** pregate never moves. review gets better after every meeting. */
const stages = (reviewQueue: number) => ({ at: new Date().toISOString(), verdict: { front: 'pregate' }, organs: [], requests: [], rates: {}, aux: {}, stages: [
  stage('review', 'REVIEW-LOOP', 'reviewer-swap', true, 92, reviewQueue), stage('pregate', 'GATE-DESK', 'gate-room-request', true, 23, 21), stage('land', 'TRAIN-MANAGER', 'land-repair-lane', false, 60, 0)] });
const lines = <T>(path: string): T[] => existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as T) : [];
/** Set every time in the ledgers under `dir` back by `ms`. */
export function setBack(dir: string, ms: number): void {
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) setBack(path, ms);
    else if (/\.jsonl?$/.test(name)) writeFileSync(path, readFileSync(path, 'utf8')
      .replace(/20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g, t => new Date(Date.parse(t) - ms).toISOString()).replace(/\b1[789]\d{11}\b/g, n => String(Number(n) - ms)));
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COUNCIL-ACTS-NOT-WORDS',
  title: 'A stuck stage gets the lever, then the ops value that was not set back before, then a repair cell that carries what was tried; nothing that failed is done twice, and OP hears of it at the third meeting',
  async run({ universeRoot: root, recorder }) {
    const env = { dir: process.env.ELANOUS_STATE_DIR, source: process.env.ELANOUS_STATE_DIR_SOURCE, home: process.env.HOME, bun: process.env.BUN_OPTIONS };
    process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
    process.env.HOME = join(root, 'home');
    // The checklist is one per machine unless a run is given its own folder (--config-dir). A graph's commands take no flag, so each of them
    // starts with this file, which chooses the same folder: the repair cells land in this world's own checklist.
    const ownFolder = join(root, 'own-folder.ts');
    writeFileSync(ownFolder, `import { setElanousConfigDir } from ${JSON.stringify(resolve(import.meta.dir, '../../../elanous-config-dir.ts'))};\nsetElanousConfigDir(${JSON.stringify(root)});\n`);
    process.env.BUN_OPTIONS = `--preload=${ownFolder}`;
    const before = getElanousConfigDirOverride(), origin = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root);
    try {
      const home = join(root, 'cos/council'), readings = join(root, 'readings.json');
      for (const d of ['stage-capacity', 'elan/rx-levers', 'flow-council', 'cos/council', 'home/.elanous']) mkdirSync(join(root, d), { recursive: true });
      writeFileSync(readings, '{}');
      // At the headquarters the councils only decide until the CEO says yes (council-acts.yaml, COUNCIL-DECIDES-BUT-DOES-NOT-ACT proves that).
      // This is what they do once they may, so the value is on in this world alone.
      const on = await setOpsValue({ key: COUNCIL_ACTS_KEY, value: true, by: 'DIRECTOR', why: 'CEO «yes», in this simulated world' }, { stateRoot: root });
      if (!on.ok || !councilExecutes(root)) return { ok: false, reason: 'The councils of this world may not act', diff: JSON.stringify(on) };
      const run = async (graph: string) => {
        const r = await runGraph(resolve(import.meta.dir, `../../../../graphs/triggers/${graph}.yaml`), { input: { vars: { stateRoot: root, readingsFile: readings } }, deps: { root }, pinChildUniverse: true, quiet: true } as never) as { status: string; nodes?: { ok?: boolean }[] };
        if (r.status !== 'done') throw new Error(`${graph} ended ${r.status}: ${JSON.stringify((r.nodes ?? []).filter(n => !n.ok)).slice(0, 1500)}`);
      };
      const put = (reviewQueue: number) => writeFileSync(join(root, 'stage-capacity/latest.json'), JSON.stringify(stages(reviewQueue)));
      const live = () => resolveOpsValues(root).rows.filter(r => r.by === 'TC' && r.key !== shareKey).map(r => `${r.key}=${r.value}`);
      const board = join(root, 'release/features.sqlite');
      const cells = () => { if (!existsSync(board)) return []; const db = new Database(board, { readonly: true });
        try { return db.query("SELECT feature_id AS id, body FROM assignments WHERE feature_id LIKE 'COUNCIL-UNBLOCK-%' ORDER BY feature_id").all() as { id: string; body: string }[]; } finally { db.close(); } };
      const toOp = () => { const p = join(root, 'msg/messages.db'); if (!existsSync(p)) return 0; const db = new Database(p, { readonly: true });
        try { return (db.query("SELECT count(*) AS n FROM msg_messages WHERE recipient = 'OP' AND body LIKE '%The pregate stage did not get better%'").get() as { n: number }).n; } finally { db.close(); } };
      const rows = rxPath(root, 'organ', { organ: 'tc' }, loadElanLedgerPolicy()), decisions = join(root, 'flow-council/lever-decisions.jsonl');
      const acts: Act[][] = [], applied: number[] = [], op: number[] = [], checks: string[] = [];

      // The meeting of another stage took this step two hours ago and set it back (12-22: rev 312, taken again as rev 346).
      const undone = (stage: string, key: string, from: number, to: number) => appendFileSync(decisions, JSON.stringify({ action: 'revert', now: Date.now() - 2 * HOUR, by: 'TC', stage, lever: { key }, from, to, baseline: 26, observed: 21 }) + '\n');
      undone('review', 'pregate-host-spread.yaml#spread.local_headroom_max', 0.75, 0.8);
      for (let i = 0; i < 5; i++) {
        put(32);
        if (i === 4) undone('pregate', 'stage-slots.yaml#stages.test.remote_lane.unmeasured_slots_per_host', 5, 6); // tried while the second repair cell is open
        const known = readActs(home).length;
        await run('pipeline-council');
        acts.push(readActs(home).slice(known).map(a => a.act)); applied.push(live().length); op.push(toOp());
        // Each owner answers this meeting's order on the newest row that names it. pregate's lever says the jam is not there; review's lever runs.
        for (const a of readActs(home).slice(known).map(x => x.act).filter(x => x.kind === 'door')) for (const r of lines<{ id: string; actor: string }>(rows).filter(x => x.actor === a.owner).slice(-1)) appendFileSync(join(root, 'elan/rx-levers', `${r.actor}.jsonl`), JSON.stringify({ at: new Date().toISOString(), rx: r.id,
          ...(r.actor === 'GATE-DESK' ? { lever: 'gate-room-request', result: 'failed', why: 'the jam is not mine' } : { lever: 'reviewer-swap', result: 'pulled' }) }) + '\n');
        const back = (ms: number) => { for (const d of ['cos/council', 'elan', 'flow-council']) setBack(join(root, d), ms); };
        back(25 * MIN); put(20);
        const decided = lines(decisions).length;
        await run('pipeline-council-check');
        checks.push(...lines<{ action: string }>(decisions).slice(decided).map(d => d.action));
        back(35 * MIN);
        if (i === 3) { // the first repair cell ends (the judge signs it); the jam does not
          const made = cells()[0];
          if (!made) return { ok: false, reason: 'No repair cell after the tries', diff: JSON.stringify({ acts, results: readActs(home).map(a => a.result), applied, op }) };
          const db = new Database(board);
          db.run("UPDATE assignments SET status = 'green' WHERE feature_id = ?", [made.id]); db.close();
        }
      }
      const of = (id: string) => acts.map(m => m.find(a => a.stage === id)).map(a => a ? `${a.kind} ${a.act.replace(/-\d{12}$/, '')}` : 'none');
      const madeIds = acts.flat().filter(a => a.kind === 'cell').map(a => a.act);
      const seen = { pregate: of('pregate'), review: of('review'), cells: new Set(madeIds).size, onBoard: cells().length, op, applied, checks: [...new Set(checks)], left: live(),
        says: acts.every(m => m.find(a => a.stage === 'pregate')?.what.includes('0.75 → 0.8 (review) was set back')), late: cells().map(c => c.body.includes('5 → 6 (pregate) was set back')) };
      recorder.event('council.acts', seen);
      const cell = 'cell COUNCIL-UNBLOCK-PREGATE';
      const want = { pregate: ['door gate-room-request', 'value stage-slots.yaml#stages.test.remote_lane.unmeasured_slots_per_host', cell, cell, cell],
        review: Array(5).fill('door reviewer-swap'), cells: 2, onBoard: 2, op: [0, 0, 1, 1, 1], applied: [0, 1, 0, 0, 0], checks: ['revert'], left: [], says: true, late: [false, true] };
      if (JSON.stringify(seen) !== JSON.stringify(want)) return { ok: false, reason: 'The council repeated itself', diff: JSON.stringify({ seen, want }) };

      // An old success does not clear a newer failure.
      const start = Date.now(), at = (h: number) => new Date(start + h * HOUR).toISOString();
      const past = (h: number, result: 'better' | 'no-effect') => ({ act: { stage: 'pregate', kind: 'value', act: 'K', at: at(h) } as Act, result: { of: 'x', at: at(h), result, value: 1, queue: 1, why: '' } });
      const row = stages(1).stages[1] as never, p = { bar_h: 24, better_ratio: 0.1 } as never, bars = (h: ReturnType<typeof past>[]) => barred(row, h, [], p, start + 5 * HOUR).has('K');
      return bars([past(3, 'no-effect'), past(1, 'better')]) && !bars([past(1, 'no-effect'), past(3, 'better')]) ? { ok: true } : { ok: false, reason: 'The bar is not read in time order', diff: 'an old success cleared a newer failure' };
    } finally {
      if (before) setElanousConfigDir(before, origin); else resetElanousConfigDir();
      for (const [k, v] of [['ELANOUS_STATE_DIR', env.dir], ['ELANOUS_STATE_DIR_SOURCE', env.source], ['HOME', env.home], ['BUN_OPTIONS', env.bun]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  },
}];
