// SITUATION-AWARE sim (대표 12-01 07:4x «상황판은 루프 에이전트가 볼 수 있나 · 그 사실 자체를 모르면 안 된다» · 07:5x «캐시율»):
// inject «가장 모자란 단계 = 착지 → TRAIN-MANAGER» into a situation.json, seeds 1..5, two engines:
//   (A) v3 smart judgment (judgePrompt — kpi-voice · judge-butler propose · every v3 smart tick) for every live loop agent
//   (B) v2 voice (runtime buildPrompt) for the v2-card agents
// Expected (independent literals): every input carries the weakest line (100 %) · only TRAIN-MANAGER's carries «⚠ … 주인(A)이 너다» ·
// the situation is the LAST part of the user prompt · the system part is byte-identical across seeds (cache) · numbers that move
// inside one band and minutes inside one 10-minute bucket give byte-identical tails.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCard } from '../../loop-agent/card.js';
import { fileAgentMemory } from '../../loop-agent/memory.js';
import { buildPrompt, type AgentBody } from '../../loop-agent/runtime.js';
import { judge, judgePrompt, type SmartConfig } from '../../loop-agent/v3/smart.js';
import { agentSituationTail, boardGlossary, SHARED_KNOWHOW_PATH, situationPrimer, situationSection } from './agent-situation.js';
import { loadLiaisonMap, situationLine } from './index.js';

const root = mkdtempSync(join(tmpdir(), 'situation-aware-'));
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

// The live loop agents (graphs/loop-agents/*/agent.yaml) — id → address (literals).
const AGENTS: Readonly<Record<string, string>> = {
  admin: 'ADMIN', guardian: 'GUARDIAN', 'dsp': 'DSP', 'judge-butler': 'JUDGE-BUTLER', 'rail-canary': 'RAIL-CANARY',
  'release-rocket': 'RELEASE-ROCKET', 'review-loop': 'REVIEW-LOOP', 'run-doctor': 'RUN-DOCTOR', 'steward-mail': 'COS', 'train-manager': 'TRAIN-MANAGER',
};
const V2_CARDS = ['dsp', 'train-manager', 'release-rocket', 'run-doctor', 'review-loop'];
const WEAKEST = '가장 모자란 단계 = 착지 → 주인 TRAIN-MANAGER';
const YOURS = '⚠ 가장 모자란 단계 «착지» 의 주인(A)이 너다';
const stubBody: AgentBody = { observe: () => ({ kpi: 0, subjects: [], facts: [] }), plan: () => [], actions: {} };

/** seed → a situation where 착지 is the weakest stage (lands 2/20) and every other measured stage meets its want. */
function snapshot(seed: number, minute: number, jitter = 0): string {
  const dir = join(root, `s${seed}-${minute}-${jitter}`); mkdirSync(dir, { recursive: true });
  const at = new Date(Date.UTC(2026, 11, 1, 6, minute)).toISOString();
  writeFileSync(join(dir, 'situation.json'), JSON.stringify({ at, landsPerH: 2, greensPerH: 10 + seed + jitter, targets: { lands_per_hour: 20, greens_per_hour: 10 },
    slots: 2, readyPrs: 10 + seed * 3 + jitter, idleHands: 0, blockedHands: seed, blockedBy: { '✋OP': seed }, readyCells: 20 + seed * 5 + jitter, awaitingPregate: 0,
    judgeWaitMin: 5, openIncidents: 1, reviewWaiting: 0, reviewSlots: 2 }));
  return dir;
}
const cfgOf = (id: string): SmartConfig => ({ agent: id, soul: null } as unknown as SmartConfig);
const choice = { action: 'nudge', to: 'OP', why: 'sim', scores: { nudge: 1, mail: 1 }, ambiguous: ['nudge', 'mail'] as [string, string], judgedBy: 'score' as const };

function inputs(dir: string, seed: number): Record<string, { system: string; user: string }> {
  const map = loadLiaisonMap();
  const primer = situationPrimer(map);
  const out: Record<string, { system: string; user: string }> = {};
  for (const id of Object.keys(AGENTS)) {
    const tail = situationSection(agentSituationTail(dir, id, map, { recipe: false }));
    out[`A judge ${id}`] = judgePrompt({ cfg: cfgOf(id), choice: choice as never, intent: { intent: 'breach:x', to: 'channel' } as never, facts: 'sim', primer, situation: tail });
  }
  const now = new Date(Date.UTC(2026, 11, 1, 6, 40 + seed));
  for (const id of V2_CARDS) {
    const card = loadCard(id); const mem = fileAgentMemory(join(dir, 'home', id), id, 'OP');
    out[`B voice ${id}`] = buildPrompt(card, stubBody, { id: 1, from: 'OP', body: '지금 상황?', at: now.toISOString(), channel: 'mail' }, null, mem.readState(), 'live',
      { text: '', knowhow: [], lessons: [], cases: [] } as never, [], '', { situation: situationSection(agentSituationTail(dir, card.address, map, { recipe: false })), primer });
  }
  return out;
}

describe('SITUATION-AWARE — every loop agent tick input carries the board ⊕ «너의 영역» (seeds 1..5 · two engines)', () => {
  const systems = new Map<string, string>();
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed}: weakest line 100 % · ⚠ only for TRAIN-MANAGER · situation last · system byte-stable`, () => {
      const ins = inputs(snapshot(seed, 41), seed);
      expect(Object.keys(ins).length).toBe(15);
      for (const [k, p] of Object.entries(ins)) {
        expect(p.user).toContain(WEAKEST);
        const own = k.endsWith('train-manager');
        expect(p.user.includes(YOURS)).toBe(own);
        // the situation section is the LAST part of the user prompt
        const at = p.user.lastIndexOf('## 연방 상황');
        expect(at).toBeGreaterThan(-1);
        expect(p.user.slice(at)).toContain('너(');
        expect(p.user.slice(at).includes('## 받은 말')).toBe(false);
        // the fixed head knows what the board is (shared knowhow ⊕ the ONE row definition)
        expect(p.system).toContain('📊 연방 상황판');
        expect(p.system).toContain('- 착지: 1h 착지 PR/목표 (주인 TRAIN-MANAGER)');
        expect(p.system).not.toContain('06:4');
        const prev = systems.get(k); if (prev !== undefined) expect(p.system).toBe(prev); systems.set(k, p.system);
      }
      expect(ins['A judge train-manager']!.user).toContain('너(TRAIN-MANAGER)의 영역 줄');
      expect(ins['A judge dsp']!.user).toContain('너(DSP)의 영역 줄');
      expect(ins['A judge steward-mail']!.user).toContain('너(COS)의 영역 줄');
    });
  }
  test('wiring: the real judge() sends primer (system) ⊕ the agent tail (user end) to the router', async () => {
    const dir = snapshot(3, 41); const map = loadLiaisonMap(); const seen: { system: string; user: string }[] = [];
    const router = { complete: async (system: string, user: string) => { seen.push({ system, user }); return { text: 'mail', model: 'sim/m' }; } };
    const port = { primer: () => situationPrimer(map), tail: (agent: string) => situationSection(agentSituationTail(dir, agent, map, { recipe: false })) };
    for (const id of Object.keys(AGENTS)) {
      const cfg = { ...cfgOf(id), llmPerHour: 99, actions: [{ id: 'nudge' }, { id: 'mail' }] } as unknown as SmartConfig;
      // #44414 (JEV-SITE-LOOP-SMART-JUDGE): a non-security ambiguous band is judged by Jev (no router call) — the router, and so the
      // situation port this test wires, is the security-4 band's path · the band is marked security here to exercise that wiring
      await judge({ cfg, choice: choice as never, intent: { intent: 'breach:x', to: 'channel' } as never, l0: 'OP', router, state: { llmTurns: [], reflections: 0 }, now: new Date(), situation: port, securityAction: () => true });
    }
    expect(seen.length).toBe(10);
    for (const p of seen) { expect(p.system).toContain('- 착지: 1h 착지 PR/목표'); expect(p.user.slice(p.user.lastIndexOf('## 연방 상황'))).toContain(WEAKEST); }
    expect(seen.filter(p => p.user.includes(YOURS)).length).toBe(1);
  });
  test('cache: blockedBy inside one band keeps its order (A 11 / B 12 vs A 12 / B 11)', () => {
    const base = { at: '2026-12-01T06:41:00.000Z', landsPerH: 2, greensPerH: 11, targets: { lands_per_hour: 20, greens_per_hour: 10 }, slots: 2, readyPrs: 3, idleHands: 0,
      blockedHands: 23, readyCells: 25, awaitingPregate: 0, judgeWaitMin: 5, openIncidents: 1 };
    const x = situationLine({ ...base, blockedBy: { '✋A': 11, '✋B': 12 } } as never, { stable: true });
    const y = situationLine({ ...base, blockedBy: { '✋A': 12, '✋B': 11 } } as never, { stable: true });
    expect(x).toBe(y);
    expect(x).toContain('(✋A 10~14·✋B 10~14)');
  });
  // MAIN-RED-LIAISON-BASELINE (대표 12-04 «단순 상한 래칫 금지»): the 600-char ceiling went red when #42970 grew the shared knowhow
  // (174 → 822 bytes) — the length is an info line now; what the ceiling stood for is asserted: the primer is exactly the shared
  // knowhow ⊕ the board glossary (nothing else rides the cached head), every board row once, no per-tick value in it.
  test('cache: the fixed primer = shared knowhow ⊕ board table only · every board row once · no per-tick value', () => {
    const map = loadLiaisonMap();
    const p = situationPrimer(map);
    const shared = readFileSync(SHARED_KNOWHOW_PATH, 'utf8').trim();
    expect(p).toBe([shared, `줄(liaison-map situation_board):\n${boardGlossary(map)}`].filter(Boolean).join('\n\n'));
    const labels = (map?.board ?? []).map(b => `- ${b.label}:`);
    for (const l of labels) expect(p.split(l).length - 1).toBe(1);
    expect(p).toContain('- 가장 모자란 단계:');
    expect(p).not.toMatch(/\d{2}:\d{2}Z|\d{4}-\d{2}-\d{2}T/u);   // no clock in the cached head
    console.log(`primer ${p.length} chars (info · not a ceiling)`);
  });
  test('cache: the same state inside one 10-minute bucket and one band → byte-identical tail', () => {
    const map = loadLiaisonMap();
    const a = agentSituationTail(snapshot(1, 41, 0), 'train-manager', map, { recipe: false });
    const b = agentSituationTail(snapshot(1, 48, 1), 'train-manager', map, { recipe: false });
    expect(a).toBe(b);
    expect(a).toContain('상황 06:40Z');
    expect(a).toContain('착지 2/20h');
    const c = agentSituationTail(snapshot(1, 51, 0), 'train-manager', map, { recipe: false });
    expect(c).toContain('상황 06:50Z');
  });
});
