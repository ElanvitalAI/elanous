import { parseUnionSpec } from './schema.js';
import { ALONE, choosePattern, DIVIDES, IN_TURN, type PatternFacts } from './choose.js';
import { loadAloneRules } from './schema.js';
import { runPattern, type PatternPorts, type PatternRecord } from './run.js';
import type { UnionSpec } from './types.js';
import { wayWords } from './way-words.js';
import { startRun } from './run-book.js';
import { oneAnswer, type Finding, type FinalAnswer } from './one-answer.js';
import { redactSecretText } from '../../debug/secret-redaction.js';
import { observeLaunch } from './said.js';

export interface UnionDocumentResult {
  spec: UnionSpec;
  plan: { pattern: string; reason: string };
  record: PatternRecord;
  final?: FinalAnswer;
  runId?: string;
}

const reasons: Record<string, string> = {
  sequential: 'The steps have a fixed order.',
  pipeline: 'The steps have a fixed order.',
  'orchestrator-workers': 'Independent parts can be delegated.',
  'map-reduce': 'Independent parts can be delegated.',
  handoff: 'Another expert needs to take over.',
  'generator-verifier': 'A clear pass test can check the result.',
  'group-chat': 'Competing explanations need discussion.',
  blackboard: 'Workers coordinate through shared tasks.',
};

export function patternPlan(spec: UnionSpec): { pattern: string; reason: string } {
  const pattern = spec.spec.topology.pattern;
  return { pattern, reason: reasons[pattern] ?? 'The declared pattern is bounded by the Union contract.' };
}

/** Parse and execute the one Union document used by CLI, chat, harness and weave. */
export async function runUnionDocument(document: string | UnionSpec, ports: PatternPorts & { book?: { root: string; again?: string; id?: string } }, bookRoot?: string): Promise<UnionDocumentResult> {
  const parsed = typeof document === 'string' ? parseUnionSpec(document) : document;
  if (Array.isArray(parsed)) throw new Error(parsed.map(row => `${row.path}: ${row.message}`).join('; '));
  const root = bookRoot ?? ports.book?.root;
  const book = root ? startRun(root, parsed, ports.question ?? parsed.spec.goal, ports.book?.again, ports.book?.id) : undefined;
  const findings: Finding[] = [];
  const topology = parsed.spec.topology;
  const record = await runPattern(parsed, { ...ports, materialDirectory: book?.materialDirectory ?? ports.materialDirectory, async progress(record) { book?.record(record); await ports.progress?.(record); }, async record(record) { book?.record(record); await ports.record(record); }, async launch(request, signal, lifecycle, memberName, part) {
    const result = await ports.launch(request, signal, lifecycle, memberName, part);
    if (result.ok && !signal?.aborted && !ports.signal?.aborted && result.output.trim()) {
      let member = Object.entries(parsed.spec.bodies).find(([, pool]) => JSON.stringify(pool.needs) === JSON.stringify(request.needs) && JSON.stringify(pool.only) === JSON.stringify(request.only))?.[0] ?? 'member';
      if (topology.pattern === 'group-chat') {
        const turn = Number(request.task.taskId.split('-').at(-1));
        const chair = topology.members.findIndex(m => m.name === topology.chair);
        member = topology.members[(chair + turn - 1) % topology.members.length]?.name ?? member;
      } else if (topology.pattern === 'blackboard') member = topology.workers.find(w => w.body === member)?.name ?? member;
      book?.member(memberName ?? member, result.output);
      let text = result.output;
      try {
        const data = JSON.parse(text);
        const answer = typeof data?.answer === 'string' ? data.answer : typeof data?.result === 'string' ? data.result : '';
        // Preserve the complete member response, including facts, doubts and refusals.
        if (answer) text = `${answer}\n${text}`;
      } catch { /* plain text */ }
      findings.push({ member: redactSecretText(member), text: redactSecretText(text) });
    }
    return result;
  } });
  const final = await oneAnswer(parsed, record, findings, { ...ports, launch(request, signal) {
    return observeLaunch('member', 'synthesis', progress => ports.launch(request, signal, { ...progress, waiting(seconds = 0) { progress.waiting(seconds); } }), ports.said, ports.admissionManaged, request.task.taskId);
  } });
  book?.finish(record, final);
  return { spec: parsed, plan: patternPlan(parsed), record, ...(book ? { runId: book.id } : {}), ...(final ? { final } : {}) };
}

/** `room` = bodies that could start now, asked only when the job is large and needed soon. */
export function chooseUnionPlan(job: string, room: () => number = () => 0): { pattern: string; reason: string; facts: PatternFacts } {
  const text = job.toLowerCase();
  const facts: PatternFacts = {};
  const namedFacts: PatternFacts = {};
  for (const key of Object.keys(wayWords) as (keyof PatternFacts)[]) {
    facts[key] = wayWords[key].fact.test(text);
    namedFacts[key] = wayWords[key].named.test(text);
  }
  // «then», «check» and «each» stand in every short question. They choose a pattern only for work that is too much for one reading, or beside a word that names the pattern.
  const many = [...text.matchAll(/\b(\d+)\s+(?:[a-z-]+\s+)?files?\b/g)].some(m => Number(m[1]) >= loadAloneRules().files) || /\b(?:all|every)\s+(?:of\s+the\s+)?(?:[a-z-]+\s+)?files?\b|\b(?:whole|entire)\s+(?:repository|codebase)\b/.test(text)
    || [...text.matchAll(/파일(?:을|이)?\s*(\d+)\s*개|(\d+)\s*개(?:의)?\s*파일/gu)].some(m => Number(m[1] ?? m[2]) >= loadAloneRules().files) || /(?:모든|전체)\s*(?:파일|저장소|코드)|파일(?:을)?\s*(?:모두|전부)/u.test(text);
  const named = Object.values(namedFacts).some(Boolean);
  if (!many && !named) return { ...ALONE, facts };
  const first = choosePattern(named ? namedFacts : facts), chosen = first.pattern === ALONE.pattern ? choosePattern({ independentParts: true }) : first;
  const soon = /\b(?:soon|fast|quick(?:ly)?|urgent(?:ly)?|hurry|at\s+once|parallel(?:s|ed|ing)?)\b|빨리|빠르게|급해|급하|급히|서둘러|한꺼번에|동시에|나눠서|나누어서/u.test(text) && !/차례로|차례대로|하나씩|\bone after (?:the other|another)\b/u.test(text);
  if (many && facts.independentParts && /차례로|차례대로|하나씩/u.test(text)) return { ...IN_TURN, facts };
  return { ...(many && DIVIDES.includes(chosen.pattern) && !(soon && room() >= loadAloneRules().room) ? IN_TURN : chosen), facts };
}
