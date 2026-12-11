import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { selectPregateDelta } from '../../../cli/receipt-cli.js';
import { defaultLandDeps } from '../../../cli/land-graph-cli.js';
import { gitAt } from '../../../git-fs/smart-run.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import { runPregateLightJob, type ExecOutcome } from '../../../kit/gate-desk/live.js';
import { pregateLaneDir } from '../../../kit/receipt/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RECEIPT-DELTA-CHAIN',
  title: 'Gate desk measures the own-diff delta and land verifies the parent GREEN',
  async run(ctx) {
    const config = join(ctx.universeRoot, 'config');
    const repo = join(ctx.universeRoot, 'repo');
    const seatState = join(ctx.universeRoot, 'seat');
    const stateRoot = join(ctx.universeRoot, 'state');
    mkdirSync(repo, { recursive: true });
    mkdirSync(config, { recursive: true });
    const git = gitAt(repo);
    function g(...args: string[]) {
      const result = git(args);
      if (result.status !== 0) throw new Error(result.stderr);
      return result.stdout.trim();
    }
    function put(file: string, contents: string) {
      const path = join(repo, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, contents);
      g('add', file);
    }
    function commit(message: string) {
      g('commit', '-qm', message);
      return g('rev-parse', 'HEAD');
    }
    g('init', '-qb', 'main');
    g('config', 'user.name', 'Sim');
    g('config', 'user.email', 'sim@example.invalid');
    g('config', 'commit.gpgsign', 'false');
    put('src/core.ts', 'export function core(): number { return 0; }\n');
    put('src/wrapper.ts', 'import { core } from "./core";\nexport const wrapped = (): number => core();\n');
    put('src/wrapper.test.ts', 'import { expect, test } from "bun:test";\nimport { wrapped } from "./wrapper";\ntest("wrapper", () => expect(wrapped()).toBeGreaterThanOrEqual(0));\n');
    // The synthetic backend checks the actual pinned TypeScript program and
    // records the requested comparison base for the scene to inspect.
    put('scripts/ci-typecheck-changed.ts', `
      const base = process.env.TSC_BASE_REF!;
      await Bun.write('tested-base', base);
      const tsc = Bun.spawnSync(['bun', ${JSON.stringify(resolve(import.meta.dir, '../../../../node_modules/typescript/bin/tsc'))},
        '--noEmit', '--skipLibCheck', '--target', 'es2022', '--moduleResolution', 'bundler', '--module', 'esnext', 'src/wrapper.ts']);
      process.exit(tsc.exitCode);
    `);
    put('src/core.test.ts', 'import "./core";\nimport { test } from "bun:test";\ntest("core", () => {});\n');
    put('package.json', JSON.stringify({ scripts: { 'test:deterministic': 'bun test' } }));
    put('ratchet.test.ts', 'import { test } from "bun:test";\ntest("fixture ratchet", () => {});\n');
    commit('base');
    g('update-ref', 'refs/remotes/origin/main', 'HEAD');
    g('checkout', '-qb', 'change');
    put('src/core.ts', 'export function core(): number { return 1; }\n');
    const parent = commit('initial change');
    put('src/core.ts', 'export function core(): number { return 2; }\n');
    const child = commit('adjust change');
    put('src/core.ts', 'export function core(): number | string { return 3; }\n');
    const typeError = commit('change a signature used by an unchanged importer');
    g('checkout', '-q', '--detach', child);
    put('src/core.ts', 'export function core(): number { return -1; }\n');
    const focusedError = commit('break a transitive focused test');
    g('checkout', '-q', '--detach', child);
    put('src/core.ts', 'export function core(): number { return 4; }\nexport const later = (path: string) => import(path);\n');
    const dynamic = commit('require full scope for a computed import');
    g('checkout', '-q', '--detach', child);
    put('graphs/policy.yaml', 'schema: 1\n');
    const policy = commit('policy change');

    const scanner = join(repo, 'src/self-implement/pwa-import-graph.ts');
    mkdirSync(dirname(scanner), { recursive: true });
    symlinkSync(resolve(import.meta.dir, '../../../self-implement/pwa-import-graph.ts'), scanner);
    const pr = 1;
    const host = 'sim';
    const green = pregateLaneDir('PREGATE-GREEN', seatState);
    const lane = (head: string) => join(green, `${pr}-${head.slice(0, 12)}-${host}`);
    const at = new Date(0).toISOString();
    const gate = (head: string) => runPregateLightJob({
      schema: 1, status: 'running', submittedAt: at, queuedAt: at, updatedAt: at,
      key: `pregate-light-${head}`, kind: 'pregate-light', by: 'sim', params: { pr: String(pr), head }, host, attempt: 1,
    } as Job, {
      stateRoot, seatState, timeoutMs: 60_000,
      ratchet: { tests: ['ratchet.test.ts'], timeoutSec: 30 },
      ensureCommit: () => ({ ok: true }),
      delta: (n, h) => selectPregateDelta(repo, seatState, n, h),
      runRemote: (h, script) => {
        g('checkout', '-q', '--detach', h);
        const result = spawnSync(process.execPath, ['-e', script], { cwd: repo, encoding: 'utf8' });
        return { kind: 'done', rc: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
      },
    });
    const rc = (result: ExecOutcome) => 'rc' in result ? result.rc : null;
    const full = gate(parent);
    const increment = gate(child);
    const deltaBase = readFileSync(join(repo, 'tested-base'), 'utf8');
    const typeRed = gate(typeError);
    const focusedRed = gate(focusedError);
    const dynamicFull = gate(dynamic);
    const edge = gate(policy);
    if (rc(full) !== 0 || rc(increment) !== 0 || rc(edge) !== 0 || rc(dynamicFull) !== 0 ||
        rc(typeRed) !== 1 || rc(focusedRed) !== 1) {
      return { ok: false, diff: JSON.stringify({ full, increment, edge, typeRed, focusedRed, dynamicFull }) };
    }
    const readRed = (head: string) => JSON.parse(readFileSync(join(
      pregateLaneDir('PREGATE-RED', seatState), `${pr}-${head.slice(0, 12)}-${host}`, 'receipt.json',
    ), 'utf8'));
    const typeFailure = readRed(typeError);
    const focusedFailure = readRed(focusedError);
    const dynamicReceipt = JSON.parse(readFileSync(join(lane(dynamic), 'receipt.json'), 'utf8'));
    const delta = JSON.parse(readFileSync(join(lane(child), 'receipt.json'), 'utf8'));
    const ordinary = JSON.parse(readFileSync(join(lane(policy), 'receipt.json'), 'utf8'));
    writeFileSync(join(config, 'config.json'), JSON.stringify({ land: { graph: { repo } } }));
    const saved = { ...process.env };
    process.env.ELANOUS_SEAT_STATE = seatState;
    delete process.env.ELANOUS_PREGATE_GREEN_DIR;
    delete process.env.ELANOUS_HQ_ROOT;
    setElanousConfigDir(config);
    try {
      const land = defaultLandDeps({ stateRoot });
      const accepted = land.receipt(pr, child);
      writeFileSync(join(lane(parent), 'receipt.json'), '{}\n');
      const broken = land.receipt(pr, child);
      const observed = { typeFailure: typeFailure.failure, focusedFailure: focusedFailure.failure, dynamicDelta: dynamicReceipt.delta, delta: delta.delta, deltaBase, focused: delta.focused, steps: delta.steps, accepted: accepted?.head, broken: broken?.head };
      ctx.recorder.event('receipt.delta', observed);
      const ok = delta.delta?.parentHead === parent && deltaBase === parent && delta.focused.includes('src/wrapper.test.ts') &&
        delta.steps.map((s: { name: string }) => s.name).join(',') === 'diff-check,focused,changed-tsc' &&
        ordinary.delta === undefined && ordinary.steps.some((s: { name: string }) => s.name === 'ratchet') &&
        typeFailure.delta && typeFailure.failure === 'changed-tsc' &&
        focusedFailure.delta && focusedFailure.failure === 'focused' &&
        dynamicReceipt.delta === undefined && dynamicReceipt.steps.some((s: { name: string }) => s.name === 'ratchet') &&
        accepted?.head === child && accepted.dir === lane(child) && !broken;
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
    } finally {
      resetElanousConfigDir();
      for (const key of ['ELANOUS_SEAT_STATE', 'ELANOUS_PREGATE_GREEN_DIR', 'ELANOUS_HQ_ROOT']) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    }
  },
}];
