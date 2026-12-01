// RECIPE-REACH sim (12-01 «레시피가 모두에게 닿게 되어 있는지 검증») — six live signals injected into a fed snapshot, seeds 1..5:
// every actor kind's next input must carry the recipe id for that signal (literal expected ids · reach 100 %).
//   (a) eln TUI seat — OP WORLD recipe lines · a coordinator turn line (repl: seats without the WORLD block)
//   (b) loop agents — the voice prompt's «연방 상황» section (kit/liaison situationBlock) for the seven loop agents
//   (c) eln hand — `eln work next` output line · (d) agy · Claude Code hands — the same output ⊕ the pull mail's find door
//   (e) ✋ / block answer — `eln work block` · `eln msg hand list` · block-clock card line
//   (f) the shared situation board (kit/liaison situationBlock)
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { situationBlock } from '../liaison/index.js';
import { loadCard } from '../../loop-agent/card.js';
import { fileAgentMemory } from '../../loop-agent/memory.js';
import { recipeVoiceMessage } from '../../loop-agent/own-inbox-pass.js';
import { buildPrompt, type AgentBody } from '../../loop-agent/runtime.js';
import { renderWorldBlock } from '../../op-world/op-world.js';
import { RECIPE_DOOR_LINE, recipeContextLines, snapshotSignals } from './index.js';
import { liveRecipeReachLine } from './live.js';

const root = mkdtempSync(join(tmpdir(), 'recipe-reach-'));
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

// The six injected signals → the recipe id each must reach (independent literals).
const SCENES: ReadonlyArray<{ top?: string; anomaly?: string; expect: string }> = [
  { top: 'land-dead', expect: 'L-LAND-TICK' },
  { top: 'ready-drought', expect: 'L-SUPPLY' },
  { top: 'hot-file-churn', expect: 'L-HOT-LANE' },
  { top: 'green-judge', expect: 'L-GREEN-BATCH' },
  { anomaly: 'hand-unanswered', expect: 'L-UNFREEZE' },
  { anomaly: 'waiting-on-missing-party', expect: 'L-HAND-DECISION-EXPIRY' },
];
// v2-card voices (runtime buildPrompt «연방 상황») · v3-only voices (judge-butler · guardian — the own-inbox pass message).
const LOOP_AGENTS = ['dsp', 'train-manager', 'release-rocket', 'run-doctor', 'review-loop'];
const V3_AGENTS = ['judge-butler', 'guardian'];
const stubBody: AgentBody = { observe: () => ({ kpi: 0, subjects: [], facts: [] }), plan: () => [], actions: {} };

/** seed → the scenes in a seed-rotated order (the order must not matter). */
const order = (seed: number) => SCENES.map((_, i) => SCENES[(i + seed) % SCENES.length]!);

function snapshot(seed: number, i: number, s: (typeof SCENES)[number]): string {
  const dir = join(root, `s${seed}-${i}`, 'snapshots'); mkdirSync(dir, { recursive: true });
  const at = new Date(Date.UTC(2026, 11, 1, 6, 40 + seed)).toISOString();
  writeFileSync(join(dir, 'latest.json'), JSON.stringify({ at, top: s.top ? { kind: s.top, route: 'op' } : null, anomalies: s.anomaly ? [{ rule: s.anomaly, why: 'sim' }] : [] }));
  writeFileSync(join(dir, 'situation.json'), JSON.stringify({ at, landsPerH: 3, greensPerH: 1, targets: { lands_per_hour: 20, greens_per_hour: 10 }, slots: 2, readyPrs: 3,
    idleHands: 4, blockedHands: 1, blockedBy: {}, readyCells: 2, awaitingPregate: 0, judgeWaitMin: 5, openIncidents: 1 }));
  return dir;
}

/** Each actor kind's next input for one injected signal. */
function inputs(dir: string, seed: number): Record<string, string> {
  const now = new Date(Date.UTC(2026, 11, 1, 6, 40 + seed));
  const out: Record<string, string> = {
    'a OP WORLD': renderWorldBlock({ release: null, board: null, graph: null, org: null, rate: null, handsOpen: null, coach: null, recipes: recipeContextLines(snapshotSignals(dir)) }, now, 0),
    'a coordinator turn': liveRecipeReachLine({ dir }),
    'c eln hand work next': liveRecipeReachLine({ dir, text: 'WIP 1 — continue your own cell SIM-1', door: true }),
    'd agy/Claude hand work next': liveRecipeReachLine({ dir, text: 'claimed SIM-2 «sim»', door: true }),
    'e work block answer': liveRecipeReachLine({ dir, text: 'waits on RES: host lease', door: true }),
    'e msg hand list': liveRecipeReachLine({ dir, text: 'BUDGET who writes src/a.ts?', door: true }),
    'f situation board': situationBlock(dir, null),
  };
  for (const id of LOOP_AGENTS) {
    const card = loadCard(id); const mem = fileAgentMemory(join(dir, '..', id), id, 'OP');
    const pr = buildPrompt(card, stubBody, { id: 1, from: 'OP', body: '지금 상황?', at: now.toISOString(), channel: 'mail' }, null, mem.readState(), 'live',
      { text: '', knowhow: [], lessons: [], cases: [] } as never, [], '', { situation: situationBlock(dir, null) });
    out[`b loop ${id}`] = pr.user;
  }
  for (const id of V3_AGENTS) out[`b loop ${id}`] = recipeVoiceMessage({ id: 1, from: 'OP', body: '지금 상황?', at: now.toISOString(), channel: 'mail' }, dir).body;
  return out;
}

describe('RECIPE-REACH — six signals reach every actor kind (seeds 1..5)', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed}: reach = 100 %`, () => {
      let hit = 0; let total = 0; const miss: string[] = [];
      order(seed).forEach((s, i) => {
        for (const [actor, text] of Object.entries(inputs(snapshot(seed, i, s), seed))) {
          total++;
          if (text.includes(s.expect)) hit++; else miss.push(`${actor} ✗ ${s.expect}`);
        }
      });
      expect(miss).toEqual([]);
      expect(total).toBe(6 * 14);
      expect(Math.round((hit / total) * 100)).toBe(100);
    });
  }
  test('no live signal: hand doors still carry the find door · OP / loop / board stay quiet', () => {
    const dir = join(root, 'quiet', 'snapshots'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'latest.json'), JSON.stringify({ at: '2026-12-01T06:40:00.000Z', top: null, anomalies: [] }));
    expect(liveRecipeReachLine({ dir, text: 'claimed SIM-3', door: true })).toBe('📖 막히면 `eln recipe find <증상>` — 신호 → 확인 → 장치 → 손 처치 (graphs/recipes)');
    expect(RECIPE_DOOR_LINE).toContain('eln recipe find');
    expect(liveRecipeReachLine({ dir })).toBe('');
  });
  test('a hand\'s own text reaches its recipe without a snapshot signal (exit 4 · open PR)', () => {
    const dir = join(root, 'text', 'snapshots'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'latest.json'), JSON.stringify({ top: null, anomalies: [] }));
    expect(liveRecipeReachLine({ dir, text: 'WIP 1 — your open PR #41100 is your work: continue SIM-4', door: true })).toBe('📖 레시피 L-HAND-WIP-PARKED — eln recipe show L-HAND-WIP-PARKED');
  });
});
