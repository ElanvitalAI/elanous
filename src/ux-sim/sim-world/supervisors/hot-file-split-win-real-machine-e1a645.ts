// HOT-FILE-SPLIT-WIN-REAL-MACHINE-E1A645 — structural and behavior evidence for the split.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { winPolicy, winStore } from '../../../land-graph/win-real-machine.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const lines = (source: string) => source.trimEnd().split(/\r?\n/u).length;
function dependencyCycles(files: Record<string, string>): number {
  const edges = new Map(Object.entries(files).map(([name, source]) => [name,
    [...source.matchAll(/from ['"]\.\/(win-real-machine(?:-policy|-store))\.js['"]/gu)].map(match => `${match[1]}.ts`)]));
  let cycles = 0;
  for (const start of edges.keys()) {
    const visit = (node: string, path: Set<string>) => {
      if (path.has(node)) { cycles++; return; }
      const next = new Set(path).add(node);
      for (const target of edges.get(node) ?? []) visit(target, next);
    };
    visit(start, new Set());
  }
  return cycles;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-WIN-REAL-MACHINE-E1A645',
  title: 'Windows real-machine receipt storage is separated from policy',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const facade = ctx.readProduct('src/land-graph/win-real-machine.ts');
    const storeModule = ctx.readProduct('src/land-graph/win-real-machine-store.ts');
    const root = ctx.universeRoot;
    mkdirSync(join(root, winPolicy().receipt_dir), { recursive: true });
    const head = 'a'.repeat(40);
    const store = winStore(root, () => 'b'.repeat(40));
    store.write({ pr: 1, head, result: 'pass', host: 'lab', summary: '1 pass · 0 fail' });
    const decision = store.decide({ number: 1, head, files: ['scripts/win/install.ps1'] });
    const structure = {
      facadeLines: lines(facade),
      storeLines: lines(storeModule),
      facadeReferencesStore: facade.includes("./win-real-machine-store.js"),
      storeReferencesFacade: storeModule.includes("./win-real-machine.js"),
      facadeReferencesPolicy: facade.includes("./win-real-machine-policy.js"),
      dependencyCycles: dependencyCycles({
        'win-real-machine.ts': facade,
        'win-real-machine-store.ts': storeModule,
      }),
    };
    ctx.recorder.event('split-evidence', { decision, structure });
    if (decision !== 'receipt-pass') return simWorldFailure(`real receipt decision was ${decision}`, 'behavior');
    if (structure.facadeLines !== 6 || structure.storeLines !== 161 ||
        !structure.facadeReferencesStore || structure.storeReferencesFacade || !structure.facadeReferencesPolicy ||
        structure.dependencyCycles !== 0) {
      return simWorldFailure(JSON.stringify(structure), 'structure');
    }
    if (readFileSync(join(root, winPolicy().receipt_dir, '1.jsonl'), 'utf8').trim().length === 0) {
      return simWorldFailure('real store did not persist a receipt', 'behavior');
    }
    return { ok: true };
  },
}];
