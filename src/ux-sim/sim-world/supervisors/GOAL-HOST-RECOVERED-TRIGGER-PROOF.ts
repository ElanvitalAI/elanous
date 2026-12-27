// GOAL-HOST-RECOVERED-TRIGGER-PROOF (0.4.18 P1 · 대표 12-16 «기기(mbpo 등)가 돌아오면 통합관제에 트리거되는 것 구현돼 있나?»).
// #46998 r1 m5: the scene drives the REAL entry points, not the pieces — only the outer boundaries are replaced:
//   producer  = liveHostHealthTick (the guardian's live tick · registry rows written by the real writeHost into an isolated world
//               ledger · its own emit wiring into {stateRoot}/loops/trigger-events.jsonl) · boundary replaced: the ssh ⊕ tailnet probe
//   wiring    = the real trigger registry: graphs/triggers/host-liveness-recovered.yaml registered (owner check against the guardian's
//               agent.yaml) · triggersForEvent on each emitted row · its node recipe resolves through recipes.yaml to the node file
//   consumer  = the graph node's step (reactStep) with the live deps (cursor over the trigger ledger · world ledger · registry tags ·
//               world-host-experiment rows) · boundaries replaced: the detached `eln` child and `eln msg post`
//   C1 / U1  down (3 transport failures) → back (ssh ⊕ tailnet ok ×2) → exactly one host.recovered row per host (down_min 22) that
//            wakes host-liveness-recovered → the experiment:allowed host's waiting experiment starts with its own host in the args
//            (start row · wait consumed) ⊕ «<host> 복귀(꺼짐 22분) · 대기 실험 1개 시작» · verify ok.
//   E1       the same host bouncing back inside 30 min → its recovery is applied but no second event.
//   E2       a host without the run tag → 0 launches · hold row · the wait stays · «보류».
//   E3       a recipe outside the allowlist → held, never run · a second consumer run re-reads nothing (cursor).
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { hostObservation, liveHostHealthTick, loadHostObservationPolicy } from '../../../kit/host-liveness/observations.js';
import { experimentRow, loadRecoveredPolicy, waitingExperiments } from '../../../kit/host-liveness/recovered.js';
import { readTriggerEvents, verifyStep } from '../../../kit/host-liveness/recovered-graph.js';
import type { ReactDeps } from '../../../kit/host-liveness/recovered.js';
import { triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { listTriggers } from '../../../loops/trigger-ledger-read.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, triggersForEvent } from '../../../loops/trigger-registry.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { WorldHostObservationEvent } from '../../../resource-ledger/world-ledger-events.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const OBS = loadHostObservationPolicy();
const POL = loadRecoveredPolicy();
const RECIPE = Object.keys(POL.recipes)[0]!;

export interface SceneObserved {
  events: Array<{ host: unknown; down_min: unknown }>;
  woke: string[][];
  secondEvents: number;
  launches: string[][];
  lines: string[];
  waitingAfter: Record<string, number>;
  holdRows: number;
  verify: Record<string, unknown>;
  rerun: number;
}

export async function recoveredScene(dir: string): Promise<{ ok: boolean; why: string[]; observed: SceneObserved }> {
  const ledger = resourceLedgerPath(dir);
  const trig = triggerEventLedgerPath(dir);
  const T0 = Math.floor(Date.now() / 60_000) * 60_000 + 60_000;
  const at = (min: number) => new Date(T0 + min * 60_000);
  // registry rows (the ledger's values — sim host names, never a list in code)
  const reg: Array<[string, string[]]> = [['sim-lab', ['experiment:allowed', 'os:windows']], ['sim-lab2', ['experiment:allowed', 'os:linux']], ['sim-personal', ['os:macos']], ['sim-idle', ['experiment:allowed']]];
  for (const [h, tags] of reg) {
    const p = writeHost({ op: 'add', host: h, by: 'GUARDIAN', reason: 'sim: registry row', kind: 'host', addTags: tags }, { ledgerPath: ledger });
    if (p.result !== 'applied') return { ok: false, why: [`registry add ${h}: ${p.result} ${p.why}`], observed: null as never };
  }
  const ob = (host: string, signal: WorldHostObservationEvent['signal'], ok: boolean, t: Date, rc?: number) =>
    hostObservation({ host, signal, ok, source: 'sim', at: t.toISOString(), ...(rc !== undefined ? { rc } : {}) });
  const tick = (now: Date) => liveHostHealthTick(now, { ledgerPath: ledger, stateRoot: dir, probe: () => [] });

  // the trigger registry with the shipped graph (owner / supervises check included)
  const db = openTriggerRegistry(dir);
  registerTrigger(db, readTriggerDecl('graphs/triggers/host-liveness-recovered.yaml', REPO), { packageRoot: REPO });
  const expand = (s: string) => s.replaceAll('{stateRoot}', dir);
  const recipes = parseYaml(readFileSync(join(REPO, 'graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, { command?: string }>;
  const launches: string[][] = []; const lines: string[] = [];
  const stub = (live: ReactDeps): ReactDeps => ({ ...live,
    launch: args => { launches.push([...args]); return { ok: true, pid: 4242 }; },
    notify: l => { lines.push(l); return true; } });
  // #46998 r1bd (b): the consumer runs only through what the event woke — each woken graph's entry node → its recipe in
  // recipes.yaml → the node file that recipe runs (imported) → its exported step with the recipe's own step argument.
  const wiring: string[] = [];
  const dispatch = async (woken: readonly string[]): Promise<Record<string, unknown>[]> => {
    const outs: Record<string, unknown>[] = [];
    for (const graphId of new Set(woken)) {
      const g = readGraphFile(join(REPO, 'graphs/triggers', `${graphId}.yaml`)) as { entry_node: string; nodes: Array<{ node_id: string; recipe?: string }> };
      const recipe = g.nodes.find(n => n.node_id === g.entry_node)?.recipe?.replace(/^cmd:/u, '') ?? '';
      const m = /"\$ELANOUS_GRAPH_DIR\/([^"]+\.ts)" (\w+)/u.exec(recipes[recipe]?.command ?? '');
      if (!m) { wiring.push(`${graphId}: entry ${g.entry_node} recipe ${recipe || '-'} runs no node file`); continue; }
      const mod = await import(resolve(REPO, 'graphs/triggers', m[1]!)) as { runNodeStep?: (s: string, r: string, o: object) => Record<string, unknown> };
      if (typeof mod.runNodeStep !== 'function') { wiring.push(`${graphId}: ${m[1]} exports no runNodeStep`); continue; }
      outs.push(mod.runNodeStep(m[2]!, dir, { ledgerPath: ledger, deps: stub }));
    }
    return outs;
  };

  recordWorldEvents([
    experimentRow({ host: 'sim-lab2', experiment: 'vm-probe-2', recipe: RECIPE, op: 'wait', reason: 'sim: a second allowed host', by: 'GUARDIAN', at: at(0).toISOString() }),
    experimentRow({ host: 'sim-lab', experiment: 'vm-probe-1', recipe: RECIPE, op: 'wait', reason: 'sim: probe when the lab host is back', by: 'GUARDIAN', at: at(0).toISOString() }),
    experimentRow({ host: 'sim-personal', experiment: 'clean-install-1', recipe: RECIPE, op: 'wait', reason: 'sim: a person\'s own machine', by: 'GUARDIAN', at: at(0).toISOString() }),
    experimentRow({ host: 'sim-idle', experiment: 'not-allowlisted', recipe: 'no-such-recipe', op: 'wait', reason: 'sim: outside the allowlist', by: 'GUARDIAN', at: at(0).toISOString() }),
  ] as never, ledger);

  // ① down: 3 ssh failures (minutes 1..3) for lab ⊕ personal ⊕ idle → tick at 4
  recordWorldEvents(['sim-lab', 'sim-lab2', 'sim-personal', 'sim-idle'].flatMap(h => [1, 2, 3].map(m => ob(h, 'ssh', false, at(m), 255))) as never, ledger);
  tick(at(4));
  // ② back: ssh ⊕ tailnet ok ×2 at 24·25 → tick at 26 (down 22 min)
  recordWorldEvents(['sim-lab', 'sim-lab2', 'sim-personal', 'sim-idle'].flatMap(h => [24, 25].flatMap(m => [ob(h, 'tailnet', true, at(m)), ob(h, 'ssh', true, at(m))])) as never, ledger);
  tick(at(26));
  const first = readTriggerEvents(trig).filter(e => e.topic === POL.topic);
  const woke = first.map(e => triggersForEvent(listTriggers(db), trig, e as unknown as Record<string, unknown>, expand));
  const reacted = await dispatch(woke.flat());
  const verify = verifyStep(dir, at(26).getTime() - 60_000 * 60);

  // E1: sim-lab bounces again inside the debounce → recovery applied, no second event
  recordWorldEvents([31, 32, 33].map(m => ob('sim-lab', 'ssh', false, at(m), 255)) as never, ledger);
  tick(at(34));
  recordWorldEvents([38, 39].flatMap(m => [ob('sim-lab', 'tailnet', true, at(m)), ob('sim-lab', 'ssh', true, at(m))]) as never, ledger);
  const bounce = tick(at(40));
  const second = readTriggerEvents(trig).filter(e => e.topic === POL.topic).length - first.length;
  const before = lines.length;
  const again = readTriggerEvents(trig).filter(e => e.topic === POL.topic).slice(first.length)
    .flatMap(e => triggersForEvent(listTriggers(db), trig, e as unknown as Record<string, unknown>, expand));
  // no new row woke anything; run the node once more anyway — the cursor must re-read nothing
  const rerunOut = await dispatch(again.length ? again : woke.flat());
  const rerun = rerunOut.reduce((n, o) => n + Number(o.reacted ?? 0), 0) + (lines.length - before);

  const L = readResourceLedger(ledger);
  const observed: SceneObserved = {
    events: first.map(e => ({ host: e.host, down_min: e.down_min })), woke, secondEvents: second, launches, lines, rerun,
    waitingAfter: Object.fromEntries(reg.map(([h]) => [h, waitingExperiments(L, h).length])),
    holdRows: L.filter(e => (e as { event: string }).event === 'world-host-experiment' && (e as unknown as { op: string }).op === 'hold').length, verify,
  };
  const why: string[] = [];
  const hosts = first.map(e => String(e.host)).sort();
  if (JSON.stringify(hosts) !== JSON.stringify(['sim-idle', 'sim-lab', 'sim-lab2', 'sim-personal'])) why.push(`C1: one event per recovered host expected, got ${hosts.join(',') || 'none'} (liveHostHealthTick emit wiring)`);
  if (!first.every(e => e.down_min === 22)) why.push(`C1: down_min 22 expected, got ${first.map(e => String(e.down_min)).join(',')}`);
  if (!woke.length || !woke.every(w => w.includes('host-liveness-recovered'))) why.push(`C1: each row must wake host-liveness-recovered (trigger registry), got ${JSON.stringify(woke)}`);
  if (wiring.length || reacted.length !== 1 || reacted[0]!.outcome !== 'ok') why.push(`C1: woken graph → entry node → recipe → node file wiring broken (${wiring.join(' · ') || JSON.stringify(reacted)})`);
  // #46998 r1bd (a): two allowed hosts came back → two launches, each naming its own host (the real argv the launch received)
  const want = (h: string) => POL.recipes[RECIPE]!.args.map(a => a.split('{host}').join(h)).join(' ');
  const got = launches.map(a => a.join(' ')).sort();
  if (JSON.stringify(got) !== JSON.stringify([want('sim-lab'), want('sim-lab2')].sort()) || got[0] === got[1]) why.push(`C1/E2: one launch per allowed host, each naming it, expected — got ${JSON.stringify(launches)}`);
  if (!lines.some(l => l.includes('sim-lab 복귀(꺼짐 22분)') && l.includes('대기 실험 1개 시작'))) why.push('C1: control line for sim-lab missing');
  if (verify.outcome !== 'ok') why.push(`C1: verify ${JSON.stringify(verify)}`);
  if (!bounce.applied.some(t => t.host === 'sim-lab' && t.to === OBS.readyHealth) || !(bounce.recoveredSkipped ?? []).some(k => k.host === 'sim-lab' && k.why.includes('debounce'))) why.push('E1: the second recovery must be applied and debounced');
  if (second !== 0) why.push(`E1: ${second} second event(s)`);
  if (rerun !== 0) why.push(`E3: a second consumer run re-read ${rerun} event(s)`);
  if (observed.waitingAfter['sim-lab'] !== 0) why.push('C1: the started wait must be consumed');
  if (observed.waitingAfter['sim-personal'] !== 1 || !lines.some(l => l.startsWith('[host.recovered] sim-personal') && l.includes('보류'))) why.push('E2: untagged host must hold (wait stays · 보류)');
  if (observed.waitingAfter['sim-idle'] !== 1 || !lines.some(l => l.startsWith('[host.recovered] sim-idle') && l.includes('보류'))) why.push('E3: a recipe outside the allowlist must be held, never run');
  if (observed.holdRows < 2) why.push(`E2/E3: hold rows ≥ 2 expected, got ${observed.holdRows}`);
  db.close();
  return { ok: why.length === 0, why, observed };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HOST-RECOVERED-TRIGGER-PROOF',
  title: 'The live health tick emits one host.recovered event per return (debounced) that wakes the graph, which starts only what waited on an experiment:allowed host',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'host-recovered-'));
    try {
      const r = await recoveredScene(dir);
      return r.ok ? { ok: true } : { ok: false, diff: r.why.join('\n'), reason: 'host-recovered scene' };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
