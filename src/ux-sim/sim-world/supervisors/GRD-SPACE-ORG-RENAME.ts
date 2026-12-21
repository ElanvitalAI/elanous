// GRD-SPACE-ORG-RENAME (대표 12-21 15:1x~15:3x · DECISIONS-OP.tsv GRD·HEAL·WATCH·DUTY·MEMORY·TRIGGER · 12-22 01:3x «적용이 안 됐다»). No shadow mode.
// S: the CEO decided the SUP workspace becomes the guardian space «GRD» (like the TC space) — GUARDIAN its space coordinator, its
//    sub-coordinators one-word names like the TC leads (FED-AUDITOR → WATCH · ADMIN → DUTY · MEMORY-STEWARD → MEMORY · TRIGGER-STEWARD →
//    TRIGGER · plus HEAL = resource/infra capability restore, «submit and forget» receiver), all climbing to GUARDIAN · GUARDIAN to OP ·
//    COS stays under OP · old names stay as aliases. 12-22 01:3x: els still showed SUP and the four liaison rows had no display and up: OP.
// A: liaison-map rows (display · aliases · up: GUARDIAN · GUARDIAN space_coordinator) ⊕ guardian agent.yaml space GRD — the four
//    children derive GRD from `up:` (owners.ts upSpace · no space line) · loop-tabs.yaml space GRD · HEAL mail → deputy GUARDIAN.
// Synthetic events on the shipped tables (liaison-map · agent.yaml · loop-tabs.yaml · mail-readers.yaml · the real reconciler, fake els):
//   MEMBER    every GUARDIAN-group loop is a GRD member · nothing is left in SUP · the TC children stay in TC
//   RENAME    after `els ws rename SUP GRD` (tabs keep their old titles) ONE reconciler pass moves nothing and renames the five view tabs
//             in place: «⭐ GUARDIAN» · WATCH · DUTY · MEMORY · TRIGGER — the TC tabs are untouched
//   MOVE      without the rename (views still in SUP, an empty GRD) ONE pass closes the five in SUP and opens them in GRD with the new titles
//   ROUTE     the new names and the old ids resolve to one actor (WATCH → FED-AUDITOR · …) · HEAL is a GRD actor whose mail the GUARDIAN reads
//   TC        the TC space is unchanged (leads · ⭐ TC · organ lint 0) · a GRD child declared in SUP is refused (child-space)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loopViewTabsPath } from '../../../loop-agent/v3/loop-view.js';
import { elsLoopTabTitle, formerTitles, isSpaceCoordinator, leadName, organId } from '../../../loop-agent/organ-id.js';
import { loopMembership, readAgents } from '../../../kit/supervisor-index/owners.js';
import { DEFAULT_ORG } from '../../../org/org-map.js';
import { reconcileLoopTabs } from '../../../loops/trigger-cli.js';
import { lintOrganRnr, shippedOrganRnrInput } from '../../../kit/elan-organ/organ-rnr-lint.js';
import { ownerOf, readReaderRegistry } from '../../../kit/mail-door/readers.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const BIN = join(REPO, 'bin', 'elanous.mjs');
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
// the decree (independent literals — DECISIONS-OP.tsv 12-21): agent id → old title (its address) → new title
const GRD: ReadonlyArray<{ agent: string; old: string; title: string }> = [
  { agent: 'guardian', old: 'GUARDIAN', title: '⭐ GUARDIAN' },
  { agent: 'fed-auditor', old: 'FED-AUDITOR', title: 'WATCH' },
  { agent: 'admin', old: 'ADMIN', title: 'DUTY' },
  { agent: 'memory-steward', old: 'MEMORY-STEWARD', title: 'MEMORY' },
  { agent: 'trigger-steward', old: 'TRIGGER-STEWARD', title: 'TRIGGER' },
];
const NAMES: Readonly<Record<string, string>> = { WATCH: 'FED-AUDITOR', DUTY: 'ADMIN', MEMORY: 'MEMORY-STEWARD', TRIGGER: 'TRIGGER-STEWARD', HEAL: 'HEAL' };
const TC: ReadonlyArray<{ agent: string; title: string }> = [
  { agent: 'tc-super-agent', title: '⭐ TC' }, { agent: 'brd', title: 'SUPPLY' }, { agent: 'dsp', title: 'DISPATCH' }, { agent: 'fleet-lead', title: 'FLEET' },
  { agent: 'review-loop', title: 'REVIEW' }, { agent: 'gate-desk', title: 'GATE' }, { agent: 'train-manager', title: 'LAND' },
  { agent: 'release-rocket', title: 'RELEASE' }, { agent: 'run-doctor', title: 'RECOVERY' },
];
type Ws = { id: string; name: string };
const pane = (agent: string, ws: Ws, title: string) => ({ tab: `t-${agent}-${ws.name}`, reach: 'local', state: 'alive', title, workspace: ws.name,
  command: [process.execPath, BIN, 'loop', 'view', agent], address: `els:${ws.id}/t-${agent}-${ws.name}/p1` });
type Act = { op: 'open' | 'close' | 'rename'; agent: string; ws: string; title?: string };

async function pass(ctx: SimWorldScenarioContext, state: string, workspaces: Ws[], panes: ReturnType<typeof pane>[]): Promise<Act[]> {
  const actions: Act[] = [];
  await reconcileLoopTabs(REPO, state, {
    hqHere: false, organViewPolicyPath: null, policyPath: join(REPO, 'graphs', 'policies', 'loop-tabs.yaml'),
    els(args) {
      if (args[0] === 'new' && args.includes('view')) actions.push({ op: 'open', agent: args[args.indexOf('view') + 1]!, ws: args[2]!, title: args[args.indexOf('--title') + 1]! });
      if (args[0] === 'tab' && args[1] === 'close') { const p = panes.find(x => x.tab === args[3]); if (p) actions.push({ op: 'close', agent: p.command[4]!, ws: p.workspace }); }
      if (args[0] === 'rename' && args[1] === 'tab') { const p = panes.find(x => x.tab === args[2]); if (p) actions.push({ op: 'rename', agent: p.command[4]!, ws: p.workspace, title: args[3]! }); }
      return { status: 0, stdout: args[0] === 'ls' ? JSON.stringify({ workspaces, panes }) : '', stderr: '' };
    },
  });
  ctx.recorder.event('loop-tabs', { workspaces: workspaces.map(w => w.name), panes: panes.map(p => `${p.command[4]}@${p.workspace}:${p.title}`), actions });
  return actions;
}
const key = (rows: readonly Act[]) => rows.map(r => `${r.op}:${r.agent}@${r.ws}${r.title ? `=${r.title}` : ''}`).sort();
const views = () => [...GRD.map(g => ({ agent: g.agent })), ...TC.map(t => ({ agent: t.agent }))];

function member(): SimWorldScenarioOutcome | null {
  const space = new Map(loopMembership(readAgents(REPO), DEFAULT_ORG).map(m => [m.id, m.space]));
  const wrong = GRD.filter(g => space.get(g.agent) !== 'GRD').map(g => `${g.agent}@${space.get(g.agent)}`);
  if (wrong.length) return fail('MEMBER: every GUARDIAN-group loop is a GRD member', wrong);
  const sup = [...space].filter(([, s]) => s === 'SUP').map(([id]) => id);
  if (sup.length) return fail('MEMBER: nothing is left in the SUP space', sup);
  const tc = TC.filter(t => space.get(t.agent) !== 'TC').map(t => `${t.agent}@${space.get(t.agent)}`);
  if (tc.length) return fail('MEMBER: the TC children stay in TC', tc);
  const policy = parseYaml(readFileSync(join(REPO, 'graphs', 'policies', 'loop-tabs.yaml'), 'utf8')) as { tabs?: { space?: string } };
  if (policy.tabs?.space !== 'GRD') return fail('MEMBER: the loop list tabs live in GRD (loop-tabs.yaml)', policy.tabs);
  return null;
}

async function rename(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  // `els ws rename SUP GRD`: the same workspace id, a new name — the tabs inside keep their old titles
  const ws: Ws[] = [{ id: 'wop', name: 'OP' }, { id: 'wsup', name: 'GRD' }, { id: 'wtc', name: 'TC' }];
  const state = join(ctx.universeRoot, 'state-rename'); mkdirSync(join(state, 'els'), { recursive: true });
  writeFileSync(loopViewTabsPath(state), `${JSON.stringify({ version: 2, tabs: views() })}\n`);
  const panes = [...GRD.map(g => pane(g.agent, ws[1]!, g.old)), ...TC.map(t => pane(t.agent, ws[2]!, t.title))];
  const acts = await pass(ctx, state, ws, panes);
  const want = GRD.filter(g => g.old !== g.title).map(g => `rename:${g.agent}@GRD=${g.title}`).sort();
  if (JSON.stringify(key(acts)) !== JSON.stringify(want)) return fail('RENAME: one pass renames the five GRD view tabs in place and moves nothing (TC untouched)', { want, got: key(acts) });
  const again = await pass(ctx, state, ws, [...GRD.map(g => pane(g.agent, ws[1]!, g.title)), ...TC.map(t => pane(t.agent, ws[2]!, t.title))]);
  if (again.length) return fail('RENAME: a second pass with the new titles changes nothing', again);
  return null;
}

async function move(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  const ws: Ws[] = [{ id: 'wop', name: 'OP' }, { id: 'wsup', name: 'SUP' }, { id: 'wtc', name: 'TC' }, { id: 'wgrd', name: 'GRD' }];
  const state = join(ctx.universeRoot, 'state-move'); mkdirSync(join(state, 'els'), { recursive: true });
  writeFileSync(loopViewTabsPath(state), `${JSON.stringify({ version: 2, tabs: views() })}\n`);
  const panes = [...GRD.map(g => pane(g.agent, ws[1]!, g.old)), ...TC.map(t => pane(t.agent, ws[2]!, t.title))];
  const acts = await pass(ctx, state, ws, panes);
  const want = [...GRD.map(g => `close:${g.agent}@SUP`), ...GRD.map(g => `open:${g.agent}@GRD=${g.title}`)].sort();
  if (JSON.stringify(key(acts)) !== JSON.stringify(want)) return fail('MOVE: one pass moves the five views from SUP to GRD under their new titles (TC untouched)', { want, got: key(acts) });
  return null;
}

function route(): SimWorldScenarioOutcome | null {
  for (const [name, id] of Object.entries(NAMES)) {
    if (organId(name) !== id || organId(id) !== id) return fail(`ROUTE: ${name} and ${id} resolve to one actor`, { name: organId(name), id: organId(id) });
    if (leadName(id) !== name || leadName(name) !== name) return fail(`ROUTE: ${id} shows as ${name}`, leadName(id));
  }
  if (!isSpaceCoordinator('GUARDIAN') || elsLoopTabTitle('GUARDIAN') !== '⭐ GUARDIAN') return fail('ROUTE: GUARDIAN is the starred GRD coordinator', elsLoopTabTitle('GUARDIAN'));
  if (JSON.stringify(formerTitles('WATCH')) !== JSON.stringify(['FED-AUDITOR', 'WATCH'])) return fail('ROUTE: the old title of WATCH is FED-AUDITOR', formerTitles('WATCH'));
  const map = parseYaml(readFileSync(join(REPO, 'graphs', 'policies', 'liaison-map.yaml'), 'utf8')) as { actors: Record<string, { up?: string }> };
  const ups = Object.fromEntries([...Object.values(NAMES), 'GUARDIAN', 'COS'].map(id => [id, map.actors[id]?.up]));
  const wantUps = { ...Object.fromEntries(Object.values(NAMES).map(id => [id, 'GUARDIAN'])), GUARDIAN: 'OP', COS: 'OP' };
  if (JSON.stringify(ups) !== JSON.stringify(wantUps)) return fail('ROUTE: the five climb to GUARDIAN · GUARDIAN and COS to OP', ups);
  // HEAL-LOOP-BODY supplies its own reader; it no longer forwards to the guardian.
  const reg = readReaderRegistry();
  const heal = ownerOf(reg, 'HEAL', () => false);
  if (heal !== null) return fail('ROUTE: HEAL owns its mailbox after HEAL-LOOP-BODY', heal);
  return null;
}

function tcUnchanged(): SimWorldScenarioOutcome | null {
  for (const t of TC) {
    const address = t.agent === 'tc-super-agent' ? 'TC' : readAgents(REPO).find(a => a.id === t.agent)?.address ?? t.agent;
    if (elsLoopTabTitle(address) !== t.title) return fail(`TC: ${t.agent} keeps its title ${t.title}`, elsLoopTabTitle(address));
  }
  const shipped = shippedOrganRnrInput(REPO);
  const now = lintOrganRnr(shipped);
  if (now.length) return fail('TC: the shipped liaison-map · organ.yaml · agent.yaml agree', now);
  const drift = lintOrganRnr({ ...shipped, agents: shipped.agents.map(a => (a.id === 'fed-auditor' ? { ...a, space: 'SUP' } : a)) });
  if (!drift.some(e => e.code === 'child-space' && e.line.includes('fed-auditor') && e.line.includes('want GRD'))) return fail('TC: a GRD child declared in SUP is refused', drift);
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRD-SPACE-ORG-RENAME',
  title: 'the SUP space becomes the guardian space GRD — GUARDIAN ⭐ coordinates WATCH · DUTY · MEMORY · TRIGGER · HEAL · one reconciler pass renames or moves the tabs · old addresses still route · TC unchanged',
  async run(ctx) {
    for (const step of [async () => member(), () => rename(ctx), () => move(ctx), async () => route(), async () => tcUnchanged()]) {
      const r = await step();
      if (r) return r;
    }
    return { ok: true };
  },
}];
