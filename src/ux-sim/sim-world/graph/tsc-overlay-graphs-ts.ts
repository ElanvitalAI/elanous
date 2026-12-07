// Evidence for TSC-OVERLAY-GRAPHS-TS (#42913): tsc gate overlay preserves graphs/ sources with zero false-red rejections.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { runGate } from '../../../../scripts/ci-typecheck-changed.js';
import { buildOverlay } from '../../../../scripts/land/tsc-dts-overlay.js';
import { loadTscRadiusPolicy } from '../../../kit/tsc-radius/live.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');

function writeTreeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, body] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, body);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TSC-OVERLAY-GRAPHS-TS',
    title: 'tsc gate overlay preserves graphs/ sources with zero false-red rejections',
    async run(ctx) {
      const tree = join(ctx.universeRoot, `tree-s${ctx.seed}`);
      const cache = join(ctx.universeRoot, `cache-s${ctx.seed}`);
      const dtsDir = join(ctx.universeRoot, `dts-s${ctx.seed}`);
      const rootFile = 'src/resource-ledger/host-registry.test.ts';
      const mirrorGraph = 'graphs/loop-agents/guardian/nodes/codex-mirror.ts';
      const policyAsset = 'graphs/policies/sample.json';

      writeTreeFiles(tree, {
        'tsconfig.json': JSON.stringify({
          compilerOptions: {
            module: 'ESNext',
            moduleResolution: 'bundler',
            strict: true,
            skipLibCheck: true,
            types: [],
            noEmit: true,
            resolveJsonModule: true,
          },
          include: ['src/**/*.ts'],
        }),
        'tsconfig.gate.json': JSON.stringify({
          extends: './tsconfig.json',
          include: ['src/**/*.ts', 'scripts/**/*.ts', 'test/**/*.ts'],
        }),
        'src/shared/facts.ts': 'export const sharedFact: string = "ready";\n',
        [rootFile]: [
          "import { mirrorTarget } from '../../graphs/loop-agents/guardian/nodes/codex-mirror.js';",
          "import policy from '../../graphs/policies/sample.json';",
          'export const checked: string = mirrorTarget;',
          'export const topic: string = policy.topic;',
          '',
        ].join('\n'),
        [mirrorGraph]: [
          "import { sharedFact } from '../../../../src/shared/facts.js';",
          'export const mirrorTarget: string = sharedFact;',
          '',
        ].join('\n'),
        [policyAsset]: '{"topic":"codex-mirror"}\n',
        'graphs/unimported.ts': "const unused: number = 'not a gate root';\nexport {};\n",
      });
      writeTreeFiles(cache, {
        'src/shared/facts.d.ts': 'export declare const sharedFact: string;\n',
      });
      mkdirSync(join(tree, 'node_modules/bun-types'), { recursive: true });
      spawnSync('git', ['init', '-q'], { cwd: tree });
      spawnSync('git', ['add', 'tsconfig.json', 'tsconfig.gate.json', 'src', 'graphs'], { cwd: tree });

      const policy = loadTscRadiusPolicy();
      policy.dts.dir = dtsDir;
      const ov = buildOverlay(
        tree,
        { dir: cache, main: 'main0', kind: 'reuse', extraRoots: [], ms: 0 },
        [rootFile],
        policy,
        { extendsConfig: 'tsconfig.gate.json', sourcePrefixes: ['test/'] },
      );

      const overlayConfig = JSON.parse(readFileSync(join(ov.dir, ov.config), 'utf8')) as { files: string[] };
      const keptMirror = existsSync(join(ov.dir, mirrorGraph));
      const keptPolicy = existsSync(join(ov.dir, policyAsset));
      ctx.recorder.event('overlay.built', {
        files: overlayConfig.files,
        keptMirror,
        keptPolicy,
      });

      if (JSON.stringify(overlayConfig.files) !== JSON.stringify([rootFile])) {
        return { ok: false, diff: `unexpected overlay files: ${JSON.stringify(overlayConfig.files)}`, reason: 'overlay files mismatch' };
      }
      if (!keptMirror || !keptPolicy) {
        return { ok: false, diff: `missing graphs/ in overlay: mirror=${keptMirror} policy=${keptPolicy}`, reason: 'graphs/ sources missing from overlay' };
      }

      const tscScript = join(REPO_ROOT, 'node_modules/typescript/bin/tsc');
      const runOverlayTsc = () => spawnSync(process.execPath, [tscScript, '--noEmit', '-p', ov.config], { cwd: ov.dir, encoding: 'utf8' });

      let gateExit: number | null = null;
      const gateLogs: string[] = [];
      const gateErrors: string[] = [];
      runGate({
        cwd: tree,
        changedTsFiles: () => ({ files: new Set([rootFile]), base: 'base0', baseSource: 'sim' }),
        requiredExportFields: () => ({ fields: [], removedSymbols: [], parameterIncreases: [] }),
        literalUnionMembers: () => ({ additions: [] }),
        affectedRoots: () => ({ roots: new Set([rootFile]) }),
        resolveTscScript: () => tscScript,
        runTscCmd: () => {
          const r = runOverlayTsc();
          const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
          return { ran: r.status === 0 || r.status === 2, out, exitCode: r.status ?? undefined };
        },
        log: (msg) => gateLogs.push(msg),
        warn: (msg) => gateLogs.push(msg),
        error: (msg) => gateErrors.push(msg),
        exit: ((code: number) => { gateExit = code; }) as never,
      });

      const falseRedRejections = gateExit === null ? 0 : 1;
      ctx.recorder.event('gate.green', { falseRedRejections, errors: gateErrors.length });
      if (falseRedRejections !== 0 || gateErrors.length > 0) {
        return { ok: false, diff: `false-red gate rejection: ${gateErrors.join(' | ')}`, reason: 'false-red rejection in gate' };
      }

      // Real typechecking check: mutating the imported graphs/ source must surface TS2322 through the overlay and gate.
      writeFileSync(join(tree, mirrorGraph), 'export const mirrorTarget: number = 42;\n');
      let brokenExit: number | null = null;
      const brokenErrors: string[] = [];
      runGate({
        cwd: tree,
        changedTsFiles: () => ({ files: new Set([rootFile]), base: 'base0', baseSource: 'sim' }),
        requiredExportFields: () => ({ fields: [], removedSymbols: [], parameterIncreases: [] }),
        literalUnionMembers: () => ({ additions: [] }),
        affectedRoots: () => ({ roots: new Set([rootFile]) }),
        resolveTscScript: () => tscScript,
        runTscCmd: () => {
          const r = runOverlayTsc();
          const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
          return { ran: r.status === 0 || r.status === 2, out, exitCode: r.status ?? undefined };
        },
        log: () => {},
        warn: () => {},
        error: (msg) => brokenErrors.push(msg),
        exit: ((code: number) => { brokenExit = code; }) as never,
      });

      const caughtRealError = brokenExit === 1 && brokenErrors.some((line) => line.includes('TS2322'));
      ctx.recorder.event('gate.broken-graph-caught', { brokenExit, caughtRealError });
      ctx.recorder.event('simkit.metric', {
        tasks: 1,
        completed: 1,
        hints: 0,
        calls: 2,
        falseRedRejections,
      });
      if (!caughtRealError) {
        return { ok: false, diff: `imported graphs/ type error was not caught: exit=${String(brokenExit)} errors=${brokenErrors.join(' | ')}`, reason: 'graphs/ source not actually checked' };
      }

      return { ok: true };
    },
  },
];
