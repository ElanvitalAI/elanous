// RNR-LEDGER-SYNC-TC-SPACE (대표 12-19 07:5x «TC 관련 서브 조율자들이 TC 스페이스 아래에 있어야 하는데 리셋됐다 · 판올림 때 리셋인지 els 어딘가
// R&R 이 있어서인지»). No shadow mode.
// S (12-19 07:5x measured on the HQ): `els ls` loops[] put BOTTLENECK-DOCTOR · BRD · DSP · RUN-DOCTOR · TRAIN-MANAGER · GATE-DESK in TC
//    (agent.yaml space: TC) while their live view tabs sat in OP (bottleneck-doctor · brd · dsp) and SUP (train-manager · run-doctor ·
//    gate-desk) — exactly the rows of <state>/els/loop-view-tabs.json written 12-09 14:30. The loop-tabs reconciler (`eln loop trigger
//    tabs` · every rail register and every els start) reopened that snapshot: not a version reset — a third R&R ledger nobody synced.
//    The OP organ still declared bottleneck-doctor ⊕ run-doctor (12-09) though liaison-map moved them to TC (12-18).
// 08:3x 대표 «저런 중복된 원장은 제거하든지 공용 부분을 포함시키든지 · 신호가 엇갈리게 만드는 것을 빼라» — liaison-map `up:` is the one
//    membership source; the tab space derives from it (owners.ts upSpace) and the cache keeps no space.
// Synthetic events on the shipped tables (liaison-map · organ.yaml · agent.yaml · the real reconciler with a fake els):
//   RECONCILE  a 12-09 cache (rows still carrying ws OP/SUP) ⊕ six view panes in OP/SUP → ONE reconciler pass closes the six and opens
//              the six in TC (the cache's ws is never read) · the cache is rewritten without a space · a second pass changes nothing
//   DERIVE     one line changed in a copy of the tree (liaison-map DSP up: TC → OP) → membership · the `els ls` loop row · the planned
//              view tab all follow to OP · the TC organ still listing dsp is refused (organ-member-up) until the organ follows
//   REPAIR-OFF honoring the cache's old ws (the pre-fix reconciler) keeps the snapshot → RED (the fix is load-bearing)
//   LINT       the shipped ledgers agree (0) · 12-09 OP organ → organ-member-up ×2 · space: repeating the derivation → space-duplicate ·
//              a TC child in SUP → child-space · missing from the TC organ → child-not-member · a liaison loop row with no agent →
//              child-no-agent
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadLoopViewPolicy, loopElsRows, placeLoopViewTabs, planLoopViewTabs, readLoopViewTabs, loopViewTabsPath, type LoopViewTabDecl } from '../../../loop-agent/v3/loop-view.js';
import { loopMembership, readAgents } from '../../../kit/supervisor-index/owners.js';
import { DEFAULT_ORG } from '../../../org/org-map.js';
import { reconcileLoopTabs } from '../../../loops/trigger-cli.js';
import { lintOrganRnr, shippedOrganRnrInput } from '../../../kit/elan-organ/organ-rnr-lint.js';
import { parse as parseYaml } from 'yaml';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const BIN = join(REPO, 'bin', 'elanous.mjs');
const WS = [{ id: 'wop', name: 'OP' }, { id: 'wsup', name: 'SUP' }, { id: 'wtc', name: 'TC' }, { id: 'wgrd', name: 'GRD' }]; // GRD = the loop list tabs' space (GRD-SPACE-ORG-RENAME)
// the 12-09 14:30 record (independent literals — the HQ file read 12-19 07:5x)
const RECORD: LoopViewTabDecl[] = [
  { agent: 'bottleneck-doctor', ws: 'OP' }, { agent: 'brd', ws: 'OP' }, { agent: 'dsp', ws: 'OP' },
  { agent: 'train-manager', ws: 'SUP' }, { agent: 'run-doctor', ws: 'SUP' }, { agent: 'gate-desk', ws: 'SUP' },
];
const TC_CHILDREN = RECORD.map(r => r.agent).sort();
const pane = (agent: string, ws: string) => ({ tab: `t-${agent}-${ws}`, reach: 'local', state: 'alive', title: agent.toUpperCase(), workspace: ws,
  command: [process.execPath, BIN, 'loop', 'view', agent], address: `els:w${ws.toLowerCase()}/t-${agent}-${ws}/p1` });

async function pass(ctx: SimWorldScenarioContext, state: string, panes: ReturnType<typeof pane>[], root = REPO) {
  const actions: Array<{ op: 'open' | 'close'; agent: string; ws: string }> = [];
  await reconcileLoopTabs(root, state, {
    hqHere: false, organViewPolicyPath: null, policyPath: join(REPO, 'graphs', 'policies', 'loop-tabs.yaml'),
    els(args) {
      if (args[0] === 'new' && args.includes('view')) actions.push({ op: 'open', agent: args[args.indexOf('view') + 1]!, ws: args[2]! });
      if (args[0] === 'tab' && args[1] === 'close') { const p = panes.find(x => x.tab === args[3]); if (p) actions.push({ op: 'close', agent: p.command[4]!, ws: p.workspace }); }
      return { status: 0, stdout: args[0] === 'ls' ? JSON.stringify({ workspaces: WS, panes }) : '', stderr: '' };
    },
  });
  ctx.recorder.event('loop-tabs', { panes: panes.map(p => `${p.command[4]}@${p.workspace}`), actions });
  return actions;
}
const key = (rows: Array<{ op?: string; agent: string; ws: string }>) => rows.map(r => `${r.op ?? ''}:${r.agent}@${r.ws}`).sort();

async function reconcile(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  const state = join(ctx.universeRoot, 'state'); mkdirSync(join(state, 'els'), { recursive: true });
  // the cache as an older install wrote it (v1 rows WITH ws) — the 12-09 picture
  writeFileSync(loopViewTabsPath(state), `${JSON.stringify({ version: 1, tabs: RECORD })}\n`);
  const first = await pass(ctx, state, RECORD.map(r => pane(r.agent, r.ws)));
  const want = [...RECORD.map(r => `close:${r.agent}@${r.ws}`), ...RECORD.map(r => `open:${r.agent}@TC`)].sort();
  if (JSON.stringify(key(first)) !== JSON.stringify(want)) return fail('RECONCILE: one pass moves the six TC children from OP/SUP to TC (the cache ws is ignored)', { want, got: key(first) });
  const second = await pass(ctx, state, RECORD.map(r => pane(r.agent, 'TC')));
  if (second.length) return fail('RECONCILE: a second pass with the six in TC changes nothing', second);
  if (JSON.stringify(readLoopViewTabs(state).sort()) !== JSON.stringify(TC_CHILDREN)) return fail('RECONCILE: the cache names the open views only', readLoopViewTabs(state));
  // empty cache (no view ever opened) → no view action (checklist 10)
  const empty = join(ctx.universeRoot, 'state-empty'); mkdirSync(empty, { recursive: true });
  const none = await pass(ctx, empty, RECORD.map(r => pane(r.agent, r.ws)));
  if (none.length) return fail('RECONCILE: an empty cache changes no view tab', none);
  return null;
}

/** checklist 6: liaison-map unreadable → the derivation is unknown → no loop view tab moves (never the L0 fallback). */
async function readFail(ctx: SimWorldScenarioContext, repo: string): Promise<SimWorldScenarioOutcome | null> {
  // broken YAML · actors {} · actors [] · no actors — none of them can derive a membership → no loop view moves, a reason on stderr
  const cases: Record<string, string> = { broken: 'actors: [broken\n', 'empty-map': 'actors: {}\n', 'empty-list': 'actors: []\n', absent: 'version: 1\n' };
  for (const [name, text] of Object.entries(cases)) {
    writeFileSync(join(repo, 'graphs', 'policies', 'liaison-map.yaml'), text);
    const state = join(ctx.universeRoot, `state-readfail-${name}`); mkdirSync(join(state, 'els'), { recursive: true });
    writeFileSync(loopViewTabsPath(state), `${JSON.stringify({ version: 2, tabs: RECORD.map(r => ({ agent: r.agent })) })}\n`);
    const errs: string[] = [];
    const write = process.stderr.write.bind(process.stderr);
    (process.stderr as { write: unknown }).write = (chunk: unknown) => { errs.push(String(chunk)); return true; };
    let acts: Awaited<ReturnType<typeof pass>>;
    try { acts = await pass(ctx, state, RECORD.map(r => pane(r.agent, 'TC')), repo); } finally { (process.stderr as { write: unknown }).write = write; }
    ctx.recorder.event('read-fail', { case: name, actions: acts, stderr: errs });
    if (acts.length) return fail(`READ-FAIL ${name}: an unusable liaison-map moves no view tab`, acts);
    if (!errs.some(e => e.includes('liaison-map.yaml unreadable'))) return fail(`READ-FAIL ${name}: the refusal is recorded`, errs);
  }
  return null;
}

async function derive(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  // a copy of the tree's membership ledgers: every agent.yaml ⊕ liaison-map with ONE line changed (DSP up: TC → OP)
  const repo = join(ctx.universeRoot, 'repo');
  const src = join(REPO, 'graphs', 'loop-agents');
  for (const id of readdirSync(src)) {
    const f = join(src, id, 'agent.yaml');
    if (!existsSync(f)) continue;
    mkdirSync(join(repo, 'graphs', 'loop-agents', id), { recursive: true }); copyFileSync(f, join(repo, 'graphs', 'loop-agents', id, 'agent.yaml'));
  }
  mkdirSync(join(repo, 'graphs', 'policies'), { recursive: true });
  const map = readFileSync(join(REPO, 'graphs', 'policies', 'liaison-map.yaml'), 'utf8');
  const dspLine = map.split('\n').find(l => l.startsWith('  DSP:'))!;
  if (!dspLine?.includes('up: TC,')) return fail('DERIVE: the shipped DSP row climbs to TC', dspLine);
  writeFileSync(join(repo, 'graphs', 'policies', 'liaison-map.yaml'), map.replace(dspLine, dspLine.replace('up: TC,', 'up: OP,')));
  const agents = readAgents(repo);
  const space = new Map(loopMembership(agents, DEFAULT_ORG).map(m => [m.id, m.space]));
  if (space.get('dsp') !== 'OP' || space.get('brd') !== 'TC') return fail('DERIVE: membership follows the one changed line (dsp → OP · brd stays TC)', Object.fromEntries(space));
  const rows = loopElsRows({ cardsRoot: join(repo, 'graphs', 'loop-agents'), stateRoot: join(ctx.universeRoot, 'derive-state'), now: new Date('2026-12-19T00:00:00Z'), policy: loadLoopViewPolicy(), listing: { workspaces: WS } });
  if (rows.find(r => r.agent === 'dsp')?.workspace !== 'OP') return fail('DERIVE: the els ls loop row follows', rows.find(r => r.agent === 'dsp'));
  const plan = planLoopViewTabs(placeLoopViewTabs(['dsp'], a => space.get(a)), { workspaces: WS, panes: [pane('dsp', 'TC')] }, new Map([['dsp', 'DSP']]), { currentBin: BIN });
  if (key(plan.open).join() !== ':dsp@OP' || plan.close.length !== 1) return fail('DERIVE: the view tab follows (close TC · open OP)', plan);
  const organLint = lintOrganRnr({ ...shippedOrganRnrInput(REPO), actors: (parseActors(join(repo, 'graphs', 'policies', 'liaison-map.yaml'))) });
  if (!organLint.some(e => e.code === 'organ-member-up' && e.line.includes('dsp'))) return fail('DERIVE: the TC organ still listing dsp is refused', organLint);
  return readFail(ctx, repo);
}

function repairOff(): SimWorldScenarioOutcome | null {
  const listing = { workspaces: WS, panes: RECORD.map(r => pane(r.agent, r.ws)) };
  const known = new Map(RECORD.map(r => [r.agent, r.agent.toUpperCase()]));
  // the pre-fix reconciler planned from the cache's ws — nothing moves (the «reset» of every rail)
  const unrepaired = planLoopViewTabs(RECORD, listing, known, { currentBin: BIN });
  if (unrepaired.open.length || unrepaired.close.length) return fail('REPAIR-OFF: the cache-ws plan was expected to keep the snapshot', unrepaired);
  const space = new Map(loopMembership(readAgents(REPO), DEFAULT_ORG).map(m => [m.id, m.space]));
  const repaired = planLoopViewTabs(placeLoopViewTabs(RECORD.map(r => r.agent), a => space.get(a)), listing, known, { currentBin: BIN });
  if (repaired.open.length !== 6 || repaired.open.some(o => o.ws !== 'TC')) return fail('REPAIR-OFF: the derived plan opens the six in TC', repaired);
  return null;
}

const parseActors = (path: string) => (parseYaml(readFileSync(path, 'utf8')) as { actors: Record<string, { up?: string; kind?: string }> }).actors;

function lint(): SimWorldScenarioOutcome | null {
  const shipped = shippedOrganRnrInput(REPO);
  const now = lintOrganRnr(shipped);
  if (now.length) return fail('LINT: the shipped liaison-map · organ.yaml · agent.yaml agree', now);
  const tcMembers = (shipped.organs.tc ?? []).map(m => m.agent);
  if (TC_CHILDREN.some(a => !tcMembers.includes(a))) return fail('LINT: every TC child is a TC organ member', tcMembers);
  if ((shipped.organs.op ?? []).some(m => TC_CHILDREN.includes(m.agent))) return fail('LINT: the OP organ carries no TC child', shipped.organs.op);
  const old = lintOrganRnr({ ...shipped, organs: { ...shipped.organs, op: [...(shipped.organs.op ?? []), { role: 'bottleneck', agent: 'bottleneck-doctor' }, { role: 'doctor', agent: 'run-doctor' }] } });
  if (JSON.stringify(old.map(e => e.code)) !== JSON.stringify(['organ-member-up', 'organ-member-up'])) return fail('LINT: the 12-09 OP organ is refused (organ-member-up ×2)', old);
  const sup = lintOrganRnr({ ...shipped, agents: shipped.agents.map(a => (a.id === 'gate-desk' ? { ...a, space: 'SUP' } : a)) });
  if (!sup.some(e => e.code === 'child-space' && e.line.includes('gate-desk'))) return fail('LINT: a TC child declared in SUP is refused', sup);
  const dup = lintOrganRnr({ ...shipped, agents: shipped.agents.map(a => (a.id === 'dsp' ? { ...a, space: 'TC' } : a)) });
  if (!dup.some(e => e.code === 'space-duplicate' && e.line.includes('dsp'))) return fail('LINT: agent.yaml space repeating the derivation is refused', dup);
  const ghost = lintOrganRnr({ ...shipped, actors: { ...shipped.actors, 'GHOST-LOOP': { kind: 'loop', up: 'TC' } } });
  if (!ghost.some(e => e.code === 'child-no-agent' && e.line.includes('GHOST-LOOP'))) return fail('LINT: a TC loop row with no agent.yaml is refused', ghost);
  const gone = lintOrganRnr({ ...shipped, organs: { ...shipped.organs, tc: (shipped.organs.tc ?? []).filter(m => m.agent !== 'brd') } });
  if (!gone.some(e => e.code === 'child-not-member' && e.line.includes('brd'))) return fail('LINT: a TC child missing from the TC organ is refused', gone);
  // the liaison-map lines this scene leans on (independent read)
  const map = readFileSync(join(REPO, 'graphs/policies/liaison-map.yaml'), 'utf8');
  if (!/BOTTLENECK-DOCTOR: \{ kind: loop, area: 단계 계기판/u.test(map)) return fail('LINT: BOTTLENECK-DOCTOR is the TC stage gauge in liaison-map', 'area');
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RNR-LEDGER-SYNC-TC-SPACE',
  title: 'liaison-map up is the one membership source — tab space derives from it, the cache keeps no space, one reconciler pass undoes the 12-09 snapshot · the lint refuses a duplicate or drift',
  async run(ctx) {
    for (const step of [() => reconcile(ctx), () => derive(ctx), async () => repairOff(), async () => lint()]) {
      const r = await step();
      if (r) return r;
    }
    return { ok: true };
  },
}];
