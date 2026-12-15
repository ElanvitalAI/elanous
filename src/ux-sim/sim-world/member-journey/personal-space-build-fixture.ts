import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { createBuildExecution } from '../../../graph-runner/app-build/build-execution.js';
import { ARCHITECTURE_SECTIONS } from '../../../graph-runner/app-build/contracts.js';
import type { DeploymentEnvironment } from '../../../graph-runner/app-build/deployment-environment.js';
import { readGroundingReceipt, writeGroundingReceipt } from '../../../graph-runner/app-build/grounding.js';
import { createRichSourceBuildWithApprovalRegistry } from '../../../graph-runner/capability-providers/app-build-rich-traversal.js';
import { createSourceBuildRegistry } from '../../../graph-runner/capability-providers/source-build.js';

const files = {
  'ARCHITECTURE.md': '# To-do list',
  'database/schema.ts': 'export const todos: string[] = [];',
  'backend/entry.ts': 'export default { fetch: () => new Response("To-do list") };',
  'frontend/index.html': '<!doctype html><title>To-do list</title><h1>To-do list</h1>',
  'tests/todo.test.ts': 'import { expect, test } from "bun:test"; import app from "../backend/entry"; test("to-do app", async () => expect(await app.fetch().text()).toBe("To-do list"));',
};
const roles = ['architecture', 'database', 'backend', 'frontend', 'test'];
const plan = Object.keys(files).map((path, index) => ({
  path, role: roles[index], purpose: 'Implement the to-do list', dependsOn: index ? ['ARCHITECTURE.md'] : [],
}));
const diagrams: Record<string, string> = {
  context: 'graph TD\n Browser-->API\n API-->Store',
  dataModel: 'erDiagram\n TODO {\n string id PK\n }',
  sequences: 'sequenceDiagram\n Browser->>API: List todos\n API-->>Browser: Todos',
};
const architecture = {
  testStrategyTitle: 'Test strategy',
  testStrategy: [{ id: 'todo-list', kind: 'api', target: 'Read the to-do list', testFile: 'tests/todo.test.ts',
    device: 'bun-test-sandbox', command: ['bun', 'test', './tests/todo.test.ts'] }],
  sections: Object.fromEntries(ARCHITECTURE_SECTIONS.map(key => [key, 'To-do list ' + key])),
  markdown: ARCHITECTURE_SECTIONS.map(key => '## ' + key + '\nTo-do list ' + key + '\n'
    + (diagrams[key] ? '```mermaid\n' + diagrams[key] + '\n```\n' : '')
    + (key === 'api' ? '[API](backend/entry.ts)\n' : '')).join('\n'),
};
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
type Host = ReturnType<typeof createBuildExecution>;

export function personalSpaceBuildFixture(root: string, request: string) {
  const artifactRoot = join(root, 'todo-source');
  const receipts = join(root, 'todo-receipts');
  let checkpoint: Awaited<ReturnType<Host['load']>>;
  let modelSawRequest = false;
  let publishCalls = 0;
  const environment: DeploymentEnvironment = {
    runtime: { command: 'bun', version: Bun.version, platform: process.platform },
    builtinModules: [], testModules: ['bun:test'], storageModules: [], apiSurfaces: [],
    nodeModulesPresent: false, installedPackages: [], packageInstallAvailable: false, network: 'off',
    writableArtifactRoot: true, writableTempRoot: true, portBindingAvailable: false, sandbox: 'darwin-private-netoff-envempty',
  };
  const host: Host = {
    reserve: async (ownerId, runId, appSlug) => ({ ownerId, runId, appSlug, userSlug: 'joosung',
      sourceRoot: artifactRoot, issuerExpiresAt: '2099-01-01T00:00:00Z', sourceHead: 'a'.repeat(40) }),
    load: async () => checkpoint,
    save: async (_grant, planDigest, files) => {
      checkpoint = { planDigest, files };
      return { planDigest, fileDigest: sha(JSON.stringify(files)), files: files.length };
    },
    verify: async (_grant, files) => ({
      passed: files.some(file => file.path === 'tests/todo.test.ts'), fileDigest: sha(JSON.stringify(files)),
      diagnostic: '', sandbox: environment.sandbox, truncated: false,
    }),
    materialize: async (_grant, files) => {
      for (const file of files) {
        const target = join(artifactRoot, file.path);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, file.content);
      }
      return { sourceRoot: artifactRoot, fileDigest: sha(JSON.stringify(files)), artifact: {} };
    },
    publish: async () => { publishCalls++; throw new Error('Unexpected publish in simulation'); },
  };
  const source = createSourceBuildRegistry({
    host,
    callLLM: async prompt => {
      let reply: unknown;
      if (prompt.includes('Stage: assumptions.')) {
        if (!prompt.includes(request)) throw new Error('Missing member request');
        modelSawRequest = true;
        reply = { assumptions: [{ statement: 'assumed: Use local storage.', source: 'assumed' }] };
      } else if (prompt.includes('Stage: architecture.')) reply = architecture;
      else if (prompt.includes('Stage: file-plan.')) reply = { plan };
      else {
        const { file } = JSON.parse(prompt.split('\nDeployment contract:')[0]!) as { file: { path: keyof typeof files } };
        reply = { path: file.path, content: files[file.path] };
      }
      return { text: JSON.stringify(reply), provider: 'fixture', model: 'todo' };
    },
    diagnoseEnvironment: async () => environment,
    recordEnvironment: () => ({ path: join(receipts, 'environment.json'), sha256: sha('fixture environment') }),
    readEnvironment: () => environment,
    collectGrounding: async () => ({ runtime: environment.runtime, internalApi: [], external: [],
      externalStatus: 'source-unverified', neededDevices: ['firecrawl-key', 'grok-search'] }),
    recordGrounding: (_root, runId, value) => writeGroundingReceipt(receipts, runId, value),
    readGrounding: (_root, runId, receipt) => readGroundingReceipt(receipts, runId, receipt),
    recordModelRaw: (_root, _runId, value) => ({ path: join(receipts, 'model-raw'), sha256: sha(value) }),
  });
  const registry = createRichSourceBuildWithApprovalRegistry();
  const capabilityProviders = {
    ...registry,
    providers: registry.providers.map(provider => {
      const local = source.providers.find(item => item.id === provider.id);
      if (local) return local;
      if (provider.provides.includes('bookforge.app-docs-pdf@1')) {
        return { ...provider, invoke: async () => ({ ok: true as const, outcome: 'done' as const, result: {} }) };
      }
      return provider;
    }),
  };
  return { capabilityProviders, artifactRoot, modelSawRequest: () => modelSawRequest, publishCalls: () => publishCalls };
}
