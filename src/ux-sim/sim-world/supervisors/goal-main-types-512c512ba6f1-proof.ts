// GOAL-MAIN-TYPES-512C512BA6F1-PROOF — Both compilers and the real work-part scenes.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as chatScenarios } from '../desktop/work-part-chat.js';
import { simWorldScenarios as screenScenarios } from '../desktop/work-part-screen.js';

const root = resolve(import.meta.dir, '../../../..');
const files = [
  'src/ux-sim/sim-world/desktop/work-part-chat.ts',
  'src/ux-sim/sim-world/desktop/work-part-screen.ts',
];
const TARGET_ERRORS = ['TS2769', 'TS5097', 'TS2322'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-512C512BA6F1-PROOF',
  title: 'Work part scenes typecheck and drive their real paths',
  async run(ctx) {
    const project = join(ctx.universeRoot, 'work-part-tsconfig.json');
    writeFileSync(project, JSON.stringify({
      extends: join(root, 'tsconfig.json'),
      compilerOptions: { noEmit: true, typeRoots: [join(root, 'node_modules/@types'), join(root, 'node_modules')] },
      include: [],
      files: files.map(file => join(root, file)),
    }));
    const check = spawnSync(join(root, 'node_modules/.bin/tsgo'), ['--project', project, '--pretty', 'false'], {
      cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024,
    });
    if (check.error || check.signal || check.status !== 0) {
      return simWorldFailure(`Work part compiler failed: ${check.error?.message ?? check.signal ?? check.status} ${(check.stdout + check.stderr).trim()}`, 'work-part-typecheck');
    }
    for (const [name, scenarios] of [['WORK-PART-CHAT', chatScenarios], ['WORK-PART-SCREEN', screenScenarios]] as const) {
      if (scenarios.length !== 1 || scenarios[0]?.id !== name) return simWorldFailure(`Expected one ${name} scenario`, 'missing-work-part-scene');
      const universeRoot = join(ctx.universeRoot, name);
      mkdirSync(universeRoot, { recursive: true });
      const result = await scenarios[0].run({ ...ctx, universeRoot });
      if (!result.ok) return result;
    }
    const configPath = join(ctx.universeRoot, 'main-types-512c512ba6f1.json');
    writeFileSync(configPath, JSON.stringify({
      compilerOptions: {
        target: 'ES2022', lib: ['DOM', 'DOM.Iterable', 'ESNext'], strict: true, noEmit: true,
        skipLibCheck: true, module: 'ESNext', moduleResolution: 'bundler', jsx: 'preserve',
        baseUrl: root,
        typeRoots: [join(root, 'node_modules/@types'), join(root, 'node_modules'), join(root, 'apps/pwa/node_modules/@types')],
        types: ['bun-types', 'node', 'react', 'react-dom', 'react-test-renderer', 'jsdom'],
        paths: { '@/*': ['apps/pwa/src/*'] },
      },
      include: [...files.map(file => join(root, file)), join(root, 'apps/pwa/src/policy-pack-modules.ts')],
    }));
    const target = spawnSync('bunx', ['tsc', '-p', configPath, '--pretty', 'false'], { cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
    const output = `${target.stdout ?? ''}${target.stderr ?? ''}`;
    const errors = TARGET_ERRORS.filter(code => output.includes(code));
    if (target.error || target.signal || target.status !== 0) {
      return simWorldFailure('the targeted compiler failed', `${target.error?.message ?? target.signal ?? target.status} ${output.trim()}`);
    }
    ctx.recorder.event('main-types.target-errors', { errors, chat: 'WORK-PART-CHAT', screen: 'WORK-PART-SCREEN' });
    if (errors.length !== 0) {
      return simWorldFailure('the repaired work-part files still report a recorded TypeScript error', `expected 0 target errors, observed ${errors.join(', ')}`);
    }
    ctx.recorder.event('work-part-typecheck', { files: 2, diagnostics: 0, pathsPassed: 2 });
    return { ok: true };
  },
}];
