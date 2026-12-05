/**
 * GUARDIAN pack — the shared pieces of its procedure-graph organs (대표 12-05 16:19 «수호자는 YAML 기반 플러그인 · 코드도 코드 노드나
 * YAML 안에» · 16:21 «슈퍼 엘란의 장치들 충분히 다 써주세요»).
 *   graphOrganFiles(graph)   — the organ files a graph writes (agent.yaml elan.contract.graph_organs · one place)
 *   autopsyStep(root, graph) — the autopsy node of every guardian procedure: a failed run → one classified autopsy row →
 *                              a lesson in GUARDIAN's semantic memory (knowhow) → the same class N times (memory.lesson_to_policy_after,
 *                              default 3) = a policy-YAML candidate cell (src/loop-agent/v3/memory-v34.ts recordLessonAndPromotePolicy)
 *                              ⊕ the Bloom 4·5 retro line (analyze: the class and its repeats · evaluate: the procedure step to change).
 * State: {stateRoot}/loop-agents/guardian/autopsy.jsonl ⊕ memory-v34/ (semantic.json · policy-candidates/).
 */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loadFiveLayerMemory, recordLessonAndPromotePolicy, saveFiveLayerMemory } from '../../../../src/loop-agent/v3/memory-v34.js';

const AGENT = 'guardian';
const AGENT_YAML = join(import.meta.dir, '..', 'agent.yaml');

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {});
function agentYaml(path = AGENT_YAML): Obj { try { return obj(parseYaml(readFileSync(path, 'utf8'))); } catch { return {}; } }

/** organ → its file (under the agent home) for the organs `graph` runs. */
export function graphOrganFiles(graph: string, path = AGENT_YAML): Record<string, string> {
  const g = obj(obj(obj(agentYaml(path).elan).contract).graph_organs);
  return Object.fromEntries(Object.entries(g).map(([organ, v]) => [organ, obj(v)]).filter(([, v]) => (v as Obj).graph === graph && typeof (v as Obj).file === 'string').map(([organ, v]) => [organ, String((v as Obj).file)]));
}

export interface AutopsyRow { readonly at: string; readonly graph: string; readonly cls: string; readonly detail: string; readonly repeats7d: number; readonly lesson: string; readonly candidate: string | null; readonly retro: string }

/** One failed procedure run → autopsy row ⊕ lesson ⊕ (repeat) policy candidate. Never throws: an autopsy that cannot write says so. */
export function autopsyStep(root: string, graph: string, cause: { cls: string; detail: string }, now = new Date(), agentYamlPath = AGENT_YAML): Record<string, unknown> {
  const home = join(root, 'loop-agents', AGENT);
  const ledger = join(home, 'autopsy.jsonl');
  const since = now.getTime() - 7 * 24 * 3600_000;
  let past: AutopsyRow[] = [];
  try { past = readFileSync(ledger, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as AutopsyRow); } catch { past = []; }
  const repeats7d = past.filter(r => r.graph === graph && r.cls === cause.cls && Date.parse(r.at) >= since).length + 1;
  const pattern = `${graph}:${cause.cls}`;
  const lesson = `[${graph}] ${cause.cls} — ${cause.detail}`.slice(0, 300);
  const ltp = Number(obj(agentYaml(agentYamlPath).memory).lesson_to_policy_after) || 3;
  const config = { subscribeRoles: [] as string[], lessonToPolicyAfter: ltp, effectWindow: 20 };
  let candidate: string | null = null; let memoryNote = 'lesson kept';
  const loaded = loadFiveLayerMemory(root, AGENT, config, now);
  if (!loaded.ok) memoryNote = `memory unreadable: ${loaded.readError}`;
  else {
    const r = recordLessonAndPromotePolicy(root, AGENT, loaded.memory.semantic, { pattern, summary: lesson, policyKey: `procedure.${graph}.${cause.cls.replace(/[^a-z0-9]+/gi, '_')}`, suggestedValue: 'review-step' }, config, now);
    if (!r.ok) memoryNote = r.writeError;
    else candidate = r.candidate?.candidateId ?? null;
    const saved = saveFiveLayerMemory(root, AGENT, { ...loaded.memory, semantic: r.semantic }, config);
    if (!saved.ok) memoryNote = saved.writeError;
  }
  // Bloom 4 (analyze): the class and how often · Bloom 5 (evaluate): what the procedure should change.
  const retro = repeats7d >= ltp
    ? `분석: ${graph} 이 ${cause.cls} 로 7일 ${repeats7d}회 실패 · 평가: 같은 꼴 반복 — 절차 YAML 의 해당 단계를 바꾼다(정책 후보 ${candidate ?? '이미 올림'})`
    : `분석: ${graph} 실패 꼴 ${cause.cls} (7일 ${repeats7d}회) · 평가: 아직 반복 아님 — 교훈만 남기고 다음 실행이 재시도`;
  const row: AutopsyRow = { at: now.toISOString(), graph, cls: cause.cls, detail: cause.detail.slice(0, 300), repeats7d, lesson, candidate, retro };
  try { mkdirSync(home, { recursive: true }); appendFileSync(ledger, `${JSON.stringify(row)}\n`); } catch (e) { return { outcome: 'error', error: `autopsy ledger: ${(e as Error).message.slice(0, 160)}` }; }
  // The row is kept either way; a lesson that did not reach memory fails the node (the run's failure path retries next run).
  return { outcome: memoryNote === 'lesson kept' ? 'ok' : 'fail', cls: cause.cls, repeats7d, candidate, memory: memoryNote, retro };
}
