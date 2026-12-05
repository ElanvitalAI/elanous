// kit/homeostasis/learn — the Bloom 4·5 retro loop on the ladder (대표 08:35 ③): every rung that fires writes one lesson row in the
// owner's existing memory (lessons.jsonl · pattern `homeostasis:<duty>:<rung>`) — no new store. The same pattern promote_after times
// → one learned.md item (automatic · knowhow/learned.md through AgentMemory.addKnowhow) ⊕ one proposal to update the SEED knowhow.md
// (the repo file changes only through a PR — the proposal is a card to the owner's L0, deduped by pattern).
//
// 세 얼굴: 관측 = lessons.jsonl ⊕ knowhow/learned.md ⊕ knowhow/meta.json history / 판단 근거 = learn.promote_after / 수복과 인계 =
//          the seed-update card names the pattern, the count and the learned item id.
import { addLesson, type AgentMemory } from '../../loop-agent/memory.js';

export const lessonPattern = (duty: string, rung: string): string => `homeostasis:${duty}:${rung}`;

export function learnRung(mem: AgentMemory, i: { duty: string; rung: string; why: string; by: string; promoteAfter: number; now: Date }, propose: (key: string, line: string) => void): { lesson: string; count: number; learned: string | null } {
  const pattern = lessonPattern(i.duty, i.rung);
  const l = addLesson(mem, `[${pattern}] ${i.why}`.slice(0, 400), pattern, i.by, i.now);
  const count = mem.lessons().filter(x => x.pattern === pattern).length;
  let learned: string | null = null;
  if (count >= i.promoteAfter && !mem.knowhow().text.includes(`[${pattern}]`)) {
    learned = mem.addKnowhow({
      title: `[${pattern}] 같은 사다리 ${count}회 — ${i.duty} 의무가 ${i.rung} 까지 갔다`,
      situation: `${i.duty} 의무 지연이 ${i.rung} 단계까지 ${count}회 반복 (최근: ${i.why.slice(0, 160)})`,
      prescription: `플레이북(graphs/loop-agents/<owner>/homeostasis/${i.duty}.yaml)을 먼저 돌리고, 반복 원인(구조)을 칸으로 연다 · 시드 knowhow.md 레시피 갱신 제안`,
      kind: 'playbook', measure: `eln loop homeostasis status ${mem.id}`,
    }, i.by, i.now);
    propose(`homeostasis-seed:${mem.id}:${pattern}`, `[homeostasis · 회고] ${mem.id} ${pattern} ${count}회 — learned.md ${learned} 에 자동 기록 · 시드 graphs/loop-agents/${mem.id}/knowhow.md 레시피 갱신 PR 제안`);
  }
  return { lesson: l.id, count, learned };
}
