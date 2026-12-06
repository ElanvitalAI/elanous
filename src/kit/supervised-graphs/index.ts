// kit/supervised-graphs — a supervisor's own graphs that were never registered (GUARDIAN-KPI-ACT · 12-03).
// S: the guardian pane read «out_of_policy_model_tabs ? · hands_gap ? · world_guide_age_min ?» for a day. Each KPI's `from:` is
//    right (graphs/loop-agents/guardian/agent.yaml → <stateRoot>/loop-agents/guardian/{hand-model-enforce,hand-converge,
//    world-guide}.json · the writers write exactly there), but the three graphs that write them (graphs/triggers/hand-model-enforce
//    · hand-converge · world-guide-refresh .yaml) had no row in the trigger registry: registration happens only in the rail's
//    `eln loop trigger register` step, and the rail failed at its install node since 12-02 — every graph added after the last good
//    rail (12-01 20:35) never fired, so its snapshot never existed and the KPI stayed «?». The tick only REPORTS such declarations
//    (trigger-cli triggerRegistrationAnomalies) — nobody owned closing it.
// A: the owner closes it. Rows = the agent's `supervises:` graphs with their declaration file and registry state; the guardian's
//    맥박 sub registers a missing one through the same doors `eln loop trigger register` uses (owner supervisor · ops header) —
//    create only (a differing registered declaration is the rail's `--update`, never this) · a retired row stays retired.
// 세 얼굴: 관측 = `supervised-graph` rows (unregistered · no-decl · registered · retired) / 판단 근거 = agent.yaml supervises ⊕ the
//          declaration file ⊕ the registry / 수복과 인계 = register (case ladder · refused = the door's own reason in the case).
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export interface SupervisedIn { readonly graph: string; readonly file: string | null; readonly kpis: readonly string[] }
export type SupervisedStatus = 'unregistered' | 'registered' | 'retired' | 'no-decl';
export interface SupervisedGraph { readonly graph: string; readonly file: string | null; readonly kpis: readonly string[]; readonly status: SupervisedStatus }

/** The declaration file of a supervised graph (relative to the package root): graphs/triggers/<graph>.yaml unless `file:` names another graphs/ path. */
export const declarationFile = (s: Pick<SupervisedIn, 'graph' | 'file'>): string => (s.file ? join('graphs', s.file) : join('graphs', 'triggers', `${s.graph}.yaml`));

/** Pure: the stage of the crontab-ported row of a graph (`cron-<graph>-<4 hex>`) · undefined = none. */
export function cronPortStage(graph: string, stageOf: ReadonlyMap<string, string>): string | undefined {
  const re = new RegExp(`^cron-${graph.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}-[0-9a-f]{4}$`, 'u');
  for (const [id, stage] of stageOf) if (re.test(id)) return stage;
  return undefined;
}

/** Pure: each supervised graph's state from what exists (`declared(file)`) and the registry (stage by graph id). */
export function supervisedGraphs(supervises: readonly SupervisedIn[], declared: (file: string) => boolean, stageOf: ReadonlyMap<string, string>): SupervisedGraph[] {
  return supervises.map((s) => {
    const file = declarationFile(s);
    // RES-PATROL-CRON-PORT (12-06): a graph the crontab port already runs (`cron-<graph>-<4 hex>` · src/loops/host-schedule-migrate.ts)
    // is that graph's registry row — registering the declaration too would run it twice (res-patrol: the pulse tried every tick)
    const stage = stageOf.get(s.graph) ?? cronPortStage(s.graph, stageOf);
    const status: SupervisedStatus = stage === 'retired' ? 'retired' : stage ? 'registered' : declared(file) ? 'unregistered' : 'no-decl';
    return { graph: s.graph, file: status === 'no-decl' ? null : file, kpis: s.kpis, status };
  });
}

/** Live: the rows from the package root's declarations and the instance's trigger registry · null = the registry is unreadable. */
export function liveSupervisedGraphs(root: string, stateRoot: string, supervises: readonly SupervisedIn[]): SupervisedGraph[] | null {
  try {
    const tr = require('../../loops/trigger-registry.js') as typeof import('../../loops/trigger-registry.js');
    const db = tr.openTriggerRegistry(stateRoot);
    try {
      const stageOf = new Map(tr.listTriggers(db).map(r => [r.graphId, r.stage] as const));
      return supervisedGraphs(supervises, (f) => existsSync(join(root, f)), stageOf);
    } finally { db.close(); }
  } catch { return null; }
}

/** Live: register one declaration through the register door (owner supervisor · ops header) · create only. Never throws. */
export function liveRegisterSupervised(root: string, stateRoot: string, file: string): { ok: boolean; line: string } {
  try {
    const tr = require('../../loops/trigger-registry.js') as typeof import('../../loops/trigger-registry.js');
    const cli = require('../../loops/trigger-cli.js') as typeof import('../../loops/trigger-cli.js');
    const decl = tr.readTriggerDecl(file, root);
    const why = tr.detectorOwnerRefusal(decl, cli.ownerAgentsDir(root, file)) ?? cli.opsHeaderRefusal(join(root, file), file);
    if (why) return { ok: false, line: `등록 거절 — ${why.slice(0, 160)}` };
    const db = tr.openTriggerRegistry(stateRoot);
    try {
      const r = tr.registerTrigger(db, decl);
      return { ok: true, line: `${r.row.graphId} ${r.created ? '등록' : '이미 등록'} (${r.row.stage} · ${r.row.cron ?? 'condition'})` };
    } finally { db.close(); }
  } catch (e) { return { ok: false, line: `등록 실패 ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}` }; }
}
