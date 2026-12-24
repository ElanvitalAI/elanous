import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { leverFailsInRow, leverLogPath } from '../../../kit/elan-organ/lever-pulls.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const base = 'e9a091a09ea598b289be35ae8299a844070e29ef';
const paths = ['src/agent-mission/driver.ts', 'src/agent-substrate/self-review-cli.ts', 'src/kit/elan-organ/lever-pulls.ts'];

// Extract the actual declarations and statements, leaving their source text unchanged. The small
// surrounding harness supplies only the external types needed to compile these boundaries.
function check(root: string, label: string, sources: string[]): number[] {
  const [driver, review, lever] = sources as [string, string, string];
  const mission = driver.match(/export interface AgentMissionDeps extends MissionCommandDeps \{[\s\S]*?\n\}/)?.[0];
  const reviewSig = review.match(/export function prNewTests\([^\n]+/ )?.[0];
  const rows = lever.match(/  (?:let lastPulled = -1;[\s\S]*?const failed = rows\.slice\(lastPulled \+ 1\);|const failed = rows\.slice\(rows\.findLastIndex[^\n]+;)/)?.[0];
  if (!mission || !reviewSig || !rows) throw new Error('Affected source boundary missing');
  // Resolve imported types without bringing the entire repository into this focused program.
  const missionBody = mission.replace(/import\('\.\/codex-cli-home\.js'\)\.LiveCodexHomePorts/g, '{}');
  const names = [...missionBody.matchAll(/typeof (\w+)/g)].map(m => m[1]!);
  const prelude = `interface MissionCommandDeps {}\ntype StartOpts = {}; type PtyHandle = {}; type StreamLLMFn = {}; type FallbackStep = {}; type RuntimeFallbackContext = {}; type SessionEventInput = {}; type ExternalEventInput = {}; type HandoffOperations = {}; type PluginDeps = {}; type ResourceLadderDeps = {}; type MissionWorkerEventSink = {}; type MissionWorkerRegistryPort = {};\n${[...new Set(names)].map(n => `declare const ${n}: (...args: any[]) => any;`).join('\n')}\n`;
  const sig = reviewSig.replace(/\{\s*$/, '{ return []; }');
  const file = join(root, `${label}.ts`);
  writeFileSync(file, `${prelude}\n${missionBody}\ntype GitRun = (...args: any[]) => any;\n${sig}\ndeclare const git: GitRun; declare const baseRef: string | undefined;\nprNewTests(git, 'head', baseRef, []);\nconst rows: { result: string }[] = [];\n${rows}\nvoid failed;\n`);
  const program = ts.createProgram([file], { strict: true, noEmit: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, types: ['bun-types'] });
  return ts.getPreEmitDiagnostics(program).filter(d => d.file?.fileName === file).map(d => d.code).sort((a, b) => a - b);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CLEAR-TYPECHECK-E9A091A09EA5-PROOF',
  title: 'Pinned TypeScript findings remain repaired',
  async run(ctx) {
    symlinkSync(join(repo, 'node_modules'), join(ctx.universeRoot, 'node_modules'), 'dir');
    const old = paths.map(path => execFileSync('git', ['show', `${base}:${path}`], { cwd: repo, encoding: 'utf8' }));
    const current = paths.map(path => readFileSync(join(repo, path), 'utf8'));
    const before = check(ctx.universeRoot, 'before', old);
    const after = check(ctx.universeRoot, 'after', current);
    const path = leverLogPath(ctx.universeRoot, 'TC');
    mkdirSync(join(ctx.universeRoot, 'elan', 'rx-levers'), { recursive: true });
    writeFileSync(path, [
      '{"at":"2026-01-01T00:00:00Z","rx":"jam","lever":"retry","result":"failed"}',
      '{"at":"2026-01-01T00:01:00Z","rx":"jam","lever":"retry","result":"pulled"}',
      '{"at":"2026-01-01T00:02:00Z","rx":"jam","lever":"retry","result":"failed"}',
      'broken',
    ].join('\n'));
    const observed = leverFailsInRow(ctx.universeRoot, 'TC', 'retry', rx => rx === 'jam');
    ctx.recorder.event('typecheck.finding', { before, after, observed });
    return JSON.stringify(before) === JSON.stringify([2300, 2300, 2345, 2550, 7006]) && after.length === 0 && observed.n === 1 && observed.lastAt === '2026-01-01T00:02:00Z'
      ? { ok: true } : { ok: false, reason: 'Pinned typecheck findings or repaired behavior differ', diff: JSON.stringify({ before, after, observed }) };
  },
}];
