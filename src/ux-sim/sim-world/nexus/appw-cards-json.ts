// This scene remains red until a real preview act supplies its private address and a real version-two publication is wired.
import { chmodSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSourceBuildRegistry } from '../../../graph-runner/capability-providers/source-build.js';
import { buildBoundedInterviewCard, runBoundedInterview } from '../../../graph-runner/app-build/bounded-interview.js';
import type { InProcessHandlerContext } from '../../../graph-runner/in-process-registry.js';
import type { createBuildExecution } from '../../../graph-runner/app-build/build-execution.js';
import type { DeploymentEnvironment } from '../../../graph-runner/app-build/deployment-environment.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { handleAppUndo } from '../../../app-build-docs/cards-file.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPW-CARDS-JSON', title: 'Design cards follow app build and publication',
  async run(ctx) {
    const project = join(ctx.universeRoot, `appw-${ctx.seed}`);
    mkdirSync(project, { recursive: true });
    const card = buildBoundedInterviewCard({ ask: 'Make a list',
      assumptions: [{ statement: 'assumed: Use local storage.', source: 'assumed' }],
      questions: [{ id: 'access', prompt: 'Who can use it?', recommendedOptionId: 'owner',
        options: [{ id: 'owner', label: 'Owner only' }, { id: 'team', label: 'Team' }] }] });
    const answer = await runBoundedInterview({ ask: 'Make a list', card,
      askUser: async () => ({ kind: 'answered', selectedOptions: { access: 'team' } }) });
    const host = { publish: async () => ({ status: 'published', previewUrl: 'http://100.64.0.2:4321',
      publicUrl: 'https://app--owner.elanous.app', deploymentId: 'deployment-2', artifactDigest: 'digest' }) } as unknown as ReturnType<typeof createBuildExecution>;
    const registry = createSourceBuildRegistry({ host, readEnvironment: () => ({}) as DeploymentEnvironment });
    const provider = registry.providers.find(item => item.id === 'source-build')!;
    const notes: string[] = [];
    const invoke = async (root: string, previousWarning?: string) => {
      const grant = { ownerId: 'owner', runId: 'run', appSlug: 'app', sourceRoot: root };
      return provider.invoke({ input: { stage: 'publish' }, requires: 'source-build.publish@1', verifiedOwnerId: 'owner', runId: 'run',
        graphInput: { appSlug: 'app', artifactMetadata: {} },
        reportProgress: async (progress: { note?: string }) => { if (progress.note) notes.push(progress.note); },
        outputs: { 'source-reserve': { result: { grant, environmentReceipt: { path: 'env', sha256: 'digest' } } },
          assumptions: { result: { interviewCard: answer.card, interviewSelections: answer.selections } },
          'file-plan': { result: { assumptions: answer.resolvedAssumptions } },
          materialize: { result: { fileDigest: 'digest', sourceRoot: root, ...(previousWarning ? { designCardsWarning: previousWarning } : {}) } } },
      } as unknown as InProcessHandlerContext);
    };
    const published = await invoke(project);
    const doc = JSON.parse(readFileSync(join(project, '.elanous', 'design', 'cards.json'), 'utf8'));
    const rollbackEvent = new CustomEvent('elanous:app-undo', { detail: { question: 'Which version should be restored?' } });
    const rollbackQuestions: string[] = [];
    const rollbackHandled = await handleAppUndo(rollbackEvent, question => { rollbackQuestions.push(question); });
    const secondAct = await invoke(project);
    const afterSecondAct = JSON.parse(readFileSync(join(project, '.elanous', 'design', 'cards.json'), 'utf8'));
    const unwritable = await invoke(join(project, 'missing-project'));
    notes.length = 0;
    const readOnlyProject = join(project, 'read-only-project');
    const readOnlyDesign = join(readOnlyProject, '.elanous', 'design');
    mkdirSync(readOnlyDesign, { recursive: true });
    chmodSync(readOnlyDesign, 0o555);
    let readOnly: Awaited<ReturnType<typeof invoke>>;
    let readOnlyAgain: Awaited<ReturnType<typeof invoke>>;
    try {
      readOnly = await invoke(readOnlyProject);
      readOnlyAgain = await invoke(readOnlyProject, (readOnly.result as Record<string, unknown> | undefined)?.designCardsWarning as string | undefined);
    } finally { chmodSync(readOnlyDesign, 0o755); }
    const checks: Array<[string, unknown, unknown]> = [
      ['publication status', true, published.ok],
      ['second publication act', true, secondAct.ok],
      ['undo event was handled with its rollback question', true, rollbackHandled && rollbackQuestions[0] === 'Which version should be restored?'],
      ['undo availability', true, doc.app.undo],
      ['second act retains cards', JSON.stringify(doc.questions), JSON.stringify(afterSecondAct.questions)],
      ['chosen answer', 'Team', doc.questions.asked[0]?.answer],
      ['assumed line', 'assumed: Use local storage.', doc.questions.assumed[0]?.statement],
      ['live address', 'https://app--owner.elanous.app', doc.app.live],
      ['unwritable project continues', true, unwritable.ok],
      ['unwritable project warning', 'Design will not show the app cards because the project could not be written.',
        (unwritable.result as Record<string, unknown> | undefined)?.designCardsWarning],
      ['read-only project continues', true, readOnly.ok && readOnlyAgain.ok],
      ['read-only warning delivered once', 1, notes.filter(note => note === 'Design will not show the app cards because the project could not be written.').length],
      ['private preview from the real preview act', 'http://100.64.0.2:4321', doc.app.preview ?? null],
    ];
    const errors = checks.filter(([, expected, observed]) => expected !== observed)
      .map(([label, expected, observed]) => `${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    if (errors.length) return simWorldFailure(errors.join('; '), 'the shipped app build act did not persist the expected Design projection');
    return { ok: true, summary: 'questions, assumptions, private preview, live address, and undo availability persisted after repeated app acts' };
  },
}];
