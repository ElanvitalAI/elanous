import { expect, test } from 'bun:test';
import { unansweringHosts, HEAD_MOVE_BY } from './finisher-desk.js';
import type { Job } from '../kit/gate-desk/index.js';
import ts from 'typescript';
import { resolve } from 'node:path';

test('gate desk live exports the pregate delta link type used by the land simulation', () => {
  const file = resolve(import.meta.dir, '../kit/gate-desk/live.ts');
  const program = ts.createProgram([file], { noEmit: true, noResolve: true, skipLibCheck: true });
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(file)!;
  const module = checker.getSymbolAtLocation(source)!;
  expect(checker.getExportsOfModule(module).map(symbol => symbol.name)).toContain('PregateDeltaLink');
});

test('the real land simulation can import the pregate delta type', () => {
  const consumer = resolve(import.meta.dir, '../ux-sim/sim-world/land/tests-beside-end-in-time.ts');
  const live = resolve(import.meta.dir, '../kit/gate-desk/live.ts');
  const options: ts.CompilerOptions = { noEmit: true, skipLibCheck: true, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
  const diagnostics = (removeExport: boolean) => {
    const host = ts.createCompilerHost(options);
    host.resolveModuleNames = (names, containingFile) => names.map(name => {
      if (containingFile === consumer && name === '../../../kit/gate-desk/live.js') return { resolvedFileName: live, extension: ts.Extension.Ts };
      if (containingFile === live && name === '../../cli/receipt-delta.js') return { resolvedFileName: resolve(import.meta.dir, '../cli/receipt-delta.ts'), extension: ts.Extension.Ts };
      return undefined;
    });
    const readFile = host.readFile.bind(host);
    host.readFile = file => {
      const text = readFile(file);
      return removeExport && file === live ? text?.replace("export type { PregateDeltaLink } from '../../cli/receipt-delta.js';", '') : text;
    };
    const program = ts.createProgram([consumer, live], options, host);
    return program.getSemanticDiagnostics(program.getSourceFile(consumer)!).filter(d => d.code === 2459 && ts.flattenDiagnosticMessageText(d.messageText, ' ').includes('PregateDeltaLink')).map(d => d.code);
  };
  expect(diagnostics(false)).toEqual([]);
  expect(diagnostics(true)).toEqual([2459]);
});

const row = (host: string, at: string, unanswered = false): Job => ({ schema: 1, key: host + at, kind: 'offload-run', by: HEAD_MOVE_BY, params: {}, status: 'done', attempt: 1, submittedAt: at, queuedAt: at, updatedAt: at, endedAt: at, host, result: unanswered ? { rc: 0, disposition: 'no-brain-road' } : { rc: 0 } });
test('latest unanswered result wins over prior answers and expires at its end time', () => {
  const jobs = [row('a', '2026-01-01T00:00:00Z'), row('a', '2026-01-01T00:01:00Z'), row('a', '2026-01-01T00:02:00Z', true), row('b', '2026-01-01T00:03:00Z', true), row('b', '2026-01-01T00:04:00Z')];
  expect(unansweringHosts(jobs, Date.parse('2026-01-01T00:02:00Z'))).toEqual(['a']);
  expect(unansweringHosts(jobs, Date.parse('2026-01-01T00:02:00.001Z'))).toEqual([]);
  expect(unansweringHosts([...jobs].reverse(), 0)).toEqual(['a']);
  expect(unansweringHosts([], 0)).toEqual([]);
});
