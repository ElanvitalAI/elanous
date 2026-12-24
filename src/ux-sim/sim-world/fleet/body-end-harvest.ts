// BODY-END-HARVEST. S: a finished mission waited 13 minutes (median, 12-22) for the conductor's clock. Q: does its end start the harvest, once?
// A: the end marks below are files read by the shipped shell script, the event ledger and the trigger declaration are the shipped ones; hosts,
// missions and clocks are synthetic. CHECKPOINT-TO-HARVEST walks the shipped minute node, trigger registry and conductor graph over them.
// Observation: the ledger row, `body-ended` and `batch-harvested`. Decision: the mark. Recovery: the clock.
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BODY_ENDED_TOPIC, endedGatewayJobs, endedScript, noticeEndedBodies, type PlacedBody } from '../../../kit/fleet-conductor/body-ended.js';
import { loadFleetConductorPolicy, readLedger, runConductorNode, runningByAccount, runningInBody, type BatchRow, nodeHarvest, walkConductorGraph, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { cleanerLedgers, cleanersAt } from '../../../kit/fleet-conductor/cleaners-at.js';
import { readBatchOutcome, readBatchScript } from '../../../kit/fleet-conductor/batch-read.js';
import { causeOf, loadCausePolicy } from '../../../kit/fleet-conductor/failure-causes.js';
import type { ConditionProbes } from '../../../loops/trigger-conditions.js';
import { listTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers, triggersForEvent } from '../../../loops/trigger-registry.js';
import { loadMissionHarvestPolicy, registerSupervisorMission } from '../../../kit/fleet-conductor/mission-harvest.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import { appendTriggerEvent, triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import type { SimWorldScenario } from '../types.js';

const REPO = join(import.meta.dir, '../../../..'), id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const body = (name: string, host: string, more: Partial<PlacedBody> = {}): PlacedBody => ({ id: name, host, state: 'placed', executionPath: 'mission', ...more });

function hosts(root: string) {
  const state = join(root, 'hq'), dir = join(state, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  const home = (h: string) => join(root, h), work = (h: string, b: string) => join(home(h), 'work', b);
  const mission = (h: string, n: number, status: string) => { mkdirSync(join(home(h), '.elanous/agent-missions'), { recursive: true }); writeFileSync(join(home(h), '.elanous/agent-missions', `${id(n)}.json`), JSON.stringify({ missionId: id(n), status })); };
  const mark = (h: string, b: string, file: string) => { mkdirSync(work(h, b), { recursive: true }); writeFileSync(join(work(h, b), file), '0'); };
  const asked: string[] = [];
  const read = (h: string, list: readonly PlacedBody[]) => {
    const r = Bun.spawnSync(['sh', '-c', endedScript(list, b => `'${work(h, b)}'`)], { env: { ...process.env, HOME: home(h) } });
    return r.exitCode === 0 ? r.stdout.toString() : null;
  };
  const minute = (rows: PlacedBody[], down: string[] = [], inTime = true, at = '2026-12-22T10:00:00Z', during?: () => void) => noticeEndedBodies({ dir, now: new Date(at), staleMin: 60 }, rows, (h, list) => {
    asked.push(h); during?.();
    return down.includes(h) ? null : read(h, list);
  }, () => inTime);
  const ledger = () => { try { return readFileSync(triggerEventLedgerPath(state), 'utf8').trim().split('\n').map(x => JSON.parse(x) as Record<string, unknown>); } catch { return []; } };
  return { state, dir, mission, mark, minute, ledger, asked, read, work };
}
const CASES: Record<string, { title: string; run(root: string): unknown; ok(r: never): boolean }> = {
  'BODY-END-HARVEST-ONCE': { title: 'Bodies that ended are named once on the event ledger, and the conductor graph is the one that starts from it',
    run(root) {
      const w = hosts(root); w.mission('a', 1, 'completed'); w.mission('a', 2, 'running'); w.mark('b', 'fc-3', 'batch.rc'); w.mark('b', 'fc-4', 'failed');
      const rows = [body('fc-1', 'a', { missionId: id(1) }), body('fc-2', 'a', { missionId: id(2) }), body('fc-3', 'b', { executionPath: 'child-harness' }), body('fc-4', 'b'), body('fc-5', 'b', { state: 'harvested' })];
      const first = w.minute(rows), second = w.minute(rows), row = w.ledger();
      const db = openTriggerRegistry(w.state, REPO);
      try {
        registerTrigger(db, readTriggerDecl(join(REPO, 'graphs/triggers/fleet-conductor.yaml'), REPO), { packageRoot: REPO });
        return { first: first.ended, second: second.ended, rows: row.length, starts: triggersForEvent(listTriggers(db), triggerEventLedgerPath(w.state), row[0]!, s => s.replace('{stateRoot}', w.state)), clock: listTriggers(db)[0]?.condition?.maxWaitMin };
      } finally { db.close(); }
    }, ok: (r: { first: string[]; second: string[]; rows: number; starts: string[]; clock?: number }) => r.first.join() === 'fc-1,fc-3,fc-4' && !r.second.length && r.rows === 1 && r.starts.join() === 'fleet-conductor' && r.clock === 10 },
  'BODY-END-HARVEST-SILENT-HOST': { title: 'A host that does not answer ends nothing, and is asked again',
    run(root) {
      const w = hosts(root); w.mission('a', 1, 'failed'); const rows = [body('fc-1', 'a', { missionId: id(1) })];
      const silent = w.minute(rows, ['a']), before = w.ledger().length, back = w.minute(rows);
      return { silent, before, back: back.ended };
    }, ok: (r: { silent: { ended: string[]; unread: string[] }; before: number; back: string[] }) => !r.silent.ended.length && r.silent.unread.join() === 'a' && r.before === 0 && r.back.join() === 'fc-1' },
  'BODY-END-BUDGET-FAIRNESS': { title: 'With every minute used up, silent hosts in front do not keep the last host from being asked',
    run(root) {
      const w = hosts(root), rows = ['a', 'b', 'c'].map((h, i) => body(`fc-${i + 1}`, h, { missionId: id(i + 1) })); w.mission('c', 3, 'completed');
      const said = [0, 1, 2, 3].map(m => w.minute(rows, ['a', 'b'], false, `2026-12-22T10:0${m}:00Z`).ended.join());
      return { said, asked: w.asked.join('') };
    }, ok: (r: { said: string[]; asked: string }) => r.said.join('|') === '||fc-3|' && r.asked === 'abca' },
  'BODY-VANISHED-IS-SAID': { title: 'A body whose process is gone without an end mark is said to have ended within a minute, and its unknown cause goes to an owner',
    run(root) {
      const w = hosts(root), gone = Bun.spawnSync(['sh', '-c', 'echo $$']).stdout.toString().trim(), rows = ['fc-gone', 'fc-runs', 'fc-starts'].map(b => body(b, 'a', { executionPath: 'capsule' }));
      w.mark('a', 'fc-gone', 'batch.pid'); writeFileSync(join(w.work('a', 'fc-gone'), 'batch.pid'), gone);
      w.mark('a', 'fc-runs', 'batch.pid'); writeFileSync(join(w.work('a', 'fc-runs'), 'batch.pid'), String(process.pid));   // quiet, but alive
      mkdirSync(w.work('a', 'fc-starts'), { recursive: true });
      const first = w.minute(rows).ended, again = w.minute(rows).ended, causes = loadCausePolicy();
      // What the harvest writes for it: nothing it said, or its last ordinary line. A cause that is known keeps its name.
      const cause = (reason: string) => causeOf({ class: 'lost', reason }, causes), read = readBatchOutcome({ status: 0, stdout: 'FLEET_BATCH_DIED' }) as { died: string };
      const silent = cause(read.died);
      return { first, again, said: w.ledger().length, silent: silent.cause, owner: silent.owner, talked: cause('- Running the scene once more').cause, never: cause('prelaunch').cause, host: cause('host lost before envelope collection').cause };
    }, ok: (r: { first: string[]; again: string[]; said: number; silent: string; owner: string; talked: string; never: string; host: string }) => r.first.join() === 'fc-gone' && !r.again.length && r.said === 1 &&
      r.silent === 'unnamed' && r.owner === 'RUN-DOCTOR' && r.talked === 'unnamed' && r.never === 'host-lost' && r.host === 'host-lost' },
  'VANISHED-BODY-NAMES-WHO-WAS-THERE': { title: 'The letter about a body that ended without a word says when it last wrote and which cleaner was on that server then',
    run(root) {
      const w = hosts(root), spots = join(root, 'res', 'spot-workers'), over = join(w.state, 'job-overrun'), pid = Bun.spawnSync(['sh', '-c', 'echo $$']).stdout.toString().trim(); mkdirSync(spots, { recursive: true }); mkdirSync(over, { recursive: true });
      const put = (dir: string, name: string, ...rows: object[]) => writeFileSync(join(dir, name), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
      put(spots, 'events.jsonl', { ts: '2026-12-24T00:00:00Z', kind: 'x' }, { ts: '2026-12-24T01:16:24Z', kind: 'spot-pool', act: 'wait', host: 'a' }, { ts: '2026-12-24T01:16:24Z', kind: 'spot-pool', act: 'wait', host: 'b' }, { ts: '2026-12-24T01:28:00Z', kind: 'spot-pool', act: 'wait', host: 'a' });
      put(over, 'ledger.jsonl', { at: '2026-12-24T01:16:00Z', host: 'b', verdict: 'overrun' });   // its first row is younger than the window: it cannot say «nobody»
      w.mark('a', 'fc-1', 'batch.pid'); writeFileSync(join(w.work('a', 'fc-1'), 'batch.pid'), pid); writeFileSync(join(w.work('a', 'fc-1'), 'batch.err'), '- Running the scene'); const last = new Date('2026-12-24T01:16:27Z'); utimesSync(join(w.work('a', 'fc-1'), 'batch.err'), last, last);
      const mails: string[] = [], now = new Date('2026-12-24T01:20:00Z'), policy = loadFleetConductorPolicy();
      const goal = (attempts: number) => ({ id: 'G', kind: 'implement', world: 'fleet', title: 'g', done: '', route: 'goal', why: '', version: 'sim', priority: 'P1', status: 'placed', batch: 'fc-1', host: 'a', goal: 'G', at: '2026-12-24T01:00:00Z', attempts, triedHosts: [] });
      writeFileSync(join(w.dir, 'ledger.json'), JSON.stringify({ ...readLedger({ dir: w.dir }), goals: { G: goal(0) },
        batches: { 'fc-1': { id: 'fc-1', host: 'a', state: 'placed', goals: ['G'], at: '2026-12-24T01:00:00Z', account: null, executionPath: 'capsule' } } }));
      const ports = { hosts: () => ['a'], readBatch: (_h: string, id: string) => { const r = Bun.spawnSync(['sh', '-c', readBatchScript(`~/work/${id}`, id)], { env: { ...process.env, HOME: join(root, 'a') } }); return readBatchOutcome({ status: r.exitCode, stdout: r.stdout.toString() }); }, mainSubjects: () => [],
        cleanersAt: (h: string, at: string) => cleanersAt(cleanerLedgers(join(root, 'res'), w.state), h, at), mail: (_k: string, _f: string, to: string, text: string) => { mails.push(`${to}: ${text}`); return true; } } as unknown as ConductorPorts;
      const said = nodeHarvest({ now, dir: w.dir, runId: 'h', policy, ports } as unknown as ConductorDeps);
      const row = readLedger({ dir: w.dir }).batches['fc-1']?.outcomes?.[0];
      return { said, cause: row?.cause, letters: mails.filter(m => m.includes('without a known cause')), nobody: cleanersAt(cleanerLedgers(join(root, 'res'), join(root, 'none')), 'c', '2026-12-24T01:16:27Z') };
    }, ok: (r: { cause: string; letters: string[]; nobody: string }) => r.cause === 'unnamed' && r.letters.length === 1 && r.letters[0]!.startsWith('RUN-DOCTOR: ') && r.letters[0]!.includes('last word 2026-12-24T01:16:27Z') &&
      r.letters[0]!.includes('on a then: spot-workers (spot-pool wait) 01:16:24Z · not read that far back: job-overrun') && r.nobody === 'no cleaner of HQ is recorded on c then · not read that far back: job-overrun' },
  'ANSWERED-BODY-FREES-ITS-BRAIN': { title: 'A body that answered is no longer counted against its account, though HQ has not taken the answer yet',
    run() {
      const row = (more: object) => ({ id: 'b', host: 'a', state: 'placed', executionPath: 'capsule', goals: ['g'], account: 'one', brain: { route: 'r', payer: 'p', model: null }, ...more }) as unknown as BatchRow;
      const all = [row({}), row({ splitPending: '{}' }), row({ shipping: true }), row({ unread: 'the host does not answer' })];   // the last one may still run
      return { account: runningByAccount(all)['p:one'], capsule: runningInBody(all, 'capsule')['p'] };
    }, ok: (r: { account: number; capsule: number }) => r.account === 2 && r.capsule === 2 },
  'BODY-END-ALL-PLACED': { title: 'A supervisor mission and a gateway job are said to have ended like any other body',
    async run(root) {
      const w = hosts(root), missionHarvest = loadMissionHarvestPolicy(); w.mission('a', 1, 'running');
      // The row is the one the shipped harvest node writes when it takes a registered mission over.
      const said = registerSupervisorMission(w.dir, missionHarvest, { missionId: id(1), host: 'a', cell: 'SIM-ADOPTED', version: 'sim', priority: 'P1', title: 'sim', branch: 'OP/sim', checkout: '~/wt/sim', base: missionHarvest.base, seat: 'OP', claim: false }, new Date('2026-12-22T09:59:00Z'));
      if (!said.ok) throw Error(said.why);
      const ports = { endedBodies: w.read, fetchCheckpoints: () => ({ ok: true, rows: [] }), readMission: () => ({ status: 'running', id: id(1) }), mainSubjects: () => [] } as unknown as ConductorPorts;
      const node = (name: 'harvest' | 'checkpoint', minute: number) => runConductorNode(name, { now: new Date(Date.parse('2026-12-22T10:00:00Z') + minute * 60_000), dir: w.dir, runId: `${name}-${minute}`, policy: loadFleetConductorPolicy(), checkpoint: loadSpotCheckpointPolicy(spotCheckpointPolicyPath(REPO)), missionHarvest, ports });
      await node('harvest', 0); await node('checkpoint', 1); const early = w.ledger().length;
      w.mission('a', 1, 'done'); await node('checkpoint', 2); await node('checkpoint', 3);
      const row = Object.values(readLedger({ dir: w.dir }).batches)[0], events = w.ledger().map(r => JSON.stringify(r));
      const known = w.minute([body('mh-2', 'a', { missionId: id(1), adopted: { endedAt: 'known' } })]).ended;
      const jobs: Record<string, { expired: boolean; result: unknown } | undefined> = { 'g-run': { expired: false, result: null }, 'g-done': { expired: false, result: {} }, 'g-late': { expired: true, result: null } };
      const door = () => ({ result: (j: string) => { const job = jobs[j]; if (!job) throw Error('relay down'); return job; } });
      return { path: row?.executionPath ?? 'none', early, rows: events.length, named: events.every(e => e.includes(row!.id)), known, jobs: endedGatewayJobs(['g-lost', ...Object.keys(jobs)], 60, 2, door), down: endedGatewayJobs(['g-lost'], 60, 0, door) };
    }, ok: (r: { path: string; early: number; rows: number; named: boolean; known: string[]; jobs: string[] | null; down: string[] | null }) => r.path === 'none' && r.early === 0 && r.rows === 1 && r.named && !r.known.length && r.jobs?.sort().join() === 'g-done,g-late' && r.down === null },
  'BODY-END-RECEIPT-LATE': { title: 'A mission whose number HQ never wrote down is followed by the receipt its host wrote later',
    run(root) {
      const w = hosts(root), rows = [body('fc-1', 'a'), body('fc-2', 'a')]; w.mark('a', 'fc-1', 'x'); w.mark('a', 'fc-2', 'launch.pid');
      writeFileSync(join(w.work('a', 'fc-2'), 'launch.pid'), String(process.pid));
      const none = w.minute(rows).ended; w.mission('a', 1, 'running');
      writeFileSync(join(w.work('a', 'fc-1'), 'receipt.json'), JSON.stringify({ missionId: id(1), agent: 'x' }, null, 1));
      const running = w.minute(rows).ended; w.mission('a', 1, 'done');
      const done = w.minute(rows).ended, gone = Bun.spawnSync(['sh', '-c', 'echo $$']).stdout.toString().trim();
      writeFileSync(join(w.work('a', 'fc-2'), 'launch.pid'), gone);
      return { none, running, done, dead: w.minute(rows).ended };
    }, ok: (r: Record<string, string[]>) => !r.none!.length && !r.running!.length && r.done!.join() === 'fc-1' && r.dead!.join() === 'fc-2' },
  'BODY-END-ONCE-INTERRUPTED': { title: 'Two passes at once say one end once, and a pass cut off before or after its row is finished by the next one without a second row, harvested or not',
    run(root) {
      const w = hosts(root); w.mission('a', 1, 'done'); const rows = [body('fc-1', 'a', { missionId: id(1) })];
      let inner: string[] = [];
      const outer = w.minute(rows, [], true, undefined, () => { if (!inner.length) inner = ['-', ...noticeEndedBodies({ dir: w.dir, now: new Date(), staleMin: 60 }, rows, w.read, () => true).ended]; }).ended, both = w.ledger().length;
      // The marks a killed pass leaves: its claim is there and its process is gone. fc-2 died before the row, fc-3 after it, fc-4 is still at work, and
      // the clock harvested fc-5 before anyone came back to its mark.
      const gone = Bun.spawnSync(['sh', '-c', 'echo $$']).stdout.toString().trim(), claim = (b: string) => join(w.dir, 'body-ended', b);
      const later = ['fc-2', 'fc-3', 'fc-4', 'fc-5'].map((b, i) => { w.mission('a', i + 2, 'done'); writeFileSync(claim(`${b}~0`), `2026-12-22T10:00:00Z ${b === 'fc-4' ? process.pid : gone}`); return body(b, 'a', { missionId: id(i + 2), ...(b === 'fc-5' ? { state: 'harvested' } : {}) }); });
      appendTriggerEvent(triggerEventLedgerPath(w.state), BODY_ENDED_TOPIC, { batches: 'fc-3', count: 1 });
      const cut = w.minute(later).ended, again = [...w.minute(later).ended, ...w.minute(later, [], true, '2026-12-22T12:00:00Z').ended];   // two hours do not free the mark of a live pass
      const said = w.ledger().flatMap(r => String(r.batches).split(' ')).sort();
      const harvested = [body('fc-2', 'a', { state: 'harvested' })];   // said at 10:00
      w.minute(harvested, [], true, '2026-12-22T10:30:00Z'); const kept = existsSync(claim('fc-2~1'));
      // fc-4 is harvested while its pass is still alive: that mark stays, and is said once the pass is gone.
      w.minute(harvested, [], true, '2026-12-22T13:30:00Z'); const left = ['fc-2~0', 'fc-2~1', 'fc-4~0'].filter(f => existsSync(claim(f)));
      writeFileSync(claim('fc-4~0'), `2026-12-22T10:00:00Z ${gone}`); const late = w.minute(harvested, [], true, '2026-12-22T13:31:00Z').ended;
      return { inner, outer, both, cut, again, said, kept, left, late };
    }, ok: (r: { inner: string[]; outer: string[]; both: number; cut: string[]; again: string[]; said: string[]; kept: boolean; left: string[]; late: string[] }) => r.inner.join() === '-,fc-1' && !r.outer.length && r.both === 1 && r.cut.sort().join() === 'fc-2,fc-5' && !r.again.length && r.said.join() === 'fc-1,fc-2,fc-3,fc-5' && r.kept && r.left.join() === 'fc-4~0' && r.late.join() === 'fc-4' },
  'BODY-END-CHECKPOINT-TO-HARVEST': { title: 'From the shipped minute node through the trigger to the harvest under the conductor lock: minutes, not the clock',
    async run(root) {
      const w = hosts(root), t0 = Date.parse('2026-12-22T10:00:00Z'), policy = loadFleetConductorPolicy(), checkpoint = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(REPO));
      const at = new Date(t0).toISOString(), names = ['CELL-ONE', 'CELL-TWO'];
      writeFileSync(join(w.dir, 'ledger.json'), JSON.stringify({ pregates: {},
        goals: Object.fromEntries(names.map((n, i) => [n, { id: n, title: n, version: 'sim', kind: 'organ', world: 'fleet', priority: 'P1', done: '', route: 'goal', why: '', status: 'placed', batch: `fc-${i + 1}`, host: 'a', attempts: 0, at, triedHosts: [], goal: `Build ${n}` }])),
        batches: Object.fromEntries(names.map((n, i) => [`fc-${i + 1}`, { id: `fc-${i + 1}`, host: 'a', goals: [n], at, state: 'placed', executionPath: 'mission', missionId: id(i + 1), missionVerifiedAt: at }])) }));
      const status = (n: number) => (JSON.parse(readFileSync(join(root, 'a', '.elanous/agent-missions', `${id(n)}.json`), 'utf8')) as { status: string }).status;
      const locked: boolean[] = [];
      const ports = { boards: () => ['sim'], boardList: () => [], boardSet: () => true, throughput: () => ({ lands: null, target: null }), brain: async () => null, hosts: () => [], accountPin: () => ({ account: null, why: 'sim' }),
        launch: () => ({ ok: false, detail: 'sim' }), readBatch: () => null, pregateStart: () => ({ ok: false, detail: 'sim' }), pregatePoll: () => null, prReady: () => true, mail: () => true,
        prView: () => ({ state: 'OPEN', isDraft: true, head: 'a'.repeat(40) }), fetchCheckpoints: () => ({ ok: true, rows: [] }), endedBodies: w.read,
        readMission: (_h: string, batch: string) => { locked.push(existsSync(join(w.dir, 'conductor.lock'))); const n = Number(batch.slice(3)); return status(n) === 'running' ? { status: 'running', id: id(n) } : { status: 'done', id: id(n), summary: `CHILD_RESULT ${names[n - 1]} pr=5000${n} head=${'a'.repeat(12)} expect=green evidence=eln sim run fleet/X --cell X ok` }; },
      } as unknown as ConductorPorts;
      let clock = t0; const deps = (runId: string): ConductorDeps => ({ now: new Date(clock), dir: w.dir, runId, policy, checkpoint, ports });
      const probes: ConditionProbes = { now: () => new Date(clock), watch: async () => null, mtimeMs: () => null, readJson: () => undefined, readLines: p => { try { return readFileSync(p, 'utf8').split('\n').filter(Boolean); } catch { return []; } },
        cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null };
      const db = openTriggerRegistry(w.state, REPO), starts: number[] = [];
      try {
        registerTrigger(db, readTriggerDecl(join(REPO, 'graphs/triggers/fleet-conductor.yaml'), REPO), { packageRoot: REPO, now: new Date(t0) });
        // The conductor ran at minute 0. One mission ends in minute 4, the other in minute 5 (inside the cooldown of the first start).
        db.query('UPDATE graph_trigger_conditions SET last_fire_at = ? WHERE graph_id = ?').run(at, 'fleet-conductor');
        w.mission('a', 1, 'running'); w.mission('a', 2, 'running');
        for (let m = 1; m <= 9; m++) {
          clock = t0 + m * 60_000; if (m === 4) w.mission('a', 1, 'done'); if (m === 5) w.mission('a', 2, 'done');
          await runConductorNode('checkpoint', deps(`minute-${m}`));
          await tickTriggers(db, { now: () => new Date(clock), vars: { stateRoot: w.state, seatState: w.state }, probes, cutoverAfterOverride: 0, quietWindowPolicy: null, postCard: async () => 'card', scheduleAction: async () => {},
            runGraph: async (_d, _i, runId) => { starts.push(m); await walkConductorGraph(deps(runId)); return { status: 'done', runId }; } }, { only: 'fleet-conductor' });   // a conductor run registers other triggers too
        }
      } finally { db.close(); }
      const l = readLedger({ dir: w.dir });
      return { starts, waited: ['fc-1', 'fc-2'].map((b, i) => (Date.parse(l.batches[b]?.finishedAt ?? '') - t0) / 60_000 - (4 + i)), locked: locked.length > 0 && locked.every(Boolean), prs: names.map(n => l.goals[n]?.pr), free: !existsSync(join(w.dir, 'conductor.lock')),
        events: readFileSync(join(w.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => (JSON.parse(x) as { kind: string }).kind).filter(k => k === 'body-ended' || k === 'batch-harvested') };
    }, ok: (r: { starts: number[]; waited: number[]; locked: boolean; prs: number[]; free: boolean; events: string[] }) => r.starts.join() === '4,7' && r.waited.join() === '0,2' && r.locked && r.free && r.prs.join() === '50001,50002' && r.events.join() === 'body-ended,batch-harvested,body-ended,batch-harvested' },
};
export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(CASES).map(([key, c]) => ({ id: key, title: c.title,
  async run(ctx) {
    const r = await c.run(join(ctx.universeRoot, key)); ctx.recorder.event('body-end', { r } as never);
    return c.ok(r as never) ? { ok: true as const } : { ok: false as const, reason: 'the end of a body was missed, said twice, or made up', diff: JSON.stringify(r) };
  },
}));
