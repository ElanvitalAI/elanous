// Done when: three department Elans of one live organ reach the same declared approval card → the person is asked ONCE (one
//            decision-ledger card) · the other two parts join that ask.
// Done when: the person answers that one card through the decision ledger → all three parts take the answer and finish · the organ
//            records human.needed ×1 · human.joined ×2 · human.replied ×1 (answered 3) · memory humanTouches 1 · one Elan answer line
//            (signal.sent kind answer) to the asking Elan's tile (ELAN-STAGE-UX §8a).
// Done when: a different card is a different question (its own ask).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { shippedVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import { driveLiveOrgan, type LiveElanEnd, type LiveOrganDeps } from '../../../kit/elan-organ/live.js';
import { decisionAskPort } from '../../../kit/elan-organ/live-wiring.js';
import { parseOrganSpec, withVerbCalls } from '../../../kit/elan-organ/spec.js';
import { emptyBoard, organTick, type OrganState } from '../../../kit/elan-organ/tick.js';
import type { SimWorldScenario } from '../types.js';

const ORGAN = `
apiVersion: elanous/elan-organ@1
id: ask-prep
title: Ask prep
goal: three departments, one question
level: live
priority: $policies.priority
members:
  - { role: convener, kind: resident, agent: dsp, duty: d }
  - { role: doctor, kind: resident, agent: run-doctor, duty: d }
  - { role: mice, kind: task, template: mice-analyst, isolation: none, max: $policies.one, duty: d }
  - { role: design, kind: task, template: booth-designer, isolation: none, max: $policies.one, duty: d }
  - { role: admin, kind: task, template: admin-sheet, isolation: none, max: $policies.one, duty: d }
form: { source: rfp-intake, units_at_least: $policies.units, window_min: $policies.window }
dissolve: { when_all_done: true, on_budget_exhausted: true, idle_min: $policies.idle }
budget: { elan_runs_max: $policies.runs, wall_min: $policies.wall }
members_fresh_min: $policies.fresh
captain: { order: [convener, mice, doctor] }
verbs:
  - { verb: research }
  - { verb: make }
signals: { topics: [organ.formed], subscribers: [convener, mice] }
supervisor: { ref: captain, arg: { max_edits: $policies.one, allowed_kinds: [agent], authority: [repair, add-node] } }
contract:
  kpis: [{ name: organ_backlog, at_most: $policies.zero }, { name: organ_members_down, at_most: $policies.zero }]
  organs: { organ_backlog: [split, resplit], organ_members_down: [reap, rebind] }
policies: { priority: 3, one: 1, units: 3, window: 120, idle: 60, runs: 6, wall: 600, fresh: 30, zero: 0 }
`;

export interface AskDedupeOutcome { readonly raised: number; readonly cards: readonly string[]; readonly answers: readonly string[]; readonly types: readonly string[]; readonly answered: unknown; readonly touches: unknown; readonly dissolved: boolean;
  /** ELAN-STAGE-LIVE-RUN §8a: the Elan answer lines (signal.sent kind answer) — to whom · is that a stage tile · the answer */
  readonly answerLines: readonly { readonly to: string; readonly tile: boolean; readonly text: string }[] }

/** One live organ whose three parts reach `cardOf(role)` — the person answers each raised card `a` on the 2nd poll. */
export async function runAskDedupe(root: string, cardOf: (role: string) => string): Promise<AskDedupeOutcome> {
  const parsed = parseOrganSpec(ORGAN);
  if (!parsed.spec) throw new Error(parsed.errors.join(' · '));
  const spec = withVerbCalls(parsed.spec, shippedVerbCatalog().catalog);
  const ledger = new DecisionLedger({ stateDir: root, now: () => new Date('2026-12-04T01:00:00Z'), resolveVersion: () => ({ released: null, dev: '0.4.5', codename: null }) });
  const port = decisionAskPort(spec.id, () => undefined, ledger);
  let state: OrganState | null = null; let board = emptyBoard(); let clock = 0; let polls = 0;
  const answers: string[] = [];
  const deps: LiveOrganDeps = {
    door: { async open(_need, _brain, start) { const h = await start(); return 'refused' in h ? h : { body: `elan:${h.elan}`, handle: h }; }, release() { /* sim */ } },
    async start(req) {
      const elan = `elan-${req.template}-1`;
      const done = (async (): Promise<LiveElanEnd> => {
        const a = await req.approval!.ask({ elan, template: req.template, node: 'ask-scope', card: cardOf(req.role) });
        answers.push(`${req.role}:${a}`);
        return a === 'approved' ? { verdict: 'done', reason: 'done-when passed', artifacts: [] } : { verdict: 'failed', reason: `needs approval: ${cardOf(req.role)}`, artifacts: [] };
      })();
      return { elan, done };
    },
    brainOf: () => ({ route: 'r', family: 'codex', channel: 'native', model: 'm', provider: 'openai-codex' } as never),
    async tick(facts, now, tdeps) { const r = await organTick(spec, state, facts, board, now, tdeps); state = r.state; board = r.board; return r; },
    ask: {
      raise: (a) => port.raise(a),
      // the person answers every open card through the decision ledger on the 2nd poll (one answer per card, never per part)
      async answer(id) {
        polls += 1;
        if (polls >= 2 && ledger.list({ status: 'open' }).some(e => e.id === id)) ledger.decide(id, 'a', { kind: 'human' }, 'sim person');
        return port.answer(id);
      },
    },
    emit: () => undefined,
    now: () => new Date(Date.parse('2026-12-04T01:00:00Z') + (clock++) * 30_000),
    sleep: (ms) => new Promise(r => setTimeout(r, ms)),
  };
  const units = [{ id: 'requirements', role: 'mice', goal: 'requirements' }, { id: 'booth', role: 'design', goal: 'booth' }, { id: 'budget', role: 'admin', goal: 'budget' }];
  const r = await driveLiveOrgan({ spec, units, maxTicks: 40, tickEveryMs: 5 }, deps);
  const types = r.events.filter(e => e.type.startsWith('human.')).map(e => e.type);
  const replied = r.events.filter(e => e.type === 'human.replied').map(e => e.answered);
  const memory = r.events.find(e => e.type === 'memory.saved') as { stats?: { humanTouches?: number } } | undefined;
  // ELAN-STAGE-LIVE-RUN (§8a · #43099): every answer the organ receives is an Elan answer line to an Elan that is a stage tile
  const started = new Set(r.events.filter(e => e.type === 'node.started').map(e => String(e.elan)));
  const answerLines = r.events.filter(e => e.type === 'signal.sent' && e.kind === 'answer').map(e => ({ to: String(e.to), tile: started.has(String(e.to)), text: String(e.text) }));
  return { raised: ledger.list({ status: 'all' }).length, cards: r.asks.map(a => a.card), answers: answers.sort(), types, answered: replied, touches: memory?.stats?.humanTouches, dissolved: r.dissolved, answerLines };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ORGAN-ASK-DEDUPE',
  title: 'An organ asks the person once per question — its parts join the one ask',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'ask-dedupe-'));
    try {
      const same = await runAskDedupe(join(root, 'same'), () => 'booth area 36㎡ confirmed by the client?');
      ctx.recorder.event('organ.asks', { ...same });
      if (same.raised !== 1) return { ok: false, diff: `same card raised ${same.raised} decision cards (want 1)` };
      if (JSON.stringify(same.answers) !== JSON.stringify(['admin:approved', 'design:approved', 'mice:approved'])) return { ok: false, diff: `answers ${JSON.stringify(same.answers)}` };
      if (same.types.filter(t => t === 'human.needed').length !== 1 || same.types.filter(t => t === 'human.joined').length !== 2) return { ok: false, diff: `events ${same.types.join(',')}` };
      if (JSON.stringify(same.answered) !== '[3]' || same.touches !== 1 || !same.dissolved) return { ok: false, diff: `answered ${JSON.stringify(same.answered)} touches ${String(same.touches)} dissolved ${same.dissolved}` };
      if (same.answerLines.length !== 1 || !same.answerLines[0]!.tile || same.answerLines[0]!.text !== 'approved') return { ok: false, diff: `answer lines ${JSON.stringify(same.answerLines)}` };
      const split = await runAskDedupe(join(root, 'split'), (role) => (role === 'admin' ? 'budget cap 80M KRW?' : 'booth area 36㎡ confirmed by the client?'));
      ctx.recorder.event('organ.asks.split', { ...split });
      if (split.raised !== 2) return { ok: false, diff: `two cards raised ${split.raised} decision cards (want 2)` };
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
