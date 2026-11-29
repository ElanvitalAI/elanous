// SIM-WORLD supervisors · NO-BUILTIN-SHADOW (CEO 11-29 21:0x «no shadow mode — pass enough sim-world tests, then go straight
// live»). The scope steward (graphs/steward/space.yaml · src/steward/space) has no shadow stage any more: a scope is off or
// live, and a legacy `shadow` value in an operator config (written before the stage was deleted) reads as live.
//   SUP-SPACE-STEWARD-NO-SHADOW  an operator config.json in the universe says TC `shadow` · UX `off` → the REAL user-config
//                                reader resolves TC live, UX off. One tick of the REAL node runner (legacy = the node list ·
//                                graph = space.yaml entry_node → edges) over a seeded world: every idle TC hand gets exactly
//                                one TC cell through the REAL claim-for door (kit/work-pull/claim-for claimForHand → the REAL
//                                shared wake ledger on a universe sqlite → the REAL `eln work next` workNext, whose compare-
//                                and-set changes the owner on the scene board) · one «claimed» mail per hand · the TC digest
//                                to TC · the off scope's idle hand gets nothing and UX writes no ledger · rows carry no mode ·
//                                the one state file is state.live.json and no state.shadow.json exists anywhere · a second
//                                tick keeps WIP 1.
// Only the outside is faked: the clock, els panes, the board (an array), PRs (none) and the mail store (a recorder).
// Literal expectations (OPS-RULES 11) · placeholder seats only · LLM 0 · no network · no mail outside the universe.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parse } from 'yaml';
import { claimForHand } from '../../../kit/work-pull/claim-for.js';
import { loadPullPolicy } from '../../../kit/work-pull/index.js';
import { buildFederationLadder } from '../../../msg/hand-raise-ladder.js';
import { claimSeatWake } from '../../../seat/wake-ledger.js';
import { resolveScope } from '../../../steward/space/config.js';
import type { SnapshotSources } from '../../../steward/space/sources.js';
import { STEWARD_SPACE_GRAPH } from '../../../steward/space/status.js';
import { ledgerPath, runStewardSpaceNode, statePath, STEWARD_SPACE_NODES, type StewardEffects, type StewardSpaceNode, type TickDeps } from '../../../steward/space/tick.js';
import { workNext, type BoardCell, type WorkNextDeps } from '../../../steward/space/work-next.js';
import { buildUserConfig } from '../../../user-config.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const t0 = Date.parse('2026-11-29T21:00:00.000Z');
const minute = 60_000; // not-policy: one minute in ms (scene clock unit)
const version = '9.9.9'; // not-policy: a placeholder release name inside the universe
const iso = (ms: number): string => new Date(ms).toISOString();
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

interface Item { id: string; title: string; status: string; owner?: string; priority: string; updatedAt: string; dispatchKind: string; doneCriterion: string; evidence: string }
interface Mail { to: string; from: string; body: string }

/** The node order an engine walks: legacy = the list · graph = the shipped space.yaml from entry_node along `ok` edges. */
function nodeOrder(engine: string): StewardSpaceNode[] {
  if (engine !== 'graph') return [...STEWARD_SPACE_NODES];
  const g = parse(readFileSync(STEWARD_SPACE_GRAPH, 'utf8')) as { entry_node: string; nodes: { node_id: string; recipe?: string }[]; edges: { from: string; map: Record<string, string> }[] };
  const out: StewardSpaceNode[] = [];
  for (let at: string | undefined = g.entry_node; at && out.length < STEWARD_SPACE_NODES.length;) {
    const step: string = at;
    const recipe = g.nodes.find((n) => n.node_id === step)?.recipe;
    const node = recipe?.split('-').pop() as StewardSpaceNode | undefined; // `cmd:<graph recipe prefix>-<node>`
    if (!node || !STEWARD_SPACE_NODES.includes(node)) break;
    out.push(node);
    at = g.edges.find((e) => e.from === step)?.map.ok;
  }
  return out;
}

function files(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(join(dir, d.name)) : [join(dir, d.name)]));
}

function noShadow(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome {
  const root = join(ctx.universeRoot, `${ctx.engine}-s${ctx.seed}`);
  mkdirSync(root, { recursive: true });
  // ① The operator config as it stood before the shadow stage was deleted — read by the REAL user-config reader.
  const configPath = join(root, 'config.json');
  writeFileSync(configPath, JSON.stringify({ loops: { stewardSpace: { scopes: { TC: { mode: 'shadow' }, UX: { mode: 'off' } } } } }));
  const config = buildUserConfig(configPath).loops?.stewardSpace;
  const modes = ['TC', 'UX', 'OP'].map((s) => `${s}:${resolveScope(s, 'OP', config).mode}`).join(' ');
  if (modes !== 'TC:live UX:off OP:off') return fail('legacy-shadow-reads-live', modes);

  // ② A seeded world: 2–3 idle TC hands · one TC-held P0 cell more than hands (stalled past the steward's clock) · one idle
  //    UX hand and no UX cell.
  const nHands = 2 + Math.floor(ctx.random() * 2); // not-policy: scene size 2–3 hands
  const hands = Array.from({ length: nHands }, (_, i) => `HAND-T${i + 1}`);
  const uxHand = 'HAND-U1';
  const idleMin: Record<string, number> = Object.fromEntries([...hands, uxHand].map((h) => [h, 15 + Math.floor(ctx.random() * 20)])); // not-policy: idle 15–34 min (scene)
  const board: Item[] = Array.from({ length: nHands + 1 }, (_, i) => ({ id: `SPC-${i}`, title: `space cell ${i}`, status: 'yellow', owner: 'TC', priority: 'P0',
    updatedAt: iso(t0 - (200 + 10 * i) * minute), dispatchKind: 'code', doneCriterion: 'scene', evidence: '' })); // not-policy: 200+ min old (scene)
  const ladder = buildFederationLadder({ hq: 'OP', spaces: [{ coordinator: 'TC', seats: hands }, { coordinator: 'UX', seats: [uxHand] }] });
  let now = t0;
  const mails: Mail[] = [];
  const owner = (c: Item): string => (c.owner ?? '').split('/')[0]!.toUpperCase();
  const held = (h: string): string[] => board.filter((c) => c.status === 'yellow' && owner(c) === h).map((c) => c.id);
  const sources = (): SnapshotSources => ({
    panes: () => ({ panes: [
      ...['OP', 'TC', 'UX'].map((seat) => ({ seat, activityState: 'working', lastEventAtMs: now })),
      ...[...hands, uxHand].map((seat) => ({ seat, activityState: 'idle', lastEventAtMs: now - idleMin[seat]! * minute })),
    ] }),
    checklist: () => ({ version, items: board.map((i) => ({ ...i })) }),
    prs: () => [], merged: () => [], receipts: () => [], verdicts: () => [], util: () => ({ hosts: [], ageMs: null }),
    ladder: () => ladder, openHands: () => [],
  });
  const wakeDb = join(root, 'wakes.sqlite');
  const pull = loadPullPolicy();
  const doorDeps = (): WorkNextDeps => ({
    now: () => now, version, cells: () => board as unknown as readonly BoardCell[],
    scopeOf: (s) => (ladder.parentOf(s) || s).toUpperCase(), isCoordinator: (s) => ['OP', 'TC', 'UX'].includes(s.toUpperCase()),
    isJudge: () => false, lastActiveMs: () => undefined, policy: () => pull,
    swap: (id, input) => {
      const c = board.find((x) => x.id === id);
      if (!c) return { outcome: 'missing' };
      if ((c.owner ?? null) !== input.expectedOwner) return { outcome: 'lost' };
      c.owner = input.to; c.updatedAt = iso(now);
      return { outcome: 'swapped' };
    },
  });
  const effects: StewardEffects = {
    mail: (m) => { mails.push({ to: m.to, from: 'steward', body: m.body }); },
    claimFor: ({ seat, by }) => {
      const res = claimForHand(seat, { by, nowMs: now }, {
        claimWake: ({ seat: s, by: b, nowMs }) => { const c = claimSeatWake(wakeDb, { seat: s, by: b, cell: '-', atMs: nowMs }); return c.ok ? { ok: true } : { ok: false, line: c.line }; },
        workNext: (s) => { const r = workNext(s, doorDeps()); return r.code === 0 ? { code: 0, cell: r.cell.id, line: r.line, ...(r.lentTo ? { lentTo: r.lentTo } : {}) } : { code: r.code, line: r.line }; },
      });
      if (res.ok) mails.push({ to: seat, from: by, body: `claimed ${res.cell}` });
      return res;
    },
    claimWake: ({ seat, cell, by }) => { const c = claimSeatWake(wakeDb, { seat, by, cell, atMs: now }); return c.ok ? { ok: true } : { ok: false, line: c.line }; },
    // An owner wake (`seat assign` on the hand's own cell) leaves the owner; a push never reaches here while claimFor exists.
    assignCell: ({ cellId, why }) => (why.startsWith('wake:') && board.some((c) => c.id === cellId) ? { ok: true, via: 'sim' } : { ok: false, error: `unexpected-push:${cellId}` }),
    dispatchPregate: () => ({ ok: true }), releaseCell: () => ({ ok: true }),
    boardNow: () => board.map((c) => ({ id: c.id, status: c.status, ...(c.owner ? { owner: c.owner } : {}) })),
  };
  const deps: TickDeps = { root, now: () => new Date(now), config, sources, effects };
  const nodes = nodeOrder(ctx.engine);
  if (nodes.join(',') !== 'r0,r1,r2,r3,r4,r5,r6,x') return fail('graph-order', `${ctx.engine}: ${nodes.join(',')}`);
  const tick = (runId: string): string | null => {
    for (const node of nodes) { const o = runStewardSpaceNode(node, { runId }, deps); if (o.outcome !== 'ok') return `${node}:${JSON.stringify(o).slice(0, 200)}`; } // not-policy: diff text length
    return null;
  };

  // ③ One live tick: every idle TC hand gets one TC cell through the door (the owner changes on the board).
  const err = tick(`nos-${ctx.engine}-${ctx.seed}-0`);
  if (err) return fail('tick', err);
  const holds = hands.map((h) => `${h}=${held(h).length}`).join(' ');
  if (holds !== hands.map((h) => `${h}=1`).join(' ')) return fail('owner-change', holds);
  if (board.filter((c) => owner(c) === 'TC').length !== 1) return fail('left-with-tc', board.map((c) => `${c.id}:${c.owner}`).join(' '));
  if (held(uxHand).length !== 0) return fail('off-scope-acted', held(uxHand));
  const claimed = mails.filter((m) => m.body.startsWith('claimed ')).map((m) => `${m.to}<-${m.from}`).sort();
  if (JSON.stringify(claimed) !== JSON.stringify(hands.map((h) => `${h}<-steward:TC`))) return fail('claimed-mail', claimed);
  const to = [...new Set(mails.map((m) => m.to))].sort();
  if (JSON.stringify(to) !== JSON.stringify([...hands, 'TC'].sort())) return fail('mail-recipients', mails.map((m) => `${m.to}:${m.body.slice(0, 40)}`)); // not-policy: diff text length
  const rows = readFileSync(ledgerPath(root, 'TC'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
  const done = rows.filter((r) => r.node === 'r1' && r.action === 'assign' && r.done === true).length;
  if (done !== nHands) return fail('assign-rows', rows.map((r) => `${r.node}:${r.action}:${r.target}:${r.done}`));
  if (rows.some((r) => 'mode' in r)) return fail('row-mode-field', rows.filter((r) => 'mode' in r));
  if (existsSync(ledgerPath(root, 'UX'))) return fail('off-scope-ledger', 'UX wrote a ledger');

  // ④ One state file per scope: state.live.json · no state.shadow.json anywhere under the steward root.
  if (basename(statePath(root, 'TC')) !== 'state.live.json' || !existsSync(statePath(root, 'TC'))) return fail('state-file', statePath(root, 'TC'));
  const shadowFiles = files(join(root, 'steward')).filter((f) => basename(f) === 'state.shadow.json');
  if (shadowFiles.length) return fail('shadow-state-written', shadowFiles);

  // ⑤ A second tick 10 min later (hands still idle on their cells): WIP 1 holds — no hand gets a second cell.
  now = t0 + 10 * minute; // not-policy: the steward's cron step (graphs/steward/space.yaml */10)
  const again = tick(`nos-${ctx.engine}-${ctx.seed}-1`);
  if (again) return fail('tick-2', again);
  const holds2 = hands.map((h) => `${h}=${held(h).length}`).join(' ');
  if (holds2 !== hands.map((h) => `${h}=1`).join(' ')) return fail('wip1', holds2);
  if (files(join(root, 'steward')).some((f) => basename(f) === 'state.shadow.json')) return fail('shadow-state-written-2', 'state.shadow.json');
  ctx.recorder.event('space-steward:no-shadow', { modes, hands: nHands, claimed, mails: mails.length });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'SUP-SPACE-STEWARD-NO-SHADOW', title: 'scope steward has no shadow stage: a legacy `shadow` config value runs live — every idle hand gets one cell through the real claim-for door (owner change · claimed mail) · off scope untouched · rows carry no mode · one state.live.json, no state.shadow.json · WIP 1 on the next tick', run: (ctx) => Promise.resolve(noShadow(ctx)) },
];
