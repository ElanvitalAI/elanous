import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerWinDoCommands } from '../../../cli/win-do-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WHO-HOLDS-THIS-FILE', title: 'Name the program holding a file',
  async run(ctx) {
    const root = process.cwd();
    const fixture = join(root, 'src/ux-sim/worlds/fixtures/who-holds-this-file');
    const lib = join(ctx.universeRoot, 'rstrtmgr.dll.so');
    const built = spawnSync('gcc', ['-shared', '-fPIC', join(fixture, 'restart-manager.c'), '-o', lib], { encoding: 'utf8' });
    if (built.status !== 0) return simWorldFailure(`expected fake Restart Manager to compile; observed ${built.stderr}`);
    const book = join(ctx.universeRoot, 'book.xlsx');
    writeFileSync(book, 'workbook');
    const inputFile = join(ctx.universeRoot, 'input.json');
    let noHolder = false;
    const originalLog = console.log, originalError = console.error, exit = process.exitCode;
    let out: string[] = [], err: string[] = [], passedArgs: string[] = [];
    try {
      console.log = (...values) => out.push(values.join(' '));
      console.error = (...values) => err.push(values.join(' '));
      const invoke = async (path: string) => {
        out = []; err = []; process.exitCode = 0;
        writeFileSync(inputFile, JSON.stringify({ path }));
        const door = new Command();
        registerWinDoCommands(door, { root, spawn: (_file, args, env, input) => {
          passedArgs = args;
          return spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', join(fixture, 'bootstrap.ps1'), args[args.length - 1]!], {
            env: { ...env, LD_LIBRARY_PATH: ctx.universeRoot, TZ: 'UTC', SIM_NO_HOLDER: noHolder ? '1' : undefined }, input, encoding: 'utf8',
          });
        } });
        await door.parseAsync(['node', 'sim', 'win', 'do', 'files.who-holds', '--input', inputFile]);
        if (out.length !== 1) throw Error(`expected one JSON reply; observed stdout=${JSON.stringify(out)} stderr=${JSON.stringify(err)}`);
        return JSON.parse(out[0]!);
      };
      const held = await invoke(book);
      if (!held.ok || held.result?.result?.message !== 'Excel holds it, since 09:12' || held.result?.result?.holders?.[0]?.type !== 'program') {
        return simWorldFailure(`expected Excel holds it, since 09:12 and program; observed ${JSON.stringify(held)}`);
      }
      if (passedArgs.some(arg => arg.includes(book))) return simWorldFailure(`expected no personal path in process arguments; observed ${JSON.stringify(passedArgs)}`);
      const script = readFileSync(join(root, 'scripts/win-actions/files-who-holds.ps1'), 'utf8');
      if (/RmShutdown|Stop-Process|\.Kill\s*\(/i.test(script)) return simWorldFailure('expected no process shutdown; observed a shutdown API in the action');
      const again = await invoke(book);
      if (again.result?.result?.message !== 'Excel holds it, since 09:12') return simWorldFailure(`expected repeated read to name Excel; observed ${JSON.stringify(again)}`);
      noHolder = true;
      const free = await invoke(book);
      if (!free.ok || free.result?.result?.message !== 'No local program was found. Check read-only status and your access rights.' || free.result?.result?.readOnly !== false) {
        return simWorldFailure(`expected no holder and read-only and rights guidance; observed ${JSON.stringify(free)}`);
      }
      const share = await invoke('\\\\server\\share\\Budget.xlsx');
      if (!share.ok || share.result?.result?.owner !== 'Alice' || share.result?.result?.remotePossible !== true) {
        return simWorldFailure(`expected remote holder warning and owner Alice; observed ${JSON.stringify(share)}`);
      }
      ctx.recorder.event('who-holds.checked', { cases: ['excel', 'free', 'share'] });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`expected action to complete; observed ${String(error)}`);
    } finally { console.log = originalLog; console.error = originalError; process.exitCode = exit; }
  },
}];
