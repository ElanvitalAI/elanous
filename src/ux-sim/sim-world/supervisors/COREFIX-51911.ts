// COREFIX-51911 — the repair of the command files 0.4.24 broke touches only the installer's own bytes. The real repair runs on real
// files; `mutant` is the rule #51911 shipped (any program, any script), which must be caught overwriting the person's file.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { expandShimBun, healShims } from '../../../platform/win-shim-bun.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOME = 'C:\\Users\\홍길동';
const RUNTIME = '\\AppData\\Local\\Elanous\\runtime\\bun\\1.4.2\\bun.exe';
const SCRIPT = '%~dp0..\\current\\node_modules\\elanous\\bin\\elanous.mjs';
const file = (program: string, script = SCRIPT) => `@echo off\r\nrem elanous-wrapper\r\n"C:\\Users\\???${program}" "${script}" %*\r\n`;
type Heal = typeof healShims;

const mutant: Heal = (directory, env, _exists, _left) => {
  const path = join(directory, 'eln.cmd');
  const written = /^@echo off\r?\nrem elanous-wrapper\r?\n"([^"]+\.exe)" "%~dp0([^"]+)" %\*(?:\r?\n)?$/.exec(readFileSync(path, 'utf8'));
  const bun = written && expandShimBun(written[1]!, path, env);
  if (!bun) return [];
  writeFileSync(path, `@echo off\r\nrem elanous-wrapper\r\n"%USERPROFILE%\\${win32.relative(HOME, bun)}" "%~dp0${written[2]}" %*\r\n`);
  return ['eln.cmd'];
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-51911',
  title: 'The update repairs the command file the installer broke and leaves one the person changed byte for byte, saying so',
  async run(ctx) {
    const cases = {
      installer: file(RUNTIME),
      program: file('\\tools\\my-bun.exe'),
      script: file(RUNTIME, '%~dp0..\\mine\\start.mjs'),
      line: `${file(RUNTIME)}rem mine\r\n`,
    };
    const run = (heal: Heal, name: string, text: string) => {
      const directory = join(ctx.universeRoot, `corefix-51911-${ctx.seed}`, heal === healShims ? 'real' : 'mutant', name);
      mkdirSync(directory, { recursive: true }); writeFileSync(join(directory, 'eln.cmd'), text);
      const left: string[] = [];
      const healed = heal(directory, { USERPROFILE: HOME }, () => true, one => left.push(one));
      return { healed, left, kept: readFileSync(join(directory, 'eln.cmd'), 'utf8') === text };
    };
    for (const [name, text] of Object.entries(cases)) {
      const own = name === 'installer', got = run(healShims, name, text);
      if (got.kept === own || got.healed.length !== Number(own) || got.left.length !== Number(!own)) {
        return simWorldFailure(own ? 'the broken installer file was not repaired' : 'the person\'s file was changed, or nobody was told', JSON.stringify({ name, ...got }));
      }
    }
    for (const name of ['program', 'script'] as const) if (run(mutant, name, cases[name]).kept) return simWorldFailure('the old rule was not caught', name);
    return { ok: true };
  },
}];
