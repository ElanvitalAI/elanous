import { execFileSync } from 'node:child_process';
import { readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { selectRemotePrimary } from '../../../control-plane/remote-primary-candidates.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const base = '170504c16b1374e4eba9df4c96381e317c346b31';
const paths = ['src/control-plane/remote-primary-candidates.ts', 'src/worker/fleet-child-harness.ts', 'test/forbid-external-effects.ts'];

/** Compile the actual affected declarations and mock implementations in a small isolated program. */
function diagnostics(root: string, sources: string[], name: string): number[] {
  const [primary, worker, effects] = sources as [string, string, string];
  const signature = primary.match(/export async function selectRemotePrimary\([\s\S]*?\): Promise<RemotePrimarySelection>/)?.[0];
  const fetchType = primary.match(/export type PrimaryFetch =[^\n]+/)?.[0] ?? '';
  const outputType = worker.match(/outputPr: string \| null;/)?.[0];
  const reset = worker.match(/capsule\.code = undefined; capsule\.outputPr = (?:undefined|null);/)?.[0];
  const exec = effects.match(/spyOn\(childProcess, 'execFile'\)\.mockImplementation\([\s\S]*?\),\n    spyOn\(childProcess, 'execFileSync'\)/)?.[0].replace(/,\n    spyOn\(childProcess, 'execFileSync'\)$/, '');
  const fetch = effects.match(/spyOn\(globalThis, 'fetch'\)\.mockImplementation\([\s\S]*?\),\n    spyOn\(Bun, 'spawn'\)/)?.[0].replace(/,\n    spyOn\(Bun, 'spawn'\)$/, '');
  if (!signature || !outputType || !reset || !exec || !fetch) throw new Error('Affected declarations not found');
  const file = join(root, `${name}.ts`);
  writeFileSync(file, `import { spyOn } from 'bun:test';\nimport * as childProcess from 'node:child_process';\n${fetchType}\ntype RemotePrimaryCandidate = {};\ntype RemotePrimarySelection = {};\n${signature} { return {}; }\nselectRemotePrimary([], async () => Response.json({}));\nselectRemotePrimary([], async input => Response.json({ input }));\nconst capsule: { code?: string; ${outputType} } = { outputPr: null };\n${reset}\nconst forbidden = (_name: string): never => { throw new Error(); };\n${exec};\n${fetch};\n`);
  const program = ts.createProgram([file], { strict: true, noEmit: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, types: ['bun-types'] });
  return ts.getPreEmitDiagnostics(program).filter(d => d.file?.fileName === file).map(d => d.code).sort();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLEAR-TYPECHECK-170504C16B13',
  title: 'The recorded type errors stay repaired',
  async run(ctx) {
    symlinkSync(join(repo, 'node_modules'), join(ctx.universeRoot, 'node_modules'), 'dir');
    const old = paths.map(path => execFileSync('git', ['show', `${base}:${path}`], { cwd: repo, encoding: 'utf8' }));
    const current = paths.map(path => readFileSync(join(repo, path), 'utf8'));
    const before = diagnostics(ctx.universeRoot, old, 'before');
    const after = diagnostics(ctx.universeRoot, current, 'after');
    const selected = await selectRemotePrimary([{ machine: 'fake', url: 'https://fake.example', token: 'a'.repeat(64) }], async () => Response.json({ holder: 'fake', generation: 8, known: true, serving: true }));
    const ok = JSON.stringify(before) === JSON.stringify([2322, 2345, 2345, 2345, 2345]) && after.length === 0 && selected.kind === 'present' && selected.holder === 'fake' && selected.generation === 8;
    ctx.recorder.event('typecheck.finding', { before, after, selected: selected.kind });
    return ok ? { ok: true } : { ok: false, reason: 'Typecheck finding not reproduced and repaired', diff: JSON.stringify({ before, after, selected }) };
  },
}];
