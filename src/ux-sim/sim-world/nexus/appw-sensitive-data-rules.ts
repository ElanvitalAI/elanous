import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildBoundedInterviewCard, runBoundedInterview } from '../../../graph-runner/app-build/bounded-interview.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { createSourcePlanningRegistry } from '../../../graph-runner/capability-providers/source-planning.js';
import { createSourceBuildRegistry } from '../../../graph-runner/capability-providers/source-build.js';
import type { InProcessHandlerContext } from '../../../graph-runner/in-process-registry.js';
import { personalFieldDocumentation } from '../../../app-rules/data-duties.js';
import { planDocuments } from '../../../app-build-docs/write-set.js';
import { generatePlannedFiles } from '../../../graph-runner/app-build/file-generation.js';
import type { createBuildExecution } from '../../../graph-runner/app-build/build-execution.js';
import type { DeploymentEnvironment } from '../../../graph-runner/app-build/deployment-environment.js';
import { ARCHITECTURE_SECTIONS } from '../../../graph-runner/app-build/contracts.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TABLE = '| Field | Purpose | Retention |\n| --- | --- | --- |\n| 이름 | 예약 확인 | 예약일 뒤 30일 |\n| 전화번호 | 예약 알림 | 예약일 뒤 30일 |';
const ENVIRONMENT: DeploymentEnvironment = { runtime: { command: 'bun', version: '1.4.2', platform: 'linux' },
  builtinModules: ['bun:sqlite', 'node:fs'], testModules: ['bun:test'], storageModules: ['bun:sqlite'],
  apiSurfaces: [], nodeModulesPresent: false, installedPackages: [], packageInstallAvailable: false, network: 'off',
  writableArtifactRoot: true, writableTempRoot: true, portBindingAvailable: false, sandbox: 'linux-private-netoff-envempty' } as unknown as DeploymentEnvironment;

/** The real `source-build` provider, stage after stage, for a Korean request answered «개인정보». Model and host are played. */
async function walkPersonalBuild(root: string, withTable: boolean): Promise<{ error?: string; verifyCalls: number }> {
  type Host = ReturnType<typeof createBuildExecution>;
  type Saved = Awaited<ReturnType<Host['load']>>;
  let checkpoint: Saved;
  let verifyCalls = 0;
  let tested: readonly { path: string; content: string }[] = [];
  let materialized: readonly { path: string; content: string }[] = [];
  const host = {
    load: async () => checkpoint,
    save: async (_grant: unknown, planDigest: string, files: readonly { path: string; content: string; sha256: string }[]) => {
      checkpoint = { planDigest, files: files.map(file => ({ ...file })) } as Saved;
      return { planDigest, fileDigest: 'synthetic-digest', files: files.length };
    },
    verify: async (_grant: unknown, files: readonly { path: string; content: string }[]) => { verifyCalls++; tested = files;
      return { passed: true, fileDigest: 'synthetic-digest', diagnostic: '4 pass\n0 fail', sandbox: 'linux-private-netoff-envempty', truncated: false,
        testStrategySha256: 'synthetic-strategy', testReceipts: [] }; },
    materialize: async (grant: { sourceRoot: string }, files: readonly { path: string; content: string }[]) => { materialized = files;
      return { sourceRoot: grant.sourceRoot, fileDigest: 'synthetic-digest', artifact: {} }; },
    publish: async () => ({ status: 'published', deploymentId: 'synthetic-deployment', publicUrl: 'https://synthetic-app--syntheticowner.elanous.app', artifactDigest: 'synthetic-artifact' }),
  } as unknown as Host;
  const registry = createSourceBuildRegistry({ host, readEnvironment: () => ENVIRONMENT,
    recordModelRaw: () => ({ path: 'synthetic-model-raw', sha256: 'synthetic' }),
    callLLM: async prompt => { const path = JSON.parse(prompt.split('\nDeployment contract:')[0]!).file.path as string;
      return { provider: 'fixture', model: 'fixture', text: JSON.stringify({ path,
        content: path === 'frontend/index.html' ? '<!doctype html><html lang="ko"><body><main><h1>예약</h1></main></body></html>' : 'export const synthetic = true;' }) }; },
  } as Parameters<typeof createSourceBuildRegistry>[0]);
  const provider = registry.providers.find(item => item.id === 'source-build')!;
  const diagrams: Record<string, string> = {
    context: '```mermaid\ngraph TD\n Browser-->API\n API-->Store\n```',
    dataModel: (withTable ? TABLE + '\n' : '') + '```mermaid\nerDiagram\n RECORD {\n string id PK\n }\n```',
    sequences: '```mermaid\nsequenceDiagram\n Browser->>API: Create\n API-->>Browser: Created\n```',
  };
  const architecture = { markdown: ARCHITECTURE_SECTIONS.map(key => `## ${key}\nSynthetic ${key}\n${diagrams[key] ?? ''}${key === 'api' ? '\n[API](backend/main.ts)' : ''}`).join('\n'),
    sections: Object.fromEntries(ARCHITECTURE_SECTIONS.map(key => [key, `Synthetic ${key}`])) };
  const paths = ['ARCHITECTURE.md', 'database/main.ts', 'backend/main.ts', 'frontend/index.html', 'test/main.test.ts'];
  const roles = ['architecture', 'database', 'backend', 'frontend', 'test'];
  const plan = paths.map((path, index) => ({ path, purpose: 'Synthetic file', role: roles[index]!, dependsOn: index ? ['ARCHITECTURE.md'] : [] }));
  const sourceRoot = join(root, withTable ? 'with-table' : 'without-table');
  mkdirSync(sourceRoot, { recursive: true });
  const grant = { ownerId: 'synthetic-owner', runId: 'synthetic-run', appSlug: 'synthetic-app', sourceRoot };
  const ask = '손님 이름과 전화번호를 받는 예약 앱을 만들어 줘.';
  const card = buildBoundedInterviewCard({ ask, assumptions: [{ statement: 'assumed: 이 컴퓨터에 저장합니다.', source: 'assumed' }],
    questions: [{ id: 'data', prompt: '무엇을 저장하나요?', recommendedOptionId: 'records',
      options: [{ id: 'records', label: '예약·목록 같은 기록' }, { id: 'personal', label: '이름·전화 같은 개인정보' }] }] });
  const answered = await runBoundedInterview({ ask, card, askUser: async () => ({ kind: 'answered', selectedOptions: { data: 'personal' } }) });
  const outputs: Record<string, { result: Record<string, unknown> }> = {
    'source-reserve': { result: { grant, environmentReceipt: { path: 'synthetic', sha256: 'synthetic' } } },
    assumptions: { result: { interviewCard: answered.card, interviewSelections: answered.selections } },
    'file-plan': { result: { assumptions: answered.resolvedAssumptions, architecture, plan } },
  };
  const graphInput = { ask, seedRequested: false, appSlug: 'synthetic-app',
    artifactMetadata: { runtime: { startCommand: ['bun', 'backend/main.ts'], healthPath: '/health' }, frontendRoot: 'frontend', apiPrefix: '/api' } };
  const stage = async (name: string, node: string) => {
    const answer = await provider.invoke({ input: { stage: name }, requires: `source-build.${name}@1`, verifiedOwnerId: 'synthetic-owner', runId: 'synthetic-run',
      graphInput, outputs } as unknown as InProcessHandlerContext);
    if (answer.ok) outputs[node] = { result: answer.result as Record<string, unknown> };
    return answer;
  };
  const made = await stage('files', 'files');
  if (!made.ok) return { verifyCalls, error: `files stage: ${JSON.stringify(made)}` };
  const verified = await stage('verify', 'verify-repair');
  if (!verified.ok) return { verifyCalls, error: `verify stage refused: ${JSON.stringify({ error: verified.error, evidence: verified.evidence })}` };
  const seen = (verified.result as Record<string, unknown>).personalData as Record<string, boolean> | undefined;
  const notice = String((verified.result as Record<string, unknown>).personalDataNotice ?? '');
  const page = tested.find(file => file.path === 'frontend/information-collected.html')?.content;
  const index = tested.find(file => file.path === 'frontend/index.html')?.content ?? '';
  const doc = tested.find(file => file.path === 'docs/05-data.md')?.content ?? '';
  const problems: string[] = [];
  if (verifyCalls !== 1) problems.push(`the ordinary tests ran ${verifyCalls} times, expected once`);
  if ((verified.result as Record<string, unknown>).passed !== true) problems.push('verify did not pass');
  if (!/[가-힣]/u.test(notice) || !notice.includes('삭제가 실제로 되는지') || !notice.includes('확인하지 못했습니다')) problems.push(`the plain line is missing or not Korean: «${notice}»`);
  if (withTable) {
    if (!seen || !seen.table || !seen.document || !seen.page || !seen.linked) problems.push(`what was seen: ${JSON.stringify(seen)}`);
    if (!page?.includes('<html lang="ko">') || !page.includes('<h1>수집하는 정보</h1>') || !page.includes('<th scope="row">전화번호</th><td>예약 알림</td><td>예약일 뒤 30일</td>')) problems.push(`the page is not in Korean or lacks a row: ${JSON.stringify(page)}`);
    if (page?.includes('Information collected')) problems.push('the page still carries English words');
    if (!index.includes('<a href="/information-collected.html">수집하는 정보</a>')) problems.push(`the first page has no Korean link: ${index}`);
    if (!doc.includes('| 전화번호 | 예약 알림 | 예약일 뒤 30일 |')) problems.push('docs/05-data.md lacks the table');
    if (!notice.includes('만들어졌고 확인했습니다')) problems.push(`the line does not say what was made: «${notice}»`);
  } else {
    if (!seen || seen.table || seen.page || !seen.document) problems.push(`what was seen without a table: ${JSON.stringify(seen)}`);
    if (page !== undefined) problems.push('a page was made without a table');
    if (index.includes('information-collected.html')) problems.push('a link was made to a page that does not exist');
    if (!notice.includes('표를 만들지 못해')) problems.push(`the line does not say that the table is missing: «${notice}»`);
  }
  const placed = await stage('materialize', 'materialize');
  if (!placed.ok) return { verifyCalls, error: `materialize stage: ${JSON.stringify(placed)}` };
  if (withTable && !materialized.some(file => file.path === 'frontend/information-collected.html')) problems.push('the page did not reach the app folder');
  const live = await stage('publish', 'publish');
  if (!live.ok) return { verifyCalls, error: `publish stage: ${JSON.stringify(live)}` };
  const result = live.result as Record<string, unknown>;
  if (result.buildComplete !== true || typeof result.publicUrl !== 'string') problems.push(`not published: ${JSON.stringify(result)}`);
  if (result.personalDataNotice !== notice) problems.push('the plain line did not travel to the published result');
  return { verifyCalls, ...(problems.length ? { error: problems.join('; ') } : {}) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPW-SENSITIVE-DATA-RULES', title: 'Public sensitive data on this computer alone is refused with its reason in the person\'s language; an app that keeps personal information is built, tested and published like any other',
  async run(ctx) {
    const registry = createSourcePlanningRegistry({
      callLLM: async () => ({ text: JSON.stringify({ assumptions: [{ statement: 'assumed: Use local storage.', source: 'assumed' }], cloudExpansion: false, cloudParts: [] }), provider: 'fixture', model: 'fixture' }),
      interview: { askUser: async () => ({ kind: 'answered', selectedOptions: {
        audience: 'everyone', data: 'sensitive', payments: 'no', availability: 'on', concurrency: 'dozens',
      } }) },
    });
    const graph = join(process.cwd(), 'plugins/elanous-app-build/graph/app-build-plan.yaml');
    const state = await runGraph(graph, { input: { ask: 'Build a booking app.' }, verifiedOwnerId: 'synthetic-owner', quiet: true,
      deps: { root: ctx.universeRoot, capabilityProviders: registry } });
    const node = state.nodes[0];
    const output = typeof node?.output === 'string' ? JSON.parse(node.output) : node?.output;
    if (JSON.stringify(state.path) !== JSON.stringify(['assumptions', 'failed']))
      return simWorldFailure('expected planning to refuse before architecture', `observed ${JSON.stringify(state.path)}`);
    if (!output?.evidence?.attempts?.some((attempt: { reason?: string }) => attempt.reason === 'Public sensitive information needs protections beyond the local-only form.'))
      return simWorldFailure('expected a reason for refusal in provider evidence', `observed ${JSON.stringify(output)}`);
    ctx.recorder.event('sensitive-local-refused', { refused: true });
    // The same refusal, asked in Korean: the person reads why in Korean.
    const koreanState = await runGraph(graph, { input: { ask: '누구나 쓰는 건강 기록 앱을 만들어 줘.' }, verifiedOwnerId: 'synthetic-owner', quiet: true,
      deps: { root: join(ctx.universeRoot, 'korean-refusal'), capabilityProviders: registry } });
    const koreanNode = koreanState.nodes[0];
    const koreanOutput = typeof koreanNode?.output === 'string' ? JSON.parse(koreanNode.output) : koreanNode?.output;
    if (JSON.stringify(koreanState.path) !== JSON.stringify(['assumptions', 'failed'])
      || !koreanOutput?.evidence?.attempts?.some((attempt: { reason?: string }) => attempt.reason === '공개 민감 정보에는 로컬 전용 형식보다 더 강한 보호가 필요합니다.'))
      return simWorldFailure('expected the refusal of a Korean request to give its reason in Korean', `observed ${JSON.stringify({ path: koreanState.path, output: koreanOutput })}`);
    ctx.recorder.event('sensitive-local-refused-in-korean', { refused: true });

    // A-PERSONAL-ANSWER-BUILDS-LIKE-ANY-APP: the answer «개인정보» is walked through the real build provider (files → verify →
    // materialize → publish) with played model answers and a played host. The app is built, tested and published like any other.
    const walked = await walkPersonalBuild(join(ctx.universeRoot, 'personal-build'), true);
    if (walked.error) return simWorldFailure('expected an app that keeps personal information to be built, tested and published', walked.error);
    ctx.recorder.event('personal-build-goes-through', { tested: walked.verifyCalls, published: true });
    // The plan has no table of fields (the model never gave one): still no refusal; no page, and the person is told plainly.
    const bare = await walkPersonalBuild(join(ctx.universeRoot, 'personal-build'), false);
    if (bare.error) return simWorldFailure('expected a personal-information app without the table to be built and the person told', bare.error);
    ctx.recorder.event('personal-build-without-table-goes-through', { published: true });
    const markdown = '## dataModel\n| Field | Purpose | Retention |\n| --- | --- | --- |\n| contact | Booking | Until deletion |\n## api\nAPI';
    const inventory = personalFieldDocumentation(markdown);
    const docs = planDocuments({ ask: 'Synthetic booking', assumptions: [], markdown });
    if (JSON.stringify(inventory) !== JSON.stringify([{ field: 'contact', purpose: 'Booking', retention: 'Until deletion' }]) ||
        !docs['05-data.md']?.includes('| contact | Booking | Until deletion |'))
      return simWorldFailure('expected the documented field, purpose and retention in 05-data.md', `observed ${JSON.stringify({ inventory, data: docs['05-data.md'] })}`);
    if (personalFieldDocumentation(markdown.replace('Until deletion', 'unknown period')) !== null)
      return simWorldFailure('expected unknown retention to be rejected', 'observed an accepted field inventory');
    ctx.recorder.event('personal-documentation-validated', { checked: true });
    const diagrams: Record<string, string> = {
      context: '```mermaid\ngraph TD\n Browser-->API\n API-->Store\n```',
      dataModel: '| Field | Purpose | Retention |\n| --- | --- | --- |\n| contact | Booking | Until deletion |\n```mermaid\nerDiagram\n RECORD {\n string id PK\n }\n```',
      sequences: '```mermaid\nsequenceDiagram\n Browser->>API: Create\n API-->>Browser: Created\n```',
    };
    const architecture = { markdown: ARCHITECTURE_SECTIONS.map(key => `## ${key}\nSynthetic ${key}\n${diagrams[key] ?? ''}${key === 'api' ? '\n[API](backend/main.ts)' : ''}`).join('\n'),
      sections: Object.fromEntries(ARCHITECTURE_SECTIONS.map(key => [key, `Synthetic ${key}`])) };
    const files = ['ARCHITECTURE.md', 'database/main.ts', 'backend/main.ts', 'frontend/index.html', 'test/main.test.ts'];
    const roles = ['architecture', 'database', 'backend', 'frontend', 'test'];
    const generated = await generatePlannedFiles({ architecture, assumptions: [{ statement: 'assumed: Synthetic booking.', source: 'assumed' }],
      seedRequested: false, personalData: true, frontendRoot: 'frontend', plan: files.map((path, index) => ({ path, purpose: 'Synthetic file',
        role: roles[index]!, dependsOn: index ? ['ARCHITECTURE.md'] : [] })) },
      { callLLM: async prompt => { const path = JSON.parse(prompt).file.path; return JSON.stringify({ path, content: path === 'frontend/index.html' ? '<html><body><main>Booking</main></body></html>' : 'export const synthetic = true;' }); } });
    const generatedDoc = generated.files.find(file => file.path === 'docs/05-data.md');
    if (!generated.ok || !generatedDoc?.content.includes('| contact | Booking | Until deletion |'))
      return simWorldFailure(`expected generated app source to include 05-data.md; observed ${JSON.stringify({ ok: generated.ok, error: !generated.ok ? generated.code : undefined, paths: generated.files.map(file => file.path) })}`, 'generated artifact missing');
    ctx.recorder.event('personal-document-generated', { checked: true });
    const disclosure = generated.files.find(file => file.path === 'frontend/information-collected.html');
    if (!disclosure?.content.includes('<th scope="row">contact</th><td>Booking</td><td>Until deletion</td>'))
      return simWorldFailure('expected generated visitor disclosure with field, purpose, and retention', `observed ${JSON.stringify(disclosure?.content)}`);
    const index = generated.files.find(file => file.path === 'frontend/index.html');
    if (!index?.content.includes('<a href="/information-collected.html">Information collected</a>'))
      return simWorldFailure('expected visitor entry to link to the disclosure', `observed ${JSON.stringify(index?.content)}`);
    ctx.recorder.event('personal-disclosure-generated', { checked: true });
    return { ok: true };
  },
}];
