import { jointKpi } from '../fleet-spot-kpi/index.js';
import { latest as supplyTick } from '../supply-refill/depth.js';
import { watchNumbers } from '../director-catch/axes.js';
import { tune } from './levers.js';
import { councilExecutes, propose } from '../council-acts/index.js';
import { reviewNumbers } from '../review-loop/fleet.js';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { acquireLockSync } from '../../storage/file-lock.js';
import { openTriggerRegistry, requestFire, readTriggerDecl, listTriggers } from '../../loops/trigger-registry.js';
import { busPost } from '../../op-context-bus/bus.js';
import { addHold, readHolds, holdsCovering } from '../../hold-ledger/hold-ledger.js';
import { landTrainQueuePath, parseQueue } from '../../land-graph/train/queue.js';
import { conflictFilesOf, readConflictScanSummary } from '../../land-graph/conflict-route.js';
import type { LedgerRow } from '../../land-graph/land-graph.js';
import { adaptPlan, parseSmartMergeGraphPolicy, type LedgerRow as Merge } from '../../land-graph/smart-merge/plan.js';
import { noteRepairWake, readRepairWake } from '../smart-merge/repair-lane.js';
import { putRuntimePin, readRuntimePins } from '../lane-pins/index.js';
import { prepareOverlapWalk, liveHotSplitIo } from '../feature-overlap/live.js';
import { loadOverlapPolicy } from '../feature-overlap/index.js';
import { hotSplitCandidates, hotSplitCell, readHotSplitRows } from '../feature-overlap/hot-split.js';
import { fileReviewLedgerStore, projectReviewLedger } from '../stage-ledger/review.js';
import { openCore } from '../review-loop/proof.js';
import { publishPathDemand, readCapabilityDemand } from '../stage-capacity/capability-demand.js';
import { loadStageCapacity, readLatestTable } from '../stage-capacity/live.js';
import { loadCouncil, tailRows, councilHome } from '../pipeline-council/node.js';
import { MINUTE, minutesLine, chairDecision, type StageRow } from '../pipeline-council/index.js';
import { startedHere } from '../../version/node-script.js';

const repo = join(import.meta.dir, '../../..');
const yaml = (id: string) => readFileSync(join(repo, 'graphs/policies', id + '.yaml'), 'utf8');
const p = parse(yaml('flow-council'));
const limit = (n: number, max = Number.MAX_SAFE_INTEGER) => {
  if (!Number.isFinite(n)) throw Error('Invalid flow council policy');
  return Math.min(max, Math.max(1, Math.floor(n)));
};
const top = limit(p.top);
const trigger = readTriggerDecl('graphs/triggers/flow-council.yaml', repo);
const period = limit(Number(trigger.cron?.match(/^\*\/(\d+)/)?.[1]), 60) * MINUTE;
const { policy } = loadCouncil();
const rows = <T>(path: string): T[] => existsSync(path) ? tailRows(path, policy.meeting.tail_bytes) as T[] : [];
const home = (root: string) => join(root, 'flow-council');
const ledger = (root: string) => join(home(root), 'decisions.jsonl');
const json = (path: string) => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;

const churn = new Set(['merge-conflict','main-moved-overlap','stale-base-revert']);
function signals(root: string, now: number) {
  const since = now - limit(p.window_min) * MINUTE;
  const land = rows<LedgerRow>(join(root, 'land-graph/ledger.jsonl'));
  const merges = rows<Merge>(join(root, 'land-graph/smart-merge.jsonl')).filter(m => m.at >= since);
  const hits = new Set<string>(), dirty = new Map<number, number>(), hot = new Map<string, number>();
  const blocked = new Map<number, LedgerRow>();
  const conflicts = new Map(merges.map(m => [m.pr,m.conflictFiles]));
  const ticks = rows<{at: string; active: string[]}>(join(root, 'loop-agents/fed-auditor/catch/ticks.jsonl'));
  const prior = json(join(home(root), 'watch.json'));
  for (const tick of ticks) if (Date.parse(tick.at) > (prior?.at ?? since) || (tick === ticks.at(-1) && Date.parse(tick.at) >= since))
    for (const key of tick.active) hits.add(key);
  for (const r of land) {
    if (r.event === 'landed' || r.result === 'auto-merged') blocked.delete(r.pr);
    if (r.event !== 'refused' || r.synthetic) continue;
    blocked.set(r.pr, r);
    if (Date.parse(r.at) < since || !churn.has(r.cls ?? '')) continue;
    dirty.set(r.pr, (dirty.get(r.pr) ?? 0) + 1);
    for (const f of new Set([...conflictFilesOf(r.why ?? ''), ...conflicts.get(r.pr) ?? []])) hot.set(f, (hot.get(f) ?? 0) + 1);
  }
  for (const [pr,n] of dirty) if (n >= limit(p.dirty)) hits.add('dirty:' + pr);
  for (const [f,n] of hot) if (n >= limit(p.hot)) hits.add('hot:' + f);
  const rate = merges.length ? merges.filter(m => m.outcome === 'merged').length / merges.length : null;
  if (merges.length >= limit(p.min_runs) && rate !== null && rate * 100 < limit(p.success_pct,100)) hits.add('merge-rate');
  return { hits: [...hits], prior, blocked, dirty, merges, rate };
}

type Target = { file?: string; prs?: number[]; pr?: number; head?: string; cell?: string; version?: string | null };
type Decision = { runId?: string; executed?: boolean; kind: string; owner: string; at: string; deadline: string; target: Target; error?: string; cannotTell?: string; misses: number; rationale?: string };
/** `outside` replaces git and the clock only (a test, or a measured rerun). */
type Outside = Partial<Parameters<typeof prepareOverlapWalk>[0]> & { left?: () => number };
function reservations(stateRoot: string, nowMs: number, outside: Outside = {}) {
  const end = Date.now() + limit(p.map_ms, policy.meeting.source_timeout_ms);
  const walk = prepareOverlapWalk({ ...outside, stateRoot, nowMs, fetch:false, onBudget:'skip' },outside.left ?? (() => end - Date.now()));
  return walk.finish(walk.cars.map(car => car.measure()));
}
export function gather(root: string, now: number, live = reservations(root, now), recipe?: Awaited<ReturnType<typeof tune>>, scanFailed = false) {
  const conflictScan = scanFailed ? null : readConflictScanSummary(root);
  const { blocked, dirty, merges, rate, hits } = signals(root, now);
  const { map, version, unmeasured, unread } = live;
  const cannotTell = unread && unread.heads > unread.of * Number(p.unread_share_max) ? `${unread.heads} of ${unread.of} PRs were not read` : '';
  publishPathDemand(root, now, map.nodes);
  const path = landTrainQueuePath(root);
  const queue = existsSync(path) ? parseQueue(readFileSync(path,'utf8')).map(q => q.pr) : [];
  const refusals = [...blocked.values()].filter(r => queue.includes(r.pr) || map.nodes.some(n => n.pr === r.pr && n.head === r.head)).sort((a,b) => (dirty.get(b.pr) ?? 0) - (dirty.get(a.pr) ?? 0) || b.at.localeCompare(a.at));
  const overlap = map.edges.filter(e => e.level !== 'weak').sort((a,b) => b.weight - a.weight).slice(0,top);
  const reviews = fileReviewLedgerStore(root).read();
  const waiting = [...projectReviewLedger(reviews.rows).byPr.values()].filter(r => ['requested','assigned'].includes(r.state))
    .map(r => ({ pr: r.pr, score: (now - Date.parse(r.requestedAt)) * (openCore(r).length ? limit(p.core_weight) : 1) }))
    .sort((a,b) => b.score - a.score).slice(0,top);
  const inbox = rows<{id:string; status:string; line:string; ref:string}>(join(root,'failure-inbox.jsonl'));
  const failures = [...new Map(inbox.map(f => [f.id,f])).values()].filter(f => f.status !== 'closed').map(({id,line,ref}) => ({id,line,ref}));
  const capPolicy = loadStageCapacity(undefined, undefined, root);
  const capacity = readLatestTable(root, now, capPolicy.council.tableMaxAgeMin);
  const repair = rows<{at:string;result:string}>(join(root,'land-graph/repair-lane.jsonl')).at(-1);
  const demand = [
    ...(repair?.result === 'transient' && Date.parse(repair.at) >= now - period ? [{stage:'train',why:'Remote repair transient'}] : []),
    ...(capacity?.readings?.pregateWaiting ? [{stage:'pregate',why:'Pregate waiting'}] : []),
    ...(waiting.length && capacity?.reviewers && !capacity.reviewers.alive.length ? [{stage:'review',why:'No available reviewers'}] : []),
  ];
  const meetings = rows<{table: StageRow[]; red: string}>(join(councilHome(root),'minutes.jsonl'));
  const table = meetings.at(-1)?.table ?? [];
  const pipeline = minutesLine(table, chairDecision(policy, table, meetings.slice(0,-1), now));
  const latch = adaptPlan(merges, parseSmartMergeGraphPolicy(yaml('smart-merge-graph')), [], now);
  const options: Record<string,Target> = {};
  const pins = readRuntimePins(root,now);
  for (const edge of overlap) {
    const pair = map.nodes.filter(n => n.id === edge.a || n.id === edge.b);
    const prs = queue.filter(pr => pair.some(n => n.pr === pr));
    const file = edge.files.find(f => !pins.some(pin => pin.file === f));
    if (file && prs.length === 2) options['land-order'] ??= { file, prs };
    if (file && edge.order?.length === 2) options['serialize-hotfile'] ??= { file, prs: [...edge.order] };
    const cell = pair.find(n => !n.pr && n.cell)?.cell;
    if (cell && /^[\w.-]+$/.test(cell) && !holdsCovering(readHolds(root,new Date(now)),cell,new Date(now)).length) options['assign-hold'] ??= { cell };
  }
  const split = hotSplitCandidates(readHotSplitRows(root),loadOverlapPolicy().hotFileSplit,now)[0];
  if (split && version) options['split-agree'] = { file: split.file, version };
  const pending = readRepairWake(root)?.prs.map(w => ({...w})) ?? [];
  for (const {pr,head} of refusals) {
    if (!dirty.has(pr) || !churn.has(blocked.get(pr)?.cls ?? '') || !map.nodes.some(n => n.pr === pr && n.head === head)) continue;
    if (pending.some(w => w.pr === pr && w.head === head && w.freshness)) continue;
    options['pre-rebase'] ??= {pr,head};
    if (latch.probes.length) options['latch-reset'] ??= {pr,head};
  }
  const previous = rows<Decision>(ledger(root)).filter(d => d.executed !== false); // a decision nobody carried out has no result to wait for
  const tick = json(join(home(root),'last-tick.json'));
  const last = tick?.prior as (Decision & {status:string})[] | undefined;
  const prior = [...new Map(previous.map(d => [d.kind + JSON.stringify(d.target),d])).values()].filter(d =>
    Date.parse(d.at) >= (tick?.at ?? 0) || last?.some(x => x.at === d.at && x.status !== 'cleared')).map(d => {
    const t = d.target;
    const due = Date.parse(d.deadline) <= now;
    const same = t.pr ? map.nodes.some(n => n.pr === t.pr && n.head === t.head) && blocked.has(t.pr)
      : t.prs ? t.prs.every(pr => queue.includes(pr)) && Date.parse(d.deadline) <= now
      : t.cell ? !!holdsCovering(readHolds(root,new Date(now)),t.cell,new Date(now)).length && Date.parse(d.deadline) <= now
      : !!d.error;
    const misses = last?.find(x => x.kind === d.kind && x.at === d.at)?.misses ?? d.misses;
    return { ...d, status: !due ? 'pending' : d.error || same ? 'unfulfilled' : 'cleared', misses: !due ? misses : same || d.error ? misses + 1 : 0 };
  });
  const overdue = prior.filter(d => d.misses >= limit(p.misses)).length;
  const agenda = { cannotTell, fleetSpot: jointKpi(root, now), recipe, ...reviewNumbers(root, now), numbers: watchNumbers(root,now), prior, options, participants:p.participants,
    blocked:refusals.slice(0,top).map(({pr,cls,why}) => ({pr,cls,why})), overlap, waiting, failures, queue, pending, hits,
    capabilityDemand: readCapabilityDemand(root, now), pipeline, stages:capacity?.stages, reviewers:capacity?.reviewers, slots:capacity?.aux, demand,
    conflictScan, rate, lowLlmSuccess:latch.lowLlmSuccess, probes:latch.probes, unmeasured:[...unmeasured,...reviews.ok ? [] : ['reviews'], ...conflictScan ? [] : ['conflict scan']] };
  // The runner exposes only scalar outputs to decision nodes.
  return { outcome:'ok', overdue, available:Object.keys(options).length + hits.length, ...agenda, ask:'Diagnose missed flow decisions', context:JSON.stringify(prior), agenda:JSON.stringify(agenda) };
}

function execute(root: string, d: Decision) {
  const { file, prs, cell, pr, head, version } = d.target;
  const now = Date.parse(d.at);
  if (file && prs) {
    if (readRuntimePins(root,now).some(pin => pin.file === file)) throw Error('Lane already pinned');
    putRuntimePin(root,{ file,prs,by:d.owner,at:d.at,until:d.deadline },now);
  } else if (cell) {
    addHold(root,{ owner:d.owner, cells:[cell], by:'TC', reason:'Flow council overlap', unlock:'Next flow council', ttlMs:Date.parse(d.deadline)-now },{ now:new Date(now) });
  } else if (pr && head) {
    if (!noteRepairWake(root,{ pr,head,at:d.at,freshness:true })) throw Error('Repair already requested');
  } else if (file && version) {
    const io = liveHotSplitIo({stateRoot:root,version,map:new Error('Already measured')});
    const policy = loadOverlapPolicy().hotFileSplit, history = io.readRows();
    const c = hotSplitCandidates(history,policy,now).find(x => x.file === file);
    if (!c) throw Error('Split no longer eligible');
    const item = hotSplitCell(history,c,policy);
    io.addCell(item);
    io.append({kind:'registered',at:d.at,file,cell:item.id,owner:item.owner,weight:c.heat.weight,days:c.heat.days,pairs:c.heat.pairs});
  } else throw Error('No eligible target');
}

type Context = { runId?: string; nodeInput:{operation:string}; input?:{vars?:{stateRoot?:string}}; outputs:{conflicts?:{outcome?:string} | null; gather?:ReturnType<typeof gather>; chair?:{choice:string;rationale?:string}} };
export function runFlowNode(ctx: Context, now = Date.now(), live?: ReturnType<typeof reservations>, add?: Parameters<typeof tune>[3], io?: Parameters<typeof tune>[4], outside?: Outside, conflictIo?: import('../../land-graph/conflict-route.js').ConflictScanIo) {
  const root = ctx.input?.vars?.stateRoot ?? elanousStateRoot(), dir = home(root);
  mkdirSync(dir,{recursive:true});
  const op = ctx.nodeInput.operation;
  if (op === 'conflicts') return import('../../land-graph/conflict-route.js').then(async ({ scanConflictedPrs }) => {
    const ports = conflictIo ?? (await import('../../cli/land-graph-cli.js')).conflictScanIo(root);
    return scanConflictedPrs(root, now, ports);
  });
  if (op === 'gather') {
    const scanFailed = Object.hasOwn(ctx.outputs, 'conflicts') && !['ok', 'partial'].includes(ctx.outputs.conflicts?.outcome ?? '');
    return tune(root,now,period,add,io).then(recipe => gather(root,now,live ?? reservations(root,now,outside),recipe,scanFailed));
  }
  const release = acquireLockSync(join(dir,'.lock'),{breakDeadHolder:true});
  try {
    if (op === 'watch') {
      const {hits,prior} = signals(root,now);
      const fresh = hits.filter(h => !prior?.hits.includes(h));
      let queued = null;
      if (fresh.length) {
        const db = openTriggerRegistry(root);
        try {
          if (!listTriggers(db).some(t => t.graphId === trigger.graphId && t.stage !== 'retired')) throw Error('Flow council unavailable');
          queued = requestFire(db,trigger.graphId,new Date(now),fresh.join(', '));
        } finally { db.close(); }
      }
      writeFileSync(join(dir,'watch.json'), JSON.stringify({at:now,hits}));
      return {outcome:'ok',queued};
    }
    if (op !== 'act' || !ctx.outputs.gather) throw Error('Missing council agenda');
    const g = ctx.outputs.gather, kind = ctx.outputs.chair?.choice ?? 'defer';
    let error = '';
    if (kind === 'defer') {
      const d: Decision = { kind, owner: 'TC', rationale: ctx.outputs.chair?.rationale, at: new Date(now).toISOString(),
        deadline: new Date((Math.floor(now / period) + 1) * period).toISOString(), target: {}, misses: 0, executed: false,
        ...(g.cannotTell ? { cannotTell: g.cannotTell } : {}) };
      if (ctx.runId) d.runId = ctx.runId;
      if (!ctx.runId || !rows<Decision>(ledger(root)).some(previous => previous.runId === ctx.runId)) {
        appendFileSync(ledger(root), JSON.stringify(d) + '\n');
      }
    } else {
      if (!Object.hasOwn(g.options,kind)) throw Error('Chair chose an unavailable action');
      const d: Decision = { kind,owner:p.owners[kind],rationale:ctx.outputs.chair?.rationale,at:new Date(now).toISOString(),target:g.options[kind]!,
        deadline:new Date((Math.floor(now/period)+1)*period).toISOString(),...(g.cannotTell ? { cannotTell:g.cannotTell } : {}),misses:g.prior.find(x => x.kind === kind && JSON.stringify(x.target) === JSON.stringify(g.options[kind]))?.misses ?? 0 };
      d.executed = councilExecutes(root) && !d.cannotTell; // decided on too little: written down, not carried out, so no later meeting scores it
      if (d.executed) { try { execute(root,d); } catch (e) { error = d.error = String(e); } }
      appendFileSync(ledger(root), JSON.stringify(d)+'\n');
      if (!d.executed) propose(root,[{ council:'flow',at:d.at,stage:g.blocked.length ? 'land' : 'train',seen:{ queue:g.queue.length },cause:d.rationale ?? 'No reason given',
        action:`${d.owner}: ${kind} ${JSON.stringify(d.target)}`,expected:`${kind} target no longer blocked`,checkAt:d.deadline, ...(g.cannotTell ? { cannotTell:g.cannotTell } : {}) }]);
    }
    const body = `Flow council · ${g.recipe?.cost?.line ?? 'Cost unmeasured'} · ${JSON.stringify({...g.recipe,cost:undefined})} · ${kind} ${JSON.stringify(g.options[kind] ?? {})} · ${error || 'ok'} · ${g.blocked.length} blocked · ${g.waiting.length} waiting · ${supplyTick(root,now)?.kpi ?? 'SUPPLY unmeasured'}`;
    busPost(root,{from:'TC',type:'status',body},{now});
    if (error) return {outcome:'fail',error};
    writeFileSync(join(dir,'last-tick.json'),JSON.stringify({at:now,body,capabilityDemand:g.capabilityDemand,demand:g.demand,prior:g.prior}));
    return {outcome:'ok',kind};
  } finally { release(); }
}
if (startedHere(import.meta)) console.log(JSON.stringify(await runFlowNode(JSON.parse(readFileSync(process.env.ELANOUS_GRAPH_CONTEXT!, 'utf8')))));
