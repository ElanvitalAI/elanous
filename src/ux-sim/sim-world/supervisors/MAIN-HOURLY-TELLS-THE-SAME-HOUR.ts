// MAIN-HOURLY-TELLS-THE-SAME-HOUR — 12-31: a landing made the start command of the fleet longer than Linux takes. For two hours no server could start a mission,
// and nothing would have said so before the nightly run. Now a short list of main runs once an hour, and what turns red is a letter to OP.
// Real: the desk pass, its files, the shipped job kinds, policy, incident door and mail. Synthetic: one server and what its run says.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { finish } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds, mainSuitePorts } from '../../../kit/gate-desk/live.js';
import { mainSuiteScript, parseMainSuitePolicy } from '../../../kit/gate-desk/main-suite.js';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { measureScenes } from '../../../land-graph/train/night-scenes.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { runtimeRoot } from '../../../instance/cli-bin.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { syntheticCheckServers } from './background-starts-last.js';

const MIN = 60_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-HOURLY-TELLS-THE-SAME-HOUR',
  title: 'What the fleet hangs on is measured on main once an hour, and one that turns red reaches OP in that hour, once',
  async run(ctx) {
    const keys = ['RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'ELANOUS_PHASE_OFF'], before = keys.map(k => [k, process.env[k]] as const);
    const root = join(ctx.universeRoot, `hourly-${ctx.seed}`), store = liveDeskStore(root), kinds = loadJobKinds(); mkdirSync(root, { recursive: true });
    const noon = Math.ceil(Date.now() / (24 * 60 * MIN)) * 24 * 60 * MIN + 3 * 60 * MIN; // 12:00 in Seoul: no night begins
    Object.assign(process.env, { RESOURCE_FACTS_LEDGER: join(root, 'world.sqlite'), ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_PHASE_OFF: '1' });
    try {
      const file = parseMainSuitePolicy(readFileSync(join(runtimeRoot(), 'graphs/policies/main-suite.yaml'), 'utf8')).hourly[0]!;
      syntheticCheckServers(process.env.RESOURCE_FACTS_LEDGER!, new Date(noon).toISOString(), ['synthetic-1']);
      const pass = (at: number) => liveDispatch(root, at, { launch: () => process.pid, laneCap: () => 40, sameHead: () => () => null, room: lane => (lane === 'cheap-check' ? [{ host: 'synthetic-1', free: 8 }] : []),
        mainSuite: { ...mainSuitePorts(kinds, root, at), main: () => 'a'.repeat(40) } });
      const jobs = () => store.list('main-hourly-');
      /** One hour: asked, ended by what the server says, and read by the next pass. null = the run gave no answer. */
      const hour = (n: number, said: { failures: string[]; ran: number; unable?: string[] } | null): void => {
        const at = noon + n * 60 * MIN; pass(at); pass(at + MIN);
        assert.equal(jobs().length, n + 1, 'not one run an hour');
        const job = jobs().find(j => j.status === 'queued' || j.status === 'running')!; store.write({ ...job, status: 'running', host: 'synthetic-1' });
        const path = join(store.root, 'receipts', job.key, 'receipt.json'); mkdirSync(dirname(path), { recursive: true });
        if (said) writeFileSync(path, JSON.stringify(said));
        finish(store, job.key, job.attempt, said ? { rc: 0 } : { rc: null, why: 'main-hourly its server is gone', failed: true }, at + 5 * MIN);
        for (const later of [6, 7]) pass(at + later * MIN);
      };
      const mail = (): string[] => { const m = openMsgStore(join(root, 'msg', 'messages.db')); try { return m.list('OP').map(x => x.body).filter(b => b.includes('main-hourly')); } finally { m.close(); } };
      const open = () => readIncidents({ stateRoot: root, policy: loadIncidentPolicy().policy! }).filter(r => r.key.startsWith('main-hourly:') && r.state !== 'resolved').map(r => r.key);
      const red = { failures: [`${file} > THE-START`], ran: 1 };
      hour(0, { failures: [], ran: 1 }); assert.deepEqual([mail().length, open()], [0, []], 'a green hour said something');
      assert.ok(mainSuiteScript(jobs()[0]!.params).includes(JSON.stringify(file)), 'the run does not get the named file');
      hour(1, red); assert.equal(mail().length, 1); assert.ok(mail()[0]!.includes(`${file} > THE-START`) && mail()[0]!.includes('main aaaaaaaaaaaa'), mail()[0]);
      hour(2, red); assert.equal(mail().length, 1, 'the same red was told twice');
      hour(3, { failures: [], ran: 1, unable: [`${file} > THE-START: no room`] }); assert.ok(open().includes(`main-hourly:${file}`), 'a run that could not measure it called it green');
      hour(4, null); assert.ok(open().includes('main-hourly:the run itself') && open().includes(`main-hourly:${file}`), open().join());
      hour(5, { failures: [], ran: 1 }); assert.deepEqual(open(), [], 'green again, and still open');
      const told = mail().length; hour(6, red); assert.equal(mail().length, told + 1, 'red a second time, and nobody heard');
      // The fault of 12-31: the script never ran, so its scene had no file to read and was not red.
      hour(7, { failures: [], ran: 1 }); hour(8, { failures: [], ran: 11, unable: [`${file} > THE-START: ENOENT: no such file`] });
      assert.equal(mail().length, told + 2, 'the start was no longer measured, and nobody heard'); assert.ok(mail().some(b => b.includes('could not be measured') && b.includes('ENOENT')));

      // One pack that cannot be started leaves the others their answers (12-30: 14 of 80 pieces of the night were lost).
      const said = await measureScenes(['bad.yaml', 'good.yaml'], { scenes: () => ['S'], run: async pack => { if (pack === 'bad.yaml') throw new Error('its folder is missing'); return { failing: [], unable: [] }; }, now: Date.now }, { minutes: 1, atOnce: 1 });
      assert.deepEqual([said.ran, said.failing, said.unable], [1, [], ['bad.yaml > S: its folder is missing']]);
      return { ok: true };
    } catch (error) { return simWorldFailure(String((error as Error).stack ?? error).replace(/\s+/g, ' ').slice(0, 1200)); } finally {
      for (const [k, v] of before) if (v === undefined) delete process.env[k]; else process.env[k] = v;
      resetResourceFactsCache();
    }
  },
}];
