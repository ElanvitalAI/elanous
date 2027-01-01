import { afterEach, expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGraph } from '../runner.js';
import { createSourcePlanningRegistry, type PlanningModelReply } from '../capability-providers/source-planning.js';
import { ARCHITECTURE_SECTIONS, APP_BUILD_MAX_REPAIRS } from './contracts.js';
import { extractMermaidBlocks } from './mermaid-parse.js';
import { cloudStageCards } from '../../app-rules/cloud-cards.js';

const graph = fileURLToPath(new URL('../../../plugins/elanous-app-build/graph/app-build-plan.yaml', import.meta.url));
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const assumptions = { assumptions: [{ statement: 'assumed: Use local SQLite until an extension is explicitly approved.', source: 'assumed' }] };
const diagrams: Record<string, string> = {
  context: '```mermaid\ngraph TD\n Browser-->API\n API-->SQLite\n```',
  dataModel: '```mermaid\nerDiagram\n RECORD {\n string id PK\n }\n```',
  sequences: '```mermaid\nsequenceDiagram\n participant Browser\n participant API\n Browser->>API: POST record\n API-->>Browser: Created record\n```',
};
const testStrategy = [{ id: 'roundtrip', kind: 'api', target: 'Validate a record round trip', testFile: 'test/source.test.ts', device: 'bun-test-sandbox', command: ['bun', 'test', './test/source.test.ts'] }];
const architecture = { testStrategyTitle: 'Test strategy', testStrategy, markdown: ARCHITECTURE_SECTIONS.map(key => '## ' + key + '\nConcrete synthetic ' + key
  + (diagrams[key] ? '\n' + diagrams[key] : '') + (key === 'api' ? '\n[API implementation](backend/source.ts)' : '')).join('\n'),
  sections: Object.fromEntries(ARCHITECTURE_SECTIONS.map(key => [key, 'Concrete synthetic ' + key])) };
const invalidMermaidArchitecture = { ...architecture,
  markdown: architecture.markdown.replace(' }\n```', ' }\n User ||--o{ Order : 포함\n```') };
const fixedErCode = extractMermaidBlocks(invalidMermaidArchitecture.markdown)[1]!.code.replace(' : 포함', ' : "포함"');
const roles = ['architecture', 'database', 'backend', 'frontend', 'test', 'seed'];
const plan = { plan: roles.map((role, index) => ({ path: role === 'architecture' ? 'ARCHITECTURE.md' : role === 'test' ? 'test/source.test.ts' : role + '/source.ts', purpose: role,
  role, dependsOn: index ? ['ARCHITECTURE.md'] : [] })) };
function model(text: unknown): PlanningModelReply {
  if (text && typeof text === 'object' && 'assumptions' in text) text = { cloudExpansion: false, cloudParts: [], ...text };
  return { text: typeof text === 'string' ? text : JSON.stringify(text), provider: 'fixture-configured', model: 'fixture-configured-model' };
}
function parsedOutput(value: unknown): { error?: string; evidence?: { attempts?: unknown[] }; result?: Record<string, unknown> } {
  return typeof value === 'string' ? JSON.parse(value) : value && typeof value === 'object' ? value : {};
}
function root(): string { const path = mkdtempSync(join(tmpdir(), 'staged-plan-')); roots.push(path); return path; }
function valueFor(prompt: string): unknown {
  if (prompt.includes('Stage: assumptions.')) return assumptions;
  if (prompt.includes('Stage: architecture.')) return architecture;
  return plan;
}

test('legacy assumptions remain unclassified while partial cloud classification fails closed', async () => {
  for (const classification of [{}, { cloudExpansion: true }, { cloudExpansion: 'unknown', cloudParts: [] }]) {
    const registry = createSourcePlanningRegistry({ callLLM: async prompt => ({
      text: JSON.stringify(prompt.includes('Stage: assumptions.') ? { ...assumptions, ...classification } : valueFor(prompt)),
      provider: 'fixture', model: 'fixture-model',
    }) });
    const state = await runGraph(graph, { input: { ask: 'Create an app', seedRequested: true },
      verifiedOwnerId: 'synthetic-owner', quiet: true, deps: { root: root(), capabilityProviders: registry } });
    if (Object.keys(classification).length === 0) {
      expect(state.status).toBe('done');
      const result = parsedOutput(state.nodes.find(node => node.nodeId === 'assumptions')?.output).result;
      expect(result?.cloudExpansion).toBeUndefined();
      expect(result?.cloudParts).toBeUndefined();
    } else {
      expect(state.status).toBe('failed');
      expect(state.path).not.toContain('architecture');
    }
  }
});

test('actual graph runs ordered stages and repairs a clarification response without claiming a built app', async () => {
  const prompts: string[] = [];
  const registry = createSourcePlanningRegistry({ callLLM: async prompt => {
    prompts.push(prompt);
    return model(prompts.length === 1 ? { assumptions: [{ statement: 'assumed: Which database would you like?', source: 'assumed' }] } : valueFor(prompt));
  } });
  const state = await runGraph(graph, { input: { ask: 'Build a general application with requested synthetic data.', seedRequested: true },
    verifiedOwnerId: 'synthetic-planning-owner', quiet: true, deps: { root: root(), capabilityProviders: registry } });
  expect(state.status).toBe('done');
  expect(state.path).toEqual(['assumptions', 'architecture', 'file-plan', 'done']);
  const outputs = Object.fromEntries(state.nodes.map(node => [node.nodeId, parsedOutput(node.output)])) as Record<string, { result?: Record<string, unknown>; evidence?: Record<string, unknown> }>;
  expect(outputs['file-plan']?.result?.planningComplete).toBe(true);
  expect(outputs['file-plan']?.result?.buildComplete).toBe(false);
  expect(outputs['file-plan']?.result?.nextStage).toBe('files');
  expect(outputs['file-plan']?.result?.repairUsed).toBe(1);
  expect(outputs.architecture?.evidence?.model).toBe('fixture-configured-model');
  expect(prompts.filter(prompt => prompt.includes('Stage: architecture.'))).toHaveLength(1);
  expect(prompts.at(-1)).toContain('Use local SQLite');
});

test('actual graph repairs only one failed ERD body and then reaches file planning', async () => {
  let architectureCalls = 0;
  let repairCalls = 0;
  const prompts: string[] = [];
  const registry = createSourcePlanningRegistry({ callLLM: async prompt => {
    prompts.push(prompt);
    if (prompt.startsWith('Repair only these Mermaid code bodies.')) {
      repairCalls++;
      return model({ replacements: [{ index: 1, kind: 'erDiagram', code: fixedErCode }] });
    }
    if (prompt.includes('Stage: architecture.')) { architectureCalls++; return model(invalidMermaidArchitecture); }
    return model(valueFor(prompt));
  } });
  const state = await runGraph(graph, { input: { ask: 'Build an application with synthetic data.', seedRequested: true },
    verifiedOwnerId: 'synthetic-planning-owner', quiet: true, deps: { root: root(), capabilityProviders: registry } });
  expect(state.status).toBe('done');
  expect(state.path).toEqual(['assumptions', 'architecture', 'file-plan', 'done']);
  expect(architectureCalls).toBe(1);
  expect(repairCalls).toBe(1);
  const output = parsedOutput(state.nodes.find(node => node.nodeId === 'architecture')?.output);
  expect(output.result?.repairUsed).toBe(1);
  expect(output.evidence).toMatchObject({ mermaidFailedBlocks: 1,
    mermaidParseReceipts: [
      { index: 0, diagnostic: null },
      { index: 1, kind: 'erDiagram', diagnostic: 'MERMAID_PARSE_ERROR' },
      { index: 2, diagnostic: null },
    ], mermaidReparseReceipts: [{ index: 1, kind: 'erDiagram', diagnostic: null }] });
  const repaired = (output.result?.architecture as { markdown: string }).markdown;
  const before = extractMermaidBlocks(invalidMermaidArchitecture.markdown);
  const after = extractMermaidBlocks(repaired);
  expect(output.evidence).toMatchObject({ mermaidParseReceipts: before.map(block => ({
    index: block.index, kind: block.kind, sourceSha256: block.sourceSha256 })) });
  expect(JSON.stringify(output.evidence)).not.toContain('User ||--o{ Order');
  expect(after[0]!.sourceSha256).toBe(before[0]!.sourceSha256);
  expect(after[2]!.sourceSha256).toBe(before[2]!.sourceSha256);
  expect(repaired).toContain('## Test strategy');
  expect(prompts.find(prompt => prompt.startsWith('Repair only'))).not.toContain(before[0]!.code);
});

test('actual graph repairs a parser-valid unquoted Korean node label before file planning', async () => {
  const invalid = { ...architecture, markdown: architecture.markdown.replace('Browser-->API', 'Browser[관람객]-->API') };
  const before = extractMermaidBlocks(invalid.markdown);
  const corrected = before[0]!.code.replace('Browser[관람객]', 'Browser["관람객"]');
  const prompts: string[] = [];
  const registry = createSourcePlanningRegistry({ callLLM: async prompt => {
    prompts.push(prompt);
    if (prompt.startsWith('Repair only these Mermaid code bodies.')) return model({ replacements: [{ index: 0, kind: 'graph', code: corrected }] });
    if (prompt.includes('Stage: architecture.')) return model(invalid);
    return model(valueFor(prompt));
  } });
  const state = await runGraph(graph, { input: { ask: '콘서트 앱 생성', seedRequested: true },
    verifiedOwnerId: 'synthetic-planning-owner', quiet: true,
    deps: { root: root(), capabilityProviders: registry } });
  expect(state.path).toEqual(['assumptions', 'architecture', 'file-plan', 'done']);
  expect(prompts.filter(prompt => prompt.startsWith('Repair only'))).toHaveLength(1);
  const output = parsedOutput(state.nodes.find(node => node.nodeId === 'architecture')?.output);
  expect(output.evidence).toMatchObject({ mermaidFailedBlocks: 1,
    mermaidParseReceipts: [{ index: 0, diagnostic: 'MERMAID_LABEL_POLICY_ERROR' },
      { index: 1, diagnostic: null }, { index: 2, diagnostic: null }],
    mermaidReparseReceipts: [{ index: 0, diagnostic: null }] });
  const repaired = (output.result?.architecture as { markdown: string }).markdown;
  const after = extractMermaidBlocks(repaired);
  expect(repaired.slice(0, before[0]!.begin)).toBe(invalid.markdown.slice(0, before[0]!.begin));
  expect(after.slice(1).map(block => block.sourceSha256)).toEqual(before.slice(1).map(block => block.sourceSha256));
  expect(prompts.find(prompt => prompt.startsWith('Repair only'))).toContain('MERMAID_LABEL_POLICY_ERROR');
});

test('actual graph stops when the repair keeps a parser-valid unquoted Korean label', async () => {
  const invalid = { ...architecture, markdown: architecture.markdown.replace('Browser-->API', 'Browser[관람객]-->API') };
  const failed = extractMermaidBlocks(invalid.markdown)[0]!;
  const prompts: string[] = [];
  const registry = createSourcePlanningRegistry({ callLLM: async prompt => {
    prompts.push(prompt);
    if (prompt.startsWith('Repair only these Mermaid code bodies.')) return model({ replacements: [
      { index: 0, kind: 'graph', code: failed.code },
    ] });
    if (prompt.includes('Stage: architecture.')) return model(invalid);
    return model(valueFor(prompt));
  } });
  const state = await runGraph(graph, { input: { ask: '콘서트 앱 생성', seedRequested: true },
    verifiedOwnerId: 'synthetic-planning-owner', quiet: true,
    deps: { root: root(), capabilityProviders: registry } });
  expect(state.path).toEqual(['assumptions', 'architecture', 'failed']);
  expect(prompts.some(prompt => prompt.includes('Stage: file-plan.'))).toBe(false);
});

test('actual graph repairs or stops a parser-valid --x Unicode sequence endpoint before file planning', async () => {
  const invalid = { ...architecture, markdown: architecture.markdown.replace('Browser->>API: POST record',
    'Browser--x"관람객": POST record') };
  const before = extractMermaidBlocks(invalid.markdown);
  const fixed = before[2]!.code.replace('--x"관람객"', '--xAudience');
  for (const replacement of [fixed, before[2]!.code]) {
    const prompts: string[] = [];
    const registry = createSourcePlanningRegistry({ callLLM: async prompt => {
      prompts.push(prompt);
      if (prompt.startsWith('Repair only these Mermaid code bodies.')) return model({ replacements: [
        { index: 2, kind: 'sequenceDiagram', code: replacement },
      ] });
      if (prompt.includes('Stage: architecture.')) return model(invalid);
      return model(valueFor(prompt));
    } });
    const state = await runGraph(graph, { input: { ask: '콘서트 앱 생성', seedRequested: true },
      verifiedOwnerId: 'synthetic-planning-owner', quiet: true,
      deps: { root: root(), capabilityProviders: registry } });
    expect(prompts.filter(prompt => prompt.startsWith('Repair only'))).toHaveLength(1);
    expect(prompts.find(prompt => prompt.startsWith('Repair only'))).toContain('MERMAID_LABEL_POLICY_ERROR');
    if (replacement === fixed) {
      expect(state.path).toEqual(['assumptions', 'architecture', 'file-plan', 'done']);
      const output = parsedOutput(state.nodes.find(node => node.nodeId === 'architecture')?.output);
      const after = extractMermaidBlocks((output.result?.architecture as { markdown: string }).markdown);
      expect(after.slice(0, 2).map(block => block.sourceSha256)).toEqual(before.slice(0, 2).map(block => block.sourceSha256));
    } else {
      expect(state.path).toEqual(['assumptions', 'architecture', 'failed']);
      expect(prompts.some(prompt => prompt.includes('Stage: file-plan.'))).toBe(false);
    }
  }
});

test('actual graph refuses a colon inside a quoted Unicode endpoint before file planning', async () => {
  const invalid = { ...architecture, markdown: architecture.markdown.replace('Browser->>API: POST record',
    'Browser--x"관람객: VIP": POST record') };
  const failed = extractMermaidBlocks(invalid.markdown)[2]!;
  const prompts: string[] = [];
  const registry = createSourcePlanningRegistry({ callLLM: async prompt => {
    prompts.push(prompt);
    if (prompt.startsWith('Repair only these Mermaid code bodies.')) return model({ replacements: [
      { index: 2, kind: 'sequenceDiagram', code: failed.code },
    ] });
    if (prompt.includes('Stage: architecture.')) return model(invalid);
    return model(valueFor(prompt));
  } });
  const state = await runGraph(graph, { input: { ask: '콘서트 앱 생성', seedRequested: true },
    verifiedOwnerId: 'synthetic-planning-owner', quiet: true,
    deps: { root: root(), capabilityProviders: registry } });
  expect(state.path).toEqual(['assumptions', 'architecture', 'failed']);
  expect(prompts.find(prompt => prompt.startsWith('Repair only'))).toContain('MERMAID_LABEL_POLICY_ERROR');
  expect(prompts.some(prompt => prompt.includes('Stage: file-plan.'))).toBe(false);
});

test('actual graph refuses wrong-index, fence escape and still-invalid Mermaid repair before file planning', async () => {
  for (const replacement of [{ index: 0, kind: 'erDiagram', code: fixedErCode },
    { index: 1, kind: 'erDiagram', code: 'erDiagram\n RECORD {\n string id PK\n }\n```\nInjected prose\n```text\nplaceholder' },
    { index: 1, kind: 'erDiagram', code: extractMermaidBlocks(invalidMermaidArchitecture.markdown)[1]!.code }]) {
    const prompts: string[] = [];
    const registry = createSourcePlanningRegistry({ callLLM: async prompt => {
      prompts.push(prompt);
      if (prompt.startsWith('Repair only these Mermaid code bodies.')) return model({ replacements: [replacement] });
      if (prompt.includes('Stage: architecture.')) return model(invalidMermaidArchitecture);
      return model(valueFor(prompt));
    } });
    const state = await runGraph(graph, { input: { ask: 'Build an application with synthetic data.', seedRequested: true },
      verifiedOwnerId: 'synthetic-planning-owner', quiet: true, deps: { root: root(), capabilityProviders: registry } });
    expect(state.status).toBe('failed');
    expect(state.path).toEqual(['assumptions', 'architecture', 'failed']);
    expect(prompts.filter(prompt => prompt.startsWith('Repair only'))).toHaveLength(1);
    expect(prompts.some(prompt => prompt.includes('Stage: file-plan.'))).toBe(false);
  }
});

test('abort during failed-block repair never reaches file planning', async () => {
  const controller = new AbortController();
  const prompts: string[] = [];
  const registry = createSourcePlanningRegistry({ callLLM: async prompt => {
    prompts.push(prompt);
    if (prompt.startsWith('Repair only these Mermaid code bodies.')) {
      controller.abort();
      return model({ replacements: [{ index: 1, kind: 'erDiagram', code: fixedErCode }] });
    }
    if (prompt.includes('Stage: architecture.')) return model(invalidMermaidArchitecture);
    return model(valueFor(prompt));
  } });
  const state = await runGraph(graph, { input: { ask: 'Build an application with synthetic data.', seedRequested: true },
    verifiedOwnerId: 'synthetic-planning-owner', quiet: true, signal: controller.signal,
    deps: { root: root(), capabilityProviders: registry } });
  expect(state.status).not.toBe('done');
  expect(prompts.filter(prompt => prompt.startsWith('Repair only'))).toHaveLength(1);
  expect(prompts.some(prompt => prompt.includes('Stage: file-plan.'))).toBe(false);
});

test('spent planning repair budget blocks Mermaid regeneration and file planning', async () => {
  let assumptionCalls = 0;
  const prompts: string[] = [];
  const registry = createSourcePlanningRegistry({ callLLM: async prompt => {
    prompts.push(prompt);
    if (prompt.includes('Stage: assumptions.')) return model(++assumptionCalls <= APP_BUILD_MAX_REPAIRS
      ? { assumptions: [{ statement: 'assumed: Which app?', source: 'assumed' }] } : assumptions);
    if (prompt.includes('Stage: architecture.')) return model(invalidMermaidArchitecture);
    return model(valueFor(prompt));
  } });
  const state = await runGraph(graph, { input: { ask: 'Build an application with synthetic data.', seedRequested: true },
    verifiedOwnerId: 'synthetic-planning-owner', quiet: true,
    deps: { root: root(), capabilityProviders: registry } });
  expect(state.status).toBe('failed');
  expect(state.path).toEqual(['assumptions', 'architecture', 'failed']);
  expect(prompts.some(prompt => prompt.startsWith('Repair only'))).toBe(false);
  expect(prompts.some(prompt => prompt.includes('Stage: file-plan.'))).toBe(false);
});

test('Korean request keeps canonical architecture keys and Korean planning prose across all stages', async () => {
  const titles: Record<string, string> = { context: '시스템 맥락', dataModel: '데이터 모델', api: 'API 계약',
    sequences: '핵심 흐름', deployment: '배포 구성', security: '보안', tradeOffs: '설계 대안', operations: '운영' };
  const koreanDiagrams: Record<string, string> = {
    context: '```mermaid\ngraph TD\n Browser["사용자"]-->API\n API-->Database["데이터베이스"]\n```',
    dataModel: '```mermaid\nerDiagram\n SEAT ||--o{ BOOKING : "포함"\n```',
    sequences: '```mermaid\nsequenceDiagram\n participant User as "사용자"\n User->>API: "예약 요청"\n API-->>User: "예약 결과"\n```',
  };
  const koreanArchitecture = { testStrategyTitle: '시험 전략', testStrategy: testStrategy.map(item => ({ ...item, target: '생성 후 조회한 값이 일치해야 한다' })), markdown: ARCHITECTURE_SECTIONS.map(key => `## ${key} — ${titles[key]}\n${titles[key]} 설계 설명`
    + (koreanDiagrams[key] ? `\n${koreanDiagrams[key]}` : '')
    + (key === 'api' ? '\n[API 구현](backend/source.ts)' : '')).join('\n'),
    sections: Object.fromEntries(ARCHITECTURE_SECTIONS.map(key => [key, `${titles[key]} 설계 설명`])) };
  for (const ask of ['콘서트 티케팅 시스템을 만들어서 가상 데이터로 채워 넣고 배포해줘',
    'Build a concert ticketing app. Write all planning documents in Korean. 한국어로 작성해줘.']) {
    const prompts: string[] = [];
    const registry = createSourcePlanningRegistry({ callLLM: async prompt => {
      prompts.push(prompt);
      return model(prompt.includes('Stage: assumptions.')
        ? { assumptions: [{ statement: 'assumed: 로컬 SQLite를 사용한다.', source: 'assumed' }] }
        : prompt.includes('Stage: architecture.') ? koreanArchitecture
          : { plan: plan.plan.map(item => ({ ...item, purpose: '구현과 검증을 위한 파일' })) });
    } });
    const state = await runGraph(graph, { input: { ask, seedRequested: true },
      verifiedOwnerId: 'synthetic-planning-owner', quiet: true, deps: { root: root(), capabilityProviders: registry } });
    expect(state.status).toBe('done');
    expect(state.path).toEqual(['assumptions', 'architecture', 'file-plan', 'done']);
    expect(prompts).toHaveLength(3);
    expect(prompts.every(prompt => prompt.includes('language of the user request'))).toBe(true);
    expect(prompts.find(prompt => prompt.includes('Stage: architecture.'))).toContain('## context — 시스템 맥락');
    expect(prompts.find(prompt => prompt.includes('Stage: architecture.'))).toContain('use ASCII identifiers');
    expect(prompts.find(prompt => prompt.includes('Stage: file-plan.'))).toContain('로컬 SQLite를 사용한다.');
    const output = parsedOutput(state.nodes.find(node => node.nodeId === 'file-plan')?.output);
    expect(output.result?.planningComplete).toBe(true);
    expect(output.result?.repairUsed).toBe(0);
  }
});

test('explicit English output wins over Korean source context through the real planning graph', async () => {
  const prompts: string[] = [];
  const englishArchitecture = { ...architecture, markdown: architecture.markdown.replace(/^## (\w+)$/gmu,
    (_match, key: string) => `## ${key} — ${key} design`) };
  const registry = createSourcePlanningRegistry({ callLLM: async prompt => {
    prompts.push(prompt);
    return model(prompt.includes('Stage: assumptions.') ? assumptions
      : prompt.includes('Stage: architecture.') ? englishArchitecture : plan);
  } });
  const state = await runGraph(graph, { input: { ask: 'Write the architecture and explanations in English. 참고 자료는 한국어 현장 노트입니다. Build a concert ticketing app.', seedRequested: true },
    verifiedOwnerId: 'synthetic-planning-owner', quiet: true, deps: { root: root(), capabilityProviders: registry } });
  expect(state.status).toBe('done');
  expect(state.path).toEqual(['assumptions', 'architecture', 'file-plan', 'done']);
  expect(prompts).toHaveLength(3);
  expect(prompts.every(prompt => prompt.includes('Follow an explicit requested output language'))).toBe(true);
  const architecturePrompt = prompts.find(prompt => prompt.includes('Stage: architecture.'))!;
  expect(architecturePrompt).toContain('## context\n');
  expect(architecturePrompt).toContain('requested output language');
  expect(architecturePrompt).not.toContain('## dataModel — 데이터 모델\n');
  const output = parsedOutput(state.nodes.find(node => node.nodeId === 'file-plan')?.output);
  expect(output.result?.repairUsed).toBe(0);
});

test('actual graph fails after a bounded repeated question instead of accepting early completion', async () => {
  let calls = 0;
  const registry = createSourcePlanningRegistry({ callLLM: async () => { calls++; return model({ assumptions: [{ statement: 'assumed: 무엇을 만들까요?', source: 'assumed' }] }); } });
  const state = await runGraph(graph, { input: { ask: 'Build an application.', seedRequested: false }, verifiedOwnerId: 'synthetic-planning-owner',
    quiet: true, deps: { root: root(), capabilityProviders: registry } });
  expect(state.status).toBe('failed');
  expect(state.path).toEqual(['assumptions', 'failed']);
  expect(calls).toBe(APP_BUILD_MAX_REPAIRS + 1);
  const failed = parsedOutput(state.nodes.find(node => node.nodeId === 'assumptions')?.output);
  expect(failed.error).toBe('contract-exhausted');
  expect(failed.evidence?.attempts).toContainEqual({ provider: 'source-planning', reason: 'PLANNING_OUTPUT_REPAIR_EXHAUSTED' });
});

test('actual graph refuses incomplete architecture and never advances to file planning', async () => {
  const prompts: string[] = [];
  const registry = createSourcePlanningRegistry({ callLLM: async prompt => { prompts.push(prompt);
    return model(prompt.includes('Stage: assumptions.') ? assumptions : { markdown: 'Done', sections: { api: 'Only API' } }); } });
  const state = await runGraph(graph, { input: { ask: 'Build an application.', seedRequested: false }, verifiedOwnerId: 'synthetic-planning-owner',
    quiet: true, deps: { root: root(), capabilityProviders: registry } });
  expect(state.status).toBe('failed');
  expect(state.path).toEqual(['assumptions', 'architecture', 'failed']);
  expect(prompts.some(prompt => prompt.includes('Stage: file-plan.'))).toBe(false);
});

test('an injected negative checker blocks file planning', async () => {
  for (const checkArchitecture of [() => ({ ok: false, issues: [{ code: 'missing-heading' }] })]) {
    const prompts: string[] = [];
    const registry = createSourcePlanningRegistry({ checkArchitecture, callLLM: async prompt => {
      prompts.push(prompt); return model(valueFor(prompt));
    } });
    const state = await runGraph(graph, { input: { ask: 'Build an application.' }, verifiedOwnerId: 'synthetic-planning-owner',
      quiet: true, deps: { root: root(), capabilityProviders: registry } });
    expect(state.status).toBe('failed');
    expect(state.path).toEqual(['assumptions', 'architecture', 'failed']);
    expect(prompts.some(prompt => prompt.includes('Stage: file-plan.'))).toBe(false);
  }
});

test('default production registry checks actual Markdown headings even with all structured section fields', async () => {
  const prompts: string[] = [];
  const registry = createSourcePlanningRegistry({ callLLM: async prompt => {
    prompts.push(prompt);
    return model(prompt.includes('Stage: architecture.') ? { ...architecture, markdown: '# Only a summary' } : valueFor(prompt));
  } });
  const state = await runGraph(graph, { input: { ask: 'Build an application.' }, verifiedOwnerId: 'synthetic-planning-owner',
    quiet: true, deps: { root: root(), capabilityProviders: registry } });
  expect(state.status).toBe('failed');
  expect(state.path).toEqual(['assumptions', 'architecture', 'failed']);
  expect(prompts.some(prompt => prompt.includes('Stage: file-plan.'))).toBe(false);
});

test('architecture repair prompt names the canonical sections for misplaced diagrams and missing link', async () => {
  const prompts: string[] = [];
  let architectureCalls = 0;
  const misplaced = { ...architecture, markdown: architecture.markdown
    .replace(diagrams.context, '').replace(diagrams.sequences, '')
    .replace('[API implementation](backend/source.ts)', 'API implementation')
    + '\n## Context Diagram\n' + diagrams.context + '\n## Sequence\n' + diagrams.sequences };
  const registry = createSourcePlanningRegistry({ callLLM: async prompt => {
    prompts.push(prompt);
    if (prompt.includes('Stage: architecture.')) return model(++architectureCalls === 1 ? misplaced : architecture);
    return model(valueFor(prompt));
  } });
  const state = await runGraph(graph, { input: { ask: 'Build an application with synthetic data.', seedRequested: true }, verifiedOwnerId: 'synthetic-planning-owner',
    quiet: true, deps: { root: root(), capabilityProviders: registry } });
  expect(state.status).toBe('done');
  expect(state.path).toEqual(['assumptions', 'architecture', 'file-plan', 'done']);
  expect(architectureCalls).toBe(2);
  const architecturePrompts = prompts.filter(prompt => prompt.includes('Stage: architecture.'));
  expect(architecturePrompts[0]).toContain('## context\n');
  expect(architecturePrompts[0]).toContain('## sequences\n');
  expect(architecturePrompts[0]).toContain('## references\n');
  expect(architecturePrompts[0]).toContain('```mermaid\n```');
  expect(architecturePrompts[0]).toContain('graph or flowchart syntax');
  expect(architecturePrompts[0]).toContain('sequenceDiagram syntax');
  expect(architecturePrompts[1]).toContain('ARCHITECTURE_CHECK_FAILED');
  expect(architecturePrompts[1]).toContain('inside ## context');
  expect(architecturePrompts[1]).toContain('inside ## sequences');
  expect(architecturePrompts[1]).toContain('## references section');
  const output = parsedOutput(state.nodes.find(node => node.nodeId === 'file-plan')?.output);
  expect(output.result?.planningComplete).toBe(true);
  expect(output.result?.buildComplete).toBe(false);
});

test('file-plan repair prompt names unsupported roles without relaxing the contract', async () => {
  const prompts: string[] = [];
  let filePlanCalls = 0;
  const invalidPlan = { plan: plan.plan.map((item, index) => ({ ...item,
    role: index === 1 ? 'deployment' : item.role === 'test' ? 'tests' : item.role })) };
  const registry = createSourcePlanningRegistry({ callLLM: async prompt => {
    prompts.push(prompt);
    if (prompt.includes('Stage: file-plan.')) return model(++filePlanCalls === 1 ? invalidPlan : plan);
    return model(valueFor(prompt));
  } });
  const state = await runGraph(graph, { input: { ask: 'Build an application with synthetic data.', seedRequested: true },
    verifiedOwnerId: 'synthetic-planning-owner', quiet: true, deps: { root: root(), capabilityProviders: registry } });
  expect(state.status).toBe('done');
  expect(state.path).toEqual(['assumptions', 'architecture', 'file-plan', 'done']);
  expect(filePlanCalls).toBe(2);
  const filePlanPrompts = prompts.filter(prompt => prompt.includes('Stage: file-plan.'));
  expect(filePlanPrompts[0]).toContain('architecture, frontend, backend, database, test, seed, config, asset');
  expect(filePlanPrompts[0]).toContain('deployment script or Docker file has role config');
  expect(filePlanPrompts[0]).toContain('test file has role test (singular)');
  expect(filePlanPrompts[1]).toContain('role deployment is outside the allowed list');
  expect(filePlanPrompts[1]).toContain('use config for deployment');
  expect(filePlanPrompts[1]).toContain('role tests is outside the allowed list');
  expect(filePlanPrompts[1]).toContain('use test for tests');
  const output = parsedOutput(state.nodes.find(node => node.nodeId === 'file-plan')?.output);
  expect(output.result?.planningComplete).toBe(true);
  expect(output.result?.buildComplete).toBe(false);
});

test('file-plan receives exact architecture references and retries a missing target before completion', async () => {
  const prompts: string[] = [];
  let planCalls = 0;
  const architectureWithReference = { ...architecture,
    markdown: architecture.markdown + '\n[Local deployment notes](deploy/local-compose.md)' };
  const repairedPlan = { plan: [...plan.plan, { path: 'deploy/local-compose.md', purpose: 'Local deployment notes',
    role: 'config', dependsOn: ['ARCHITECTURE.md'] }] };
  const registry = createSourcePlanningRegistry({ callLLM: async prompt => {
    prompts.push(prompt);
    if (prompt.includes('Stage: architecture.')) return model(architectureWithReference);
    if (prompt.includes('Stage: file-plan.')) return model(++planCalls === 1 ? plan : repairedPlan);
    return model(assumptions);
  } });
  const state = await runGraph(graph, { input: { ask: 'Build an application with synthetic data.', seedRequested: true },
    verifiedOwnerId: 'synthetic-planning-owner', quiet: true, deps: { root: root(), capabilityProviders: registry } });
  expect(state.status).toBe('done');
  expect(state.path).toEqual(['assumptions', 'architecture', 'file-plan', 'done']);
  expect(planCalls).toBe(2);
  const filePlanPrompts = prompts.filter(prompt => prompt.includes('Stage: file-plan.'));
  expect(filePlanPrompts[0]).toContain('"architectureReferencePaths":["backend/source.ts","deploy/local-compose.md"]');
  expect(filePlanPrompts[0]).toContain('every exact path in architectureReferencePaths');
  expect(filePlanPrompts[0]).toContain('target at most 12 total files');
  expect(filePlanPrompts[0]).toContain('never omit a required file solely to hit the 12-file target');
  expect(filePlanPrompts[1]).toContain('missing-reference-target "deploy/local-compose.md"');
  expect(filePlanPrompts[1]).toContain('add this exact file path to the plan, or remove its reference');
  const output = parsedOutput(state.nodes.find(node => node.nodeId === 'file-plan')?.output);
  expect(output.result?.planningComplete).toBe(true);
  expect((output.result?.plan as Array<{ path: string }>).some(item => item.path === 'deploy/local-compose.md')).toBe(true);
});

test('planning requires a strategy and refuses a file plan omitting its selected test file', async () => {
  const noStrategy = { ...architecture, testStrategy: undefined };
  let calls = 0;
  const registry = createSourcePlanningRegistry({ callLLM: async prompt => {
    if (prompt.includes('Stage: architecture.')) { calls++; return model(noStrategy); }
    return model(valueFor(prompt));
  } });
  const state = await runGraph(graph, { input: { ask: 'Create an app', seedRequested: true },
    verifiedOwnerId: 'synthetic-owner', quiet: true, deps: { root: root(), capabilityProviders: registry } });
  expect(state.path).not.toContain('file-plan');
  expect(calls).toBe(APP_BUILD_MAX_REPAIRS + 1);
  const missing = createSourcePlanningRegistry({ callLLM: async prompt => model(prompt.includes('Stage: file-plan.')
    ? { plan: plan.plan.map(file => file.role === 'test' ? { ...file, path: 'test/other.test.ts' } : file) } : valueFor(prompt)) });
  const absent = await runGraph(graph, { input: { ask: 'Create an app', seedRequested: true },
    verifiedOwnerId: 'synthetic-owner', quiet: true, deps: { root: root(), capabilityProviders: missing } });
  expect(absent.status).not.toBe('done');
});

test('planning tells the model to keep local deployments local and explains selected cloud parts', async () => {
  for (const expansion of [false, true]) {
    const prompts: string[] = [];
    const registry = createSourcePlanningRegistry({ callLLM: async prompt => {
      prompts.push(prompt);
      return model(prompt.includes('Stage: assumptions.')
        ? { ...assumptions, cloudExpansion: expansion, cloudParts: ['files'] }
        : valueFor(prompt));
    } });
    const state = await runGraph(graph, { input: { ask: 'Build a synthetic app with files that can grow into the cloud.', seedRequested: true },
      verifiedOwnerId: 'synthetic-owner', quiet: true, deps: { root: root(), capabilityProviders: registry } });
    expect(state.status).toBe('done');
    const designPrompt = prompts.find(prompt => prompt.includes('Stage: architecture.')) ?? '';
    expect(designPrompt).toContain('If cloud expansion is in scope, label any expansion proposal as unbuilt; otherwise keep the design local unless the rules decided another place.');
    expect(designPrompt).toContain('The applicable cloud expansion parts are: ["files"].');
    expect(designPrompt).toContain('The host will append source links to the architecture plan.');
  }
});

test('cloud cards reach the design prompt and their source links survive into the plan; local designs get none', async () => {
  const cases = [
    { parts: ['files', 'database-file', 'sign-in'], expansion: true, count: 4 },
    { parts: ['files', 'database-file', 'sign-in', 'queue', 'cache', 'worker', 'service', 'logs', 'backup'], expansion: true, count: 5 },
    { parts: ['files', 'database-file', 'sign-in'], expansion: false, count: 4 },
  ];
  for (const scenario of cases) {
    const prompts: string[] = [];
    const registry = createSourcePlanningRegistry({ callLLM: async prompt => {
      prompts.push(prompt);
      return model(prompt.includes('Stage: assumptions.')
        ? { ...assumptions, cloudExpansion: scenario.expansion, cloudParts: scenario.parts }
        : valueFor(prompt));
    } });
    const state = await runGraph(graph, { input: { ask: 'Build a synthetic app with files, a database, and sign-in that can grow into the cloud.', seedRequested: true },
      verifiedOwnerId: 'synthetic-owner', quiet: true, deps: { root: root(), capabilityProviders: registry } });
    expect(state.status).toBe('done');
    const designPrompt = prompts.find(prompt => prompt.includes('Stage: architecture.'))!;
    const result = parsedOutput(state.nodes.find(node => node.nodeId === 'file-plan')?.output).result!;
    const markdown = (result.architecture as { markdown: string }).markdown;
    if (scenario.count) {
      const selected = cloudStageCards(scenario.parts);
      expect(selected.cards).toHaveLength(scenario.count);
      for (const card of selected.cards) {
        expect(designPrompt).toContain(card.body);
        expect(markdown).toContain(`[${card.id}](${card.source})`);
      }
      expect(prompts.find(prompt => prompt.includes('Stage: file-plan.'))).toContain('Cloud reference cards');
    } else {
      expect(designPrompt).not.toContain('Cloud expansion reference cards:');
      expect(markdown).not.toContain('## Cloud reference cards');
    }
  }
});

test('named provider with outside access stays local and receives one offer', async () => {
  for (const ask of ['Build an app on AWS so others can access it from outside', 'AWS에 앱을 올려 외부에서 접속하게 해줘']) {
    const registry = createSourcePlanningRegistry({ callLLM: async prompt => model(prompt.includes('Stage: assumptions.')
      ? { ...assumptions, cloudExpansion: true, cloudParts: ['files'] } : valueFor(prompt)) });
    const state = await runGraph(graph, { input: { ask, seedRequested: true }, verifiedOwnerId: 'synthetic-owner', quiet: true,
      deps: { root: root(), capabilityProviders: registry } });
    expect(state.status).toBe('done');
    const result = parsedOutput(state.nodes.find(node => node.nodeId === 'file-plan')?.output).result!;
    const markdown = (result.architecture as { markdown: string }).markdown;
    expect(markdown).not.toContain('## Cloud reference cards');
    const offers = markdown.match(/Outside access would require a reachable network address and appropriate security settings, which can be arranged if you choose\./g) ?? [];
    expect(offers).toHaveLength(1);
  }
});

for (const name of ['cloud', '클라우드', 'gcp', 'google cloud', '구글 클라우드', '구글클라우드', 'aws', '아마존 웹 서비스', '아마존웹서비스', '에이더블유에스', 'azure', '애저', 'vercel', '버셀', 'cloudflare', '클라우드플레어']) {
  for (const ask of [`Build an app using ${name}`, `${name} 사용해서 앱 만들어줘`]) {
    test(`explicit cloud name is recognized: ${ask}`, async () => {
      const registry = createSourcePlanningRegistry({ callLLM: async prompt => model(prompt.includes('Stage: assumptions.')
        ? { ...assumptions, cloudExpansion: false, cloudParts: ['files', 'database-file', 'sign-in', 'queue', 'cache', 'worker'] } : valueFor(prompt)) });
      const state = await runGraph(graph, { input: { ask, seedRequested: true }, verifiedOwnerId: 'synthetic-owner', quiet: true,
        deps: { root: root(), capabilityProviders: registry } });
      expect(state.status).toBe('done');
      const result = parsedOutput(state.nodes.find(node => node.nodeId === 'file-plan')?.output).result!;
      const markdown = (result.architecture as { markdown: string }).markdown;
      expect(markdown).toContain('## Cloud reference cards (unbuilt)');
      const cards = markdown.split('\n').filter(line => line.startsWith('- [cloud-expansion/'));
      expect(cards).toHaveLength(5);
      expect(cards.every(line => line.endsWith('(unbuilt)'))).toBe(true);
    });
  }
}

for (const negation of ['without cloud', 'no cloud', 'not cloud', 'without the cloud', '클라우드 말고', '클라우드 없이', '클라우드 제외', '클라우드 사용하지', '클라우드 쓰지']) {
  for (const ask of [`Build an app ${negation}, including AWS`, `AWS 앱 만들어줘, ${negation}`]) {
    test(`cloud negation suppresses named provider: ${ask}`, async () => {
      const registry = createSourcePlanningRegistry({ callLLM: async prompt => model(prompt.includes('Stage: assumptions.')
        ? { ...assumptions, cloudExpansion: true, cloudParts: ['files'] } : valueFor(prompt)) });
      const state = await runGraph(graph, { input: { ask, seedRequested: true }, verifiedOwnerId: 'synthetic-owner', quiet: true,
        deps: { root: root(), capabilityProviders: registry } });
      expect(state.status).toBe('done');
      const result = parsedOutput(state.nodes.find(node => node.nodeId === 'file-plan')?.output).result!;
      expect((result.architecture as { markdown: string }).markdown).not.toContain('## Cloud reference cards');
    });
  }
}

for (const ask of ['server', '서버', 'put it on a server', '서버에 배포해줘', 'so others can access it from outside', '외부에서 접속하게 해줘']) {
  test(`local server and outside access: ${ask}`, async () => {
    const registry = createSourcePlanningRegistry({ callLLM: async prompt => model(prompt.includes('Stage: assumptions.')
      ? { ...assumptions, cloudExpansion: true, cloudParts: ['files'] } : valueFor(prompt)) });
    const state = await runGraph(graph, { input: { ask, seedRequested: true }, verifiedOwnerId: 'synthetic-owner', quiet: true,
      deps: { root: root(), capabilityProviders: registry } });
    expect(state.status).toBe('done');
    const result = parsedOutput(state.nodes.find(node => node.nodeId === 'file-plan')?.output).result!;
    const markdown = (result.architecture as { markdown: string }).markdown;
    expect(markdown).not.toContain('## Cloud reference cards');
    const offers = markdown.match(/Outside access would require a reachable network address and appropriate security settings, which can be arranged if you choose\./g) ?? [];
    expect(offers.length).toBe(ask === 'server' || ask === '서버' ? 0 : 1);
  });
}

test('planning graph follows changed app-rules aliases and negations in both languages', async () => {
  const original = process.env.ELANOUS_RUNTIME_ROOT;
  const isolated = root();
  cpSync(fileURLToPath(new URL('../../../graphs/', import.meta.url)), join(isolated, 'graphs'), { recursive: true });
  cpSync(fileURLToPath(new URL('../../../packs/', import.meta.url)), join(isolated, 'packs'), { recursive: true });
  const policyFile = join(isolated, 'graphs/policies/app-rules.json');
  const policy = JSON.parse(readFileSync(policyFile, 'utf8'));
  expect(policy.cloudRequest.names).toContain('gcp');
  expect(policy.cloudRequest.negations).toContain('without cloud');
  policy.cloudRequest.names.push('Northstar Compute');
  policy.cloudRequest.negations.push('exclude Northstar');
  writeFileSync(policyFile, JSON.stringify(policy));
  try {
    process.env.ELANOUS_RUNTIME_ROOT = isolated;
    for (const [ask, expected] of [
      ['Build using Northstar Compute', true],
      ['Northstar Compute로 앱 만들어줘', true],
      ['Build using Northstar Compute, exclude Northstar', false],
      ['Northstar Compute 앱 만들어줘, exclude Northstar', false],
    ] as const) {
      const registry = createSourcePlanningRegistry({ callLLM: async prompt => model(prompt.includes('Stage: assumptions.')
        ? { ...assumptions, cloudExpansion: false, cloudParts: ['files'] } : valueFor(prompt)) });
      const state = await runGraph(graph, { input: { ask, seedRequested: true }, verifiedOwnerId: 'synthetic-owner', quiet: true,
        deps: { root: root(), capabilityProviders: registry } });
      expect(state.status).toBe('done');
      const result = parsedOutput(state.nodes.find(node => node.nodeId === 'file-plan')?.output).result!;
      const markdown = (result.architecture as { markdown: string }).markdown;
      expect(markdown.includes('## Cloud reference cards (unbuilt)')).toBe(expected);
      const cards = markdown.split('\n').filter(line => line.startsWith('- [cloud-expansion/'));
      expect(cards.length).toBe(expected ? 2 : 0);
      expect(cards.every(line => line.endsWith('(unbuilt)'))).toBe(true);
    }
  } finally {
    if (original === undefined) delete process.env.ELANOUS_RUNTIME_ROOT;
    else process.env.ELANOUS_RUNTIME_ROOT = original;
  }
});

test('a provider added only to an isolated policy is recognized by the graph', async () => {
  const original = process.env.ELANOUS_RUNTIME_ROOT;
  const isolated = root();
  const directory = join(isolated, 'graphs', 'policies');
  mkdirSync(join(isolated, 'graphs'), { recursive: true });
  cpSync(fileURLToPath(new URL('../../../graphs/', import.meta.url)), join(isolated, 'graphs'), { recursive: true });
  cpSync(fileURLToPath(new URL('../../../packs/', import.meta.url)), join(isolated, 'packs'), { recursive: true });
  const policy = JSON.parse(readFileSync(fileURLToPath(new URL('../../../graphs/policies/app-rules.json', import.meta.url)), 'utf8'));
  policy.cloudRequest.names.push('Northstar Compute');
  writeFileSync(join(directory, 'app-rules.json'), JSON.stringify(policy));
  try {
    process.env.ELANOUS_RUNTIME_ROOT = isolated;
    for (const ask of ['Build using Northstar Compute', 'Northstar Compute로 앱 만들어줘']) {
      const registry = createSourcePlanningRegistry({ callLLM: async prompt => model(valueFor(prompt)) });
      const state = await runGraph(graph, { input: { ask, seedRequested: true }, verifiedOwnerId: 'synthetic-owner', quiet: true,
        deps: { root: root(), capabilityProviders: registry } });
      if (state.status !== 'done') throw new Error(JSON.stringify(state.nodes));
      const result = parsedOutput(state.nodes.find(node => node.nodeId === 'file-plan')?.output).result!;
      expect((result.architecture as { markdown: string }).markdown).toContain('## Cloud reference cards (unbuilt)');
    }
  } finally {
    if (original === undefined) delete process.env.ELANOUS_RUNTIME_ROOT;
    else process.env.ELANOUS_RUNTIME_ROOT = original;
  }
});

test('an outside access offer already in the model response is not duplicated', async () => {
  const offer = 'Outside access would require a reachable network address and appropriate security settings, which can be arranged if you choose.';
  for (const ask of ['put it on a server', '서버에 배포해줘']) {
    let designPrompt = '';
    const registry = createSourcePlanningRegistry({ callLLM: async prompt => {
      if (prompt.includes('Stage: architecture.')) designPrompt = prompt;
      return model(prompt.includes('Stage: architecture.')
        ? { ...architecture, markdown: architecture.markdown + '\n\n' + offer } : valueFor(prompt));
    } });
    const state = await runGraph(graph, { input: { ask, seedRequested: true }, verifiedOwnerId: 'synthetic-owner', quiet: true,
      deps: { root: root(), capabilityProviders: registry } });
    expect(state.status).toBe('done');
    const result = parsedOutput(state.nodes.find(node => node.nodeId === 'file-plan')?.output).result!;
    const markdown = (result.architecture as { markdown: string }).markdown;
    expect(markdown.split(offer)).toHaveLength(2);
    expect(designPrompt).toContain('Keep the design local. Do not add an outside access offer');
  }
});

test('a request that does not name the cloud stays local even when the model returns cloud parts', async () => {
  const prompts: string[] = [];
  const registry = createSourcePlanningRegistry({ callLLM: async prompt => {
    prompts.push(prompt);
    return model(prompt.includes('Stage: assumptions.')
      ? { ...assumptions, cloudExpansion: true, cloudParts: ['files'] }
      : valueFor(prompt));
  } });
  const state = await runGraph(graph, { input: { ask: 'Build a synthetic app with files.', seedRequested: true },
    verifiedOwnerId: 'synthetic-owner', quiet: true, deps: { root: root(), capabilityProviders: registry } });
  expect(state.status).toBe('done');
  const designPrompt = prompts.find(prompt => prompt.includes('Stage: architecture.')) ?? '';
  expect(designPrompt).toContain('otherwise keep the design local');
  expect(designPrompt).not.toContain('The applicable cloud expansion parts are:');
});

test('public sensitive local planning is refused before architecture', async () => {
  const registry = createSourcePlanningRegistry({
    callLLM: async () => model(assumptions),
    interview: { askUser: async () => ({ kind: 'answered', selectedOptions: {
      audience: 'everyone', data: 'sensitive', payments: 'no', availability: 'on', concurrency: 'dozens',
    } }) },
  });
  const state = await runGraph(graph, { input: { ask: 'Build a booking app.' },
    verifiedOwnerId: 'synthetic-planning-owner', quiet: true, deps: { root: root(), capabilityProviders: registry } });
  expect(state.path).toEqual(['assumptions', 'failed']);
  expect(parsedOutput(state.nodes.find(node => node.nodeId === 'assumptions')?.output).evidence?.attempts)
    .toContainEqual({ provider: 'source-planning', reason: 'Public sensitive information needs protections beyond the local-only form.' });
});

test('personal information choice reaches architecture and file-plan privacy instructions', async () => {
  const prompts: string[] = [];
  const registry = createSourcePlanningRegistry({ callLLM: async prompt => { prompts.push(prompt); return model(prompt.includes('Stage: architecture.')
    ? { ...architecture, markdown: architecture.markdown.replace('## dataModel\n', '## dataModel\n| Field | Purpose | Retention |\n| --- | --- | --- |\n| contact | Booking | Until deletion |\n') }
    : valueFor(prompt)); },
    interview: { askUser: async () => ({ kind: 'answered', selectedOptions: { data: 'personal' } }) } });
  const state = await runGraph(graph, { input: { ask: 'Build a booking app.' },
    verifiedOwnerId: 'synthetic-planning-owner', quiet: true, deps: { root: root(), capabilityProviders: registry } });
  expect(state.path).toContain('architecture');
  const design = prompts.find(prompt => prompt.includes('Stage: architecture.')) ?? '';
  const planPrompt = prompts.find(prompt => prompt.includes('Stage: file-plan.')) ?? '';
  expect(design).toContain('For each retained personal field, document its purpose and retention period');
  expect(design).toContain('accessible visitor disclosure');
  expect(design).toContain('interface to delete a person’s records');
  expect(design).toContain('log helper that excludes personal fields');
  expect(design).toContain('user-edited assumptions that remove fields');
  expect(planPrompt).toContain('visitor disclosure, person-record deletion interface, personal-field-excluding log helper');
});

test('ordinary records do not receive personal information instructions', async () => {
  const prompts: string[] = [];
  const registry = createSourcePlanningRegistry({ callLLM: async prompt => { prompts.push(prompt); return model(valueFor(prompt)); } });
  await runGraph(graph, { input: { ask: 'Build a booking app.' }, verifiedOwnerId: 'synthetic-planning-owner', quiet: true,
    deps: { root: root(), capabilityProviders: registry } });
  expect(prompts.find(prompt => prompt.includes('Stage: architecture.'))).not.toContain('For each retained personal field, document its purpose and retention period');
  expect(prompts.find(prompt => prompt.includes('Stage: file-plan.'))).not.toContain('personal-field-excluding log helper');
});

test('personal information planning asks for the table again in the repair rounds and then goes on without it: never a refusal', async () => {
  const prompts: string[] = [];
  const registry = createSourcePlanningRegistry({ callLLM: async prompt => { prompts.push(prompt); return model(valueFor(prompt)); },
    interview: { askUser: async () => ({ kind: 'answered', selectedOptions: { data: 'personal' } }) } });
  const state = await runGraph(graph, { input: { ask: 'Build a booking app.' },
    verifiedOwnerId: 'synthetic-planning-owner', quiet: true, deps: { root: root(), capabilityProviders: registry } });
  // The architecture stage ends well and hands on to the file plan (this file's plan fixture carries a seed role without a seed
  // request, so the file plan itself ends this run, as it does for every answer here).
  expect(state.path.slice(0, 3)).toEqual(['assumptions', 'architecture', 'file-plan']);
  const designed = parsedOutput(state.nodes.find(node => node.nodeId === 'architecture')?.output);
  expect(designed.result?.stage).toBe('architecture');
  expect(designed.result?.repairUsed).toBe(1); // source: asked once more, and the last of the two shared rounds is left for the file plan
  const designs = prompts.filter(prompt => prompt.includes('Stage: architecture.'));
  expect(designs).toHaveLength(2);
  expect(designs.at(-1)).toContain('PERSONAL_FIELD_DOCUMENTATION_MISSING');
  expect(designs.at(-1)).toContain('exactly one table with Field, Purpose and Retention columns');
});

test('a Korean request that is refused reads its reason in Korean', async () => {
  const registry = createSourcePlanningRegistry({
    callLLM: async () => model(assumptions),
    interview: { askUser: async () => ({ kind: 'answered', selectedOptions: {
      audience: 'everyone', data: 'sensitive', payments: 'no', availability: 'on', concurrency: 'dozens',
    } }) },
  });
  const state = await runGraph(graph, { input: { ask: '누구나 쓰는 건강 기록 앱을 만들어 줘.' },
    verifiedOwnerId: 'synthetic-planning-owner', quiet: true, deps: { root: root(), capabilityProviders: registry } });
  expect(state.path).toEqual(['assumptions', 'failed']);
  expect(parsedOutput(state.nodes.find(node => node.nodeId === 'assumptions')?.output).evidence?.attempts)
    .toContainEqual({ provider: 'source-planning', reason: '공개 민감 정보에는 로컬 전용 형식보다 더 강한 보호가 필요합니다.' });
});
