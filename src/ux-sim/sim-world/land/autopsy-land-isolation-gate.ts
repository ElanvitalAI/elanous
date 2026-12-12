import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runIsolationHardcodeGate } from '../../../../scripts/ci-isolation-hardcode-gate.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AUTOPSY-LAND-ISOLATION-GATE',
  title: 'Block comment examples do not block the isolation gate',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'gate');
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(root, 'scripts'), { recursive: true });
    writeFileSync(join(root, 'scripts', 'isolation-hardcode-baseline.txt'), '');
    const file = join(root, 'src', 'fixture.ts');
    const prefix = ['join(home', 'dir(), '].join('');
    const call = prefix + "'.elanous');";
    const example = `/*\n${call}\n*/\n`;
    const messages: string[] = [];
    const check = () => runIsolationHardcodeGate({ args: [], cwd: root, log: m => messages.push(m), error: m => messages.push(m) });
    writeFileSync(file, example);
    const comment = check();
    writeFileSync(file, example + `const real = ${call}\n`);
    const actual = check();
    writeFileSync(file, `const x = 1; /*\n${call}\n*/\n`);
    const inlineComment = check();
    writeFileSync(file, `/* example\n*/ const real = ${call}\n`);
    const closingCode = check();
    const literalExample = `const regex = /[/*]/;\nconst template = \`/* literal text\`; /*\n${call}\n*/`;
    writeFileSync(file, literalExample);
    const adjacentComment = check();
    writeFileSync(file, `${literalExample} const real = ${call}\n`);
    const adjacentCode = check();
    writeFileSync(file, `class Example {\n  /* example */ *method() { return ${call} }\n}\n`);
    const generatorCode = check();
    const results = { comment, actual, inlineComment, closingCode, adjacentComment, adjacentCode, generatorCode };
    ctx.recorder.event('isolation-gate.autopsy', { ...results, baseline: 0, messages });
    if (comment !== 0 || actual !== 1 || inlineComment !== 0 || closingCode !== 1 ||
        adjacentComment !== 0 || adjacentCode !== 1 || generatorCode !== 1 ||
        !messages.some(m => m.includes('line 2: /* example */ *method()')) ||
        !messages.some(m => m.includes('line 4: const real')) || !messages.some(m => m.includes('line 2: */ const real'))) {
      return { ok: false, reason: 'isolation gate misclassified source', diff: JSON.stringify({ ...results, messages }) };
    }
    return { ok: true };
  },
}];
