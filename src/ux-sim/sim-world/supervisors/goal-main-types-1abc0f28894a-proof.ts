// Declaration emission exercises the real lazy component and its imported props.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const lazy = 'apps/pwa/src/components/terminal/TerminalChatDock.lazy.tsx';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-1ABC0F28894A-PROOF',
  title: 'Terminal dock lazy declaration can name its props',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'terminal-dock-declaration');
    mkdirSync(dir, { recursive: true });
    const project = join(dir, 'tsconfig.json');
    writeFileSync(project, JSON.stringify({
      extends: join(root, 'apps/pwa/tsconfig.json'),
      compilerOptions: {
        noEmit: false, declaration: true, emitDeclarationOnly: true, incremental: false,
        rootDir: root, outDir: join(dir, 'out'), types: ['node', 'bun'],
        typeRoots: [join(root, 'node_modules/@types'), join(root, 'node_modules')],
      },
      include: [],
      files: [join(root, lazy), join(root, 'apps/pwa/src/policy-pack-modules.ts')],
    }));
    const result = spawnSync(join(root, 'node_modules/.bin/tsgo'), ['-p', project, '--pretty', 'false'], {
      cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024,
    });
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    ctx.recorder.event('terminal-dock.compiler', { status: result.status, output: output.slice(0, 3000) });
    if (result.error || result.signal || result.status !== 0) {
      return simWorldFailure(`declaration compiler failed: ${result.error?.message ?? result.signal ?? output}`, 'declaration-failed');
    }
    let declaration: string;
    try {
      declaration = readFileSync(join(dir, 'out', 'apps/pwa/src/components/terminal/TerminalChatDock.lazy.d.ts'), 'utf8');
    } catch {
      return simWorldFailure('lazy component declaration was not emitted', 'declaration-missing');
    }
    const expected = 'export declare const TerminalChatDockLazy: import("react").ComponentType<import("./TerminalChatDock").TerminalChatDockProps & import("react").RefAttributes<import("./TerminalChatDock").TerminalChatDockHandle>>;';
    if (declaration.trim() !== expected) {
      return simWorldFailure(`unexpected lazy component declaration: ${declaration}`, 'declaration-mismatch');
    }
    ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 1 });
    return { ok: true };
  },
}];
