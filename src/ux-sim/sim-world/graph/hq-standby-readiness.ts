// HQ-STANDBY-READINESS — sim scene for HQ-STANDBY-READINESS-GRAPH: the «대기 본부» readiness tick ⊕ the weekly drill trigger,
// driven by synthetic observations in this scenario's test universe (no ssh · no standby host · the drill is a seam).
//   engine graph  = the real trigger graphs (graphs/triggers/hq-standby.yaml · hq-standby-drill.yaml) through runGraph; the cmd
//                   node's command is answered in-process by the trigger node (src/loops/trigger-nodes.ts) with fake ports
//   engine legacy = the trigger node functions called directly (the same ports)
// The incident is the real kit/incident ledger in the universe. Every expected value below is a literal, not product output.
//   eln --test sim world run graph --seed 1 --engine both --only HQ-STANDBY-READINESS
import { oldFormText } from '../../../graph-v2/graph-document.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { cronMatches } from '../../../domains/cron-match.js';
import { readTriggerDecl } from '../../../loops/trigger-registry.js';
import { hqStandbyDrill, hqStandbyReady } from '../../../loops/trigger-nodes.js';
import { loadIncidentPolicy, readIncidents, type IncidentIo, type IncidentNotice } from '../../../kit/incident/index.js';
import { kitIncidentPorts } from '../../../hq/standby-readiness-live.js';
import { loadHqReadinessPolicy } from '../../../hq/standby-policy.js';
import { hqStandbyRow, runDrill, type HqDrillIo, type HqLagAlertState, type HqReadinessIo, type HqReadinessRecord } from '../../../hq/standby-readiness.js';
import { agentSituationTail } from '../../../kit/liaison/agent-situation.js';
import { situationBlock, SITUATION_FILE } from '../../../kit/liaison/index.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const REPO = join(import.meta.dir, '../../../..');
const PEER = 'standby-host';
// Literal synthetic inputs (the shell's formats: LEDGER.tsv t1 row · DRILL.tsv row · the remote probe line).
const GREEN_PROBE = 'agy✓ claude✓ codex✓|✓|promote --partial';
const T1_ROW = '20261205-120000\tt1\tt1\tOK\t40\t1\t1\t5/5\tevent=- dbs_ok=5/5 standby=standby-host mirror=applied dbs=13/13 lint=0 offsite=skipped';
// Node ids passed as identifiers, not object-literal properties (PLUGIN-ONLY-RATCHET identity-field rule · same as graph-when-if-else.ts).
const READY_NODE = 'ready';
const DRILL_NODE = 'drill';

/** Local wall-clock instants (seed n shifts the whole week by n-1 weeks — weekdays and every expectation stay the same). */
const at = (seed: number, day: number, h: number, m: number): Date => new Date(2026, 11, day + (seed - 1) * 7, h, m, 0);
const stamp = (d: Date): string => {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

const fail = (diff: string, reason: string): SimWorldScenarioOutcome => ({ ok: false, diff, reason });

interface World { lagMin: number; drill: string; probe: string; now: Date }

/** Fake readiness ports over a mutable world ⊕ the real kit/incident ledger in the universe. */
function fakeReadinessIo(world: World, stateRoot: string, io: IncidentIo, mails: string[], ledger: string[], ready: { r: HqReadinessRecord | null }): HqReadinessIo {
  let state: HqLagAlertState = { lagAlertedAtMs: 0 };
  const policy = loadHqReadinessPolicy();
  return {
    peer: PEER,
    probeMirrorAppliedSec: () => Math.floor(world.now.getTime() / 1000) - world.lagMin * 60,
    probeRemote: () => world.probe,
    readLedger: () => `ts\tcmd\tmode\tresult\tseconds\tbytes\tfiles\tdbs_ok\tdetail\n${T1_ROW}\n`,
    readDrillLedger: () => world.drill,
    readState: () => state,
    writeState: (s) => { state = s; },
    writeReady: (r) => { ready.r = r; mkdirSync(join(stateRoot, 'hq-standby'), { recursive: true }); writeFileSync(join(stateRoot, 'hq-standby', 'ready.json'), JSON.stringify(r)); },
    appendLedger: (row) => { ledger.push(row.split('\t').slice(2, 4).join(' ')); },
    mail: (_key, body) => { mails.push(body); },
    raiseIncident: (detail) => kitIncidentPorts(io, policy, world.now).raise(detail),
    resolveIncident: (why) => kitIncidentPorts(io, policy, world.now).resolve(why),
  };
}

// The lines as OP/tools/hq-switch-sim.sh prints them: seconds, step, then its fields; the first line carries two of them.
const PROMOTE_OUT = ['   0s  0 start                            universe=/tmp/hqsim-abc123 mirror_age=3m', '  24s  1 restore copy                      11G', '  61s  3 msg post+readback                rc=0 found=1',
  '  88s  4 checklist status                 0.4.3 items=2 green=2', `  95s  6 lease acquire(local arbiter)      holder ${PEER} generation 1`].join('\n');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HQ-STANDBY-READINESS',
    title: '대기 본부 readiness graph: lag 45m opens once (no re-alert < 60m) · green resolves ⊕ recovery line · drill 9 days → 연습 · Sun 05:30 drill trigger · situation hq_standby row',
    async run(ctx) {
      const seed = ctx.seed;
      const root = join(ctx.universeRoot, `seed-${seed}`);
      mkdirSync(root, { recursive: true });
      const { policy: incidentPolicy } = loadIncidentPolicy();
      if (!incidentPolicy) return fail('incident-policy', 'kit/incident policy.yaml unreadable');
      const notices: IncidentNotice[] = [];
      const io: IncidentIo = { stateRoot: root, policy: incidentPolicy, notify: (n) => { notices.push(n); } };
      const mails: string[] = []; const ledger: string[] = []; const ready = { r: null as HqReadinessRecord | null };
      const drillOk = (d: Date): string => `ts\tresult\tpromote_s\treturn_s\tdetail\n${stamp(d)}\tOK\t18\t25\tstandby=standby-host mirror_age=3m\n`;
      const world: World = { lagMin: 45, drill: drillOk(at(seed, 4, 5, 30)), probe: GREEN_PROBE, now: at(seed, 6, 9, 0) };
      const fake = fakeReadinessIo(world, root, io, mails, ledger, ready);
      const graphYaml = oldFormText(readFileSync(join(REPO, 'graphs/triggers/hq-standby.yaml'), 'utf8'), join(REPO, 'graphs/triggers/hq-standby.yaml'));
      const drillYaml = oldFormText(readFileSync(join(REPO, 'graphs/triggers/hq-standby-drill.yaml'), 'utf8'), join(REPO, 'graphs/triggers/hq-standby-drill.yaml'));
      writeFileSync(join(root, 'recipes.yaml'), 'hq-standby-ready:\n  command: hq-standby-ready\nhq-standby-drill:\n  command: hq-standby-drill\n');
      writeFileSync(join(root, 'hq-standby.yaml'), graphYaml);
      writeFileSync(join(root, 'hq-standby-drill.yaml'), drillYaml);
      const input = { vars: { stateRoot: root, seatState: join(root, 'seat-state') }, stage: 'live' as const };
      let drillIo: HqDrillIo | null = null;

      /** One tick through the selected engine; returns the node's JSON line. */
      const tick = async (file: 'hq-standby.yaml' | 'hq-standby-drill.yaml'): Promise<Record<string, unknown>> => {
        const node = file === 'hq-standby.yaml' ? READY_NODE : DRILL_NODE;
        const call = (c: Parameters<typeof hqStandbyReady>[0]) => (file === 'hq-standby.yaml'
          ? hqStandbyReady(c, { now: world.now, io: fake }) : hqStandbyDrill(c, { now: world.now, io: drillIo! }));
        if (ctx.engine === 'legacy') {
          const decl = (await import('yaml')).parse(file === 'hq-standby.yaml' ? graphYaml : drillYaml) as { nodes: Array<{ node_id: string; input?: Record<string, unknown> }> };
          return call({ input, nodeInput: decl.nodes.find(n => n.node_id === node)?.input ?? {} });
        }
        let out: Record<string, unknown> = {};
        const run = await runGraph(join(root, file), { quiet: true, input, deps: { root, runBash: async (_command, opts) => {
          const c = JSON.parse(readFileSync((opts as { env?: Record<string, string> } | undefined)?.env?.ELANOUS_GRAPH_CONTEXT ?? '', 'utf8')) as Parameters<typeof hqStandbyReady>[0];
          out = await call(c);
          return { stdout: JSON.stringify(out), stderr: '', exitCode: 0 };
        } } });
        if (run.status !== 'done' || JSON.stringify(run.path) !== JSON.stringify([node, 'done'])) throw new Error(`run ${run.status} path ${run.path.join('>')} ${run.reason ?? ''}`);
        return out;
      };
      const sent = (): number => mails.length; // a call, so the checks below are not narrowed by the earlier length check
      const open = (): number => readIncidents(io).filter(i => i.key === 'hq-standby-not-ready' && i.state !== 'resolved').length;
      const rows: unknown[] = [];
      try {
        // ① lag 45 m (> 30) → red 지연 · lag alert · incident opened (one owner notice to GUARDIAN)
        let r = await tick('hq-standby.yaml');
        if (JSON.stringify(r.red) !== '["지연"]' || r.lag !== 'alert' || r.incident !== 'opened') return fail('lag-open', `① ${JSON.stringify(r)}`);
        if (mails.length !== 1 || mails[0] !== '[hq-backup ❌] ready lag · standby-host 거울 지연 45분(문턱 30분) · 원인 먼저: 원장 마지막 mirror= 줄') return fail('lag-mail', `① mails ${JSON.stringify(mails)}`);
        if (notices.length !== 1 || notices[0]!.to !== 'GUARDIAN' || open() !== 1) return fail('lag-incident', `① notices ${notices.map(n => n.to).join(',')} open ${open()}`);
        rows.push({ step: 1, red: r.red, lag: r.lag, incident: r.incident });
        // ② 20 minutes later, still 45 m behind → no re-alert inside 60 m · the same incident merges (no second notice)
        world.now = new Date(world.now.getTime() + 20 * 60_000);
        r = await tick('hq-standby.yaml');
        if (r.lag !== 'quiet' || r.incident !== 'merged' || sent() !== 1 || notices.length !== 1 || open() !== 1) return fail('lag-dedupe', `② ${JSON.stringify(r)} mails ${mails.length} notices ${notices.length}`);
        rows.push({ step: 2, red: r.red, lag: r.lag, incident: r.incident });
        // ③ lag 5 m · every part green → 준비됨 · incident resolved · one recovery line
        world.now = new Date(world.now.getTime() + 20 * 60_000); world.lagMin = 5;
        r = await tick('hq-standby.yaml');
        if (r.verdict !== 'ready' || r.lag !== 'recover' || r.incident !== 'resolved' || open() !== 0) return fail('green-resolve', `③ ${JSON.stringify(r)} open ${open()}`);
        if (sent() !== 2 || mails[1] !== '[hq-backup ✅] standby-host 거울 지연 회복 5분') return fail('recovery-line', `③ mails ${JSON.stringify(mails)}`);
        if (r.line !== '대기 본부 standby-host: 거울 지연 5분 · 무결성 13/13 · lint 0 · 본부 없이 되는 두뇌 agy 예 · claude 예 · codex 예 · 승격 도구 ✓(promote --partial) · 마지막 연습 2일 전 → 준비됨') return fail('green-line', `③ ${String(r.line)}`);
        rows.push({ step: 3, red: r.red, lag: r.lag, incident: r.incident });
        // ④ the last OK drill 9 days old (> 7) → red 연습 only · a new incident naming 연습
        world.now = at(seed, 12, 9, 40); world.drill = drillOk(at(seed, 3, 9, 40)); // Sat 12 Dec 09:40 · last OK drill Thu 3 Dec 09:40
        r = await tick('hq-standby.yaml');
        if (JSON.stringify(r.red) !== '["연습"]' || r.incident !== 'opened' || open() !== 1) return fail('drill-red', `④ ${JSON.stringify(r)}`);
        const want4 = '대기 본부 standby-host: 거울 지연 5분 · 무결성 13/13 · lint 0 · 본부 없이 되는 두뇌 agy 예 · claude 예 · codex 예 · 승격 도구 ✓(promote --partial) · 마지막 연습 9일 전 → 안 됨(연습)';
        if (r.line !== want4) return fail('drill-line', `④ ${String(r.line)}`);
        const inc = readIncidents(io).find(i => i.key === 'hq-standby-not-ready' && i.state !== 'resolved');
        if (!inc || !inc.meta.detail.startsWith('대기 본부 standby-host 안 됨: 연습 · ')) return fail('drill-incident', `④ detail ${inc?.meta.detail ?? '(none)'}`);
        rows.push({ step: 4, red: r.red, lag: r.lag, incident: r.incident });
        // ⑤ the situation board's hq_standby row (situation.json ⊕ the READY source) carries the same line
        const snap = join(root, 'snapshots'); mkdirSync(snap, { recursive: true });
        const { readHqStandbyRow } = await import('../../../kit/liaison/live.js');
        const row = readHqStandbyRow(root);
        if (JSON.stringify(row) !== JSON.stringify(hqStandbyRow(ready.r))) return fail('situation-row', `⑤ row ${JSON.stringify(row)}`);
        writeFileSync(join(snap, SITUATION_FILE), JSON.stringify({ at: world.now.toISOString(), targets: { lands_per_hour: 20, greens_per_hour: 10 }, blockedBy: {}, hqStandby: row }));
        const block = situationBlock(snap, null, { recipe: false }).split('\n');
        if (!block.includes(want4)) return fail('situation-block', `⑤ ${JSON.stringify(block)}`);
        const tail = agentSituationTail(snap, 'GUARDIAN', null, { recipe: false }).split('\n');
        if (!tail.includes('대기 본부 안 됨(연습)')) return fail('situation-tail', `⑤ ${JSON.stringify(tail)}`);
        rows.push({ step: 5, situation: 'hq_standby', verdict: row?.verdict, red: row?.red });
        // ⑥ the weekly drill trigger: its declared cron fires at Sunday 05:30 only → the drill seam runs once, DRILL row OK
        const decl = readTriggerDecl('graphs/triggers/hq-standby-drill.yaml', REPO);
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const probes: Array<[string, Date]> = [['Sun 05:30', at(seed, 13, 5, 30)], ['Sat 05:30', at(seed, 12, 5, 30)], ['Mon 05:30', at(seed, 14, 5, 30)], ['Sun 06:30', at(seed, 13, 6, 30)], ['Wed 05:30', at(seed, 9, 5, 30)]];
        const drillRows: string[] = []; let promotes = 0; const clock = [0, 18_000, 43_000];
        const fired: string[] = [];
        for (const [name, when] of probes) {
          if (!decl.cron || !cronMatches(decl.cron, when, { timeZone: tz })) continue;
          fired.push(name); world.now = when; let ci = 0;
          drillIo = { peer: PEER, selectStandby: () => ({ selected: PEER, appliedSec: 1, rejected: [] }), promote: () => { promotes++; return PROMOTE_OUT; }, back: (u) => (u === '/tmp/hqsim-abc123' ? 1 : null),
            clockMs: () => clock[Math.min(ci++, 2)]!, appendDrill: (row) => { drillRows.push(row); }, appendLedger: (row) => { ledger.push(row.split('\t').slice(2, 4).join(' ')); }, mail: (_k, b) => { mails.push(b); } };
          const d = await tick('hq-standby-drill.yaml');
          if (d.result !== 'OK') return fail('drill-run', `⑥ ${JSON.stringify(d)}`);
        }
        if (JSON.stringify(fired) !== '["Sun 05:30"]' || promotes !== 1) return fail('drill-trigger', `⑥ fired ${JSON.stringify(fired)} promotes ${promotes}`);
        const wantDrill = `${stamp(at(seed, 13, 5, 30))}\tOK\t18\t25\tstandby=standby-host mirror_age=3m write=0 1 lease=1 return_rows=1 checklist=0.4.3 items=2 green=2`;
        if (drillRows.length !== 1 || drillRows[0] !== wantDrill) return fail('drill-row', `⑥ ${JSON.stringify(drillRows)}`);
        // ⑥b a way back that does not start says so in words, in both ledgers and in the mail; the readiness keeps the last good drill.
        const failRows: string[] = [], failLedger: string[] = [], before = mails.length;
        const bad = runDrill({ ...drillIo!, promote: () => PROMOTE_OUT.replace('universe=', 'world='), clockMs: () => 0,
          appendDrill: row => { failRows.push(row); }, appendLedger: row => { failLedger.push(row); } }, world.now);
        const words = 'way_back=«not started: the takeover named no test world»';
        if (bad.result !== 'FAIL' || !failRows[0]?.includes(words) || !failLedger[0]?.includes(words) || !mails[before]?.includes('not started')) return fail('drill-way-back', `⑥b ${JSON.stringify({ failRows, failLedger, mail: mails[before] })}`);
        mails.length = before;
        rows.push({ step: 6, fired, promotes, wayBack: words });
        // ⑦ after the drill (DRILL.tsv fed back) → 연습 green again · every part green → the incident resolves
        world.drill = `ts\tresult\tpromote_s\treturn_s\tdetail\n${drillRows[0]}\n`; world.now = at(seed, 13, 5, 40);
        r = await tick('hq-standby.yaml');
        if (r.verdict !== 'ready' || r.incident !== 'resolved' || open() !== 0 || !String(r.line).endsWith('마지막 연습 0일 전 → 준비됨')) return fail('drill-green', `⑦ ${JSON.stringify(r)}`);
        rows.push({ step: 7, red: r.red, lag: r.lag, incident: r.incident });
        if (JSON.stringify(ledger) !== JSON.stringify(['lag WARN', 'ready FAIL', 'lag WARN', 'ready FAIL', 'ready OK', 'ready FAIL', 'drill-switch OK', 'ready OK'])) return fail('ledger-rows', JSON.stringify(ledger));
      } catch (error) {
        return fail('run-failed', error instanceof Error ? error.message : String(error));
      }
      ctx.recorder.event('hq-standby:readiness', { engine: ctx.engine, seed, rows });
      return { ok: true };
    },
  },
];
