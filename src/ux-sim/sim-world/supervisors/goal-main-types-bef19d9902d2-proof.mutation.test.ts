import { expect, test } from 'bun:test';
import { cloneForMutation } from './main-types-mutation-clone.js';
import { simCli } from '../../in-process-cli.js';
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const repo = resolve(import.meta.dir, '../../../..');
const scene = 'supervisors/GOAL-MAIN-TYPES-BEF19D9902D2-PROOF';

test('each removed repair makes the real scene red and restoring it makes the scene green', async () => {
  const root = mkdtempSync(join(tmpdir(), 'main-types-mutation-'));
  const clone = join(root, 'repo');
  try {
    cloneForMutation(repo, clone);
    symlinkSync(realpathSync(join(repo, 'node_modules')), join(clone, 'node_modules'), 'dir');
    const run = async () => {
      const result = await simCli(['sim', 'run', scene, '--cell', 'MAIN-TYPES-BEF19D9902D2', '--seeds', '1'], { mode: 'spawn', entrypoint: join(clone, 'bin', 'elanous.mjs'), cwd: clone, env: { HOME: root }, allowPaths: [['sim', 'run']] });
      return { exitCode: result.exitCode, output: result.stdout + result.stderr };
    };
    const cuts = [
      { file: 'src/core-turn/final-supplement.ts', fixed: "const lastText = content.map(block => block.type === 'text').lastIndexOf(true);", broken: "const lastText = content.findLastIndex(block => block.type === 'text');", diagnostics: ['TS2550', 'TS7006'] },
      { file: 'src/graph-v2/same-engine-input.operations.test.ts', fixed: "from './from-old-form.js'", broken: "from './from-old-form.ts'", diagnostics: ['TS5097'] },
      { file: 'src/graph-v2/same-engine-input.operations.test.ts', fixed: "from './same-engine-input.js'", broken: "from './same-engine-input.ts'", diagnostics: ['TS5097'] },
    ];
    for (const cut of cuts) {
      const file = join(clone, cut.file);
      const original = readFileSync(file, 'utf8');
      expect(original.split(cut.fixed)).toHaveLength(2);
      try {
        writeFileSync(file, original.replace(cut.fixed, cut.broken));
        const red = await run();
        console.log(`Mutation ${cut.file} ${cut.broken}:\n${red.output}`);
        expect(red.exitCode).toBe(1);
        expect(red.output).toContain('RED supervisors:');
        for (const diagnostic of cut.diagnostics) expect(red.output).toContain(diagnostic);
      } finally {
        writeFileSync(file, original);
      }
      const green = await run();
      console.log(`Restored ${cut.file}:\n${green.output}`);
      expect(green.exitCode).toBe(0);
      expect(green.output).toContain('GREEN supervisors:');
      expect(green.output).toContain('pass 1/1');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 240000);
