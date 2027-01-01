// GOAL-MAIN-TYPES-745B7F9B6DFB-PROOF — look-at-this.ts stays ES2022-safe and preserves answerAfter behavior.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { answerAfter } from '../../../../apps/pwa/src/lib/look-at-this.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');
const TARGET = 'apps/pwa/src/lib/look-at-this.ts';
const SIGNATURE = 'export function answerAfter(messages: readonly { readonly role: string; readonly content: string }[], sentAfter: number): string';
const FORBIDDEN = /\bas\s+unknown\s+as\b|@ts-ignore|@ts-expect-error|@ts-nocheck|:\s*any\b|\bas\s+any\b|<any>/u;

function compilerProject(root: string, file: string): string {
  const project = join(root, 'tsconfig.main-types.json');
  writeFileSync(project, JSON.stringify({
    extends: join(ROOT, 'tsconfig.json'),
    compilerOptions: { rootDir: '/', typeRoots: [join(ROOT, 'node_modules/@types'), join(ROOT, 'node_modules')] },
    include: [],
    files: [file],
  }));
  return project;
}

function compile(project: string): { readonly status: number | null; readonly output: string } {
  const result = spawnSync(join(ROOT, 'node_modules', '.bin', 'tsgo'), ['--project', project, '--noEmit', '--pretty', 'false'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-745B7F9B6DFB-PROOF',
    title: "look-at-this.ts stays ES2022-safe and preserves answerAfter behavior",
    async run(ctx) {
      const source = readFileSync(join(ROOT, TARGET), 'utf8');
      if (FORBIDDEN.test(source)) return simWorldFailure('look-at-this.ts contains a forbidden type escape', 'forbidden-type-escape');
      if (!source.includes(SIGNATURE)) return simWorldFailure('answerAfter signature was weakened', 'weaker-product-type');
      if (source.includes('findLastIndex')) return simWorldFailure('ES2023 findLastIndex remains in the ES2022 target', 'es2023-api-remains');

      const project = compilerProject(ctx.universeRoot, join(ROOT, TARGET));
      const repaired = compile(project);
      ctx.recorder.event('main-types.repaired-compile', { status: repaired.status, diagnostics: repaired.output.includes('error TS') });
      if (repaired.status !== 0 || repaired.output.includes('error TS')) return simWorldFailure('repaired look-at-this.ts does not compile', repaired.output);

      const brokenDir = join(ctx.universeRoot, 'broken', 'apps', 'pwa', 'src', 'lib');
      mkdirSync(brokenDir, { recursive: true });
      const brokenTarget = join(brokenDir, 'look-at-this.ts');
      const brokenSource = source.replace(
        'let lastQuestion = -1;\n  for (let i = recent.length - 1; i >= 0; i -= 1) if (recent[i]?.role === \'user\') { lastQuestion = i; break; }',
        'const lastQuestion = recent.findLastIndex((message) => message.role === \'user\');',
      );
      writeFileSync(brokenTarget, brokenSource);
      copyFileSync(join(ROOT, 'apps/pwa/src/lib/random-id.ts'), join(brokenDir, 'random-id.ts'));
      const broken = compile(compilerProject(ctx.universeRoot, brokenTarget));
      if (broken.status === 0 || !broken.output.includes('TS2550') || !broken.output.includes('TS7006')) {
        return simWorldFailure('removing the repair did not reproduce TS2550 and TS7006', broken.output);
      }
      ctx.recorder.event('main-types.removed-repair-red', { ts2550: true, ts7006: true });

      const pending = [
        { role: 'user', content: 'q1' },
        { role: 'assistant', content: 'a1' },
        { role: 'user', content: 'q2' },
      ];
      if (answerAfter([], 0) !== '') return simWorldFailure('empty history must have no answer', 'answerAfter-empty');
      if (answerAfter(pending, 0) !== '') return simWorldFailure('pending user turn must have no answer', 'answerAfter-pending');
      if (answerAfter([...pending, { role: 'assistant', content: ' a2 ' }], 0) !== 'a2') return simWorldFailure('answered turn must return trimmed answer', 'answerAfter-answered');
      if (answerAfter([...pending, { role: 'assistant', content: 'a2' }, { role: 'user', content: 'q3' }, { role: 'assistant', content: 'a3' }], 0) !== 'a3') {
        return simWorldFailure('latest user turn must select the latest answer', 'answerAfter-latest-user');
      }
      ctx.recorder.event('main-types.answer-after-literals', { empty: '', pending: '', answered: 'a2', latest: 'a3' });
      return { ok: true };
    },
  },
];
