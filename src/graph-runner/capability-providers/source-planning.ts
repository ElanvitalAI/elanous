import { createHash } from 'node:crypto';
import { planningSnapshot } from '../../app-build-docs/planning-snapshot.js';
import type { AskUserQuestionRequest, AskUserQuestionResult } from '../../ask-user-question/types.js';
import { interviewQuestionRequest, interviewQuestionReply } from '../app-build/interview-question-adapter.js';
import { stageCards } from '../../app-rules/stage-cards.js';
import { assumedLines } from '../../app-rules/assumed-lines.js';
import { currentInterviewSurface } from '../app-build/interview-surface.js';
import { writeSet } from '../../app-build-docs/write-set.js';
import { decideApp } from '../../app-rules/decide.js';
import { makeDecisionFile, writeDecisionFile } from '../../app-rules/decision-file.js';
import { dutyLang, personalFieldDocumentation } from '../../app-rules/data-duties.js';
import { ruleAnswers } from '../../app-questions/questions.js';
import { loadAppRules } from '../../app-rules/load.js';
import { decideLadder } from '../../app-rules/ladder.js';
import { cloudStageCards } from '../../app-rules/cloud-cards.js';
import { classifyCloudRequest } from '../../app-rules/cloud-request.js';
import { planOnThisComputer } from '../../members/studio-access.js';
import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration,
  type GraphContractId, type GraphCapabilityRegistry } from '../capabilities.js';
import type { InProcessHandlerContext, InProcessHandlerResult } from '../in-process-registry.js';
import { checkArchitectureDocument } from '../app-build/architecture-check.js';
import { extractMermaidBlocks, parseMermaidBlocks, replaceFailedMermaidBlocks,
  type MermaidReplacement } from '../app-build/mermaid-parse.js';
import { APP_BUILD_MAX_REPAIRS, ARCHITECTURE_SECTIONS, parsePlanningStage } from '../app-build/contracts.js';
import {
  buildBoundedInterviewCard,
  detectInterviewMode,
  runBoundedInterview,
  sealPlanningAssumptions,
  type BoundedInterviewCard,
  type BoundedInterviewQuestion,
  type BoundedInterviewReply,
} from '../app-build/bounded-interview.js';

type PlanningStage = 'assumptions' | 'architecture' | 'file-plan';
export interface PlanningModelReply { text: string; provider: string; model: string }
export interface SourcePlanningInterviewDeps {
  readonly askUser?: (card: BoundedInterviewCard, signal?: AbortSignal) => Promise<BoundedInterviewReply>;
  readonly askQuestion?: (request: AskUserQuestionRequest, signal?: AbortSignal) => Promise<AskUserQuestionResult>;
  readonly timeoutMs?: number;
  readonly questions?: readonly BoundedInterviewQuestion[];
}
export interface SourcePlanningDeps {
  architecturePackRoot?: string;
  /** Project folder supplied by the host, never by graph or model input. */
  projectFolder?: string;
  callLLM?: (prompt: string, signal?: AbortSignal) => Promise<PlanningModelReply>;
  checkArchitecture?: (value: { markdown: string; sections: Record<string, string> }) => { ok: boolean; issues: unknown[] };
  interview?: SourcePlanningInterviewDeps;
}
const stages: PlanningStage[] = ['assumptions', 'architecture', 'file-plan'];
const contract = (stage: PlanningStage): GraphContractId => `source-planning.${stage}@1`;
// Bounded planning transport, kept below the existing model request cap.
const MAX_ASK_BYTES = 8 * 1024;
const MAX_MODEL_BYTES = 128 * 1024;
const filePlanRoles = ['architecture', 'frontend', 'backend', 'database', 'test', 'seed', 'config', 'asset'] as const;
const filePlanRolesText = filePlanRoles.join(', ');
const architectureMarkdownSkeleton = [
  'Keep these eight required level-two section headings in this order, followed by references. Fill every section with application-specific facts; put each diagram inside its named section, not under a separate diagram heading:',
  '## context', 'Describe actors, trust boundaries, and containers (FE, BE, DB, relay). Specify the end-to-end user flow, every required screen and its actions, navigation, loading, empty and error states. Connect each screen action to the API it uses. Fill this empty Mermaid fence with graph or flowchart syntax.', '```mermaid', '```',
  '## dataModel', 'Describe entities, primary/foreign keys, constraints, and relationships. Fill this empty Mermaid fence with erDiagram syntax.', '```mermaid', '```',
  '## api', 'Describe HTTP methods, paths, request/response schemas, status/error codes, and authorization.',
  '## sequences', 'Describe the core request and concurrency/conflict failure flow (for example 409/lock/rollback). Fill this empty Mermaid fence with sequenceDiagram syntax.', '```mermaid', '```',
  '## deployment', 'Describe where the app runs and its runnable topology. If cloud expansion is in scope, label any expansion proposal as unbuilt; otherwise keep the design local unless the rules decided another place.',
  '## security', 'Describe identity/auth, input validation, secrets, and data boundaries.',
  '## tradeOffs', 'Describe scalability/capacity assumptions, measured limits, alternatives, and trade-off decisions.',
  '## operations', 'Describe /health check, structured logs, restart, and undo.',
  '## references', 'Use a real relative link to a planned artifact, for example [API contract](backend/api.md). Include that target in the file plan.',
].join('\n');

function architectureIssueInstructions(issues: Array<{ code: string; section?: string; reference?: string }>): string {
  const hints = issues.map(issue => {
    const section = issue.section && ARCHITECTURE_SECTIONS.includes(issue.section as typeof ARCHITECTURE_SECTIONS[number]) ? `## ${issue.section}` : 'its named section';
    switch (issue.code) {
      case 'missing-section': return `Fill the structured sections.${issue.section} field and its matching ${section} body.`;
      case 'missing-heading': return `Add a level-two heading starting with ${section}, followed by a title in the request language, with content in canonical order.`;
      case 'empty-markdown-section': return `Put substantive design content inside ${section}, before the next level-two heading.`;
      case 'missing-diagram': return issue.section === 'context'
        ? 'Put a nonempty Mermaid graph or flowchart fenced block inside ## context, before ## dataModel; do not move it to a separate Context Diagram heading.'
        : issue.section === 'dataModel'
          ? 'Put a nonempty Mermaid erDiagram fenced block inside ## dataModel, before ## api; do not move it to a separate ERD heading.'
          : 'Put a nonempty Mermaid sequenceDiagram fenced block inside ## sequences, before ## deployment; do not move it to a separate Sequence heading.';
      case 'missing-reference': return 'Add a ## references section with a Markdown link to a real relative artifact path that the file plan will include.';
      case 'missing-reference-definition': return 'Define the referenced Markdown link or replace it with an inline relative link in ## references.';
      case 'invalid-reference': return 'Replace unsafe or malformed links with valid relative paths under the planned application.';
      case 'missing-reference-target': return 'Point the Markdown link to a real relative path included in the planned application.';
      case 'empty-document': return 'Return a complete Markdown architecture document using the eight-heading skeleton.';
      default: return 'Correct the architecture structure and preserve all eight canonical sections.';
    }
  });
  return [...new Set(hints)].slice(0, 12).join(' ');
}

function filePlanRepairInstructions(value: unknown): string {
  const plan = object(value).plan;
  const invalid = Array.isArray(plan) ? [...new Set(plan.map(item => object(item).role)
    .filter((role): role is string => typeof role === 'string' && !filePlanRoles.includes(role as typeof filePlanRoles[number])))] : [];
  const roleHints = invalid.slice(0, 8).map(role => {
    const label = /^[a-zA-Z0-9_-]{1,32}$/u.test(role) ? role : 'invalid-value';
    const mapped = role === 'deployment' ? 'config' : role === 'tests' ? 'test' : undefined;
    return `role ${label} is outside the allowed list; choose one of ${filePlanRolesText}${mapped ? ` (use ${mapped} for ${label})` : ''}.`;
  });
  return roleHints.length ? roleHints.join(' ') : `Use only these file-plan roles: ${filePlanRolesText}. Every dependsOn path must name an earlier plan entry; keep all paths unique and relative.`;
}

function architectureReferencePaths(value: Record<string, unknown>): string[] {
  const document = object(value.architecture);
  if (typeof document.markdown !== 'string') return [];
  const issues = checkArchitectureDocument({ markdown: document.markdown,
    sections: object(document.sections) as Record<string, string>, files: [] }).issues;
  return [...new Set(issues.filter(issue => issue.code === 'missing-reference-target')
    .map(issue => issue.reference).filter((path): path is string => typeof path === 'string'))];
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function prior(context: InProcessHandlerContext, name: string): Record<string, unknown> {
  return object(object(context.outputs[name]).result);
}
function decode(text: string): unknown {
  if (Buffer.byteLength(text) > MAX_MODEL_BYTES) throw new Error('model output budget exceeded');
  return JSON.parse(text.trim().replace(/^```(?:json)?\s*/u, '').replace(/\s*```$/u, ''));
}

/** Pin one configured model for this registry/run. No domain-specific model or fallback is selected here. */
function configuredModelCaller(): NonNullable<SourcePlanningDeps['callLLM']> {
  let selected: Promise<{ llm: typeof import('../../llm.js'); provider: import('../../llm.js').LLMProvider; model?: string }> | undefined;
  return async (prompt, signal) => {
    selected ??= (async () => {
      const [{ getUserConfig }, llm] = await Promise.all([import('../../user-config.js'), import('../../llm.js')]);
      const config = getUserConfig();
      return { llm, provider: await llm.getProviderForConfigAsync(config, config.llm.model), model: config.llm.model };
    })();
    const choice = await selected;
    let actualProvider = choice.provider.name;
    let actualModel = choice.model ?? '';
    const text = await choice.llm.streamLLM([{ role: 'user', content: prompt }], () => {}, {
      provider: choice.provider, preferExplicitProvider: true, ...(choice.model ? { model: choice.model } : {}), signal,
      onResolvedProvider: (provider, model) => { actualProvider = provider; actualModel = model; },
    });
    if (actualProvider !== choice.provider.name || (choice.model && actualModel && actualModel !== choice.model)) throw new Error('configured planning model changed');
    return { text, provider: actualProvider, model: actualModel };
  };
}

/** Shared planning capabilities; the plugin supplies the ordered graph, not executable code. */
export function createSourcePlanningRegistry(deps: SourcePlanningDeps = {}): GraphCapabilityRegistry {
  let registry = emptyGraphCapabilityRegistry();
  for (const stage of stages) registry = registerGraphCapabilityContract(registry, {
    id: contract(stage), input: { type: 'object', required: ['stage'], properties: { stage: { type: 'string', enum: [stage] } } },
    output: { type: 'object' },
  });
  const callLLM = deps.callLLM ?? configuredModelCaller();
  return registerGraphCapabilityProviderDeclaration(registry, {
    id: 'source-planning', provides: stages.map(contract), tier: 'byok',
    invoke: async context => runStage(context, callLLM, deps.checkArchitecture ?? checkArchitectureDocument,
      deps.interview ?? currentInterviewSurface() ?? (context.askPlanningQuestion ? { askQuestion: context.askPlanningQuestion } : undefined),
      deps.architecturePackRoot, context.planningDocumentFolder ?? deps.projectFolder),
  });
}

async function runStage(context: InProcessHandlerContext, callLLM: NonNullable<SourcePlanningDeps['callLLM']>,
  checkArchitecture: NonNullable<SourcePlanningDeps['checkArchitecture']>,
  interview?: SourcePlanningInterviewDeps, architecturePackRoot?: string, projectFolder?: string): Promise<InProcessHandlerResult> {
  const stage = object(context.input).stage as PlanningStage;
  if (!stages.includes(stage) || context.requires !== contract(stage)) return { ok: false, outcome: 'failed', error: 'PLANNING_STAGE_MISMATCH' };
  if (!context.verifiedOwnerId) return { ok: false, outcome: 'failed', error: 'VERIFIED_OWNER_REQUIRED' };
  const input = object(context.graphInput);
  if (typeof input.ask !== 'string' || !input.ask.trim() || Buffer.byteLength(input.ask) > MAX_ASK_BYTES) return { ok: false, outcome: 'failed', error: 'PLANNING_REQUEST_INVALID' };
  const assumed = prior(context, 'assumptions');
  const architecture = prior(context, 'architecture');
  if (stage !== 'assumptions' && !Array.isArray(assumed.assumptions)) return { ok: false, outcome: 'failed', error: 'ASSUMPTIONS_NOT_VALIDATED' };
  if (stage === 'file-plan' && !architecture.architecture) return { ok: false, outcome: 'failed', error: 'ARCHITECTURE_NOT_VALIDATED' };
  let documentSnapshot: Awaited<ReturnType<typeof planningSnapshot>>;
  if (stage === 'file-plan' && projectFolder) {
    try { documentSnapshot = await planningSnapshot(projectFolder); }
    catch (error) { return { ok: false, outcome: 'failed', error: `PLANNING_DOCUMENT_READ_FAILED: ${error instanceof Error ? error.message : 'unknown'}` }; }
  }
  const referencePaths = stage === 'file-plan' ? architectureReferencePaths(architecture) : [];
  const used = stage === 'assumptions' ? 0 : Number((stage === 'architecture' ? assumed : architecture).repairUsed);
  if (!Number.isInteger(used) || used < 0 || used > APP_BUILD_MAX_REPAIRS) return { ok: false, outcome: 'failed', error: 'PLANNING_BUDGET_INVALID' };
  const shape = stage === 'assumptions' ? JSON.stringify({ assumptions: [{ statement: 'assumed: <assumption in the requested output language>', source: 'assumed' }] })
    : stage === 'architecture' ? JSON.stringify({ markdown: 'Complete local architecture Markdown in the requested output language, with diagrams, ERD and API/sequence evidence',
    sections: Object.fromEntries(ARCHITECTURE_SECTIONS.map(key => [key, 'Concrete application-specific content in the requested output language'])) })
      : JSON.stringify({ plan: [{ path: 'ARCHITECTURE.md', purpose: 'purpose in the requested output language', role: 'architecture', dependsOn: [] }] });
  const request = JSON.stringify({ ask: input.ask, seedRequested: input.seedRequested === true,
    ...(stage === 'assumptions' ? {} : { assumptions: assumed.assumptions, interviewSelections: assumed.interviewSelections }),
    ...(stage === 'file-plan' ? { architecture: architecture.architecture, architectureReferencePaths: referencePaths, ...(documentSnapshot ? { documentSnapshot } : {}) } : {}) });
  const cards = stageCards(stage, JSON.stringify({ ask: input.ask, assumptions: assumed.assumptions }), architecturePackRoot);
  const answers = ruleAnswers(object(assumed.interviewSelections) as Record<string, string>);
  const appDecision = stage === 'architecture' ? decideApp(answers, loadAppRules()) : undefined;
  const cloudRequest = stage === 'architecture' ? classifyCloudRequest(input.ask) : undefined;
  const cloud = stage === 'architecture' && cloudRequest?.requested && !cloudRequest.outside
    ? cloudStageCards(Array.isArray(assumed.cloudParts) ? assumed.cloudParts.filter((part): part is string => typeof part === 'string') : [], undefined, { member: true, memberId: context.verifiedOwnerId, plan: planOnThisComputer }) : undefined;
  let lastError = 'PLANNING_OUTPUT_INVALID';
  let repairInstruction = '';
  for (let repair = 0; repair + used <= APP_BUILD_MAX_REPAIRS; repair++) {
    if (context.signal?.aborted) return { ok: false, outcome: 'failed', error: 'PLANNING_CANCELLED' };
    const prompt = ['Complete only the named planning stage. Return JSON, never ask product clarification questions.',
      'Follow an explicit requested output language even when quoted sources or context contain another language. Otherwise write in the language of the user request. Apply this to every explanatory sentence, table cell, Mermaid diagram label, structured architecture section value, assumption content, and file-plan purpose. Preserve JSON property names, source labels user/assumed, file roles, code syntax, paths, and the eight canonical architecture heading keys. In Markdown append a title in the output language after each key with an em dash, for example ## context — 시스템 맥락 for Korean or ## context — System context for English; do not translate or remove the key. The references heading may also have a localized title. Examples in this prompt describe the schema and do not choose the output language.',
      'Choose reasonable missing product assumptions. Each statement must be one declarative line in label: content format (for example assumed: <concrete assumption in the requested output language>), never a question; the label must exactly match source (user or assumed). Do not claim code, tests or deployment completed.',
      stage === 'architecture' ? architectureMarkdownSkeleton + '\nIn the Markdown define stable IDs in headings: REQ-n and NFR-n in tradeOffs, SCR-name in context, API-name in api, and TBL-name in dataModel. Include the specific requirement or component after each ID. Reuse IDs when citing them elsewhere.\nAlso return testStrategyTitle in the explicitly requested output language (시험 전략 for Korean; Test strategy for English) and a nonempty testStrategy (up to eight items): id, kind(unit/api/seed/fault), target in the request language, testFile, device=bun-test-sandbox, command=[bun,test,./testFile]. Choose real test files. API round trips must run in process (no network); declare only checks you will implement. The host appends the strategy document section; do not claim tests ran. In Mermaid, use ASCII identifiers for graph nodes, ERD entities and attributes, and sequence participants. Use Korean only in grammar-supported quoted display labels or comments; quote Korean ERD relationship labels, for example A ||--o{ B : "포함".' : '',
      stage === 'architecture' && answers.storage === 'personal' ? 'For each retained personal field, document its purpose and retention period in the dataModel section. Include exactly one Markdown table with the header | Field | Purpose | Retention | and one nonempty row per retained personal field. Include an accessible visitor disclosure listing collected fields, an interface to delete a person’s records, and a log helper that excludes personal fields. Respect user-edited assumptions that remove fields. Specify tests exercising disclosure, deletion, and log exclusion with synthetic data.' : '',
      stage === 'architecture' && input.seedRequested === true ? 'Include one kind=seed testStrategy item that exercises the declared backend startup path against the same local database used by the seed. After initialization, the application list API must return at least one synthetic item; rerunning initialization must not duplicate items or overwrite user changes. Use an in-process handler if the test sandbox cannot listen. This is a test to implement, not a claim that it passed.' : '',
      `Stage: ${stage}. Required output shape: ${shape}`,
      stage === 'file-plan' ? `Plan frontend, backend, database, test, and config files in dependency order. For this demo target at most 12 total files: keep the implementation minimal and combine compatible modules, configuration, and tests when practical. The contract maximum remains 24; never omit a required file solely to hit the 12-file target. Include role and purpose. The role field must be exactly one of: ${filePlanRolesText}. A deployment script or Docker file has role config; a test file has role test (singular). Never use deployment or tests as role values. Each dependsOn path must appear earlier in the plan. Include every architecture.testStrategy testFile with role test. Include ARCHITECTURE.md and every exact path in architectureReferencePaths from the request context as plan entries; do not rename or omit a referenced file. Include a repeatable synthetic seed script only when requested.` : '',
      stage === 'file-plan' && answers.storage === 'personal' ? 'Plan the visitor disclosure, person-record deletion interface, personal-field-excluding log helper, and tests exercising each with synthetic data. Respect user-edited assumptions that remove fields.' : '',
      stage === 'file-plan' && input.seedRequested === true ? 'For requested synthetic data, use one database-role module before the seed file and make the seed depend on it. Define one exported DB_PATH constant in that module: resolve under trusted ELANOUS_APP_DATA_DIR when the host supplies the private writable directory, with an app-root fallback for local runs; never rely on process cwd. Seed and backend import the same constant, with no separate default path. The exact backend file named by runtime.startCommand must depend on seed and call its idempotent initializer during module or documented host startup, before serving reads. The host may import an exported fetch handler, so an import.meta.main-only seed is insufficient. The kind=seed test file must depend on the startup backend and seed files; test a fresh startup list with at least one item and repeated initialization without duplicates or overwriting user changes. A standalone seed command is insufficient.' : '',
      stage === 'assumptions' ? 'Also return cloudExpansion as a boolean and cloudParts as an array of applicable part IDs from: static-site, service, worker, scheduled-job, database-file, database-server, files, queue, cache, sign-in, secrets, logs, backup, address, realtime. Consider cloud expansion only when explicitly requested. List only parts present in the design.' : '',
      cards.block, cloud ? `The applicable cloud expansion parts are: ${JSON.stringify(assumed.cloudParts)}. Use the following selected cards as design references; propose only parts justified by the design. The host will append source links to the architecture plan.\n${cloud.block}` : '',
      cloudRequest?.outside ? 'Keep the design local. Do not add an outside access offer; the host will append the single offer sentence.' : '',
      appDecision && !appDecision.notice ? `The rules decided form=${appDecision.form}, queue=${appDecision.queue}, cache=${appDecision.cache}, database=${appDecision.database}, place=${appDecision.place}. Describe that form and place, and cite these deciding cards in the document: ${[...new Set(appDecision.rules.map(rule => rule.card))].join(', ')}.` : '',
      `Request/context: ${request}`, repair ? `Previous output failed validation (${lastError}). ${repairInstruction || 'Correct the JSON contract and complete the requested stage.'}` : ''].join('\n');
    if (Buffer.byteLength(prompt) > MAX_MODEL_BYTES) return { ok: false, outcome: 'failed', error: 'PLANNING_CONTEXT_BUDGET_EXCEEDED' };
    let reply: PlanningModelReply;
    try { reply = await callLLM(prompt, context.signal); }
    catch { return { ok: false, outcome: 'failed', error: 'PLANNING_MODEL_CALL_FAILED' }; }
    let decoded: unknown;
    let mermaidEvidence: Record<string, unknown> = {};
    try {
      decoded = decode(reply.text);
      const value = object(parsePlanningStage(stage, decoded, { seedRequested: input.seedRequested === true, requireTestStrategy: stage === 'architecture',
        ...(stage === 'file-plan' ? { testStrategy: object(architecture.architecture).testStrategy } : {}) }));
      if (stage === 'architecture') {
        // Asked for again while a repair round can be spared; then the plan goes on without the table and the person is told at the end
        // (no refusal). The rounds are shared by all planning stages, so the last one is left for the stages that follow.
        if (answers.storage === 'personal' && !personalFieldDocumentation(String(value.markdown)) && repair + used < APP_BUILD_MAX_REPAIRS - 1) {
          lastError = 'PERSONAL_FIELD_DOCUMENTATION_MISSING';
          repairInstruction = 'In dataModel include exactly one table with Field, Purpose and Retention columns and a concrete nonempty row for each retained personal field.';
          continue;
        }
        const title = value.testStrategyTitle as string;
        const strategy = value.testStrategy as Array<{id: string; kind: string; target: string; testFile: string; command: string[]}>;
        value.markdown = String(value.markdown) + '\n\n## ' + title + '\n' + strategy.map(item =>
          '- ' + item.id + ' [' + item.kind + ']: ' + item.target + ' — ' + item.testFile + ' — ' + item.command.join(' ')).join('\n');
        const checked = checkArchitecture(value as unknown as { markdown: string; sections: Record<string, string> });
        if (!checked.ok) {
          lastError = 'ARCHITECTURE_CHECK_FAILED';
          repairInstruction = architectureIssueInstructions(checked.issues as Array<{ code: string; section?: string; reference?: string }>);
          continue;
        }
        const originalMarkdown = String(value.markdown);
        const originalSha256 = createHash('sha256').update(originalMarkdown).digest('hex');
        let blocks;
        let failed;
        try {
          blocks = extractMermaidBlocks(originalMarkdown);
          failed = await parseMermaidBlocks(blocks, context.signal);
        } catch (error) {
          const reason = error instanceof Error ? error.message : '';
          return { ok: false, outcome: 'failed', error: reason === 'MERMAID_PARSE_ABORTED' ? 'PLANNING_CANCELLED'
            : reason === 'MERMAID_PARSE_TIMEOUT' ? 'PLANNING_MERMAID_PARSE_TIMEOUT' : 'PLANNING_MERMAID_PARSE_FAILED' };
        }
        const failedCodes = new Map(failed.map(issue => [issue.index, issue.code]));
        mermaidEvidence = { mermaidOriginalSha256: originalSha256, mermaidFailedBlocks: failed.length,
          mermaidParseReceipts: blocks.map(block => ({ index: block.index, kind: block.kind,
            sourceSha256: block.sourceSha256,
            diagnostic: failedCodes.get(block.index) ?? null })) };
        if (failed.length) {
          if (repair + used >= APP_BUILD_MAX_REPAIRS) {
            return { ok: false, outcome: 'failed', error: 'PLANNING_MERMAID_REPAIR_BUDGET_EXHAUSTED',
              evidence: { stage, repairUsed: used + repair, ...mermaidEvidence } };
          }
          const failedBlocks = failed.map(issue => blocks[issue.index]!);
          const repairPrompt = ['Repair only these Mermaid code bodies. Return JSON only: {"replacements":[{"index":0,"kind":"erDiagram","code":"erDiagram\\n..."}]}.',
            'Return exactly one entry per listed failed block in the same order and preserve each grammar kind and index. Do not return Markdown fences, valid diagrams, surrounding prose, or architecture sections.',
            'Keep all Mermaid identifiers ASCII and put Korean display text in double quotes or comments, including flowchart node labels, sequence aliases/messages and ERD relationship labels. Keep all other content and meaning in the requested output language.',
            ...failedBlocks.map(block => JSON.stringify({ index: block.index, kind: block.kind,
              sourceSha256: block.sourceSha256, diagnostic: failedCodes.get(block.index), code: block.code }))].join('\n');
          if (Buffer.byteLength(repairPrompt) > MAX_MODEL_BYTES) return { ok: false, outcome: 'failed', error: 'PLANNING_CONTEXT_BUDGET_EXCEEDED' };
          let repairReply: PlanningModelReply;
          try { repairReply = await callLLM(repairPrompt, context.signal); }
          catch { return { ok: false, outcome: 'failed', error: 'PLANNING_MODEL_CALL_FAILED' }; }
          if (context.signal?.aborted) return { ok: false, outcome: 'failed', error: 'PLANNING_CANCELLED' };
          let repaired: string;
          try {
            const replacementObject = object(decode(repairReply.text));
            if (!Array.isArray(replacementObject.replacements)) throw new Error('MERMAID_REPLACEMENT_INVALID');
            repaired = replaceFailedMermaidBlocks(originalMarkdown, failedBlocks,
              replacementObject.replacements as MermaidReplacement[]);
          } catch { return { ok: false, outcome: 'failed', error: 'PLANNING_MERMAID_REPLACEMENT_INVALID',
            evidence: { stage, ...mermaidEvidence } }; }
          try {
            const after = extractMermaidBlocks(repaired);
            if (after.length !== blocks.length) throw new Error('MERMAID_BLOCK_COUNT_CHANGED');
            const reparsedBlocks = failed.map(issue => after[issue.index]!);
            const stillFailed = await parseMermaidBlocks(reparsedBlocks, context.signal);
            const stillFailedCodes = new Map(stillFailed.map(issue => [issue.index, issue.code]));
            mermaidEvidence = { ...mermaidEvidence, mermaidReparseReceipts: reparsedBlocks.map(block => ({
              index: block.index, kind: block.kind, sourceSha256: block.sourceSha256,
              diagnostic: stillFailedCodes.get(block.index) ?? null })) };
            if (stillFailed.length || !checkArchitecture({ markdown: repaired, sections: value.sections as Record<string, string> }).ok) {
              return { ok: false, outcome: 'failed', error: 'PLANNING_MERMAID_REPAIR_FAILED',
                evidence: { stage, ...mermaidEvidence } };
            }
          } catch (error) {
            const reason = error instanceof Error ? error.message : '';
            return { ok: false, outcome: 'failed', error: reason === 'MERMAID_PARSE_ABORTED' ? 'PLANNING_CANCELLED'
              : reason === 'MERMAID_PARSE_TIMEOUT' ? 'PLANNING_MERMAID_PARSE_TIMEOUT' : 'PLANNING_MERMAID_REPAIR_FAILED' };
          }
          value.markdown = repaired;
          repair++;
          mermaidEvidence = { ...mermaidEvidence,
            mermaidRepairedSha256: createHash('sha256').update(repaired).digest('hex'),
            mermaidRepairOutputSha256: createHash('sha256').update(repairReply.text).digest('hex') };
        }
      }
      if (stage === 'file-plan') {
        const document = object(architecture.architecture);
        const checked = checkArchitectureDocument({ markdown: document.markdown as string,
          sections: object(document.sections) as Record<string, string>,
          files: (value.plan as Array<{ path: string }>).map(item => item.path) });
        const missing = checked.issues.filter(issue => issue.code === 'missing-reference-target' && typeof issue.reference === 'string');
        if (missing.length) {
          lastError = 'ARCHITECTURE_REFERENCE_TARGET_MISSING';
          repairInstruction = missing.map(issue => `missing-reference-target ${JSON.stringify(issue.reference)}: add this exact file path to the plan, or remove its reference from ARCHITECTURE.md in the architecture stage; this file-plan stage can only add plan entries.`).join(' ');
          continue;
        }
      }
      if (stage === 'assumptions') {
        const raw = object(decoded);
        if (raw.cloudExpansion !== undefined || raw.cloudParts !== undefined) {
          if (typeof raw.cloudExpansion !== 'boolean' || !Array.isArray(raw.cloudParts) || !raw.cloudParts.every(part => typeof part === 'string')) throw new Error('invalid cloud parts classification');
          value.cloudExpansion = raw.cloudExpansion;
          value.cloudParts = raw.cloudParts;
        }
      }
      let interviewEvidence: Record<string, unknown> = {};
      if (stage === 'assumptions') {
        const mode = detectInterviewMode(input.ask, input.deepInterview === true);
        const rawAssumptions = Array.isArray(value.assumptions)
          ? value.assumptions as Array<{ statement: string; source: 'assumed' | 'user' }>
          : [];
        const card = buildBoundedInterviewCard({
          ask: input.ask,
          assumptions: [...assumedLines({ audience: 'link', storage: 'records', money: 'no', availability: 'while-on' }, loadAppRules()),
            ...rawAssumptions.map(entry => ({ statement: `Guess: ${entry.statement.replace(/^(?:assumed|user):\s*/i, '')}`, source: 'assumed' as const }))],
          questions: interview?.questions,
          mode,
        });
        const resolutionCard = interview?.askUser ? card : buildBoundedInterviewCard({ ask: input.ask, assumptions: rawAssumptions, questions: interview?.questions, mode });
        const resolution = await runBoundedInterview({
          ask: input.ask,
          card: resolutionCard,
          askUser: interview?.askUser ?? (interview?.askQuestion ? async (shown, signal) =>
            interviewQuestionReply(shown, await interview?.askQuestion!(interviewQuestionRequest(shown), signal)) : undefined),
          timeoutMs: interview?.timeoutMs,
          skip: input.skipInterview === true || (mode === 'bounded' && /알아서\s*해\s*(?:줘|주세요)|do it for me/i.test(input.ask)),
          signal: context.signal,
        });
        const rules = loadAppRules();
        const answers = ruleAnswers(resolution.selections);
        const decision = decideApp(answers, rules);
        if (decision.refusal) return { ok: false, outcome: 'failed', error: decision.refusalWhy?.[dutyLang(input.ask)] ?? decision.refusal };
        if (projectFolder && !decision.notice) {
          const sourced = Object.fromEntries(Object.entries(resolution.selections).flatMap(([id, value]) =>
            Object.entries(ruleAnswers({ [id]: value })).map(([key, translated]) => [key, { value: translated, source: resolution.selectionSources[id] ?? 'assumed' }])));
          writeDecisionFile(projectFolder, makeDecisionFile(sourced, decision, rules));
        }
        const ladder = decideLadder(decision, [input.ask, ...resolution.resolvedAssumptions.filter(item => item.source === 'user').map(item => item.statement)]);
        const questionCount = resolution.resolvedAssumptions.length - resolutionCard.assumptions.length;
        const resolved = resolution.resolvedAssumptions.map((item, index) => index < questionCount
          ? { ...item, statement: `${item.source}: Interview choice: ${item.statement.slice(item.source.length + 1).trim()}` } : item);
        const assumptions = decision.notice ? resolved : [...resolved,
          { source: 'assumed' as const, statement: `assumed: Step ${ladder.step}: ${ladder.why}` }];
        parsePlanningStage('assumptions', { assumptions });
        value.assumptions = assumptions;
        interviewEvidence = {
          interviewMode: resolution.mode,
          interviewRoundsRun: resolution.roundsRun,
          interviewOutcome: resolution.outcome,
          interviewCard: interview?.askUser ? resolution.card : card,
          interviewSelections: resolution.selections,
          assumptionsSealSha256: sealPlanningAssumptions({ ask: input.ask, mode: resolution.mode, outcome: resolution.outcome, resolvedAssumptions: assumptions }),
        };
      }
      if (stage === 'architecture' && cards.ids.length) value.markdown = String(value.markdown) + '\n\n## Architecture knowledge cards\n' + cards.ids.map(id => '- ' + id).join('\n');
      if (stage === 'architecture' && cloud) value.markdown = String(value.markdown) + '\n\n## Cloud reference cards (unbuilt)\n' + cloud.cards.map(card => `- [${card.id}](${card.source}) (unbuilt)\n  read on ${card.readOn}`).join('\n');
      if (stage === 'architecture' && cloudRequest?.outside) value.markdown = String(value.markdown).replaceAll(cloudRequest.offer, '').trimEnd() + '\n\n## Outside access offer\n' + cloudRequest.offer;
      let documents: Awaited<ReturnType<typeof writeSet>> | undefined;
      if (stage === 'architecture' && projectFolder) {
        try {
          documents = await writeSet(projectFolder, { ask: input.ask as string,
            assumptions: assumed.assumptions as Array<{ statement: string; source?: string }>, markdown: String(value.markdown) }, { provider: reply.provider, model: reply.model });
        } catch {
          return { ok: false, outcome: 'failed', error: 'PLANNING_DOCUMENT_WRITE_FAILED' };
        }
      }
      const common = { repairUsed: used + repair, stage, buildComplete: false, nextStage: stage === 'file-plan' ? 'files' : stages[stages.indexOf(stage) + 1], ...(documents ? { documents } : {}) };
      const result = stage === 'assumptions' ? { ...common, ...value, ...interviewEvidence }
        : stage === 'architecture' ? { ...common, architecture: value, architectureCardIds: cards.ids }
          : { ...common, ...value, assumptions: assumed.assumptions, architecture: architecture.architecture, planningComplete: true };
      return { ok: true, outcome: 'done', result, evidence: { stage, provider: reply.provider, model: reply.model,
        outputSha256: createHash('sha256').update(reply.text).digest('hex'), repairUsed: used + repair, runId: context.runId,
        ...mermaidEvidence, ...interviewEvidence, ...(cards.missing.length ? { missingArchitectureCards: cards.missing } : {}) } };
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('APP_BUILD_ASSUMPTION'))
        return { ok: false, outcome: 'failed', error: error.message };
      lastError = 'PLANNING_OUTPUT_INVALID';
      repairInstruction = stage === 'file-plan' && decoded !== undefined
        ? filePlanRepairInstructions(decoded) : 'Return valid JSON with the required stage fields and complete the requested stage.';
    }
  }
  return { ok: false, outcome: 'failed', error: 'PLANNING_OUTPUT_REPAIR_EXHAUSTED', evidence: { stage, repairUsed: APP_BUILD_MAX_REPAIRS } };
}
