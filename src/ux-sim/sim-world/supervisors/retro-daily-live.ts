// SIM-WORLD supervisors · NO-BUILTIN-SHADOW (CEO 11-29 21:0x «No shadow mode. Pass enough sim-world tests, then go straight live.»):
// the REAL daily retro graph (graphs/retro/daily.yaml · real runGraph · real `bun src/retro/daily.ts <stage>` children) in a temp
// universe, with NO mode input — what the 22:40 cron runs. Only the outside is faked: the facts file (no `retro facts` CLI) and
// the green cells (no checklist read).
//   RETRO-DAILY-LIVE-DEFAULT  RFC §0 10-07 facts (order shuffled by ctx.random) → day file mode live · briefing true · the 08:30
//                             briefing carries the three literal lines · ≤ 3 draft actions · no checklist write · only graph-runs ⊕ retro
//   RETRO-DAILY-NO-FACTS      a healthy empty facts file → done · «사실 0» · a facts file without a facts list → done · «측정 불가» ·
//                             both live (briefing true — the flag follows the mode, not the fact count) · no checklist write
// Literal expectations (OPS-RULES 11) · LLM 0 · no network · no mail outside the universe.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { lastJsonObject, runGraph } from '../../../graph-runner/runner.js';
import { retroBriefingLines, retroDayFile } from '../../../retro/daily.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const graph = join(repo, 'graphs', 'retro', 'daily.yaml');
const fixtureFacts = join(repo, 'test', 'fixtures', 'retro', 'rfc0-2026-10-07-facts.json');
const fixtureKey = join(repo, 'test', 'fixtures', 'retro', 'rfc0-answer-key.json');
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const nodePath = '["collect","cluster","recur","insight","act","report","done"]'; // graphs/retro/daily.yaml, entry → done

type DayFile = { mode: string; briefing: boolean; factCount: number; actions: unknown[]; summary: string[]; sources: { facts?: string } };

/** One real graph run in `root` with the cron's input shape (no `mode`) · returns what the checks read. */
async function retroRun(root: string, input: Record<string, unknown>) {
  mkdirSync(root, { recursive: true });
  const run = await runGraph(graph, { quiet: true, input, deps: { root } });
  const output = (nodeId: string) => lastJsonObject(run.nodes.find(n => n.nodeId === nodeId)?.output) ?? {};
  let day: DayFile | null = null;
  try { day = JSON.parse(readFileSync(retroDayFile(root, String(input.day)), 'utf8')) as DayFile; } catch { /* no day file = checked below */ }
  return { run, act: output('act'), report: output('report'), day, entries: readdirSync(root).sort() };
}

/** Shared «live, records only, checklist 0» checks for one run. */
function liveChecks(r: Awaited<ReturnType<typeof retroRun>>, root: string, dayId: string, lines: readonly string[]): SimWorldScenarioOutcome | null {
  if (r.run.status !== 'done') return fail('status', r.run.status);
  if (JSON.stringify(r.run.path) !== nodePath) return fail('path', r.run.path);
  if (!r.day) return fail('day-file', 'missing');
  if (r.day.mode !== 'live' || r.report.mode !== 'live') return fail('mode', { day: r.day.mode, report: r.report.mode });
  if (r.day.briefing !== true) return fail('briefing', r.day.briefing);
  if (r.act.wroteChecklist !== false || r.report.wroteChecklist !== false || r.report.sent !== false) return fail('checklist-or-sent', { act: r.act, report: r.report });
  if (JSON.stringify(r.entries) !== '["graph-runs","retro"]') return fail('universe-entries', r.entries); // no checklist · no mail · nothing else
  if (JSON.stringify(r.day.summary) !== JSON.stringify(lines)) return fail('summary', r.day.summary);
  const briefing = retroBriefingLines(root, dayId);
  if (JSON.stringify(briefing) !== JSON.stringify(lines)) return fail('briefing-lines', briefing);
  return null;
}

async function liveDefault(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const raw = JSON.parse(readFileSync(fixtureFacts, 'utf8')) as { facts: unknown[] };
  const key = JSON.parse(readFileSync(fixtureKey, 'utf8')) as { greenCells: unknown[] };
  // Fisher–Yates with the scene's seeded random — the verdict must not depend on fact order.
  const facts = [...raw.facts];
  for (let i = facts.length - 1; i > 0; i--) { const j = Math.floor(ctx.random() * (i + 1)); [facts[i], facts[j]] = [facts[j], facts[i]]; } // not-policy: Fisher–Yates index arithmetic
  const factsFile = join(ctx.universeRoot, 'facts.json');
  writeFileSync(factsFile, JSON.stringify({ ...raw, facts }));
  const root = join(ctx.universeRoot, 'state');
  const input = { factsFile, day: '2026-10-07', greenCells: key.greenCells }; // the cron shape: no `mode`
  const r = await retroRun(root, input);
  ctx.recorder.event('retro:live-default', { status: r.run.status, path: r.run.path, summary: r.day?.summary, entries: r.entries });
  const lines = [
    '회고 1순위: draft 적체 5건 · 초록 뒤 재발',
    '사실 23 · 반복 주제 5(draft 적체 · 우주 혼동 · 조용한 실패 · 멈춤을 읽을 수 없음 · 직렬화 재발)',
    '조치 초안 3: RETRO-DRAFT-BACKLOG-20261007(OP), RETRO-UNIVERSE-CONFUSION-20261007(TC), RETRO-SILENT-FAILURE-20261007(TC) · live',
  ];
  const bad = liveChecks(r, root, '2026-10-07', lines);
  if (bad) return bad;
  if (r.day!.factCount !== 23) return fail('fact-count', r.day!.factCount); // not-policy: test/fixtures/retro/rfc0-2026-10-07-facts.json holds 23 facts
  if (r.day!.actions.length > 3) return fail('actions', r.day!.actions.length); // 출처: 내부 문서 `RFC-retro-loop-daily-weekly-insight-2026-10-07` §1 act — at most three drafts (literal, not RETRO_MAX_ACTIONS)
  const ids = (r.day!.actions as Array<{ id: string; status: string }>).map(a => `${a.id}:${a.status}`);
  if (JSON.stringify(ids) !== '["RETRO-DRAFT-BACKLOG-20261007:draft","RETRO-UNIVERSE-CONFUSION-20261007:draft","RETRO-SILENT-FAILURE-20261007:draft"]') return fail('action-ids', ids);
  return { ok: true };
}

async function noFacts(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const cases = [
    { name: 'empty', body: { facts: [], unavailable: [] }, day: '2026-11-29', lines: [
      '회고: 반복 없음', '사실 0 · 반복 주제 0(없음)', '조치 초안 0: 없음 · live'], sourcePrefix: 'file:' },
    { name: 'no-list', body: {}, day: '2026-11-29', lines: [
      '회고: 반복 판정 불가', '사실 측정 불가 · 반복 주제 측정 불가(판정 불가)', '조치 초안 0: 없음 · live'], sourcePrefix: 'unreadable: file:' },
  ] as const;
  for (const c of cases) {
    const factsFile = join(ctx.universeRoot, `${c.name}-facts.json`);
    writeFileSync(factsFile, JSON.stringify(c.body));
    const root = join(ctx.universeRoot, c.name);
    const r = await retroRun(root, { factsFile, day: c.day, greenCells: [] }); // the cron shape: no `mode`
    ctx.recorder.event(`retro:no-facts:${c.name}`, { status: r.run.status, summary: r.day?.summary, sources: r.day?.sources, entries: r.entries });
    const bad = liveChecks(r, root, c.day, c.lines);
    if (bad) return fail(`${c.name}:${(bad as { reason: string }).reason}`, (bad as { diff: string }).diff);
    if (r.day!.factCount !== 0 || r.day!.actions.length !== 0) return fail(`${c.name}:counts`, { facts: r.day!.factCount, actions: r.day!.actions.length }); // not-policy: no facts → zero facts, zero drafts
    if (!String(r.day!.sources.facts ?? '').startsWith(c.sourcePrefix)) return fail(`${c.name}:source`, r.day!.sources.facts);
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'RETRO-DAILY-LIVE-DEFAULT', title: 'real retro-daily graph with no mode input (the cron shape) on the RFC §0 10-07 facts in shuffled order → live day file · briefing true · three literal briefing lines · ≤ 3 draft actions · no checklist write · universe holds only graph-runs ⊕ retro', run: liveDefault },
  { id: 'RETRO-DAILY-NO-FACTS', title: 'real retro-daily graph, no mode input: healthy empty facts → done · «사실 0» · facts file without a list → done · «측정 불가» · both live with briefing true · 0 actions · no checklist write', run: noFacts },
];
