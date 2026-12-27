import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { readLandTickSnapshot } from '../../../cli/land-graph-cli.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FORBIDDEN_SUPPRESSIONS = [/\bas\s+any\b/, /:\s*any\b/, /\bas\s+unknown\s+as\b/, /@ts-ignore\b/, /@ts-expect-error\b/];

function findSpan(source: ts.SourceFile, startMarker: string, endMarker: string, label: string): [number, number] | string {
  const start = source.text.indexOf(startMarker);
  if (start < 0) return `missing start marker for ${label}`;
  const end = source.text.indexOf(endMarker, start);
  if (end < 0) return `missing end marker for ${label}`;
  return [start, end];
}

// Evidence only: this scene does not fix or establish the absence of Main's type errors.
// It checks selected spans, not whole files or the project, with a restricted import
// host and TS2307, TS2580 and TS2304 excluded. The runtime checks use fake devices.
// A green result is not a full typecheck or a green landing/review receipt.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-6730D6C4671B-PROOF',
  title: 'Evidence only: selected landing snapshot and queue spans and fake-device smoke checks',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const cliRel = 'src/cli/land-graph-cli.ts';
    const queueRel = 'src/land-graph/train/queue.ts';
    const cliFile = resolve(repo, cliRel);
    const queueFile = resolve(repo, queueRel);
    const allowedImports = new Map<string, string>([
      ['../land-graph/land-repo.js', resolve(repo, 'src/land-graph/land-repo.ts')],
      ['../kit/gh-governor/open-pr-snapshot.js', resolve(repo, 'src/kit/gh-governor/open-pr-snapshot.ts')],
      ['./plan.js', resolve(repo, 'src/land-graph/train/plan.ts')],
      ['./regate-repair.js', resolve(repo, 'src/land-graph/train/regate-repair.ts')],
    ]);

    const options: ts.CompilerOptions = {
      noEmit: true,
      strict: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      skipLibCheck: true,
      types: [],
    };
    const host = ts.createCompilerHost(options);
    host.resolveModuleNames = (names) => names.map((name) => {
      const hit = allowedImports.get(name);
      return hit ? { resolvedFileName: hit, isExternalLibraryImport: false, extension: ts.Extension.Ts } : undefined;
    });
    const program = ts.createProgram([cliFile, queueFile], options, host);

    const spans: Array<{ rel: string; file: string; startMarker: string; endMarker: string }> = [
      {
        rel: cliRel,
        file: cliFile,
        startMarker: 'let gitSnapshot: LocalGitLatestState | null = null;',
        endMarker: 'return { prs: markPrListComplete',
      },
      {
        rel: queueRel,
        file: queueFile,
        startMarker: 'class SingleReads {',
        endMarker: 'const singleReads = new WeakMap',
      },
    ];

    const diagnostics: string[] = [];
    for (const target of spans) {
      const sf = program.getSourceFile(target.file);
      if (!sf) return simWorldFailure(`could not parse ${target.rel}`);
      const bounds = findSpan(sf, target.startMarker, target.endMarker, target.rel);
      if (typeof bounds === 'string') return simWorldFailure(bounds);
      const [start, end] = bounds;
      const slice = sf.text.slice(start, end);
      for (const pattern of FORBIDDEN_SUPPRESSIONS) {
        if (pattern.test(slice)) {
          return simWorldFailure(`forbidden type suppression ${pattern} found in ${target.rel}`);
        }
      }
      const found = program.getSemanticDiagnostics(sf)
        .filter((d) => d.start !== undefined && d.start >= start && d.start <= end && d.code !== 2307 && d.code !== 2580 && d.code !== 2304)
        .map((d) => {
          const { line } = sf.getLineAndCharacterOfPosition(d.start!);
          return `${target.rel}:${line + 1}: error TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`;
        });
      ctx.recorder.event('typecheck', { file: target.rel, count: found.length });
      diagnostics.push(...found);
    }
    if (diagnostics.length !== 0) return simWorldFailure(diagnostics.join(' | '));

    mkdirSync(ctx.universeRoot, { recursive: true });
    const snapshot = readLandTickSnapshot(
      ctx.universeRoot,
      {},
      { root: ctx.universeRoot, slug: null },
      { copyMaxAgeSec: 60, readPrs: () => [], git: () => ({ status: 1, stdout: '', stderr: 'offline' }) },
    );
    if (snapshot.prs.length !== 0 || snapshot.complete !== true || snapshot.repo !== ctx.universeRoot) {
      return simWorldFailure(`unexpected snapshot: prs=${snapshot.prs.length} complete=${snapshot.complete}`);
    }
    ctx.recorder.event('snapshot.checked', { prs: snapshot.prs.length, complete: snapshot.complete });

    const rows: QueueLine[] = [{ pr: 101, note: 'expired; read unknown' }];
    const resolvedPrs: number[] = [];
    const starts: number[] = [];
    const policy = parseLandTrainPolicy(readFileSync(join(repo, 'graphs/policies/land-train.yaml'), 'utf8'));
    await serveQueue({
      queue: {
        read: () => rows.slice(),
        take: (prs) => {
          for (let i = rows.length - 1; i >= 0; i--) {
            if (prs.includes(rows[i]!.pr)) rows.splice(i, 1);
          }
        },
        requeue: (more) => { rows.unshift(...more); },
      },
      resolve: async (prs) => {
        resolvedPrs.push(...prs);
        return {
          cars: prs.map((pr) => ({
            pr,
            head: 'a'.repeat(40),
            files: ['a.ts'],
            changedLines: 1,
            priorRefusals: 0,
            receipt: 'green',
          })),
          skipped: [],
        };
      },
      runTrain: async (cars) => {
        starts.push(...cars.map((c) => c.pr));
        return { ...emptyTrainResult(), status: 'done' };
      },
      ledger: () => {},
      wait: async () => {},
      stop: () => true,
    }, policy);
    if (rows.length !== 0 || resolvedPrs.join(',') !== '101' || starts.join(',') !== '101') {
      return simWorldFailure(`queue result: rows=${rows.length} resolved=${resolvedPrs.join(',')} starts=${starts.join(',')}`);
    }
    ctx.recorder.event('queue.single-reads', { resolved: resolvedPrs, starts });
    return { ok: true };
  },
}];
