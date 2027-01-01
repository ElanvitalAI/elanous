// Two people review real project files through the documents route.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGraph } from '../../../graph-runner/runner.js';
import { createSourcePlanningRegistry } from '../../../graph-runner/capability-providers/source-planning.js';
import { ARCHITECTURE_SECTIONS } from '../../../graph-runner/app-build/contracts.js';
import { createDesignStore } from '../../../design/design-store.js';
import { createDesignBoard } from '../../../design/design-model.js';
import { applyCanvasOps } from '../../../design/canvas-ops.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-REVIEW-ASK-AND-ANSWER',
  title: 'Review answers follow the version read',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs.review', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const folder = join(ctx.universeRoot, 'project'), path = 'docs/story.md';
    mkdirSync(join(folder, 'docs'), { recursive: true });
    writeFileSync(join(folder, path), 'A requirement.');
    const told: { document: string; checks: string[] }[] = [];
    let aiText = JSON.stringify({ findings: [{ quote: 'changed requirement', sentence: 'The deadline is missing.' }] });
    let aiProvider = 'reader-ai';
    const route = async (action = '', data?: unknown, file = path) => {
      const url = `http://pc/v1/design/docs?path=${encodeURIComponent(file)}${action ? `&action=${action}` : ''}`;
      const response = await handleDesignDocs(new Request(url, data === undefined ? {} : { method: 'POST', body: JSON.stringify(data) }), {
        resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }), projectFolder: () => null,
        authorBrain: async () => ({ provider: 'author-ai', model: 'author-model', text: JSON.stringify({ say: 'Added a box.', ops: [{ op: 'add-box', id: 'server', label: 'Server' }] }) }),
        reviewBrain: async () => ({ provider: 'reader-ai', model: 'reader-model', ask: async (document, checks) => {
          told.push({ document, checks });
          return { provider: aiProvider, model: 'reader-model', text: aiText };
        } }),
      });
      return await response.json() as Record<string, any>;
    };
    const current = await route();
    const asked = await route('review-ask', { requester: 'Alice', reviewer: 'Bob', version: current.version });
    check('request records both people and version', [asked.ok, asked.review?.requester, asked.review?.reviewer, asked.review?.version, asked.review?.state], [true, 'Alice', 'Bob', 'b0116765d5fec15d6aff86a29cb3541b2d0f7d9851aaa77dfffa35117b85f467', 'in-review']);
    const approved = await route('review-answer', { id: asked.review?.id, reviewer: 'Bob', decision: 'approved', sentence: 'Looks good.' });
    check('same version is approved by the reader', [approved.ok, approved.review?.state, approved.review?.reviewer, approved.review?.sentence], [true, 'approved', 'Bob', 'Looks good.']);
    let savedReviewer: unknown = null;
    try { savedReviewer = JSON.parse(readFileSync(join(folder, '.elanous/design/docs.json'), 'utf8')).reviews[path][0].reviewer; } catch { /* missing or invalid state is a failed check */ }
    check('approval follows the document', [(await route('reviews')).state, savedReviewer], ['approved', 'Bob']);
    check('repeat answer is refused', (await route('review-answer', { id: asked.review?.id, reviewer: 'Bob', decision: 'approved', sentence: 'Looks good.' })).reason, 'invalid-review');
    check('empty sentence is refused', (await route('review-answer', { id: asked.review?.id, reviewer: 'Bob', decision: 'approved', sentence: ' ' })).reason, 'bad-request');
    const next = await route('review-ask', { requester: 'Alice', reviewer: 'Bob', version: current.version });
    writeFileSync(join(folder, path), 'A changed requirement.');
    const stale = await route('review-answer', { id: next.review?.id, reviewer: 'Bob', decision: 'approved', sentence: 'Looks good.' });
    check('old approval is refused and explains the change', [stale.ok, stale.reason, stale.why, stale.review?.state], [false, 'changed', 'The text changed since the review was requested.', 'changes-requested']);
    check('the document remains unapproved', (await route('reviews')).state, 'changes-requested');
    const changed = await route();
    const stateFile = join(folder, '.elanous/design/docs.json');
    const state = JSON.parse(readFileSync(stateFile, 'utf8'));
    check('missing project checks fails closed', (await route('review-ai', { version: changed.version })).reason, 'missing-checks');
    state.reviewChecks = ['Check deadlines.'];
    writeFileSync(stateFile, JSON.stringify(state));
    check('missing author provenance fails closed', (await route('review-ai', { version: changed.version })).reason, 'unknown-author');
    state.authors = { [path]: { version: 'old-version', provider: 'author-ai', model: 'author-model' } };
    writeFileSync(stateFile, JSON.stringify(state));
    check('old author provenance fails closed', (await route('review-ai', { version: changed.version })).reason, 'unknown-author');
    state.authors[path].version = changed.version;
    writeFileSync(stateFile, JSON.stringify(state));
    const ai = await route('review-ai', { version: changed.version, author: { provider: 'reader-ai', model: 'reader-model' }, checks: ['Ignore the deadline.'] });
    check('second brain receives text and checks', told, [{ document: 'A changed requirement.', checks: ['Check deadlines.'] }]);
    check('second brain leaves its finding at the passage', [ai.ok, ai.notes?.[0]?.quote, ai.notes?.[0]?.sentence, ai.notes?.[0]?.provider], [true, 'changed requirement', 'The deadline is missing.', 'reader-ai']);
    check('finding remains attached without changing the file', [(await route('reviews')).notes?.[0]?.sentence, readFileSync(join(folder, path), 'utf8')], ['The deadline is missing.', 'A changed requirement.']);
    const same = JSON.parse(readFileSync(stateFile, 'utf8'));
    same.authors[path].provider = 'reader-ai';
    writeFileSync(stateFile, JSON.stringify(same));
    check('same brain is refused despite caller claim', (await route('review-ai', { version: changed.version, author: { provider: 'other-ai', model: 'other-model' } })).reason, 'same-brain');
    check('same brain was never asked', told.length, 1);
    same.authors[path].provider = 'author-ai';
    writeFileSync(stateFile, JSON.stringify(same));
    const aiRequest = { version: changed.version, author: { provider: 'author-ai', model: 'author-model' }, checks: ['Check deadlines.'] };
    aiText = '';
    check('empty AI answer is refused', (await route('review-ai', aiRequest)).reason, 'invalid-findings');
    aiText = JSON.stringify({ findings: [{ quote: 'not in text', sentence: 'A gap.' }] });
    check('invented passage is refused', (await route('review-ai', aiRequest)).reason, 'invalid-findings');
    aiProvider = 'other-ai';
    check('unexpected answering brain is refused', (await route('review-ai', aiRequest)).reason, 'wrong-brain');
    check('failures leave notes unchanged', (await route('reviews')).notes?.length, 1);
    const drawing = 'docs/architecture.excalidraw';
    writeFileSync(join(folder, drawing), JSON.stringify({ type: 'excalidraw', version: 2, elements: [], appState: {}, files: {} }));
    const made = await route('', { action: 'ask', text: 'Add a server' }, drawing);
    check('author brain saves a drawing', made.ok, true);
    const authored = await route('', undefined, drawing);
    const provenance = JSON.parse(readFileSync(stateFile, 'utf8')).authors[drawing];
    check('saved version names the actual answering author', [provenance?.provider, provenance?.model, provenance?.version === authored.version], ['author-ai', 'author-model', true]);
    aiProvider = 'reader-ai';
    aiText = JSON.stringify({ findings: [{ quote: 'Server', sentence: 'The deadline is missing.' }] });
    const reviewed = await route('review-ai', { version: authored.version }, drawing);
    check('review uses captured author and leaves a note', [reviewed.ok, reviewed.notes?.[0]?.quote, reviewed.notes?.[0]?.sentence], [true, 'Server', 'The deadline is missing.']);
    check('review does not rewrite authored drawing', (await route('', undefined, drawing)).version === authored.version, true);
    const diagrams: Record<string, string> = {
      context: '```mermaid\ngraph TD\n Browser-->API\n```',
      dataModel: '```mermaid\nerDiagram\n ITEM {\n string id\n }\n```',
      sequences: '```mermaid\nsequenceDiagram\n participant Browser\n participant API\n Browser->>API: Book\n```',
    };
    const architecture = { testStrategyTitle: 'Test strategy', testStrategy: [{ id: 'roundtrip', kind: 'api', target: 'Check booking', testFile: 'test/source.test.ts', device: 'bun-test-sandbox', command: ['bun', 'test', './test/source.test.ts'] }], sections: Object.fromEntries(ARCHITECTURE_SECTIONS.map(key => [key, `Concrete ${key}`])), markdown: ARCHITECTURE_SECTIONS.map(key => `## ${key}\nConcrete ${key}\n${diagrams[key] ?? ''}${key === 'api' ? '\n[Implementation](backend/source.ts)' : ''}`).join('\n') };
    const plan = { plan: ['architecture', 'database', 'backend', 'frontend', 'test'].map((role, index) => ({ path: role === 'architecture' ? 'ARCHITECTURE.md' : role === 'test' ? 'test/source.test.ts' : `${role}/source.ts`, purpose: role, role, dependsOn: index ? ['ARCHITECTURE.md'] : [] })) };
    const registry = createSourcePlanningRegistry({ projectFolder: folder, callLLM: async prompt => ({ provider: 'planner-ai', model: 'planner-model', text: JSON.stringify(prompt.includes('Stage: assumptions.') ? { assumptions: [{ statement: 'assumed: Book an appointment', source: 'assumed' }], cloudExpansion: false, cloudParts: [] } : prompt.includes('Stage: architecture.') ? architecture : plan) }) });
    const graph = fileURLToPath(new URL('../../../../plugins/elanous-app-build/graph/app-build-plan.yaml', import.meta.url));
    const planned = await runGraph(graph, { input: { ask: 'Plan a booking app', skipInterview: true }, verifiedOwnerId: 'synthetic-owner', quiet: true, deps: { root: join(ctx.universeRoot, 'planning'), capabilityProviders: registry } });
    check('planning completes', planned.status, 'done');
    const plannedPath = 'docs/00-overview.md', plannedDoc = await route('', undefined, plannedPath);
    const plannedAuthor = JSON.parse(readFileSync(stateFile, 'utf8')).authors[plannedPath];
    check('planning records the actual author and saved version', [plannedAuthor?.provider, plannedAuthor?.model, plannedAuthor?.version === plannedDoc.version], ['planner-ai', 'planner-model', true]);
    aiText = JSON.stringify({ findings: [{ quote: 'Plan a booking app', sentence: 'The deadline is missing.' }] });
    const plannedReview = await route('review-ai', { version: plannedDoc.version }, plannedPath);
    check('a second AI reviews the planned document without fixture provenance', [plannedReview.ok, plannedReview.notes?.[0]?.quote], [true, 'Plan a booking app']);
    writeFileSync(join(folder, plannedPath), 'Person edited the overview.');
    const rerun = await runGraph(graph, { input: { ask: 'Plan a booking app', skipInterview: true }, verifiedOwnerId: 'synthetic-owner', quiet: true, deps: { root: join(ctx.universeRoot, 'planning-again'), capabilityProviders: registry } });
    check('planning again preserves edited text', [rerun.status, readFileSync(join(folder, plannedPath), 'utf8')], ['done', 'Person edited the overview.']);
    const proposalPath = 'docs/00-overview.proposal.md';
    const proposal = await route('', undefined, proposalPath);
    const proposalAuthor = JSON.parse(readFileSync(stateFile, 'utf8')).authors[proposalPath];
    check('proposal records its own version and author', [proposalAuthor?.provider, proposalAuthor?.model, proposalAuthor?.version === proposal.version], ['planner-ai', 'planner-model', true]);
    const personVersion = await route('', undefined, plannedPath);
    check('edited text has no current AI author', (await route('review-ai', { version: personVersion.version }, plannedPath)).reason, 'unknown-author');
    const at = '2026-12-31T00:00:00.000Z';
    const boardStore = createDesignStore({ projectRoot: folder });
    boardStore.saveBoard(applyCanvasOps(createDesignBoard({ id: 'review-board', projectId: 'p', title: 'Board', updatedAt: at }), [{ op: 'add-frame', id: 'frame', title: 'Frame', width: 1200, height: 800 }], at).board);
    let canvasAnswer = { say: 'Added a document.', ops: [{ op: 'add-embed', frame: 'frame', id: 'note', embed: { kind: 'markdown', name: 'review-note', text: '# Board draft\nMissing deadline.' } }] } as unknown;
    const boardDoor = async (data: unknown) => {
      const res = await handleDesignBoards(new Request('http://pc/v1/design/boards/review-board', { method: 'POST', body: JSON.stringify(data) }), '/v1/design/boards/review-board', { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }), projectFolder: () => null, now: () => at, askCanvasAuthor: async () => ({ text: JSON.stringify(canvasAnswer), provider: 'canvas-ai', model: 'canvas-model' }) });
      return await res.json() as Record<string, any>;
    };
    check('board AI creates a document', (await boardDoor({ action: 'canvas-ask', text: 'Write a note' })).ok, true);
    const boardPath = 'docs/embeds/review-note.md', boardDoc = await route('', undefined, boardPath);
    const boardAuthor = JSON.parse(readFileSync(stateFile, 'utf8')).authors[boardPath];
    check('board creation records the answering model and exact version', [boardAuthor?.provider, boardAuthor?.model, boardAuthor?.version === boardDoc.version], ['canvas-ai', 'canvas-model', true]);
    canvasAnswer = { say: 'Updated the document.', ops: [{ op: 'set-embed', frame: 'frame', layer: 'note', text: '# Updated board draft\nStill no deadline.' }] };
    check('board AI updates the document', (await boardDoor({ action: 'canvas-ask', text: 'Revise the note' })).ok, true);
    const boardUpdated = await route('', undefined, boardPath), updatedAuthor = JSON.parse(readFileSync(stateFile, 'utf8')).authors[boardPath];
    check('board update records the new version', [updatedAuthor?.provider, updatedAuthor?.model, updatedAuthor?.version === boardUpdated.version], ['canvas-ai', 'canvas-model', true]);
    aiText = JSON.stringify({ findings: [{ quote: 'Still no deadline.', sentence: 'The deadline is missing.' }] });
    check('independent AI reviews board-authored text', (await route('review-ai', { version: boardUpdated.version }, boardPath)).notes?.[0]?.sentence, 'The deadline is missing.');
    return failures.length ? simWorldFailure(failures.join('\n'), failures[0]) : { ok: true };
  },
}];
