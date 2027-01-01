import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppSourceSnapshotError, fingerprintAppSourceDirectory } from '../../../nexus/apps/app-source-snapshot.js';
import { safeText } from '../../../app-run/redact.js';
import { generatePlannedFiles } from '../../../graph-runner/app-build/file-generation.js';
import { createSourcePlanningRegistry } from '../../../graph-runner/capability-providers/source-planning.js';
import { ARCHITECTURE_SECTIONS } from '../../../graph-runner/app-build/contracts.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63234-PROOF',
  title: 'JSON validation and app-value protection survive together',
  async run() {
    const diagrams: Record<string, string> = {
      context: '```mermaid\ngraph TD\n Browser-->API\n API-->SQLite\n```',
      dataModel: '```mermaid\nerDiagram\n RECORD {\n string id PK\n }\n```',
      sequences: '```mermaid\nsequenceDiagram\n participant Browser\n participant API\n Browser->>API: POST record\n API-->>Browser: Created\n```',
    };
    const secret = 'private-app-value-for-regression';
    const markdown = ARCHITECTURE_SECTIONS.map(key => '## ' + key + '\nConcrete synthetic ' + key
      + (diagrams[key] ? '\n' + diagrams[key] : '') + (key === 'api' ? '\n[API](backend/main.ts)' : '')).join('\n') + '\n' + secret;
    const roles = ['architecture', 'database', 'backend', 'frontend', 'test'];
    const paths = ['ARCHITECTURE.md', 'database/main.json', 'backend/main.ts', 'frontend/main.ts', 'test/main.ts'];
    const planner = createSourcePlanningRegistry({ callLLM: async () => ({
      text: JSON.stringify({ assumptions: [{ statement: 'assumed: Use local SQLite.', source: 'assumed' }] }),
      provider: 'fixture', model: 'fixture',
    }) }).providers.find(provider => provider.id === 'source-planning');
    if (!planner) return simWorldFailure('planning provider missing');
    const fixtureId = 'synthetic';
    const planned = await planner.invoke({ graphId: fixtureId, runId: fixtureId, nodeId: fixtureId,
      verifiedOwnerId: 'synthetic-owner', requires: 'source-planning.assumptions@1',
      input: { stage: 'assumptions' }, graphInput: { ask: 'Build a local notes app' }, outputs: {} });
    if (!planned.ok || !planned.result || typeof planned.result !== 'object') return simWorldFailure('planning failed');
    const assumptions = (planned.result as { assumptions?: Array<{ statement: string; source: 'assumed' | 'user' }> }).assumptions;
    if (!assumptions?.some(item => item.statement.includes('Interview choice:'))) return simWorldFailure('interview choices missing');
    const input = {
      assumptions,
      architecture: { markdown, sections: Object.fromEntries(ARCHITECTURE_SECTIONS.map(key => [key, 'Synthetic ' + key])) },
      seedRequested: false, knownValues: [secret], maxRepairAttempts: 0, // 출처: .rules/30-harness/testing-gates.md R-TST36 — refuse fixture on first response.
      plan: roles.map((role, index) => ({ path: paths[index]!, purpose: 'Complete ' + role, role, dependsOn: index ? [paths[index - 1]!] : [] })),
    };
    const reply = (prompt: string, json: string) => {
      const file = JSON.parse(prompt).file as { path: string };
      return JSON.stringify({ path: file.path, content: file.path.endsWith('.json') ? json : 'export const ok = true;' });
    };
    const good = await generatePlannedFiles(input, { callLLM: async prompt => reply(prompt, '{"ok":true}') });
    if (!good.ok) return simWorldFailure(`valid build failed: ${good.code}`);
    const docs = good.files.filter(file => file.path === 'ARCHITECTURE.md' || file.path === 'ARCHITECTURE.html');
    if (docs.length !== 2 || docs.some(file => file.content.includes(secret))) return simWorldFailure('architecture documents did not mask the known value');
    for (const content of ['{broken}', '{"value":"private-app-value-for-regression"}']) {
      const fresh = await generatePlannedFiles(input, { callLLM: async prompt => reply(prompt, content) });
      if (fresh.ok || JSON.stringify(fresh).includes(secret)) return simWorldFailure('invalid fresh JSON was accepted or retained');
      const files = good.resume.files.slice(0, 2);
      files[1] = { ...files[1]!, content, sha256: createHash('sha256').update(content).digest('hex') };
      const resumed = await generatePlannedFiles({ ...input, resume: { ...good.resume, files } }, { callLLM: async () => { throw new Error('unexpected model call'); } });
      if (resumed.ok || resumed.code !== 'INVALID_RESUME' || JSON.stringify(resumed).includes(secret)) return simWorldFailure('invalid checkpoint was not refused safely');
    }
    const root = mkdtempSync(join(tmpdir(), 'repair-63234-'));
    try {
      writeFileSync(join(root, 'source.ts'), 'export const ok = true;');
      const before = fingerprintAppSourceDirectory(root, { includeGeneratedFiles: true });
      mkdirSync(join(root, '.numbers'));
      writeFileSync(join(root, '.numbers', 'private.txt'), 'sk-aaaaaaaaaaaaaaaaaaaaaaaa');
      if (fingerprintAppSourceDirectory(root, { includeGeneratedFiles: true }) !== before) return simWorldFailure('private numbers changed the source fingerprint');
      const value = 'sk-aaaaaaaaaaaaaaaaaaaaaaaa';
      writeFileSync(join(root, 'source.ts'), value);
      let rejected = false;
      try { fingerprintAppSourceDirectory(root); } catch (error) { rejected = error instanceof AppSourceSnapshotError && error.code === 'secret-found'; }
      if (!rejected || safeText(value).includes(value)) return simWorldFailure('shared secret protection failed');
    } finally { rmSync(root, { recursive: true, force: true }); }
    return { ok: true };
  },
}];
