import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runUndefinedNamesGate } from '../../../../scripts/ratchets/undefined-names.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-3D3E8756A7FDD2C9C2FEE33E-PROOF',
  title: 'Undefined names gate checks changed code',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'fixture');
    mkdirSync(join(dir, 'src'), { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
    const write = (file: string, text: string) => writeFileSync(join(dir, 'src', file), text);
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'sim@example.invalid');
    git('config', 'user.name', 'Sim');
    git('config', 'commit.gpgsign', 'false');
    write('repair.ts', 'export const value = 1;\n');
    write('other.ts', 'export const other = 1;\n');
    git('add', '.'); git('commit', '-qm', 'fixture');
    const other = 'export const other = 2;\n';
    write('other.ts', other);
    write('repair.ts', 'export const value = missingName;\n');
    const red: string[] = [];
    const redCode = runUndefinedNamesGate({ cwd: dir, base: 'main', log: m => red.push(m) });
    ctx.recorder.event('undefined-names.red', { code: redCode, output: red });
    if (redCode !== 1 || red[1] !== '  src/repair.ts:1  missingName') return simWorldFailure(JSON.stringify(red), 'missing name was not detected');
    write('repair.ts', 'const missingName = 3;\nexport const value = missingName;\n');
    const green: string[] = [];
    const greenCode = runUndefinedNamesGate({ cwd: dir, base: 'main', log: m => green.push(m) });
    ctx.recorder.event('undefined-names.green', { code: greenCode, output: green });
    if (greenCode !== 0 || green[0] !== 'undefined-names: ok (this change brings no name that is defined nowhere)') return simWorldFailure(JSON.stringify(green), 'repaired name did not pass');
    if (readFileSync(join(dir, 'src', 'other.ts'), 'utf8') !== 'export const other = 2;\n') return simWorldFailure('unrelated change lost', 'unrelated change lost');
    return { ok: true };
  },
}];
