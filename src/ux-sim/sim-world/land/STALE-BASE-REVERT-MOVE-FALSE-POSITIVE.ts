// STALE-BASE-REVERT-MOVE-FALSE-POSITIVE (12-17 #47428 · P0) — a hot-file split moves a recent main edit out of a class
// into `function f(this: C, …)`: private reads become this['x'] and one indent level goes. Done-when: the real detector
// reads that as a move (land passes) · the same removal with nothing re-added (a stale copy) still refuses · a stale
// rewrite back to the other spelling in the SAME file (string · template · regex · block comment · code) still refuses —
// folding only credits lines added to another file (MOVE-FOLD-OTHER-FILE · OP 12-17) · a missing or malformed policy ratio
// counts nothing as a move, so the pure move is refused again · fail closed.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { detectStaleBaseRevert, movedRatioOf } from '../../../land-guard/stale-base-revert.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STALE-BASE-REVERT-MOVE-FALSE-POSITIVE',
  title: 'A pure move that rewrites this.x as this[\'x\'] lands; a stale copy of the same removal is still refused',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'move-'));
    const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
    const write = (path: string, text: string) => writeFileSync(join(dir, path), text);
    const commit = (message: string) => {
      git('add', '-A');
      git('-c', 'user.name=fixture', '-c', 'user.email=test@example.org', 'commit', '-qm', message);
    };
    // Seeded field names: the rule must not depend on particular identifiers.
    const names = Array.from({ length: 12 }, (_, i) => `field${ctx.seed}x${i}`);
    const body = (read: (n: string) => string, indent: string) => names.map((n) => `${indent}const ${n} = ${read(n)}.get('${n}');`).join('\n');
    git('init', '-qb', 'main');
    write('pane.ts', 'class Pane {\n}\n'); write('mod.ts', '// mod\n'); commit('base');
    git('switch', '-qc', 'split');
    git('switch', '-q', 'main');
    write('pane.ts', `class Pane {\n  load() {\n${body((n) => `this.${n}`, '    ')}\n  }\n}\n`); commit('feat: recent load body (#9201)');
    git('switch', '-q', 'split');
    git('-c', 'user.name=fixture', '-c', 'user.email=test@example.org', 'merge', '-q', '--no-edit', 'main');
    write('pane.ts', 'class Pane {\n  load() { return load.call(this); }\n}\n');
    write('mod.ts', `// mod\nexport function load(this: Pane) {\n${body((n) => `this['${n}']`, '  ')}\n}\n`);
    commit('refactor: move load into mod (#9202)');
    const moved = detectStaleBaseRevert(dir, 'main', 'split', { movedRatio: 0.8 });

    // E1 · the same removal from a stale copy: nothing re-added (a quoted bracket string is not the body) → refused.
    git('switch', '-qc', 'stale', 'main');
    write('pane.ts', 'class Pane {\n}\n'); write('mod.ts', `// mod\nexport const note = "this['${names[0]}']";\n`); commit('fix: stale copy (#9203)');
    const stale = detectStaleBaseRevert(dir, 'main', 'stale', { movedRatio: 0.8 });

    // E2 · MOVE-FOLD-OTHER-FILE (OP 12-17): a stale rewrite back to the other spelling in the SAME file is refused wherever the
    // text sits — string (both directions), multi-line template, regex literal, block comment body, plain code.
    const reverts: ReadonlyArray<readonly [string, (n: string) => string, (n: string) => string, string?, string?]> = [
      ['to-bracket', (n) => `const ${n} = "this.${n}";`, (n) => `const ${n} = "this['${n}']";`],
      ['to-dot', (n) => `const ${n} = "this['${n}']";`, (n) => `const ${n} = "this.${n}";`],
      ['template', (n) => `  ${n}: this.${n}`, (n) => `  ${n}: this['${n}']`, 'const t = `\n', '\n`;'],
      ['regex', (n) => `const ${n} = /this.${n}/;`, (n) => `const ${n} = /this['${n}']/;`],
      ['block-comment', (n) => `  reads this.${n}`, (n) => `  reads this['${n}']`, '/*\n', '\n*/'],
      ['code', (n) => `const ${n} = this.${n};`, (n) => `const ${n} = this['${n}'];`],
    ];
    const sameFileRevert = (label: string, mainSpell: (n: string) => string, staleSpell: (n: string) => string, open = '', close = '', file = `${label}.ts`) => {
      const text = (spell: (n: string) => string) => `${open}${names.map(spell).join('\n')}${close}\n`;
      git('switch', '-q', 'main');
      write(file, text(staleSpell)); commit(`chore: ${label} base`);
      git('switch', '-qc', `stale-${label}`);
      git('switch', '-q', 'main');
      write(file, text(mainSpell)); commit(`fix: ${label} recent spelling (#9204)`);
      git('switch', '-q', `stale-${label}`);
      git('-c', 'user.name=fixture', '-c', 'user.email=test@example.org', 'merge', '-q', '--no-edit', 'main');
      write(file, text(staleSpell)); commit(`chore: ${label} stale copy (#9205)`);
      return detectStaleBaseRevert(dir, 'main', `stale-${label}`, { movedRatio: 0.8 });
    };
    const revertResults = reverts.map(([label, mainSpell, staleSpell, open, close]) => [label, sameFileRevert(label, mainSpell, staleSpell, open, close)] as const);

    // E4–E6 · #47482 r1 (OP 12-17 · fail closed): a same-file revert in a non-ASCII or C-quoted path · lines moved as
    // obj.this['x'] (a property named this, not the receiver) · a revert of pane.ts parked as folded lines in a test or
    // fixture file — each still refused. A split into a non-ASCII module file is still a move.
    const pathReverts = [`노트${ctx.seed}.ts`, `we"ird${ctx.seed}.ts`].map((file) => [file, sameFileRevert(`path-${file.length}-${file.charCodeAt(0)}`, (n) => `const ${n} = this.${n};`, (n) => `const ${n} = this['${n}'];`, '', '', file)] as const);
    const moveInto = (label: string, target: string, from: (n: string) => string, to: (n: string) => string) => {
      git('switch', '-q', 'main');
      write(`${label}.ts`, 'class P {\n}\n'); commit(`chore: ${label} base`);
      git('switch', '-qc', label);
      git('switch', '-q', 'main');
      write(`${label}.ts`, `class P {\n  load() {\n${names.map((n) => `    const ${n} = ${from(n)}.get("${n}");`).join('\n')}\n  }\n}\n`); commit(`feat: ${label} body (#9206)`);
      git('switch', '-q', label);
      git('-c', 'user.name=fixture', '-c', 'user.email=test@example.org', 'merge', '-q', '--no-edit', 'main');
      write(`${label}.ts`, 'class P {\n}\n');
      mkdirSync(join(dir, target, '..'), { recursive: true });
      write(target, `${names.map((n) => `  const ${n} = ${to(n)}.get("${n}");`).join('\n')}\n`);
      commit(`refactor: ${label} (#9207)`);
      return detectStaleBaseRevert(dir, 'main', label, { movedRatio: 0.8 });
    };
    const propertyThis = moveInto('prop-this', 'prop-this-mod.ts', (n) => `obj.this.${n}`, (n) => `obj.this['${n}']`);
    // #47482 r1c: `1..this['x']` is a numeric literal's property named this, not a spread of the receiver → no folding credit.
    const numericThis = moveInto('num-this', 'num-this-mod.ts', (n) => `1..this.${n}`, (n) => `1..this['${n}']`);
    const testSink = moveInto('test-sink', 'test-sink.test.ts', (n) => `this.${n}`, (n) => `this['${n}']`);
    const fixtureSink = moveInto('fixture-sink', 'fixtures/fixture-sink.ts', (n) => `this.${n}`, (n) => `this['${n}']`);
    const nonAsciiModule = moveInto('ascii-split', `모듈${ctx.seed}.ts`, (n) => `this.${n}`, (n) => `this['${n}']`);
    // #47482 r1b: a spread read is the receiver — `...this.x` → `...this['x']` into another module is a move.
    const spreadModule = moveInto('spread-split', 'spread-mod.ts', (n) => `[...this.${n}]`, (n) => `[...this['${n}']]`);

    // E3 · policy ratio missing or malformed → nothing is a move: the pure move from C1 is refused again.
    const ratios = [undefined, 0, 1.5, '0.8'].map((v) => movedRatioOf(v));
    const noPolicy = detectStaleBaseRevert(dir, 'main', 'split', { movedRatio: ratios[0] });

    ctx.recorder.event('land.stale-revert.move', { movedOk: moved.ok, moved: moved.moved?.map((h) => h.file) ?? [], staleOk: stale.ok, staleHits: stale.hits.map((h) => h.file) });
    if (!moved.ok || JSON.stringify(moved.moved?.map((h) => h.file)) !== JSON.stringify(['pane.ts'])) {
      return { ok: false, diff: `pure move refused: ${JSON.stringify(moved.hits)}` };
    }
    if (stale.ok || JSON.stringify(stale.hits.map((h) => h.file)) !== JSON.stringify(['pane.ts'])) {
      return { ok: false, diff: 'a stale copy of the same removal was not refused' };
    }
    for (const [label, res] of revertResults) {
      ctx.recorder.event('land.stale-revert.same-file', { label, ok: res.ok, hits: res.hits.map((h) => h.file), moved: res.moved?.map((h) => h.file) ?? [] });
      if (res.ok || JSON.stringify(res.hits.map((h) => h.file)) !== JSON.stringify([`${label}.ts`]) || (res.moved ?? []).length !== 0) {
        return { ok: false, diff: `a same-file stale revert (${label}) was taken for a move: ok=${res.ok} moved=${JSON.stringify(res.moved?.map((h) => h.file))}` };
      }
    }
    for (const [file, res] of pathReverts) {
      ctx.recorder.event('land.stale-revert.path', { file, ok: res.ok, hits: res.hits.map((h) => h.file), moved: res.moved?.map((h) => h.file) ?? [] });
      if (res.ok || JSON.stringify(res.hits.map((h) => h.file)) !== JSON.stringify([file]) || (res.moved ?? []).length !== 0) {
        return { ok: false, diff: `a same-file revert in ${JSON.stringify(file)} was taken for a move: ok=${res.ok}` };
      }
    }
    for (const [label, res, file] of [['prop-this', propertyThis, 'prop-this.ts'], ['num-this', numericThis, 'num-this.ts'], ['test-sink', testSink, 'test-sink.ts'], ['fixture-sink', fixtureSink, 'fixture-sink.ts']] as const) {
      ctx.recorder.event('land.stale-revert.sink', { label, ok: res.ok, hits: res.hits.map((h) => h.file), moved: res.moved?.map((h) => h.file) ?? [] });
      if (res.ok || JSON.stringify(res.hits.map((h) => h.file)) !== JSON.stringify([file]) || (res.moved ?? []).length !== 0) {
        return { ok: false, diff: `${label}: folded lines were credited as a move: ok=${res.ok}` };
      }
    }
    if (!spreadModule.ok || JSON.stringify(spreadModule.moved?.map((h) => h.file)) !== JSON.stringify(['spread-split.ts'])) {
      return { ok: false, diff: `a split of spread reads (...this.x → ...this['x']) was refused: ${JSON.stringify(spreadModule.hits)}` };
    }
    if (!nonAsciiModule.ok || JSON.stringify(nonAsciiModule.moved?.map((h) => h.file)) !== JSON.stringify(['ascii-split.ts'])) {
      return { ok: false, diff: `a split into a non-ASCII module file was refused: ${JSON.stringify(nonAsciiModule.hits)}` };
    }
    ctx.recorder.event('land.stale-revert.no-policy', { ratios, ok: noPolicy.ok, hits: noPolicy.hits.map((h) => h.file) });
    if (JSON.stringify(ratios) !== JSON.stringify([null, null, null, null]) || !ratios.every((r) => r === Number.POSITIVE_INFINITY)) {
      return { ok: false, diff: `a missing or malformed policy ratio is not «no move»: ${ratios.map(String).join(',')}` };
    }
    if (noPolicy.ok || JSON.stringify(noPolicy.hits.map((h) => h.file)) !== JSON.stringify(['pane.ts']) || (noPolicy.moved ?? []).length !== 0) {
      return { ok: false, diff: 'with no policy ratio the pure move still passed — the refusal must stay' };
    }
    return { ok: true };
  },
}];
