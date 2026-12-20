// CANVAS-CHAT-AUTHOR — representative chat → Weave authoring scenarios (대표 12-11 22:5x «대표 시나리오 10개 이상»).
// Each scenario drives the one authoring door (`authorGraph`) with a deterministic fake LLM reply (fixture YAML),
// over several seeds (fixture variants), and measures: the five checks, the scenario's own shape claim, and
// round-trip loss 0 (parse → stringify → parse, compared as canonicalGraphJson of the lowered template).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { canonicalGraphJson } from '../../self-implement/graph-yaml.js';
import { lowerGraphV2 } from '../lower.js';
import { authorGraph, validateAuthorDraft, type AuthorInput, type AuthorResult } from './author.js';

type Doc = { loop?: { trigger?: { events?: string[]; cron?: string } }; nodes: Array<Record<string, any>>; edges: Array<Record<string, any>> };
export interface AuthorScenario {
  id: string;
  /** The chat line a person types. */
  request: string;
  /** Fixture file under fixtures/scenarios — the fake LLM's graph. */
  fixture: string;
  base?: string;
  scope?: string[];
  attachments?: AuthorInput['attachments'];
  /** The scenario's own claim on the draft (beyond the five checks). */
  shape: (doc: Doc) => string | undefined;
}

export const SCENARIO_DIR = join(import.meta.dir, 'fixtures', 'scenarios');
export const readFixture = (name: string): string => readFileSync(join(SCENARIO_DIR, name), 'utf8');

const types = (doc: Doc) => new Set(doc.nodes.map(node => String(node.type)));
const need = (doc: Doc, ...kinds: string[]) => kinds.filter(kind => !types(doc).has(kind)).map(kind => `missing ${kind} node`)[0];
const DECISION_KINDS = new Set(['judge', 'classify', 'decision', 'hitl']);
/** U1 — a decision node whose outcome map carries a fallback (default) exit next to its happy exit. */
export function decisionWithDefaultEdge(doc: Doc): string | undefined {
  const decision = doc.nodes.find(node => DECISION_KINDS.has(String(node.type)) && doc.edges.some(edge =>
    edge.from === node.id && edge.map && Object.keys(edge.map).length >= 2 && ['fail', 'rejected', 'failed'].some(exit => exit in edge.map)));
  return decision ? undefined : 'no decision node with a default edge';
}
const eventTrigger = (doc: Doc, prefix: string) => doc.loop?.trigger?.events?.some(event => event.startsWith(prefix)) ? undefined : `no ${prefix}* event trigger row`;
const cronTrigger = (doc: Doc) => typeof doc.loop?.trigger?.cron === 'string' ? undefined : 'no cron trigger row';
const first = (...checks: Array<string | undefined>) => checks.find(Boolean);

export const AUTHOR_SCENARIOS: readonly AuthorScenario[] = [
  { id: 'telegram-link-to-slack', request: '텔레그램 링크를 요약해서 슬랙에', fixture: 'telegram-link-to-slack.yaml',
    shape: doc => first(eventTrigger(doc, 'telegram.'), decisionWithDefaultEdge(doc), need(doc, 'notify')) },
  { id: 'morning-market-brief', request: '매일 아침 시황 요약해서 알려 줘', fixture: 'morning-market-brief.yaml',
    shape: doc => first(cronTrigger(doc), need(doc, 'market-data', 'make', 'notify')) },
  { id: 'folder-watch-docs', request: '폴더를 감시해서 새 문서를 정리해 줘', fixture: 'folder-watch-docs.yaml',
    shape: doc => first(eventTrigger(doc, 'fs.'), decisionWithDefaultEdge(doc), need(doc, 'store')) },
  { id: 'app-deploy-approval', request: '앱 빌드가 통과하면 배포 승인 카드를 띄워 줘', fixture: 'app-deploy-approval.yaml',
    shape: doc => first(eventTrigger(doc, 'app.'), need(doc, 'hitl', 'app-publish')) },
  { id: 'webhook-code-approve-notify', request: '웹훅이 오면 코드로 바꾸고 승인 받아 알림', fixture: 'webhook-code-approve-notify.yaml',
    shape: doc => first(eventTrigger(doc, 'webhook.'), need(doc, 'execute', 'hitl', 'notify')) },
  { id: 'youtube-keyword-pdf', request: '유튜브 키워드 구독 → 요약 PDF → 게시', fixture: 'youtube-keyword-pdf.yaml',
    shape: doc => first(cronTrigger(doc), need(doc, 'watch', 'extract', 'make', 'notify'),
      doc.nodes.some(node => node.map?.over) ? undefined : 'no fan-out over videos') },
  { id: 'image-gen-pdf-publish', request: '이미지를 만들어 PDF 로 묶어 게시', fixture: 'image-gen-pdf-publish.yaml',
    shape: doc => need(doc, 'make', 'store', 'notify') },
  { id: 'weekly-report-mail', request: '주간 리포트를 메일로', fixture: 'weekly-report-mail.yaml',
    shape: doc => first(cronTrigger(doc), need(doc, 'store', 'make', 'notify')) },
  { id: 'retry-then-human', request: '실패하면 재시도하고 그래도 안 되면 사람 승인', fixture: 'retry-then-human.yaml',
    shape: doc => first(need(doc, 'hitl'), doc.nodes.some(node => Number(node.max_visits) > 1) ? undefined : 'no retry budget',
      doc.edges.some(edge => edge.map && Object.values(edge.map).includes('fetch')) ? undefined : 'no retry edge') },
  { id: 'scope-parallel', request: '이 구간 병렬로', fixture: 'scope-parallel.yaml', base: 'scope-base.yaml', scope: ['fetch', 'summarize', 'route'],
    shape: doc => doc.nodes.find(node => node.id === 'fetch')?.map?.over ? undefined : 'fetch is not parallel' },
  { id: 'n8n-import-attachment', request: '이 n8n 흐름을 위브로', fixture: 'n8n-import-attachment.yaml',
    attachments: [{ kind: 'n8n-json', text: '{"nodes":[{"type":"n8n-nodes-base.rssFeedRead"},{"type":"n8n-nodes-base.if"},{"type":"n8n-nodes-base.slack"}]}' }],
    shape: doc => first(cronTrigger(doc), decisionWithDefaultEdge(doc), need(doc, 'notify')) },
  { id: 'sketch-image-summary', request: '화이트보드 그림대로', fixture: 'sketch-image-summary.yaml',
    attachments: [{ kind: 'image-summary', text: 'boxes: [intake, triage, reply] · arrows: intake→triage→reply · labels: [else → stop]' }],
    shape: doc => first(decisionWithDefaultEdge(doc), need(doc, 'store', 'notify')) },
];

/** Seeds = deterministic fixture variants: 0 plain fence · 1 prose around a re-serialized (sorted-key) fence ·
 *  2 a non-v2 first answer, then the fixture (exercises the one retry). */
export const SEEDS = [0, 1, 2] as const;
const sortKeys = (value: unknown): unknown => Array.isArray(value) ? value.map(sortKeys)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, sortKeys(v)])) : value;
export function fakeReplies(yaml: string, seed: number): string[] {
  if (seed === 1) return [`Here is the draft.\n\`\`\`yaml\n${stringify(sortKeys(parse(yaml)))}\`\`\`\nIt keeps every exit mapped.`];
  if (seed === 2) return ['Sure! The workflow fetches the link and posts it.', `\`\`\`yaml\n${yaml}\`\`\``];
  return [`\`\`\`yaml\n${yaml}\`\`\``];
}

/** Round-trip loss 0: canonical JSON of the lowered draft equals that of parse → stringify → parse. */
export function roundTripLossless(yaml: string): boolean {
  const before = lowerGraphV2(yaml).template;
  const again = lowerGraphV2(stringify(parse(yaml))).template;
  return !!before && !!again && canonicalGraphJson(before) === canonicalGraphJson(again)
    && JSON.stringify(sortKeys(parse(yaml))) === JSON.stringify(sortKeys(parse(stringify(parse(yaml)))));
}

export interface ScenarioRun { seed: number; applicable: boolean; checksPassed: number; shape?: string; lossless: boolean; calls: number; result: AuthorResult }
export interface ScenarioRow { id: string; seeds: number; applicable: number; fiveChecks: number; shapeOk: number; lossless: number }

export async function runAuthorScenario(scenario: AuthorScenario, seed: number): Promise<ScenarioRun> {
  const replies = fakeReplies(readFixture(scenario.fixture), seed);
  let calls = 0;
  const result = await authorGraph({
    request: scenario.request,
    ...(scenario.base ? { currentYaml: readFixture(scenario.base) } : {}),
    ...(scenario.scope ? { scope: { nodeIds: scenario.scope } } : {}),
    ...(scenario.attachments ? { attachments: scenario.attachments } : {}),
  // 출처: 내부 문서 `WORKFLOW-CANVAS` §7a — 저작 문이 재시도 1회를 쥐고, 엔진 자체 재시도는 끈다
  }, { callLLM: async () => replies[Math.min(calls++, replies.length - 1)]!, existingIds: () => new Set<string>(), maxAttempts: 1 });
  const checksPassed = Object.values(result.checks).filter(check => check.pass).length;
  const shape = result.applicable ? scenario.shape(parse(result.draftYaml) as Doc) : 'not applicable';
  return { seed, applicable: result.applicable, checksPassed, ...(shape ? { shape } : {}), lossless: result.applicable && roundTripLossless(result.draftYaml), calls, result };
}

export async function runAuthorScenarios(scenarios: readonly AuthorScenario[] = AUTHOR_SCENARIOS): Promise<{ rows: ScenarioRow[]; runs: Record<string, ScenarioRun[]> }> {
  const rows: ScenarioRow[] = [];
  const runs: Record<string, ScenarioRun[]> = {};
  for (const scenario of scenarios) {
    const list: ScenarioRun[] = [];
    for (const seed of SEEDS) list.push(await runAuthorScenario(scenario, seed));
    runs[scenario.id] = list;
    rows.push({ id: scenario.id, seeds: list.length, applicable: list.filter(run => run.applicable).length,
      fiveChecks: list.filter(run => run.checksPassed === 5).length, shapeOk: list.filter(run => !run.shape).length,
      lossless: list.filter(run => run.lossless).length });
  }
  return { rows, runs };
}

export function scenarioTable(rows: readonly ScenarioRow[]): string {
  const total = rows.reduce((sum, row) => sum + row.seeds, 0);
  const pass = rows.reduce((sum, row) => sum + row.fiveChecks, 0);
  return ['| 시나리오 | 시드 | 검증 다섯 통과 | 모양 | 손실 0 |', '|---|---|---|---|---|',
    ...rows.map(row => `| ${row.id} | ${row.seeds} | ${row.fiveChecks}/${row.seeds} | ${row.shapeOk}/${row.seeds} | ${row.lossless === row.seeds ? '예' : `${row.lossless}/${row.seeds}`} |`),
    `| 합계 | ${total} | ${pass}/${total} (${Math.round(pass / Math.max(total, 1) * 100)}%) | | |`].join('\n');
}

/** Install the packaged S16 graph after it clears the authoring door's five checks. */
export async function installMdOutputsTemplate(root?: string) {
  const source = join(import.meta.dir, '../../../plugins/weave-md-outputs');
  const manifest = JSON.parse(readFileSync(join(source, 'plugin.json'), 'utf8')) as {
    extensions: { 'ai.elanous': { graphs: [string] } };
  };
  const [asset] = manifest.extensions['ai.elanous'].graphs;
  const yaml = readFileSync(join(source, asset), 'utf8');
  const validation = await validateAuthorDraft(yaml);
  if (!validation.applicable) throw new Error(validation.reasons.join('; '));
  const { installPlugin } = await import('../../plugins/install/plugin-install.js');
  const installation = await installPlugin(source, { root, yes: true });
  return { graphPath: join(installation.path, asset), checks: validation.checks };
}
