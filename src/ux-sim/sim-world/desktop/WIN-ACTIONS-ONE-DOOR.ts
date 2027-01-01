import { mkdtempSync, mkdirSync, writeFileSync, rmSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerWinDoCommands } from '../../../cli/win-do-cli.js';
import { runtimeRoot } from '../../../instance/cli-bin.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-ACTIONS-ONE-DOOR', title: 'Windows actions use one discoverable door and require approval for changes',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'win-actions-'));
    const originalLog = console.log, originalError = console.error, exit = process.exitCode;
    let out: string[] = [], err: string[] = [], starts = 0, stdout = '{"windows":"Windows 11"}';
    try {
      mkdirSync(join(root, 'graphs/win-actions'), { recursive: true });
      const descriptor = (name: string, kind: string) => `name: ${name}\ndescription: example\nkind: ${kind}\nrun:\n  ps: scripts/win-actions/example.ps1\n`;
      // ps1-encoding: not-ps1 writes graphs/win-actions/about.yaml
      writeFileSync(join(root, 'graphs/win-actions/about.yaml'), descriptor('pc.about', 'read'));
      // ps1-encoding: not-ps1 writes graphs/win-actions/new.yaml
      writeFileSync(join(root, 'graphs/win-actions/new.yaml'), descriptor('new.action', 'read'));
      // ps1-encoding: not-ps1 writes graphs/win-actions/change.yaml
      writeFileSync(join(root, 'graphs/win-actions/change.yaml'), descriptor('new.change', 'change'));
      // ps1-encoding: not-ps1 writes graphs/win-actions/broken.yaml
      writeFileSync(join(root, 'graphs/win-actions/broken.yaml'), 'kind: [');
      console.log = (...v) => out.push(v.join(' ')); console.error = (...v) => err.push(v.join(' '));
      const invoke = async (...args: string[]) => {
        out = []; err = []; process.exitCode = 0;
        const program = new Command(); registerWinDoCommands(program, { root, spawn: () => { starts++; return { status: 0, stdout }; } });
        await program.parseAsync(['node', 'eln', 'win', 'do', ...args]);
      };
      const check = (condition: boolean, expected: string, observed: unknown) => { if (!condition) throw Error(`expected ${expected}; observed ${JSON.stringify(observed)}`); };
      await invoke(); check(out[0]?.includes('new.action') && err.some(x => x.includes('broken.yaml')), 'new action listed and broken.yaml named', { out, err });
      await invoke('pc.about'); check(JSON.parse(out[0]!).result.windows === 'Windows 11', 'pc.about JSON', out);
      await invoke('new.action'); check(JSON.parse(out[0]!).ok && starts === 2, 'new descriptor runs without shared edits', { out, starts });
      await invoke('new.change'); check(JSON.parse(out[0]!).approvalRequired && starts === 2, 'change denied without a process', { out, starts });
      stdout = 'not JSON\nmore'; await invoke('new.action'); check(err.some(x => x.includes('not JSON')), 'invalid JSON error names first line', err);
      // A separate person's walk uses the shipped pc.about descriptor and an isolated config.
      const personRoot = join(root, 'person');
      mkdirSync(join(personRoot, 'graphs/win-actions'), { recursive: true });
      copyFileSync(join(runtimeRoot(), 'graphs/win-actions/pc.about.yaml'), join(personRoot, 'graphs/win-actions/pc.about.yaml'));
      writeFileSync(join(personRoot, 'graphs/win-actions/change.yaml'), descriptor('person.change', 'change'));
      const inputPath = join(personRoot, 'input.json');
      writeFileSync(inputPath, JSON.stringify({ setting: 'example' }));
      const calls: { file: string; args: string[]; input: string }[] = [];
      const personInvoke = async (...args: string[]) => {
        out = []; err = []; process.exitCode = 0;
        const program = new Command();
        registerWinDoCommands(program, { root: personRoot, configRoot: join(personRoot, 'config'), spawn: (file, args, _env, input) => {
          calls.push({ file, args, input });
          return { status: 0, stdout: JSON.stringify({ windows: 'Windows 11', architecture: '64-bit' }) };
        } });
        await program.parseAsync(['node', 'eln', 'win', 'do', ...args]);
      };
      await personInvoke('pc.about');
      check(out.length === 1 && JSON.stringify(JSON.parse(out[0]!)) === JSON.stringify({ ok: true, action: 'pc.about', result: { windows: 'Windows 11', architecture: '64-bit' } }) && process.exitCode === 0, 'person receives pc.about JSON success', { out, err, exitCode: process.exitCode });
      check(calls.length === 1 && calls[0]!.args.includes(join(personRoot, 'scripts/win-actions/pc.about.ps1')) && calls[0]!.input === '{}', 'pc.about starts its PowerShell script once with default input', calls);
      const beforeChange = calls.length;
      await personInvoke('person.change', '--input', inputPath);
      check(calls.length === beforeChange, 'unapproved person.change starts zero processes', calls.slice(beforeChange));
      check(out.length === 1 && JSON.stringify(JSON.parse(out[0]!)) === JSON.stringify({ ok: false, approvalRequired: true, action: 'person.change', kind: 'change', input: { setting: 'example' }, description: 'example' }) && process.exitCode === 1, 'person receives approval required for this change and input', { out, err, exitCode: process.exitCode });
      ctx.recorder.event('windows.actions.walk', { ok: true });
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
    finally { console.log = originalLog; console.error = originalError; process.exitCode = exit; rmSync(root, { recursive: true, force: true }); }
  },
}];
