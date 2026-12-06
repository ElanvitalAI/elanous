import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/** ⛔⭐⭐⭐ 2026-08-21 실측(`[F]` 15차): ***`main` 의 PWA 빌드가 깨져 있었다.***
 *
 *  ```
 *  Module not found: Can't resolve '../../../../src/tool-runtime/mcp-route-path.js'
 *  ```
 *  `bun test` 는 전부 초록이었다 — bun 이 `.js` → `.ts` 를 풀어 주기 때문이다.
 *  ⛔ webpack(Next) 은 «안 푼다». ⇒ 시험이 원리상 못 잡는 자리였고, 데몬은 옛 번들을 계속 서빙했다.
 *
 *  📏 그리고 내가 근거로 삼은 「선례」는 ***죽은 코드***였다 —
 *  빌드 그래프에 없는 죽은 코드는 빌드의 선례가 아니다. ⭐ 실제로 도는 선례는 확장자가 «없다».
 *
 *  ⇒ 그래서 이 시험이 그 규칙을 문다. ⛔ 빌드를 돌리지 않고도(수십 초) 같은 답을 낸다. */

const PWA_SRC = resolve(import.meta.dir, '../apps/pwa/src');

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
const CROSS_BOUNDARY_SPECIFIER = /['"`]((?:\.\.\/)+src\/[^'"`]+)['"`]/g;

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

/** ⛔📏 2026-12-07 실측(0.4.7 컷 전 · 새 체크아웃 mbpo `self-update --dev`): ***한 단계 «안쪽»이 깨졌다.***
 *
 *  ```
 *  Module not found: Can't resolve './copilot-view.js'   (src/copilot/entry.ts)
 *  ```
 *  PWA → `src/copilot/entry` 는 확장자 없이 들어와 위 시험을 통과했다. 그런데 entry.ts 가 ***같은 폴더 안에서***
 *  `./copilot-view.js` 를 «값»으로 import 했다 — webpack 은 그 파일도 묶으므로 거기서 깨진다.
 *  ⭐ 그래서 경계를 넘은 파일에서 출발해 ***webpack 이 실제로 따라가는 상대 import 전부***(값 import · 재수출 · 동적 import)를 잰다.
 *  `import type` / `export type` 은 SWC 가 지우므로 그래프에 없다 — 세지 않는다. */
const RELATIVE_VALUE_SPECIFIER = /^\s*(?:import|export)\s+(?!type\b)[^;]*?from\s+['"`](\.{1,2}\/[^'"`]+)['"`]|import\(\s*['"`](\.{1,2}\/[^'"`]+)['"`]\s*\)/gm;

function resolveTs(fromFile: string, specifier: string): string | null {
  const base = resolve(dirname(fromFile), specifier.replace(/\.js$/, ''));
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')]) {
    try { if (statSync(candidate).isFile()) return candidate; } catch { /* next */ }
  }
  return null;
}

/** 경계를 넘은 src 파일에서 출발한 상대 값-import 의 닫힘(webpack 이 묶는 저장소 src 쪽 그래프). */
function bundledSrcImports(): { file: string; specifier: string }[] {
  const repoRoot = resolve(import.meta.dir, '..');
  const seen = new Set<string>();
  const queue: string[] = [];
  const appFiles = sourceFiles(PWA_SRC).filter((file) => !/\.(test|spec)\.tsx?$/.test(file));
  // test-devices/ 는 apps/pwa/tsconfig 가 빼는 시험 장치다 — 페이지가 `@/test-devices/<이름>` 으로 부르는 것만 번들에 든다.
  const pulledDevices = new Set<string>();
  for (const file of appFiles) {
    if (relative(PWA_SRC, file).startsWith('test-devices')) continue;
    for (const m of readFileSync(file, 'utf8').matchAll(/['"`]@\/test-devices\/([^'"`]+)['"`]/g)) pulledDevices.add(m[1]!.replace(/\.tsx?$/, ''));
  }
  for (const file of appFiles) {
    const rel = relative(PWA_SRC, file);
    if (rel.startsWith('test-devices') && !pulledDevices.has(rel.slice('test-devices/'.length).replace(/\.tsx?$/, ''))) continue;
    // 씨앗도 «값» import 만 — PWA 쪽 `import type` 은 SWC 가 지워 webpack 이 그 파일을 열지 않는다.
    for (const match of readFileSync(file, 'utf8').matchAll(RELATIVE_VALUE_SPECIFIER)) {
      const specifier = (match[1] ?? match[2])!;
      if (!/^(?:\.\.\/)+src\//.test(specifier)) continue;
      const target = resolveTs(file, specifier);
      if (target && !seen.has(target)) { seen.add(target); queue.push(target); }
    }
  }
  const found: { file: string; specifier: string }[] = [];
  while (queue.length > 0) {
    const file = queue.shift()!;
    for (const match of readFileSync(file, 'utf8').matchAll(RELATIVE_VALUE_SPECIFIER)) {
      const specifier = (match[1] ?? match[2])!;
      found.push({ file: relative(repoRoot, file), specifier });
      const target = resolveTs(file, specifier);
      if (target && !seen.has(target)) { seen.add(target); queue.push(target); }
    }
  }
  return found;
}

describe('PWA → repo src imports must be resolvable by the bundler, not only by bun', () => {
  it('never carries a .js extension — webpack does not map it back to .ts', () => {
    const offenders = crossBoundaryImports().filter((entry) => entry.specifier.endsWith('.js'));
    // ⛔ 이 단언이 깨지면 「시험이 까다롭다」가 아니라 ***「PWA 빌드가 깨졌다」***로 읽는다.
    //   그 상태에서는 `nexus build` 가 실패하고 데몬은 «옛 번들»을 계속 서빙한다.
    expect(offenders.map((entry) => `${entry.file} → ${entry.specifier}`)).toEqual([]);
  });

  it('never carries a .js extension deeper in — a src file the PWA bundles imports its neighbours extensionless too', () => {
    const offenders = bundledSrcImports().filter((entry) => entry.specifier.endsWith('.js'));
    // ⛔ 깨지면 «새 체크아웃의 PWA 빌드가 깨졌다» — 옛 out/ 을 쓰는 호스트는 모른다(2026-12-07 mbpo).
    expect(offenders.map((entry) => `${entry.file} → ${entry.specifier}`)).toEqual([]);
  });

  it('the deeper sweep sees the copilot entry → copilot-view edge (denominator) and skips type-only imports', () => {
    const edges = bundledSrcImports().map((entry) => `${entry.file} → ${entry.specifier}`);
    expect(edges).toContain('src/copilot/entry.ts → ./copilot-view');
    const typeOnly = `import type { X } from './a.js';\nexport type { Y } from './b.js';\nimport { Z } from './c.js';\nconst m = await import('./d.js');`;
    const hits = [...typeOnly.matchAll(new RegExp(RELATIVE_VALUE_SPECIFIER.source, 'gm'))].map((m) => m[1] ?? m[2]);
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
    ];
    for (const line of carriers) {
      const hits = [...line.matchAll(new RegExp(CROSS_BOUNDARY_SPECIFIER.source, 'g'))].map((m) => m[1]);
      expect(hits).toEqual(['../../src/a.js']);
    }
  });
});
