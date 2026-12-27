// EN-SCREENS-DESIGN — partial: board not-found screen, real React component and fake client.
import { resolve } from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { fixedKorean } from '../../../../scripts/fixed-korean.js';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EN-SCREENS-DESIGN',
  title: 'Board not-found state follows the device language',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const test = Bun.spawnSync(sceneChildTestCommand(['--test-name-pattern', 'English board not-found|unknown id says|no id at all', 'apps/pwa/src/components/design/DesignBoardScreen.test.tsx']), {
      cwd: root, env: sceneChildTestEnv(), stdout: 'pipe', stderr: 'pipe', timeout: 30000,
    });
    const output = test.stdout.toString() + test.stderr.toString();
    const passed = test.exitCode === 0 && /\b3 pass\b/u.test(output) && /\b0 fail\b/u.test(output);
    // Read the shipped routes and every design component, never a fixture or a copied page.
    const routes = ['apps/pwa/src/app/design/page.tsx', 'apps/pwa/src/app/design/board/page.tsx', 'apps/pwa/src/app/design/canvas/page.tsx', 'apps/pwa/src/app/design-check/page.tsx'];
    const componentDir = 'apps/pwa/src/components/design';
    const components = readdirSync(resolve(root, componentDir)).filter(name => name.endsWith('.tsx') && !name.includes('.test.')).map(name => `${componentDir}/${name}`);
    const sources = [...routes, ...components].map(file => ({ file, source: readFileSync(resolve(root, file), 'utf8') }));
    if (sources.length < 5 || sources.some(({ source }) => source.length === 0)) return simWorldFailure('a shipped design page is missing or empty');
    // These exact source lines are language-choice data or an internal sentinel, not unconditional UI text.
    // Match the whole line so editing one cannot silently hide a newly introduced fixed literal.
    const languageDataLines = new Set([
      "color: ['text colour', '글자색'], fill: ['background', '바탕색'], radius: ['corners', '모서리'], font: ['font', '글꼴'], variant: ['variant', '변형'],",
      "onEvidence?.(board, card.badge === '미측정' ? null : card.badge);",
      "return `${label}: ${detail}${value === undefined ? '' : ` (${value === '빈 값' ? t('empty value') : value})`}`;",
      `<p data-el="design.compare.badge" className="text-sm" aria-live="polite">SimKit · {card.badge === '미측정' ? t('Not measured') : card.badge}</p>`,
    ]);
    const fixedInGroup = sources.flatMap(({ file, source }) => {
      const lines = source.split('\n');
      return fixedKorean(file, source).filter(row => !languageDataLines.has(lines[row.line - 1]!.trim()));
    });
    ctx.recorder.event('design.shipped.sources', { files: sources.map(({ file }) => file), fixed: fixedInGroup });
    if (fixedInGroup.length !== 0) return simWorldFailure(`fixed Korean in shipped design group: ${JSON.stringify(fixedInGroup)}`);
    const applyFile = 'apps/pwa/src/components/design/DesignApplyCard.tsx';
    const fixed = fixedKorean(applyFile, readFileSync(resolve(root, applyFile), 'utf8'));
    const apply = Bun.spawnSync(sceneChildTestCommand(['--test-name-pattern', '(English|Korean) code review', 'apps/pwa/src/components/design/DesignApplyCard.test.tsx']), {
      cwd: root, env: sceneChildTestEnv(), stdout: 'pipe', stderr: 'pipe', timeout: 30000,
    });
    const applyOutput = apply.stdout.toString() + apply.stderr.toString();
    const applyPassed = apply.exitCode === 0 && /\b2 pass\b/u.test(applyOutput) && /\b0 fail\b/u.test(applyOutput);
    const canvas = Bun.spawnSync(sceneChildTestCommand(['--test-name-pattern', 'English canvas controls use English labels', 'apps/pwa/src/components/design/DesignCanvasEditor.test.tsx']), {
      cwd: root, env: sceneChildTestEnv(), stdout: 'pipe', stderr: 'pipe', timeout: 30000,
    });
    const canvasOutput = canvas.stdout.toString() + canvas.stderr.toString();
    const canvasPassed = canvas.exitCode === 0 && /\b1 pass\b/u.test(canvasOutput) && /\b0 fail\b/u.test(canvasOutput);
    const palette = Bun.spawnSync(sceneChildTestCommand(['--test-name-pattern', 'palette renders English and Korean according to the app language', 'apps/pwa/src/components/design/DesignThemeStart.test.tsx']), {
      cwd: root, env: sceneChildTestEnv(), stdout: 'pipe', stderr: 'pipe', timeout: 30000,
    });
    const paletteOutput = palette.stdout.toString() + palette.stderr.toString();
    const palettePassed = palette.exitCode === 0 && /\b1 pass\b/u.test(paletteOutput) && /\b0 fail\b/u.test(paletteOutput);
    ctx.recorder.event('design.board.language', { passed, applyPassed, canvasPassed, palettePassed, fixed, universe: ctx.universeRoot, output, applyOutput, canvasOutput, paletteOutput });
    if (!palettePassed) return simWorldFailure(`palette language rendering test failed: ${paletteOutput}`);
    if (!canvasPassed) return simWorldFailure(`English canvas rendering test failed: ${canvasOutput}`);
    if (!passed) return simWorldFailure(`board language rendering tests failed: ${output}`);
    if (fixed.length !== 0) return simWorldFailure(`fixed Korean in shipped ${applyFile}: ${JSON.stringify(fixed)}`);
    if (!applyPassed) return simWorldFailure(`code review language rendering tests failed: ${applyOutput}`);
    return { ok: true };
  },
}];
