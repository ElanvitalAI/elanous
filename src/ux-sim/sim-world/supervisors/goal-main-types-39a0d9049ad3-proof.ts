// GOAL-MAIN-TYPES-39A0D9049AD3-PROOF — rail-caller-failure.test.ts registers shadow rail via legacy schedule and passes tsgo without TS2345.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { registerTriggerCommands } from '../../../loops/trigger-cli.js';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const TEST_FILE = 'src/loops/rail-caller-failure.test.ts';
const REGISTRY_FILE = 'src/loops/trigger-registry.ts';
const FORBIDDEN = /\bas\s+unknown\s+as\b|@ts-ignore|@ts-expect-error|@ts-nocheck|\bany\b/u;
const REQUIRED_STAGE_SIGNATURE = /export\s+function\s+setTriggerStage\s*\(\s*db:\s*Database\s*,\s*graphId:\s*string\s*,\s*stage:\s*'live'\s*\|\s*'retired'/u;

function checkProductTypeAndTestText(): string | null {
  let registryText: string;
  try {
    registryText = readFileSync(join(REPO_ROOT, REGISTRY_FILE), 'utf8');
  } catch {
    return `could not read ${REGISTRY_FILE}`;
  }
  if (!REQUIRED_STAGE_SIGNATURE.test(registryText)) {
    return `${REGISTRY_FILE} must keep setTriggerStage restricted to 'live' | 'retired'`;
  }

  let testText: string;
  try {
    testText = readFileSync(join(REPO_ROOT, TEST_FILE), 'utf8');
  } catch {
    return `could not read ${TEST_FILE}`;
  }
  if (FORBIDDEN.test(testText)) {
    return `${TEST_FILE} contains a forbidden type-escape token (any / as unknown as / @ts-ignore / @ts-expect-error / @ts-nocheck)`;
  }
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-39A0D9049AD3-PROOF',
    title: 'Shadow rail registers via legacy schedule and passes tsgo without TS2345',
    async run(ctx) {
      // 1 · Verify the product contract was not weakened and no type-escape tokens were added.
      const contractProblem = checkProductTypeAndTestText();
      ctx.recorder.event('main-types.contract', { file: REGISTRY_FILE, ok: contractProblem === null });
      if (contractProblem !== null) {
        return simWorldFailure(contractProblem, 'weakened-product-type-or-escape');
      }

      // 2 · Run the repository compiler (tsgo) with the repository tsconfig over src/loops/rail-caller-failure.test.ts.
      mkdirSync(ctx.universeRoot, { recursive: true });
      const project = join(ctx.universeRoot, 'tsconfig.goal-main-types-39a0d9049ad3.json');
      const config = {
        extends: join(REPO_ROOT, 'tsconfig.json'),
        compilerOptions: {
          typeRoots: [join(REPO_ROOT, 'node_modules/@types'), join(REPO_ROOT, 'node_modules')],
        },
        include: [],
        files: [join(REPO_ROOT, TEST_FILE)],
      };
      writeFileSync(project, JSON.stringify(config));
      const tsgo = join(REPO_ROOT, 'node_modules', '.bin', 'tsgo');
      if (!existsSync(tsgo)) {
        return simWorldFailure(`the repository compiler is missing: ${tsgo}`, 'compiler-missing');
      }
      const result = spawnSync(tsgo, ['--project', project, '--noEmit', '--pretty', 'false'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 120000,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (result.error || result.signal || result.status === null) {
        return simWorldFailure(
          `compiler did not complete: ${result.error?.message ?? result.signal ?? 'unknown'}`,
          'compiler-did-not-complete',
        );
      }
      const output = String(result.stdout ?? '') + String(result.stderr ?? '');
      const lines = output.split(/\r?\n/u).filter((line) => line.includes('error TS'));
      const ours = lines.filter((line) => line.startsWith(`${TEST_FILE}(`));
      const theirs = lines.filter((line) => !line.startsWith(`${TEST_FILE}(`));
      ctx.recorder.event('main-types.typecheck', {
        status: result.status,
        ours: ours.length,
        theirs: theirs.length,
        output: ours.slice(0, 5).join(' | ').slice(0, 2000),
      });
      if (ours.length !== 0) {
        return simWorldFailure(
          `repository compiler reported diagnostics in ${TEST_FILE}: ${ours.slice(0, 3).join(' | ')}`,
          'compiler-reported-diagnostics',
        );
      }

      // 3 · Drive the real trigger registration + release-caller emit path in ctx.universeRoot.
      const stateRoot = join(ctx.universeRoot, 'state');
      mkdirSync(stateRoot, { recursive: true });
      const now = new Date('2026-12-23T00:00:00.000Z');
      const db = openTriggerRegistry(stateRoot, REPO_ROOT);
      const attempts: string[] = [];
      const previousExitCode = process.exitCode;
      try {
        const decl = readTriggerDecl('graphs/ops/rail.yaml', REPO_ROOT);
        const registered = registerTrigger(
          db,
          { ...decl, legacy: { kind: 'schedule', id: 'old-rail' } },
          { now: new Date(+now - 1000), packageRoot: REPO_ROOT },
        );
        if (registered.row.stage !== 'shadow') {
          return simWorldFailure(
            `expected shadow stage after legacy registration, observed ${registered.row.stage}`,
            'unexpected-stage',
          );
        }
        const program = new Command().exitOverride();
        registerTriggerCommands(program.command('loop'), {
          root: REPO_ROOT,
          stateRoot,
          now: () => now,
          probes: { ...defaultConditionProbes(), now: () => now },
          hqGate: null,
          isolate: null,
          runGraph: async (_decl, _input, runId) => {
            attempts.push(runId);
            return { status: 'done', runId };
          },
        });
        await program.parseAsync(
          ['loop', 'trigger', 'emit', 'rail.now', '--data', 'actor=REL', 'caller=release-graph-exec', 'why=shadow', 'hosts=host-a', '--json'],
          { from: 'user' },
        );
        const emitExitCode = process.exitCode;
        const eventsFileExists = existsSync(join(stateRoot, 'loops', 'trigger-events.jsonl'));
        ctx.recorder.event('main-types.shadow-rail', {
          stage: registered.row.stage,
          emitExitCode,
          attempts: attempts.length,
          eventsFileExists,
        });
        if (emitExitCode !== 1 || attempts.length !== 0 || eventsFileExists) {
          return simWorldFailure(
            `expected shadow rail refusal (exitCode=1, attempts=0, eventsFileExists=false), observed ${JSON.stringify({ emitExitCode, attempts: attempts.length, eventsFileExists })}`,
            'shadow-rail-not-refused',
          );
        }
      } finally {
        process.exitCode = previousExitCode ?? 0;
        db.close();
      }

      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 1 });
      return { ok: true };
    },
  },
];
