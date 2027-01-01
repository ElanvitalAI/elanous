// GOAL-MAIN-TYPES-F34A043835AE-PROOF — apps/pwa/src/lib/look-at-this.ts and apps/pwa compile cleanly under
// unchanged compiler settings (root target ES2022, no es2023 lib) with no type escapes, no hidden absence,
// no weaker product type, and preserved answerAfter behaviour.
// Recorded failure: TRAIN-MANAGER, main-types:F34A043835AE, head 698dd2fb44c47d3f5457824804d90b456d09fcee.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { answerAfter } from '../../../../apps/pwa/src/lib/look-at-this.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const TARGET_FILE = 'apps/pwa/src/lib/look-at-this.ts';
const CHECKED_FILES = [
  TARGET_FILE,
  'apps/pwa/src/components/look/LiveTalk.tsx',
  'apps/pwa/src/components/look/LookAtThis.tsx',
] as const;
const FORBIDDEN = /\bas\s+unknown\s+as\b|@ts-ignore|@ts-expect-error|@ts-nocheck|:\s*any\b|\bas\s+any\b|<any>/u;
const EXPECTED_SIGNATURE = 'export function answerAfter(messages: readonly { readonly role: string; readonly content: string }[], sentAfter: number): string';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-F34A043835AE-PROOF',
  title: 'apps/pwa/src/lib/look-at-this.ts and apps/pwa compile cleanly under unchanged ES2022 settings with no type escapes or weaker types',
  async run(ctx) {
    // 1. No any / as unknown as / @ts-ignore / @ts-expect-error / @ts-nocheck in target or callers
    for (const rel of CHECKED_FILES) {
      let text: string;
      try {
        text = readFileSync(join(REPO_ROOT, rel), 'utf8');
      } catch {
        return simWorldFailure(`could not read ${rel}`, 'unread-target-file');
      }
      if (FORBIDDEN.test(text)) {
        return simWorldFailure(`forbidden type-escape token in ${rel}`, 'forbidden-type-escape');
      }
    }

    // 2. No weaker product type and no hidden absence in answerAfter
    const targetText = readFileSync(join(REPO_ROOT, TARGET_FILE), 'utf8');
    if (!targetText.includes(EXPECTED_SIGNATURE)) {
      return simWorldFailure(`answerAfter signature was weakened or changed in ${TARGET_FILE}`, 'weaker-product-type');
    }
    const fnStart = targetText.indexOf(EXPECTED_SIGNATURE);
    const fnBody = targetText.slice(fnStart);
    if (/\b(try|catch)\b/u.test(fnBody)) {
      return simWorldFailure('answerAfter must not swallow errors with try/catch (hidden absence)', 'hidden-absence');
    }

    // 3. No changed compiler setting in root tsconfig.json or apps/pwa/tsconfig.json
    let rootConfigRaw: string;
    let pwaConfigRaw: string;
    try {
      rootConfigRaw = readFileSync(join(REPO_ROOT, 'tsconfig.json'), 'utf8');
      pwaConfigRaw = readFileSync(join(REPO_ROOT, 'apps/pwa/tsconfig.json'), 'utf8');
    } catch {
      return simWorldFailure('could not read tsconfig.json or apps/pwa/tsconfig.json', 'unread-tsconfig');
    }
    const rootOpts = (JSON.parse(rootConfigRaw) as { compilerOptions?: Record<string, unknown> }).compilerOptions ?? {};
    const pwaOpts = (JSON.parse(pwaConfigRaw) as { compilerOptions?: Record<string, unknown> }).compilerOptions ?? {};
    if (
      rootOpts.target !== 'ES2022' ||
      rootOpts.lib !== undefined ||
      rootOpts.strict !== true ||
      rootOpts.noImplicitAny !== undefined ||
      rootOpts.module !== 'ESNext' ||
      rootOpts.moduleResolution !== 'bundler' ||
      rootOpts.jsx !== 'react-jsx' ||
      rootOpts.esModuleInterop !== true ||
      rootOpts.declaration !== true ||
      rootOpts.skipLibCheck !== true ||
      pwaOpts.target !== 'ES2022' ||
      pwaOpts.strict !== true ||
      pwaOpts.noEmit !== true ||
      pwaOpts.module !== 'esnext' ||
      pwaOpts.moduleResolution !== 'bundler' ||
      pwaOpts.jsx !== 'preserve'
    ) {
      return simWorldFailure('compilerOptions in tsconfig.json or apps/pwa/tsconfig.json were modified', 'changed-compiler-setting');
    }

    // 4. Repository compiler (tsgo) under root tsconfig.json (ES2022) + apps/pwa/tsconfig.json
    const tsgo = join(REPO_ROOT, 'node_modules', '.bin', 'tsgo');
    if (!existsSync(tsgo)) return simWorldFailure(`the repository compiler is missing: ${tsgo}`, 'compiler-missing');

    mkdirSync(ctx.universeRoot, { recursive: true });
    const project = join(ctx.universeRoot, 'tsconfig.goals-main-types-f34a043835ae.json');
    writeFileSync(project, JSON.stringify({
      extends: join(REPO_ROOT, 'tsconfig.json'),
      compilerOptions: {
        typeRoots: [join(REPO_ROOT, 'node_modules/@types'), join(REPO_ROOT, 'node_modules')],
      },
      include: [],
      files: [join(REPO_ROOT, TARGET_FILE), join(REPO_ROOT, 'apps/pwa/src/lib/look-at-this.test.ts')],
    }));

    const rootResult = spawnSync(tsgo, ['--project', project, '--noEmit', '--pretty', 'false'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    if (rootResult.error || rootResult.signal || rootResult.status === null) {
      return simWorldFailure(`compiler did not complete: ${rootResult.error?.message ?? rootResult.signal ?? 'unknown'}`, 'compiler-did-not-complete');
    }
    const rootOutput = String(rootResult.stdout ?? '') + String(rootResult.stderr ?? '');
    const rootErrors = rootOutput.split(/\r?\n/u).filter((line) => line.includes('error TS'));
    const ours = rootErrors.filter((line) => line.startsWith(`${TARGET_FILE}(`));

    const pwaResult = spawnSync(tsgo, ['--project', join(REPO_ROOT, 'apps/pwa/tsconfig.json'), '--noEmit', '--pretty', 'false'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    if (pwaResult.error || pwaResult.signal || pwaResult.status === null) {
      return simWorldFailure(`pwa compiler did not complete: ${pwaResult.error?.message ?? pwaResult.signal ?? 'unknown'}`, 'pwa-compiler-did-not-complete');
    }

    ctx.recorder.event('main-types.typecheck', {
      rootStatus: rootResult.status,
      ours: ours.length,
      pwaStatus: pwaResult.status,
      first: ours[0] ?? '',
    });
    if (ours.length > 0 || pwaResult.status !== 0) {
      return simWorldFailure(
        `repository compiler reported diagnostics: ${ours.join(' | ') || String(pwaResult.stdout ?? '').slice(0, 400)}`,
        'compiler-reported-diagnostics',
      );
    }

    // 5. Negative typecheck probe: confirm answerAfter type was not weakened to any/unknown/optional
    const badProbe = join(ctx.universeRoot, 'bad-probe.ts');
    writeFileSync(badProbe, [
      `import { answerAfter } from '${join(REPO_ROOT, 'apps/pwa/src/lib/look-at-this.js')}';`,
      "export const ok: string = answerAfter([{ role: 'user', content: 'q' }], 0);",
      "export const bad1 = answerAfter([{ role: 'user' }], 0);",
      "export const bad2 = answerAfter('not-an-array', 0);",
    ].join('\n'));
    const probeProject = join(ctx.universeRoot, 'tsconfig.probe.json');
    writeFileSync(probeProject, JSON.stringify({
      extends: join(REPO_ROOT, 'tsconfig.json'),
      compilerOptions: { rootDir: '/', typeRoots: [join(REPO_ROOT, 'node_modules/@types'), join(REPO_ROOT, 'node_modules')] },
      include: [],
      files: [badProbe],
    }));
    const probeResult = spawnSync(tsgo, ['--project', probeProject, '--noEmit', '--pretty', 'false'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    const probeOut = String(probeResult.stdout ?? '') + String(probeResult.stderr ?? '');
    if (probeResult.status === 0 || !probeOut.includes('error TS2345')) {
      return simWorldFailure('negative type probe did not fail with TS2345 (product type may have been weakened)', 'weaker-product-type-probe');
    }

    // 6. Preserved runtime behaviour (error was ES2023 findLastIndex under ES2022, not a runtime fault)
    const pending = [
      { role: 'user', content: 'q1' },
      { role: 'assistant', content: 'a1' },
      { role: 'user', content: 'q2' },
    ];
    if (answerAfter([], 0) !== '') return simWorldFailure('answerAfter([], 0) must be empty', 'answerAfter-empty');
    if (answerAfter([{ role: 'assistant', content: 'only' }], 0) !== 'only') {
      return simWorldFailure('answerAfter with no user message must return last assistant', 'answerAfter-no-user');
    }
    if (answerAfter(pending, 0) !== '') {
      return simWorldFailure('answerAfter with pending user turn must be empty', 'answerAfter-pending');
    }
    if (answerAfter([...pending, { role: 'assistant', content: '   ' }], 0) !== '') {
      return simWorldFailure('answerAfter with blank assistant reply must be empty', 'answerAfter-blank');
    }
    if (answerAfter([...pending, { role: 'assistant', content: ' a2 ' }], 0) !== 'a2') {
      return simWorldFailure('answerAfter must return trimmed assistant reply after last user', 'answerAfter-answered');
    }
    if (answerAfter([...pending, { role: 'assistant', content: 'a2' }, { role: 'user', content: 'q3' }, { role: 'assistant', content: 'a3' }], 0) !== 'a3') {
      return simWorldFailure('answerAfter must return reply after the last user turn', 'answerAfter-multi-user');
    }
    if (answerAfter(pending, 3) !== '') {
      return simWorldFailure('answerAfter past end must be empty', 'answerAfter-past-end');
    }

    ctx.recorder.event('main-types.verified', { file: TARGET_FILE });
    return { ok: true };
  },
}];
