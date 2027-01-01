// The reported PWA path is a synthetic fixture, not a file in the checkout.
// Exercise the real changed-type gate and compiler against both versions of that fixture.
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { requiredExportFieldsInChanges, runGate, runTsc } from '../../../../scripts/ci-typecheck-changed.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const tsc = resolve(import.meta.dir, '../../../../node_modules/typescript/bin/tsc');
const model = 'src/worker/fleet-pool.ts';
const importer = 'apps/pwa/src/consumer.ts';
const unrelated = 'apps/pwa/src/unrelated.ts';
const legacy = "export type BodyKind = 'pod' | 'hand-tab';\n";
const widened = "export type BodyKind = 'pod' | 'hand-tab' | 'gate';\n";
const consumer = (gate: string) => "import type { BodyKind } from '../../../src/worker/fleet-pool.js';\n"
  + `const counts = { pod: 0, 'hand-tab': 0${gate} };\n`
  + 'export const count = (kind: BodyKind) => counts[kind];\n';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-67BB5124A3CA914B0A6CA444-PROOF',
  title: 'PWA importer type check preserves unrelated changes',
  async run(ctx) {
    const cwd = join(ctx.universeRoot, 'pwa-check');
    const put = (path: string, text: string) => {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), text);
    };
    mkdirSync(join(cwd, 'node_modules/bun-types'), { recursive: true });
    mkdirSync(join(cwd, 'apps/pwa/node_modules'), { recursive: true });
    put(model, widened);
    put(importer, consumer(', gate: 0'));
    put(unrelated, "export const unrelatedChange = 'keep me';\n");
    for (const file of ['tsconfig.gate.json', 'tsconfig.pwa-env.json', 'apps/pwa/tsconfig.json']) {
      put(file, '{"compilerOptions":{"strict":true,"types":[],"noEmit":true},"include":["src"]}\n');
    }
    const check = () => {
      const errors: string[] = [], logs: string[] = [], exits: number[] = [];
      runGate({
        cwd, env: {},
        changedTsFiles: () => ({ files: new Set([model]), base: 'base', baseSource: 'sim' }),
        requiredExportFields: () => requiredExportFieldsInChanges(new Set([model]), 'base', { fields: [] },
          () => ({ ok: true, out: legacy }), (path) => readFileSync(join(cwd, path), 'utf8')),
        literalUnionMembers: () => ({ additions: [], removals: [] }),
        resolveTscScript: () => tsc,
        runTscCmd: command => runTsc(command, ((cmd, options) => execSync(cmd, { ...options, cwd })) as typeof execSync),
        readBaselineDiagnostics: () => ({ diagnostics: [] }),
        log: message => logs.push(message), warn: message => logs.push(message), error: message => errors.push(message),
        exit: ((code: number) => { exits.push(code); return undefined as never; }) as never,
      });
      return { errors, logs, exits };
    };
    const fixed = check();
    ctx.recorder.event('pwa.fixed', fixed);
    if (fixed.exits.length !== 0 || fixed.errors.length !== 0 || !fixed.logs.some(line => line.includes('PASS — No new type errors'))) {
      return simWorldFailure(`fixed PWA importer did not pass: ${JSON.stringify(fixed)}`);
    }
    if (readFileSync(join(cwd, unrelated), 'utf8') !== "export const unrelatedChange = 'keep me';\n") {
      return simWorldFailure('unrelated PWA change was altered');
    }
    put(importer, consumer(''));
    const broken = check();
    ctx.recorder.event('pwa.broken', broken);
    if (JSON.stringify(broken.exits) !== '[1]' || !broken.errors.some(line => line.includes('apps/pwa/src/consumer.ts(3,42): error TS7053'))) {
      return simWorldFailure(`gate did not detect the named regression: ${JSON.stringify(broken)}`);
    }
    return { ok: true };
  },
}];
