import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sealRecord, sealedOnly } from '../../../kit/undo-records/seal.js';
import type { Measurement } from '../../../kit/undo-records/assessment.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-12DFF1B892B0-PROOF',
  title: 'Undo seal test remains type-safe',
  async run(ctx) {
    const file = resolve(import.meta.dir, '../../../kit/undo-records/seal.test.ts');
    const source = readFileSync(file, 'utf8');
    const compiler = resolve(import.meta.dir, '../../../../node_modules/.bin/tsgo');
    const check = (name: string) => spawnSync(compiler, ['--ignoreConfig', '--noEmit', '--strict', '--skipLibCheck', '--target', 'es2022', '--module', 'esnext', '--moduleResolution', 'bundler', '--types', 'bun-types', name], { encoding: 'utf8', timeout: 30000 });
    const current = check(file);
    if (current.status !== 0) return { ok: false, diff: `Seal test type-check failed: ${current.stdout} ${current.stderr}` };
    // Recreate the original contextual-typing error in an isolated copy.
    const oldDeclaration = "  const forged: typeof sealed = { ...sealed, seal: '0'.repeat(64) };\n";
    const oldUse = 'sealed, record, forged,';
    if (!source.includes(oldDeclaration) || !source.includes(oldUse)) return { ok: false, diff: 'Cannot reconstruct the original failing test' };
    const broken = source.replace(oldDeclaration, '').replace(oldUse, "sealed, record, { ...sealed, seal: '0'.repeat(64) },");
    const scratch = join(ctx.universeRoot, 'typecheck');
    mkdirSync(scratch, { recursive: true });
    for (const name of ['seal.ts', 'assessment.ts']) copyFileSync(resolve(import.meta.dir, '../../../kit/undo-records', name), join(scratch, name));
    // The later generic API accepts the old literal too. Reproduce the original
    // Measurement contextual type in the isolated historical diagnostic fixture.
    const sealFile = join(scratch, 'seal.ts');
    const sealSource = readFileSync(sealFile, 'utf8');
    const generic = 'export function sealedOnly<T extends object>(stateRoot: string, records: readonly T[]):';
    if (!sealSource.includes(generic)) return { ok: false, diff: 'Cannot reconstruct the original sealedOnly signature' };
    writeFileSync(sealFile, "import type { Measurement } from './assessment.js';\n" + sealSource.replace(generic, 'export function sealedOnly<T extends Measurement = Measurement>(stateRoot: string, records: readonly Measurement[]):'));
    symlinkSync(resolve(import.meta.dir, '../../../../node_modules'), join(scratch, 'node_modules'), 'dir');
    const brokenFile = join(scratch, 'seal.test.ts');
    writeFileSync(brokenFile, source);
    const historicalCurrent = check(brokenFile);
    if (historicalCurrent.status !== 0) return { ok: false, diff: `Repaired test fails against original signature: ${historicalCurrent.stdout} ${historicalCurrent.stderr}` };
    writeFileSync(brokenFile, broken);
    const failure = check(brokenFile);
    if (failure.status !== 1 || !failure.stdout.includes("error TS2353: Object literal may only specify known properties, and 'seal' does not exist in type 'Measurement'.")) return { ok: false, diff: `Original error not reproduced: ${failure.status} ${failure.stdout} ${failure.stderr}` };
    const root = join(ctx.universeRoot, 'undo');
    const record: Measurement = { cell: 'A', row: 'C1', part: 'part', rowHash: 'r', scene: 'w/s', sceneFiles: { a: '1' }, productFiles: { p: '3' }, commit: 'c', patch: 'p', firstRedLine: 'red', greenSeeds: [1, 2, 3, 4, 5], without: 'red', server: 's', time: 't' };
    const sealed = sealRecord(root, record);
    const forged = { ...sealed, seal: '0'.repeat(64) };
    const result = sealedOnly(root, [sealed, record, forged]);
    if (result.records.length !== 1 || result.records[0]?.part !== 'part' || result.unsealed !== 2) return { ok: false, diff: `Unexpected authentication result: ${JSON.stringify(result)}` };
    ctx.recorder.event('undo-seal-type-recovery', { diagnostics: 0, originalError: 2353, accepted: 1, rejected: 2 });
    return { ok: true };
  },
}];
