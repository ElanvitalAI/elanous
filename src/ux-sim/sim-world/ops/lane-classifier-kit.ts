// LANE-CLASSIFIER-KIT — one lane classifier kit (src/kit/lane-triage): card fields → express|standard|heavy|blocked ⊕
// why ⊕ wake ⊕ splitSignal · deterministic rules first · Jev site lane-triage only at borders · LLM 0 (LANE-TRIAGE §3).
// run(ctx) drives the REAL kit — classifyLane · classifyLanes · loadLanePolicy against graphs/policies/lane-triage.yaml,
// reusing the docs-only selector and the land-train classes (carClass → scene|hub) and the security4 table through the
// policy loaders (no regex copy), with fake Jev devices (transports · breakers) in ctx.universeRoot. Every done-when
// line is checked against literals read off the verdicts, never values read back from the kit's own inputs.
import { join } from 'node:path';
import { classifyLane, classifyLanes, loadLanePolicy, type LaneInput, type LaneVerdict } from '../../../kit/lane-triage/index.js';
import { BUILTIN_JEV_SITES_FILE, fileJevBreaker, readJevSites, type JevDecideDeps } from '../../../kit/jev-decide/index.js';
import type { SimWorldScenario } from '../types.js';

type Transport = NonNullable<JevDecideDeps['transport']>;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LANE-CLASSIFIER-KIT',
  title: 'One lane classifier kit (src/kit/lane-triage): deterministic card-field lanes, Jev only at borders',
  async run(ctx) {
    // Done-when line 4 — a missing policy means no lanes (current behaviour): the real loader answers null.
    const missing = loadLanePolicy(join(ctx.universeRoot, 'lane-triage-absent.yaml'));
    const policy = loadLanePolicy();
    if (missing !== null || !policy) {
      return { ok: false, reason: 'missing policy did not disable lanes',
        diff: `loadLanePolicy(absent)=${missing === null ? 'null' : 'table'} loadLanePolicy(builtin)=${policy ? 'table' : 'null'}` };
    }

    // Done-when line 1 — deterministic rules first (LLM 0): the four lanes out of lane-triage.yaml, reusing the
    // docs-only selector · land-train classes (scene → express, hub → heavy) · security4 table (security beats
    // docs-only). classifyLane is synchronous — no Jev, no LLM anywhere on this path.
    const lane = (input: LaneInput): LaneVerdict => classifyLane(input, policy);
    const docs = lane({ kind: 'cell', paths: ['docs/guide.md'] });                        // docs-only → express
    const scene = lane({ kind: 'cell', paths: ['src/ux-sim/sim-world/ops/lanes.ts'] });   // land-train scene class → express
    const hub = lane({ kind: 'pr', paths: ['package.json'] });                           // land-train hub class → heavy
    const auth = lane({ kind: 'cell', paths: ['docs/auth/guide.md'] });                   // security4 beats docs-only → heavy
    const secret = lane({ kind: 'pr', paths: ['src/secret/vault.ts'] });                  // security4 secret class → heavy
    const hot = lane({ kind: 'gate-job', paths: ['src/hot.ts'], hotPathCount: 2 });       // > 1 hot path → heavy
    const large = lane({ kind: 'review', paths: ['src/large.ts'], ownDeltaChars: 8000, reviewDeltaCap: 10000 }); // ≥ 0.8 cap → heavy
    const receipt = lane({ kind: 'pr', paths: ['src/plain.ts'], ownDeltaChars: 4000,     // ≤ delta_chars_max (4000) → express
      receipt: { sameDiff: true, green: true, proofExit0: true } });
    const ordinary = lane({ kind: 'repair', paths: ['src/fix.ts'] });                      // ordinary card → standard
    const empty = lane({ kind: 'cell', paths: [] });                                       // no paths → standard
    const draft = lane({ kind: 'cell', paths: ['docs/guide.md'], draft: true });           // not ready → blocked
    const waiting = lane({ kind: 'cell', paths: ['src/next.ts'], waitingOn: { kind: 'author', ref: 'author-push' } });
    const door = lane({ kind: 'cell', paths: ['src/rejected.ts'], door: { reason: 'rejected', fp: 'sha-1', since: 'now' } });
    const overCap = lane({ kind: 'review', paths: ['src/rounds.ts'], review: { round: 9, state: 'over-cap' } });
    const rules = docs.lane === 'express' && docs.why === 'Low cost card' && docs.by === 'rule'
      && scene.lane === 'express' && scene.why === 'Low cost card'
      && hub.lane === 'heavy' && hub.why === 'Hub path'
      && auth.lane === 'heavy' && auth.why === 'Security path'
      && secret.lane === 'heavy' && secret.why === 'Security path'
      && hot.lane === 'heavy' && hot.why === 'Hot paths'
      && large.lane === 'heavy' && large.why === 'Large review delta'
      && receipt.lane === 'express' && receipt.why === 'Low cost card'
      && ordinary.lane === 'standard' && ordinary.why === 'Ordinary card'
      && empty.lane === 'standard' && empty.why === 'Ordinary card'
      && draft.lane === 'blocked' && draft.why === 'ready' && draft.wake?.[0]?.kind === 'ready'
      && waiting.lane === 'blocked' && waiting.why === 'author'
      && waiting.wake?.[0]?.kind === 'author' && waiting.wake?.[0]?.ref === 'author-push'
      && door.lane === 'blocked' && door.why === 'door'
      && door.wake?.[0]?.kind === 'door' && door.wake?.[0]?.ref === 'sha-1'
      && overCap.lane === 'blocked' && overCap.why === 'author';

    // LLM 0 — with no border item in the batch the Jev site is never reached (zero LLM calls).
    const table = readJevSites([BUILTIN_JEV_SITES_FILE]);
    const site = table.sites['lane-triage']!;
    let calls = 0;
    let questions = 0;
    let stateKeys: readonly string[] = [];
    let state: Record<string, LaneInput> = {};
    const deps = (transport: Transport, overrides: Partial<JevDecideDeps> = {}): JevDecideDeps => ({
      table, log: () => {}, postCard: () => null, transport, ...overrides,
    });
    const quiet = new Map<string, LaneInput>([
      ['docs', { kind: 'cell', paths: ['docs/guide.md'] }],
      ['auth', { kind: 'cell', paths: ['docs/auth/guide.md'] }],
      ['hub', { kind: 'pr', paths: ['package.json'] }],
      ['empty', { kind: 'cell', paths: [] }],
    ]);
    const quietRun = await classifyLanes(quiet, policy, deps(() => { calls++; throw new Error('no Jev call expected'); }));
    const zeroLlm = calls === 0 && quietRun.get('docs')?.lane === 'express' && quietRun.get('docs')?.by === 'rule'
      && quietRun.get('auth')?.lane === 'heavy' && quietRun.get('hub')?.lane === 'heavy'
      && quietRun.get('empty')?.lane === 'standard';

    // Done-when line 2 — only borderline items reach the Jev site `lane-triage`, in ONE batched call: three borders
    // (cost grey zone · retry-worthy failure · heavy carried 3×) plus three deterministic cards that must stay rule.
    const cards = new Map<string, LaneInput>([
      ['grey', { kind: 'review', paths: ['src/work.ts'], hotPathCount: 1, ownDeltaChars: 600, reviewDeltaCap: 1000 }],
      ['retry', { kind: 'review', paths: ['src/work.ts'], review: { round: 2, state: 'fail', lastFailWhy: 'review gave no verdict (no-verdict-line)' } }],
      ['split', { kind: 'cell', paths: ['package.json'], carries: 3 }],
      ['docs', { kind: 'cell', paths: ['docs/guide.md'] }],
      ['auth', { kind: 'cell', paths: ['docs/auth/guide.md'] }],
      ['empty', { kind: 'cell', paths: [] }],
    ]);
    const answers = await classifyLanes(cards, policy, deps(request => {
      calls++;
      questions = Object.keys(request.questions).length;
      state = request.state as Record<string, LaneInput>;
      stateKeys = Object.keys(state);
      return Promise.resolve({ model: 'sim', answers: Object.fromEntries(Object.entries(request.questions).map(([key, q]) => [key,
        q.type === 'choice' ? { type: 'choice' as const, probabilities: { heavy: 0.95, standard: 0.05 } }
          : q.type === 'noul' ? { type: 'noul' as const, noul: 0.95 }
            : { type: 'score' as const, score: 4, confidence: 0.92 }])) });
    }));
    const border = calls === 1 && questions === 3 && stateKeys.length === 3
      && state['card_0']?.hotPathCount === 1 && state['card_1']?.review?.state === 'fail' && state['card_2']?.carries === 3
      && answers.get('grey')?.lane === 'heavy' && answers.get('grey')?.by === 'jev' && answers.get('grey')?.why === 'Estimated judging cost'
      && answers.get('retry')?.lane === 'standard' && answers.get('retry')?.by === 'jev' && answers.get('retry')?.why === 'Transient review failure'
      && answers.get('split')?.lane === 'heavy' && answers.get('split')?.by === 'jev' && answers.get('split')?.splitSignal === 'lane-heavy'
      && answers.get('docs')?.lane === 'express' && answers.get('docs')?.by === 'rule'
      && answers.get('auth')?.lane === 'heavy' && answers.get('auth')?.by === 'rule'
      && answers.get('empty')?.lane === 'standard' && answers.get('empty')?.by === 'rule';

    // Done-when line 3 — a Jev 402 or a timeout falls back to standard (the cost and retry borders); a split question
    // is asked about an item already classified heavy, so an outage never demotes it (LANE-TRIAGE §3.3).
    const outage = async (mode: 'credit' | 'timeout'): Promise<Map<string, LaneVerdict>> => classifyLanes(cards, policy,
      deps(request => {
        calls++;
        questions = Object.keys(request.questions).length;
        if (mode === 'credit') throw new Error('Jev HTTP 402');
        return new Promise(() => {});
      }, { table: { ...table, sites: { 'lane-triage': { ...site, timeoutMs: 15 } } },
        breaker: fileJevBreaker(join(ctx.universeRoot, `lane-${mode}-breaker.json`)) }));
    const credit = await outage('credit');
    const timeout = await outage('timeout');
    const outageOk = (result: Map<string, LaneVerdict>, why: string) =>
      result.get('grey')?.lane === 'standard' && result.get('grey')?.by === 'fallback' && result.get('grey')?.why === why
      && result.get('retry')?.lane === 'standard' && result.get('retry')?.by === 'fallback' && result.get('retry')?.why === why
      && result.get('split')?.lane === 'heavy' && result.get('split')?.by === 'fallback'
      && result.get('docs')?.lane === 'express' && result.get('docs')?.by === 'rule';
    const fallback = outageOk(credit, 'credit-exhausted') && outageOk(timeout, 'timeout') && calls === 3 && questions === 3;

    const ok = rules && zeroLlm && border && fallback;
    ctx.recorder.event('lane-triage.kit', { rules, zeroLlm, border, fallback, calls, questions });
    ctx.recorder.event('simkit.metric', { tasks: 4, completed: ok ? 4 : 0, hints: 0, calls, costUsd: 0 });
    return ok ? { ok: true } : { ok: false, reason: 'lane classification done-when mismatch', diff: JSON.stringify({
      rules: { docs: docs.lane, scene: scene.lane, hub: hub.lane, auth: auth.lane, secret: secret.lane, hot: hot.lane,
        large: large.lane, receipt: receipt.lane, ordinary: ordinary.lane, empty: empty.lane, draft: draft.lane,
        waiting: waiting.lane, door: door.lane, overCap: overCap.lane },
      zeroLlm: { calls, lanes: [...quietRun].map(([id, v]) => [id, v.lane]) },
      border: { calls: calls - 1, questions, stateKeys, answers: [...answers].map(([id, v]) => [id, v]) },
      fallback: { credit: [...credit].map(([id, v]) => [id, v.lane, v.why]), timeout: [...timeout].map(([id, v]) => [id, v.lane, v.why]) },
    }) };
  },
}];