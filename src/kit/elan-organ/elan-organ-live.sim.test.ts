// ELAN-ORGAN-LIVE-STARTELAN sims — a live organ really starts its task Elans (one per department lane) through the assignment door,
// in parallel, each with its own lease and brain; a dead Elan's lease goes back and its unit is re-split onto a new Elan. Literal
// organ declaration (not the shipped file · rule 11), a scripted clock, fake door / Elans; every expectation is a literal.
//   LIVE-FOUR    4 department members · 4 units → 4 Elans started before any ends (parallel) · each its own lease · all done → dissolved ·
//                organ-event@1 lines in order (literal types) · seq 1..n within the generation
//   LIVE-DIES    the design Elan dies → reaped · its lease released on the door · re-split onto a 2nd design Elan (new lease) → done
//   LIVE-BRAINS  member brains: mice brain-high · design claude-acp · admin brain-base · promo gemini-acp → four routes / families /
//                channels · codex blocked → mice falls to claude-acp, admin has no brain (openrouter is not an Elan body brain)
//   LIVE-AGGREGATE  aggregate@1 on the live organ: mice 36㎡ vs admin 54㎡ → the check fails → the decision (scripted Jev) reassigns admin →
//                one rework unit → a 2nd admin Elan answers 36㎡ → package-ok · conflict-resolved → dissolved (real runGraph)
//   LIVE-COMPAT  a single-task organ (land-repair shape) still splits by hot-file lanes onto its one member
//   LIVE-BRAINS-YAML  the shipped brains.yaml loads · a claude family that is not ACP is refused
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { shippedVerbCatalog } from '../../graph-runner/verb-catalog.js';
import type { LoopVoicePolicy } from '../../loop-agent/role-llm.js';
import { elanBrain, loadBrainFamilies, parseBrainFamilies, type BrainFamilies, type ElanBrain, type RouteLookup } from './brain.js';
import { runAggregate } from './aggregate-package.js';
import type { ArtifactEnvelope } from './artifact.js';
import { driveLiveOrgan, partContract, type OrganHumanAsk, type LiveElanEnd, type LiveElanHandle, type LiveElanRequest, type LiveOrganDeps } from './live.js';
import { loadOrgans, parseOrganSpec, withVerbCalls, type OrganSpec } from './spec.js';
import { emptyBoard, organTick, type OrganNeed, type OrganState } from './tick.js';

const T0 = Date.parse('2026-12-04T01:00:00.000Z');
const CATALOG = shippedVerbCatalog().catalog;

const ORGAN = `
apiVersion: elanous/elan-organ@1
id: expo-prep
title: Expo prep
goal: one RFP in, one checked proposal package out
level: live
priority: $policies.priority
members:
  - { role: convener, kind: resident, agent: dsp, duty: d }
  - { role: doctor, kind: resident, agent: run-doctor, duty: d }
  - { role: mice, kind: task, template: mice-analyst, isolation: none, max: $policies.one, brain: brain-high, label: MICE, color: "#5b5bd6", duty: d }
  - { role: design, kind: task, template: booth-designer, isolation: none, max: $policies.one, brain: claude-acp, duty: d }
  - { role: admin, kind: task, template: admin-sheet, isolation: none, max: $policies.one, brain: brain-base, duty: d }
  - { role: promo, kind: task, template: promo-video, isolation: none, max: $policies.one, brain: gemini-acp, duty: d }
form: { source: rfp-intake, units_at_least: $policies.units, window_min: $policies.window }
dissolve: { when_all_done: true, on_budget_exhausted: true, idle_min: $policies.idle }
budget: { elan_runs_max: $policies.runs, wall_min: $policies.wall }
members_fresh_min: $policies.fresh
captain: { order: [convener, mice, doctor] }
verbs:
  - { verb: research }
  - { verb: make }
  - { verb: verify }
signals: { topics: [organ.formed], subscribers: [convener, mice] }
supervisor: { ref: captain, arg: { max_edits: $policies.one, allowed_kinds: [agent], authority: [repair, add-node] } }
contract:
  kpis: [{ name: organ_backlog, at_most: $policies.zero }, { name: organ_members_down, at_most: $policies.zero }]
  organs: { organ_backlog: [split, resplit], organ_members_down: [reap, rebind] }
policies: { priority: 3, one: 1, units: 4, window: 120, idle: 60, runs: 8, wall: 600, fresh: 30, zero: 0 }
`;
const spec = (text = ORGAN): OrganSpec => { const r = parseOrganSpec(text); if (!r.spec) throw new Error(r.errors.join(' · ')); return withVerbCalls(r.spec, CATALOG); };
const UNITS = [
  { id: 'requirements', role: 'mice', goal: 'RFP requirements table' },
  { id: 'booth-image', role: 'design', goal: 'booth image' },
  { id: 'budget', role: 'admin', goal: 'budget sheet' },
  { id: 'teaser', role: 'promo', goal: 'promo teaser' },
];

const POLICY: LoopVoicePolicy = {
  steps: ['route:terra-default'],
  grades: { 'brain-high': ['route:terra-default@subscription_only', 'route:claude-acp', 'route:gemini-acp'], 'brain-base': ['route:luna-default@subscription_only', 'route:luna-openrouter'] },
  agents: {}, condition: { fullAt: null, maxAgeMin: null },
};
const ROUTES: Record<string, { provider: string; modelId: string }> = {
  'terra-default': { provider: 'openai-codex', modelId: 'gpt-terra' },
  'luna-default': { provider: 'openai-codex', modelId: 'gpt-luna' },
  'luna-openrouter': { provider: 'openrouter', modelId: 'openai/gpt-luna' },
  'claude-acp': { provider: 'claude', modelId: 'opus' },
  'gemini-acp': { provider: 'agy', modelId: 'gemini-hydrogen' },
};
const routeOf: RouteLookup = (id) => ROUTES[id] ?? null;
const FAMILIES_YAML = `
apiVersion: elanous/elan-organ-brains@1
families:
  openai-codex: { family: codex, channel: native, prefix: '' }
  claude: { family: 'acp:claude', channel: acp, prefix: 'claude:' }
  agy: { family: 'acp:agy', channel: acp, prefix: 'agy:' }
`;
const FAMILIES = parseBrainFamilies(FAMILIES_YAML).families as BrainFamilies;

/** A world of fake Elans: each start records the call; `script(role, n)` says how the n-th Elan of a role ends. */
function world(sp: OrganSpec, script: (role: string, n: number) => LiveElanEnd | 'die') {
  let state: OrganState | null = null; let board = emptyBoard();
  let clock = 0;
  const starts: LiveElanRequest[] = []; const settledAtStart: number[] = [];
  const opened: string[] = []; const released: string[] = [];
  let settled = 0;
  const perRole: Record<string, number> = {};
  const deps: LiveOrganDeps = {
    door: {
      async open(need: OrganNeed, _brain: ElanBrain, start) {
        opened.push(need.lease);
        const h = await start();
        return 'refused' in h ? h : { body: `elan:${h.elan}`, handle: h };
      },
      release(_organ, lease) { released.push(lease); },
    },
    async start(req) {
      starts.push(req); settledAtStart.push(settled);
      const n = (perRole[req.role] = (perRole[req.role] ?? 0) + 1);
      const elan = `elan-${req.template}-${n}`;
      const end = script(req.role, n);
      const done = new Promise<LiveElanEnd>((resolveEnd, reject) => setTimeout(() => { settled += 1; if (end === 'die') reject(new Error(`${elan} process gone`)); else resolveEnd(end); }, 5));
      return { elan, done } satisfies LiveElanHandle;
    },
    brainOf: (need) => elanBrain({ member: need.brain, agent: need.template ?? 'x' }, POLICY, routeOf, FAMILIES),
    async tick(facts, now, tdeps) {
      const r = await organTick(sp, state, facts, board, now, tdeps);
      state = r.state; board = r.board;
      return r;
    },
    emit: () => undefined,
    now: () => new Date(T0 + (clock++) * 30_000),
    sleep: (ms) => new Promise(r => setTimeout(r, ms)),
  };
  return { deps, starts, settledAtStart, opened, released };
}
const env = (id: string, facts: Record<string, number | string | boolean> = {}): ArtifactEnvelope => ({ apiVersion: 'elanous/elan-artifact@1', id, kind: 'doc', title: id, path: `/tmp/${id}.md`,
  producedBy: { elan: 'self', template: 't', role: 'unknown' }, version: 1, facts });
// 출처: 내부 문서 `ELAN-ORGANS` §17 — the sim driver loop bound (scripted Elans end within 5 ms)
const DRIVE = { maxTicks: 30, tickEveryMs: 20 };
const ok = (role: string, facts: Record<string, number | string | boolean> = {}): LiveElanEnd => ({ verdict: 'done', reason: 'done-when passed', artifacts: [env(`${role}.out`, facts)] });

test('PART-LANE: a member with an isolated body (worktree) starts each part in its own lane (the lease) · isolation none = whole area', async () => {
  const iso = ORGAN.replace('template: booth-designer, isolation: none', 'template: booth-designer, isolation: worktree');
  const w = world(spec(iso), (role) => ok(role));
  await driveLiveOrgan({ spec: spec(iso), units: UNITS, ...DRIVE }, w.deps);
  expect(w.starts.map(s => `${s.role}:${s.lane}`)).toEqual(['mice:null', 'design:slot-2', 'admin:null', 'promo:null']);
});

test('LIVE-FOUR: four department Elans start in parallel through the door, each on its own lease · all done → dissolved', async () => {
  const w = world(spec(), (role) => ok(role));
  const r = await driveLiveOrgan({ spec: spec(), units: UNITS, ...DRIVE }, w.deps);
  expect(w.starts.map(s => `${s.role}:${s.template}:${s.lease}`)).toEqual(['mice:mice-analyst:slot-1', 'design:booth-designer:slot-2', 'admin:admin-sheet:slot-3', 'promo:promo-video:slot-4']);
  expect(w.settledAtStart).toEqual([0, 0, 0, 0]); // every start before any Elan ended = parallel
  expect(w.opened).toEqual(['slot-1', 'slot-2', 'slot-3', 'slot-4']);
  expect([...w.released].sort()).toEqual(['slot-1', 'slot-2', 'slot-3', 'slot-4']);
  expect(r.dissolved).toBe(true);
  expect(r.note?.unitsDone).toEqual(['requirements', 'booth-image', 'budget', 'teaser']);
  expect(r.elans.map(e => `${e.lease}:${e.elan}:${e.end}`)).toEqual(['slot-1:elan-mice-analyst-1:done', 'slot-2:elan-booth-designer-1:done', 'slot-3:elan-admin-sheet-1:done', 'slot-4:elan-promo-video-1:done']);
  expect(Object.fromEntries(Object.entries(r.outputs).map(([k, v]) => [k, v.map(a => a.id)]))).toEqual({ mice: ['mice.out'], design: ['design.out'], admin: ['admin.out'], promo: ['promo.out'] });
  expect(r.events.length).toBeGreaterThan(0);
  for (const event of r.events) {
    expect(event.say?.trim()).toBeTruthy();
    expect(event.say).not.toMatch(/[\r\n]/);
  }
  const first = r.events.filter(e => e.gen === 1).slice(0, 14).map(e => e.type);
  expect(first).toEqual(['goal.received', 'organ.formed', 'member.joined', 'captain.elected',
    'member.joined', 'assign', 'signal.sent', 'member.joined', 'assign', 'signal.sent', 'member.joined', 'assign', 'signal.sent', 'member.joined']);
  expect(r.events.filter(e => e.type === 'node.started').map(e => `${e.node}@${(e.brain as { route: string }).route}`)).toEqual(['requirements@terra-default', 'booth-image@claude-acp', 'budget@luna-default', 'teaser@gemini-acp']);
  expect(r.events.filter(e => e.type === 'node.done').map(e => e.node).sort()).toEqual(['booth-image', 'budget', 'requirements', 'teaser']);
  expect(r.events.filter(e => e.type === 'artifact.produced').length).toBe(4);
  expect(r.events.slice(-3).map(e => `${e.type}${e.kind ? `:${e.kind}` : ''}`)).toEqual(['organ.dissolved', 'signal.sent:close-channel', 'memory.saved']);
  const formed = r.events.find(e => e.type === 'organ.formed')!;
  expect(formed.depts).toEqual({ mice: { label: 'MICE', color: '#5b5bd6', template: 'mice-analyst' }, design: { label: 'design', template: 'booth-designer' }, admin: { label: 'admin', template: 'admin-sheet' }, promo: { label: 'promo', template: 'promo-video' } });
  const g1 = r.events.filter(e => e.gen === 1).map(e => e.seq);
  expect(g1).toEqual(Array.from({ length: g1.length }, (_, i) => i + 1));
});

test('LIVE-DIES: the design Elan dies → reaped · its lease released · re-split onto a new design Elan → done', async () => {
  const w = world(spec(), (role, n) => (role === 'design' && n === 1 ? 'die' : ok(role)));
  const r = await driveLiveOrgan({ spec: spec(), units: UNITS, ...DRIVE }, w.deps);
  expect(r.dissolved).toBe(true);
  expect(r.elans.filter(e => e.role === 'design').map(e => `${e.lease}:${e.elan}:${e.end}`)).toEqual(['slot-2:elan-booth-designer-1:died', 'slot-5:elan-booth-designer-2:done']);
  expect(w.released.includes('slot-2')).toBe(true);
  expect(w.released.indexOf('slot-2') < w.opened.indexOf('slot-5')).toBe(true);
  expect(r.moves.filter(m => m.kind === 'reap').map(m => `${m.slot}:${m.units?.join(',')}`)).toEqual(['slot-2:booth-image']);
  expect(r.moves.filter(m => m.kind === 'resplit').map(m => `${m.slot}:${m.units?.join(',')}`)).toEqual(['slot-5:booth-image']);
  expect(r.note?.membersDown).toEqual(['slot-2']);
  expect(r.note?.resplits).toBe(1);
  expect(r.events.filter(e => e.type === 'node.failed').map(e => e.node)).toEqual(['booth-image', 'booth-image']);
  expect(r.events.filter(e => e.type === 'assign' && e.rework === true).map(e => e.to)).toEqual(['elan-booth-designer-2']);
});

test('LIVE-NO-BODY: a department the door cannot open never «runs» — its unit waits on the budget, then the captain dissolves keeping the memory', async () => {
  const w = world(spec(), (role) => ok(role));
  const start = w.deps.start;
  const deps: LiveOrganDeps = { ...w.deps, start: async (req) => (req.role === 'design' ? { refused: 'world offers none of the ladder rungs' } : start(req)) };
  const r = await driveLiveOrgan({ spec: spec(), units: UNITS, ...DRIVE }, deps);
  expect(r.dissolved).toBe(true);
  expect(r.note?.unitsLeft).toEqual(['booth-image']);
  expect(r.note?.unitsDone).toEqual(['requirements', 'budget', 'teaser']);
  expect(r.note?.reason).toBe('budget exhausted (8/8) — 1 unit(s) left');
  expect(r.elans.map(e => e.role)).toEqual(['mice', 'admin', 'promo']);
  const refused = r.events.filter(e => e.type === 'signal.sent' && e.kind === 'door-refused');
  // the refusal names a tile (no design Elan ever ran → the refused slot) and keeps the role in dept (ELAN-STAGE-UX §8a)
  expect([refused.length, refused[0]?.to, refused[0]?.dept, refused[0]?.text]).toEqual([5, 'slot-2', 'design', 'world offers none of the ladder rungs']);
  expect(r.moves.filter(m => m.kind === 'decide').map(m => m.why)).toEqual(['elan.organ.budget-out → dissolve-keep-memory (rule-fallback) · no decide port · rule: dissolve.on_budget_exhausted']);
});

test('LIVE-BRAINS:each Elan chooses its brain from the uses.yaml grade or route its member declares', () => {
  const pick = (member: string, blocked: string[] = []) => {
    const b = elanBrain({ member, agent: 'x' }, POLICY, routeOf, FAMILIES, new Set(blocked));
    return 'refused' in b ? `refused: ${b.refused}` : `${b.route} ${b.family} ${b.channel} ${b.model}`;
  };
  expect(pick('brain-high')).toBe('terra-default codex native gpt-terra');
  expect(pick('claude-acp')).toBe('claude-acp acp:claude acp claude:opus');
  expect(pick('brain-base')).toBe('luna-default codex native gpt-luna');
  expect(pick('gemini-acp')).toBe('gemini-acp acp:agy acp agy:gemini-hydrogen');
  expect(pick('brain-high', ['codex'])).toBe('claude-acp acp:claude acp claude:opus');
  expect(pick('brain-base', ['codex'])).toBe('refused: no brain for x (brain-base): luna-default — family codex blocked now · luna-openrouter — provider openrouter is not an Elan body brain (brains.yaml)');
});

test('LIVE-COMPAT: a single-task organ splits hot-file lanes onto its one member as before', async () => {
  const one = ORGAN.replace(/  - \{ role: design.*\n  - \{ role: admin.*\n  - \{ role: promo.*\n/u, '').replace('max: $policies.one, brain', 'max: $policies.three, brain').replace('one: 1,', 'one: 1, three: 3,').replace('units: 4', 'units: 3');
  const sp = spec(one);
  const r = await organTick(sp, null, { pending: [
    { id: 'a', since: new Date(T0).toISOString(), files: ['x.ts'] }, { id: 'b', since: new Date(T0).toISOString(), files: ['x.ts'] }, { id: 'c', since: new Date(T0).toISOString(), files: ['y.ts'] },
  ], members: { convener: 'up', doctor: 'up' }, hands: null }, emptyBoard(), new Date(T0 + 60_000));
  expect(r.moves.filter(m => m.kind === 'split').map(m => `${m.slot}:${m.units?.join(',')}`)).toEqual(['slot-1:a,b', 'slot-2:c']);
  expect(r.state.slots.map(s => s.role)).toEqual(['mice', 'mice']);
});

test('LIVE-SHIPPED: the event-prep organ loads — four department members on real templates · aggregate checks · verbs resolve', () => {
  const o = loadOrgans().find(x => x.name === 'event-prep')!;
  expect(o.errors).toEqual([]);
  expect(o.spec!.level).toBe('live');
  expect(o.spec!.members.filter(m => m.kind === 'task').map(m => `${m.role}:${m.template}:${m.brain}`)).toEqual(['mice:mice-analyst:brain-high', 'design:booth-designer:claude-acp', 'admin:admin-sheet:brain-base', 'promo:promo-video:gemini-acp']);
  expect(o.members.filter(m => m.ref.startsWith('task:')).map(m => m.resolved)).toEqual([true, true, true, true]);
  expect(o.verbs.map(v => v.resolved)).toEqual([true, true, true, true]);
  expect(o.spec!.package!.checks.map(c => `${c.id}:${c.owner}`)).toEqual(['booth-area-design:design', 'booth-area-budget:admin', 'budget-cap:admin', 'schedule:admin']);
});

test('LIVE-BRAINS-YAML:the shipped brains.yaml loads · claude only over ACP', () => {
  const f = loadBrainFamilies();
  expect(f.claude).toEqual({ family: 'acp:claude', channel: 'acp', prefix: 'claude:' });
  expect(f.agy).toEqual({ family: 'acp:agy', channel: 'acp', prefix: 'agy:' });
  expect(f['openai-codex']).toEqual({ family: 'codex', channel: 'native', prefix: '' });
  expect(parseBrainFamilies(FAMILIES_YAML.replace("claude: { family: 'acp:claude', channel: acp", "claude: { family: 'acp:claude', channel: native")).errors)
    .toEqual(['families.claude.channel: must be acp (a raw claude CLI is not a sanctioned path)']);
});

const AGG = ORGAN.replace('policies: { priority: 3,', `package:
  package:
    id: proposal-package
    title: Proposal package
    parts:
      - { role: mice, artifact: mice.out, required: true }
      - { role: design, artifact: design.out, required: true }
      - { role: admin, artifact: admin.out, required: true }
      - { role: promo, artifact: promo.out, required: false }
  checks:
    - { id: booth-area, label: Booth area, left: mice.out.booth_area_m2, op: eq, right: admin.out.booth_area_m2, owner: admin }
  conflict: { site: elan.organ.aggregate-conflict, max_reassign: $policies.one }
policies: { priority: 3,`);

test('LIVE-AGGREGATE: the captain merges · a conflict is decided (reassign admin) · the rework Elan fixes it · package-ok', async () => {
  const sp = spec(AGG);
  expect(sp.package?.checks.map(c => c.id)).toEqual(['booth-area']);
  const root = mkdtempSync(join(tmpdir(), 'organ-live-agg-'));
  try {
    const w = world(sp, (role, n) => (role === 'mice' ? ok(role, { booth_area_m2: 36 }) : role === 'admin' ? ok(role, { booth_area_m2: n === 1 ? 54 : 36 }) : ok(role)));
    const decided: string[] = [];
    const deps = { ...w.deps, aggregate: (i: Parameters<NonNullable<typeof w.deps.aggregate>>[0]) => runAggregate({ ...i, root,
      decide: async (d) => { decided.push(`${d.site}:${Object.keys(d.choices).join('|')}`); return { site: d.site, choice: 'reassign-admin', path: 'jev' as const, confidence: 0.9, why: 'the RFP says 36', fenced: [] }; } }) };
    const r = await driveLiveOrgan({ spec: sp, units: UNITS, ...DRIVE }, deps);
    expect(decided).toEqual(['elan.organ.aggregate-conflict:reassign-admin|accept-with-note|ask-owner']);
    expect(r.aggregates.map(a => a.outcome)).toEqual(['reassign', 'package-ok']);
    expect(r.moves as readonly unknown[]).toContainEqual({ kind: 'aggregate', by: 'captain', why: 'Merged 4 parts', units: [], shadow: false, say: 'Merged 4 parts' });
    expect(r.moves as readonly unknown[]).toContainEqual({ kind: 'reassign', by: 'captain', why: 'Please fix Booth area: mice.out.booth_area_m2 = 36 eq admin.out.booth_area_m2 = 54', units: ['admin'], shadow: false, say: 'Please fix Booth area: mice.out.booth_area_m2 = 36 eq admin.out.booth_area_m2 = 54' });
    expect(r.moves as readonly unknown[]).toContainEqual({ kind: 'conflict-resolved', by: 'captain', why: 'Booth area resolved', units: ['booth-area'], shadow: false, say: 'Booth area resolved' });
    expect(r.aggregates[0]!.path).toEqual(['aggregate', 'check-booth-area', 'conflict', 'decide', 'reassign']);
    expect(r.aggregates[1]!.path).toEqual(['aggregate', 'check-booth-area', 'package-ok']);
    expect(r.aggregates[1]!.checks).toEqual([{ id: 'booth-area', label: 'Booth area', ok: true, detail: 'mice.out.booth_area_m2 = 36 eq admin.out.booth_area_m2 = 36' }]);
    expect(r.elans.filter(e => e.role === 'admin').map(e => `${e.lease}:${e.elan}:${e.end}`)).toEqual(['slot-3:elan-admin-sheet-1:done', 'slot-5:elan-admin-sheet-2:done']);
    expect(w.starts.find(s => s.lease === 'slot-5')?.goal.split('\n')[0]).toBe('budget sheet — rework: Please fix Booth area: mice.out.booth_area_m2 = 36 eq admin.out.booth_area_m2 = 54');
    expect(r.dissolved).toBe(true);
    expect(r.note?.unitsDone).toEqual(['requirements', 'booth-image', 'budget', 'teaser', 'admin-fix-1']);
    const types = r.events.map(e => e.type);
    expect(types.filter(t => ['aggregate', 'consistency-check', 'conflict-resolved'].includes(t))).toEqual(['aggregate', 'consistency-check', 'aggregate', 'consistency-check', 'conflict-resolved']);
    expect(r.events.filter(e => e.type === 'aggregate' || e.type === 'consistency-check').map(e => e.say)).toEqual([
      'Collected 4 parts for Proposal package.',
      'Booth area check failed.',
      'Collected 4 parts for Proposal package.',
      'Booth area check passed.',
    ]);
    expect(r.events.filter(e => e.type === 'signal.sent' && e.kind === 'fix').map(e => e.to)).toEqual(['admin']);
    const g1 = r.events.filter(e => e.gen === 1).map(e => e.seq);
    expect(g1).toEqual(Array.from({ length: g1.length }, (_, i) => i + 1));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ELAN-ORGAN-HUMAN-DECISION — the owner's node is a real card: asked once per round, the organ waits for the recorded answer
const SIGN = AGG.replace('policies: { priority: 3,', 'sign_off: { wait_min: $policies.wait }\npolicies: { wait: 5, priority: 3,');

test('HUMAN-SIGNOFF: the checked package goes to the owner · rework-design sends design back · the 2nd card is approved · dissolved', async () => {
  const sp = spec(SIGN);
  expect(sp.signOff).toEqual({ waitMin: 5 });
  const root = mkdtempSync(join(tmpdir(), 'organ-live-sign-'));
  try {
    const w = world(sp, (role) => (role === 'mice' || role === 'admin' ? ok(role, { booth_area_m2: 36 }) : ok(role)));
    const asked: { id: string; node: string; round: number; keys: string[] }[] = [];
    const answers: Record<string, string> = { 'D-1': 'rework-design', 'D-2': 'approve' };
    let polls = 0;
    const deps: LiveOrganDeps = { ...w.deps,
      aggregate: (i) => runAggregate({ ...i, root }),
      human: {
        ask(q) { const id = `D-${asked.length + 1}`; asked.push({ id, node: q.node, round: q.round, keys: q.choices.map(c => c.key) }); return { id, options: q.choices.map((c, i) => ({ key: String.fromCharCode(97 + i), label: c.label })) }; },
        // the owner answers on the second look (the organ waits for it, it does not take a missing answer as yes)
        answer(id) { polls += 1; return polls % 2 === 0 ? { choice: answers[id]!, by: 'auto:claude-op (delegated by the owner)' } : null; },
      } };
    const r = await driveLiveOrgan({ spec: sp, units: UNITS, ...DRIVE }, deps);
    expect(asked).toEqual([
      { id: 'D-1', node: 'sign-off', round: 1, keys: ['approve', 'rework-mice', 'rework-design', 'rework-admin', 'rework-promo', 'stop'] },
      { id: 'D-2', node: 'sign-off', round: 2, keys: ['approve', 'stop'] },
    ]);
    expect(r.human).toEqual([
      { node: 'sign-off', decision: 'D-1', choice: 'rework-design', by: 'auto:claude-op (delegated by the owner)' },
      { node: 'sign-off', decision: 'D-2', choice: 'approve', by: 'auto:claude-op (delegated by the owner)' },
    ]);
    expect(w.starts.filter(s => s.role === 'design').map(s => s.goal.split('\n')[0])).toEqual(['booth image', 'booth image — rework: the owner sent this part back at sign-off (D-1)']);
    // the organ's own part contract rides with the work (from package.parts ⊕ the checks' facts — never from the units)
    expect(w.starts.find(s => s.role === 'design')!.goal.split('\n')[1]).toEqual(partContract(sp, 'design') ?? 'no contract');
    expect(r.aggregates.map(a => a.outcome)).toEqual(['package-ok', 'package-ok']);
    expect(r.events.filter(e => e.type.startsWith('human.')).map(e => `${e.type}:${e.decision}`)).toEqual(['human.needed:D-1', 'human.answered:D-1', 'human.needed:D-2', 'human.answered:D-2']);
    expect(r.events.filter(e => e.type === 'human.needed').at(-1)?.options).toEqual([
      { key: 'a', label: 'Approve the package' },
      { key: 'b', label: 'Stop here' },
    ]);
    expect(r.events.filter(e => e.type === 'signal.sent' && e.kind === 'send-back').map(e => e.role)).toEqual(['design']);
    expect([r.dissolved, r.delivered]).toEqual([true, true]);
    // CUSTOMER-A 예행 3 D11 — every part's node.done is on the board BEFORE the owner is asked (the stage showed the last writer
    // «Working» through the whole sign-off wait, and its done/artifact lines arrived after the approval with the old time).
    const firstAsk = r.events.findIndex(e => e.type === 'human.needed');
    const unitsDoneBeforeAsk = new Set(r.events.slice(0, firstAsk).filter(e => e.type === 'node.done').map(e => e.node));
    expect(UNITS.every(u => unitsDoneBeforeAsk.has(u.id))).toBe(true);
    const seqs = r.events.map(e => e.seq as number);
    expect(seqs.every((v, i) => i === 0 || v > seqs[i - 1]!)).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('HUMAN-TIMEOUT: no answer within wait_min → human.timeout · nothing is taken as approval', async () => {
  const sp = spec(SIGN);
  const root = mkdtempSync(join(tmpdir(), 'organ-live-sign-'));
  try {
    const w = world(sp, (role) => (role === 'mice' || role === 'admin' ? ok(role, { booth_area_m2: 36 }) : ok(role)));
    let clock = T0;
    const deps: LiveOrganDeps = { ...w.deps, now: () => new Date(clock), sleep: async (ms) => { clock += 60_000; await new Promise(res => setTimeout(res, Math.min(ms, 1))); },
      aggregate: (i) => runAggregate({ ...i, root }),
      human: { ask: (q) => ({ id: 'D-9', options: q.choices }), answer: () => null } };
    const r = await driveLiveOrgan({ spec: sp, units: UNITS, ...DRIVE }, deps);
    expect(r.human).toEqual([{ node: 'sign-off', decision: 'D-9', choice: null, by: null }]);
    expect(r.events.filter(e => e.type.startsWith('human.')).map(e => e.type)).toEqual(['human.needed', 'human.timeout']);
    expect(r.delivered).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 12-04 run9 aws2: real part titles + facts overflowed the card's SCQA (≤ 2 sentences · ≤ 240 chars) → the card was refused and
// the organ dissolved «goal met» with the package unsigned. The situation fits the card; the parts ride the refs; a refused card
// is never a delivery.
test('PART-CONTRACT: each role learns what it owes from the organ YAML — artifact ids and the facts the checks read', () => {
  const sp = spec(SIGN);
  expect(partContract(sp, 'admin')).toContain('admin.out (facts: booth_area_m2)');
  expect(partContract(sp, 'promo')).toContain('promo.out — optional');
  expect(partContract(sp, 'convener')).toBeNull();
});

test('HUMAN-REFUSED: a card the ledger refuses → human.refused · the package is not delivered', async () => {
  const sp = spec(SIGN);
  const root = mkdtempSync(join(tmpdir(), 'organ-live-sign-'));
  try {
    const w = world(sp, (role) => ok(role, { booth_area_m2: 54 }));
    const deps: LiveOrganDeps = { ...w.deps, aggregate: (i) => runAggregate({ ...i, root }),
      human: { ask: () => ({ refused: 'SCQA s exceeds 2 sentences or 240 characters' }), answer: () => null } };
    const r = await driveLiveOrgan({ spec: sp, units: UNITS, ...DRIVE }, deps);
    expect(r.events.filter(e => e.type.startsWith('human.')).map(e => e.type)).toEqual(['human.refused']);
    expect([r.dissolved, r.delivered]).toEqual([true, false]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('HUMAN-CARD-FITS: long part titles and many facts still give a 1-sentence situation ≤ 240 chars · each part is a ref', async () => {
  const sp = spec(SIGN);
  const root = mkdtempSync(join(tmpdir(), 'organ-live-sign-'));
  try {
    const long = { booth_area_m2: 54, weeks: 10, budget_cap_krw: 120_000_000, total_krw: 107_331_700, seconds: 15, title_note: 'x'.repeat(120) };
    const w = world(sp, (role) => ok(role, long));
    const seen: OrganHumanAsk[] = [];
    const deps: LiveOrganDeps = { ...w.deps, aggregate: (i) => runAggregate({ ...i, root }),
      human: { ask: (q) => { seen.push(q); return { id: 'D-1', options: q.choices }; }, answer: () => ({ choice: 'approve', by: 'auto:claude-op (delegated by the owner)' }) } };
    const r = await driveLiveOrgan({ spec: sp, units: UNITS, ...DRIVE }, deps);
    const q = seen[0]!;
    expect(Array.from(q.situation).length <= 240).toBe(true);
    expect(q.situation.split(/[.!?。！？]+(?:\s+|$)/).filter(x => x.trim()).length <= 2).toBe(true);
    expect(q.parts?.length).toBe(4);
    expect(q.parts?.every(p => p.startsWith('elan-artifact:'))).toBe(true);
    expect([r.dissolved, r.delivered]).toEqual([true, true]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
// a busy world host (no organ capacity now) spends no task-Elan run — the units wait until the host has room (12-04 run5 aws2)
test('LIVE-BUSY-WAIT: a design Elan the busy host refuses twice waits — it starts later and the organ finishes within budget', async () => {
  const w = world(spec(), (role) => ok(role));
  const start = w.deps.start; let busy = 2;
  const deps: LiveOrganDeps = { ...w.deps, start: async (req) => (req.role === 'design' && busy-- > 0 ? { refused: 'no organ capacity on world host (cpu: 0 slots)', busy: true } : start(req)) };
  const r = await driveLiveOrgan({ spec: spec(), units: UNITS, ...DRIVE }, deps);
  expect(r.note?.unitsLeft ?? []).toEqual([]);
  expect(r.elans.filter(e => e.role === 'design').map(e => e.end)).toEqual(['done']);
  expect(r.events.filter(e => e.type === 'signal.sent' && e.kind === 'door-refused').length).toBe(2);
});
