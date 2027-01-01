import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { bundledPwaSrcImports, pwaValueSpecifiers } from '../src/self-implement/pwa-import-graph.js';

import { simWorldScenarios } from '../src/ux-sim/sim-world/land/GOAL-POST-LAND-CORE-45219-PROOF.js';
import type { SimWorldScenarioContext } from '../src/ux-sim/sim-world/types.js';

// Keep direct imports into repo src extensionless per R-PWA3. The webpack
// callback also supports .js specifiers in transitive TypeScript dependencies.
const PWA_SRC = resolve(import.meta.dir, '../apps/pwa/src');
// ⛔ next.config 는 정적 import 하지 않는다 — 그 파일의 `import type { NextConfig } from 'next'` 가 Next 전역
//   `ProcessEnv { readonly NODE_ENV }` 를 루트 게이트 프로그램(tsconfig.gate.json)에 끌어와, PWA 의존성이 깔린 트리에서
//   저장소 전체의 env 리터럴 ~1.5k 곳이 RED 가 된다(#46406 뒤 12-14 22:11~ 전체 승격 pregate RED · MAIN-TSC-BASELINE-INTELLIGENCE-MAP).
//   경로를 문자열 변수로 넘기면 tsc 는 그 모듈을 따라가지 않고, bun 은 실행 때 같은 파일을 그대로 읽는다.
const NEXT_CONFIG_MODULE: string = resolve(import.meta.dir, '../apps/pwa/next.config.ts');

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry.startsWith('.')) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.tsx?$/.test(path)) out.push(path);
  }
  return out;
}

/** 모듈 지정자가 «어떤 문법으로» 오든 잡는다.
 *
 *  ⛔📏 무인 리뷰 must-fix(2026-08-21 · PR #10887): 1차판은 ***작은따옴표 정적 `from` 만*** 봤다.
 *  ⇒ 큰따옴표·`export … from`·동적 `import()` 로 `.js` 가 다시 들어오면 ***통과하면서 빌드는 깨진다.***
 *  ⭐ 그래서 「어떤 구문인가」로 좁히지 않고 ***「저장소 src 를 가리키는 «따옴표 안» 문자열」***을 센다 —
 *    이 경계를 지나는 지정자는 어떤 구문에서든 그 모양이기 때문이다. */
// Hex spelling preserves backtick matching without confusing the landing import scanner's template state.
const CROSS_BOUNDARY_SPECIFIER = /['"\x60]((?:\.\.\/)+src\/[^'"\x60]+)['"\x60]/g;

/** 저장소 `src/` 를 가리키는 상대 import 중 ***번들러가 닿는*** 것.
 *
 *  ⛔ 시험 파일은 «뺀다» — 앱 코드가 그것을 import 하지 않으므로 webpack 그래프에 «없고»,
 *  거기서는 `bun` 의 리졸버가 `.js` → `.ts` 를 풀어 준다. 실제로 1차판이 그 둘을 오탐했다.
 *  ⭐ 「빌드가 깨지나」를 묻는 자가 「빌드가 안 보는 파일」을 세면 그 답은 거짓이다. */
function crossBoundaryImports(): { file: string; specifier: string }[] {
  const found: { file: string; specifier: string }[] = [];
  for (const file of sourceFiles(PWA_SRC)) {
    if (/\.(test|spec)\.tsx?$/.test(file)) continue;
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(CROSS_BOUNDARY_SPECIFIER)) {
      found.push({ file: relative(resolve(import.meta.dir, '..'), file), specifier: match[1]! });
    }
  }
  return found;
}

describe('PWA → repo src imports must be resolvable by the bundler, not only by bun', () => {
  it('uses extensionless imports directly into repo src (R-PWA3)', () => {
    const offenders = crossBoundaryImports().filter((entry) => entry.specifier.endsWith('.js'));
    // ⛔ 이 단언이 깨지면 「시험이 까다롭다」가 아니라 ***「PWA 빌드가 깨졌다」***로 읽는다.
    //   그 상태에서는 `nexus build` 가 실패하고 데몬은 «옛 번들»을 계속 서빙한다.
    expect(offenders.map((entry) => `${entry.file} → ${entry.specifier}`)).toEqual([]);
  });

  it('maps transitive .js imports to TypeScript and preserves existing webpack aliases', async () => {
    const { default: nextConfig } = (await import(NEXT_CONFIG_MODULE)) as { default: { webpack?: unknown } };
    const extensionAlias: Record<string, string[]> = { '.mjs': ['.mts', '.mjs'] };
    const config = { module: { rules: [] }, resolve: { extensionAlias } };
    const webpack = nextConfig.webpack as (input: typeof config) => typeof config;
    expect(webpack(config).resolve.extensionAlias).toEqual({
      '.mjs': ['.mts', '.mjs'],
      '.js': ['.ts', '.tsx', '.js'],
    });
  });

  it('the deeper sweep sees the copilot entry → copilot-view edge (denominator) and skips type-only imports', () => {
    const edges = bundledPwaSrcImports(resolve(import.meta.dir, '..')).map((entry) => `${entry.file} → ${entry.specifier}`);
    expect(edges).toContain('src/copilot/entry.ts → ./copilot-view');
    const typeOnly = `import type { X } from './a.js';\nexport type { Y } from './b.js';\nimport { Z } from './c.js';\nconst m = await import('./d.js');`;
    const hits = pwaValueSpecifiers('entry.ts', typeOnly);
    expect(hits).toEqual(['./c.js', './d.js']);
  });

  it('measures a denominator, so a green result cannot mean the sweep found nothing to look at', () => {
    // ⭐ 퇴화 검사 — 이 경계를 지나는 import 가 0이면 위 단언은 «아무것도» 안 잰 것이다.
    expect(crossBoundaryImports().length).toBeGreaterThan(0);
  });

  it('catches the specifier whatever syntax carries it — not only a single-quoted static from', () => {
    // ⛔📏 무인 리뷰 must-fix: 1차판 정규식은 이 넷 중 «하나»만 봤다. 그 틈으로 `.js` 가 다시 들어오면
    //   시험은 통과하고 빌드는 깨진다. ⇒ 네 구문을 모두 같은 자가 잡는지 여기서 문다.
    const carriers = [
      `import { X } from '../../src/a.js';`,
      `import { X } from "../../src/a.js";`,
      `export { X } from '../../src/a.js';`,
      `const m = await import('../../src/a.js');`,
      "const m = await import(`../../src/a.js`);",
    ];
    for (const line of carriers) {
      const hits = [...line.matchAll(new RegExp(CROSS_BOUNDARY_SPECIFIER.source, 'g'))].map((m) => m[1]);
      expect(hits).toEqual(['../../src/a.js']);
    }
  });
});

it('reports side-effect .js crossings from PWA entries and reachable test devices', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'pwa-boundary-test-'));
  try {
    const result = await simWorldScenarios[0]!.run({
      universeRoot,
      recorder: { event() {} },
    } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

it('prefers an explicitly imported reached.js over its reached.ts sibling when reporting PWA side-effect crossings', () => {
  const root = mkdtempSync(join(tmpdir(), 'pwa-js-over-ts-'));
  try {
    mkdirSync(join(root, 'apps/pwa/src/test-devices'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'apps/pwa/src/entry.ts'), `import './test-devices/reached.js';\n`);
    writeFileSync(join(root, 'apps/pwa/src/test-devices/reached.js'), `import '../../../../src/from-js.js';\n`);
    writeFileSync(join(root, 'apps/pwa/src/test-devices/reached.ts'), `import '../../../../src/from-ts.js';\n`);
    writeFileSync(join(root, 'src/from-js.ts'), `export const jsSideEffect = 1;\n`);
    writeFileSync(join(root, 'src/from-ts.ts'), `export const tsSideEffect = 1;\n`);

    const edges = bundledPwaSrcImports(root).map((entry) => `${entry.file} → ${entry.specifier}`);
    expect(edges).toContain('apps/pwa/src/test-devices/reached.js → ../../../../src/from-js.js');
    expect(edges).not.toContain('apps/pwa/src/test-devices/reached.ts → ../../../../src/from-ts.js');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
it('reports a direct side-effect crossing consistently and leaves an empty graph empty', () => {
  const root = mkdtempSync(join(tmpdir(), 'pwa-direct-crossing-'));
  try {
    mkdirSync(join(root, 'apps/pwa/src'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    expect(bundledPwaSrcImports(root)).toEqual([]);
    writeFileSync(join(root, 'apps/pwa/src/entry.ts'), "import '../../../src/effect.js';\n");
    writeFileSync(join(root, 'src/effect.ts'), 'export {};\n');
    const expected = [{ file: 'apps/pwa/src/entry.ts', specifier: '../../../src/effect.js' }];
    expect(bundledPwaSrcImports(root)).toEqual(expected);
    expect(bundledPwaSrcImports(root)).toEqual(expected);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
