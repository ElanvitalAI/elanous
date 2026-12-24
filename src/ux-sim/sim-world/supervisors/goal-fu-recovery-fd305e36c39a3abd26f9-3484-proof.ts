// GOAL-FU-RECOVERY-FD305E36C39A3ABD26F9-3484-PROOF — spot-image-no-node test matches spotNodeProof return type from 5965a99e47b8
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function checkSpotTestTypes(testSource: string, proofSource: string): number[] {
  const returnMatch = /return\s*\{([^}]+)\}\s*;\s*\}\s*finally/.exec(proofSource);
  const fields = returnMatch?.[1]?.split(',').map((s) => s.trim().split(':')[0]!.trim()).filter(Boolean) ?? [];
  const proofDecl = `export declare function spotNodeProof(root: string): { ${fields.map((f) => `${f}: boolean`).join('; ')} };`;
  const bunDecl = `declare module 'bun:test' { export function test(name: string, fn: () => void): void; export function expect<T>(actual: T): { toEqual(expected: T): void }; }`;
  const osDecl = `declare module 'node:os' { export function tmpdir(): string; }`;

  const files = new Map<string, string>([
    ['/virtual/spot-image-no-node.test.ts', testSource],
    ['/virtual/GOAL-SPOT-IMAGE-NO-NODE-PROOF.ts', proofDecl],
    ['/virtual/shims.d.ts', `${bunDecl}\n${osDecl}`],
  ]);

  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
  };

  const host: ts.CompilerHost = {
    getSourceFile: (fileName, languageVersion) => {
      const normalized = fileName.endsWith('GOAL-SPOT-IMAGE-NO-NODE-PROOF.ts')
        ? '/virtual/GOAL-SPOT-IMAGE-NO-NODE-PROOF.ts'
        : fileName;
      const text = files.get(normalized);
      return text !== undefined ? ts.createSourceFile(fileName, text, languageVersion) : undefined;
    },
    writeFile: () => {},
    getDefaultLibFileName: () => 'lib.d.ts',
    useCaseSensitiveFileNames: () => true,
    getCanonicalFileName: (f) => f,
    getCurrentDirectory: () => '/virtual',
    getNewLine: () => '\n',
    fileExists: (f) => files.has(f) || f.endsWith('GOAL-SPOT-IMAGE-NO-NODE-PROOF.ts'),
    readFile: (f) => files.get(f),
    directoryExists: () => true,
    getDirectories: () => [],
  };

  const program = ts.createProgram(
    ['/virtual/shims.d.ts', '/virtual/GOAL-SPOT-IMAGE-NO-NODE-PROOF.ts', '/virtual/spot-image-no-node.test.ts'],
    options,
    host,
  );
  const sf = program.getSourceFile('/virtual/spot-image-no-node.test.ts');
  return program.getSemanticDiagnostics(sf).map((d) => d.code);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-RECOVERY-FD305E36C39A3ABD26F9-3484-PROOF',
    title: 'spot-image-no-node test matches spotNodeProof return type from 5965a99e47b8',
    async run(ctx) {
      const repoRoot = resolve(import.meta.dir, '../../../..');
      const testPath = join(repoRoot, 'src/kit/gate-desk/spot-image-no-node.test.ts');
      const proofPath = join(repoRoot, 'src/ux-sim/sim-world/supervisors/GOAL-SPOT-IMAGE-NO-NODE-PROOF.ts');
      const councilPath = join(repoRoot, 'src/ux-sim/sim-world/supervisors/COUNCIL-MEETS-ON-WHAT-IT-HAS.ts');

      const testSource = readFileSync(testPath, 'utf8');
      const proofSource = readFileSync(proofPath, 'utf8');
      const councilSource = readFileSync(councilPath, 'utf8');

      const currentDiags = checkSpotTestTypes(testSource, proofSource);
      const revertedSource = testSource.replace(
        /expect\(spotNodeProof\(tmpdir\(\)\)\)\.toEqual\(\{[\s\S]*?\}\);/,
        'expect(spotNodeProof(tmpdir())).toEqual({ rejected: true, missing: false, installed: true });',
      );
      const revertedDiags = checkSpotTestTypes(revertedSource, proofSource);
      const councilHasUnknownCast = councilSource.includes('as unknown as { pipeline:');

      ctx.recorder.event('recovery.typecheck', {
        currentDiags,
        revertedDiags,
        councilHasUnknownCast,
      });

      if (currentDiags.length !== 0) {
        return simWorldFailure(
          `spot-image-no-node.test.ts still has TS diagnostics: ${currentDiags.join(',')}`,
          'expected 0 diagnostics',
        );
      }
      if (!revertedDiags.some((c) => c === 2769 || c === 2345)) {
        return simWorldFailure(
          `reverted spot-image-no-node.test.ts did not reproduce type mismatch (TS2769/TS2345): ${revertedDiags.join(',')}`,
          'expected TS2769 or TS2345',
        );
      }
      if (!councilHasUnknownCast) {
        return simWorldFailure(
          'COUNCIL-MEETS-ON-WHAT-IT-HAS.ts missing as unknown as cast',
          'expected as unknown as cast',
        );
      }
      return { ok: true };
    },
  },
];
