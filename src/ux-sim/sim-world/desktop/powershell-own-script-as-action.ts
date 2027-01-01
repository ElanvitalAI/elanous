import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { Command } from 'commander';
import { registerWinDoCommands } from '../../../cli/win-do-cli.js';
import { setShellApprover } from '../../../shell-primitive/runtime.js';
import type { SimWorldScenario } from '../types.js';

const runPowerShell = (_file: string, args: string[], env: NodeJS.ProcessEnv, data: string) => spawnSync('pwsh', args, { env, input: data, encoding: 'utf8' });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POWERSHELL-OWN-SCRIPT-AS-ACTION', title: 'Inspect a personal script without executing it',
  async run(ctx) {
    const root = ctx.universeRoot;
    const originalLog = console.log, originalError = console.error, exit = process.exitCode;
    let out: string[] = [], err: string[] = [];
    const check = (condition: boolean, expected: string, observed: unknown) => {
      if (!condition) throw Error(`expected ${expected}; observed ${JSON.stringify(observed)}`);
    };
    try {
      mkdirSync(join(root, 'graphs/win-actions'), { recursive: true });
      mkdirSync(join(root, 'scripts/win-actions'), { recursive: true });
      copyFileSync('graphs/win-actions/scripts.inspect.yaml', join(root, 'graphs/win-actions/scripts.inspect.yaml'));
      copyFileSync('graphs/win-actions/scripts.adopt.yaml', join(root, 'graphs/win-actions/scripts.adopt.yaml'));
      writeFileSync(join(root, 'graphs/win-actions/report.yaml'), 'name: report\ndescription: bundled\nkind: read\nrun:\n  ps: scripts/win-actions/example.ps1\n');
      copyFileSync('scripts/win-actions/scripts-inspect.ps1', join(root, 'scripts/win-actions/scripts-inspect.ps1'));
      const script = join(root, 'report.ps1'), marker = join(root, 'ran.txt'), input = join(root, 'input.json');
      const text = `<#\n.SYNOPSIS\nMake a report\n#>\nparam([Parameter(Mandatory)][string]$Name, [ValidateSet('red','blue')][string]$Color = 'red', [int]$Count = 3, [switch]$Detailed)\nSet-Content -LiteralPath '${marker}' -Value 'ran'\n`;
      // ps1-encoding: fixture source is read, never executed
      writeFileSync(script, text);
      console.log = (...v) => out.push(v.join(' ')); console.error = (...v) => err.push(v.join(' '));
      const invoke = async (...args: string[]) => {
        out = []; err = []; process.exitCode = 0;
        const program = new Command();
        registerWinDoCommands(program, { root, configRoot: root, spawn: runPowerShell });
        await program.parseAsync(['node', 'eln', 'win', 'do', ...args]);
      };
      await invoke();
      check(JSON.parse(out[0]!).some((a: { name: string }) => a.name === 'scripts.inspect'), 'scripts.inspect listed', { out, err });
      writeFileSync(input, JSON.stringify({ path: script }));
      await invoke('scripts.inspect', '--input', input);
      const inspected = JSON.parse(out[0]!).result;
      check(inspected.ok === true && inspected.result.name === 'report' && inspected.result.synopsis === 'Make a report', 'script name and synopsis', inspected);
      check(JSON.stringify(inspected.result.input.properties) === JSON.stringify({ Name: { type: 'string' }, Color: { type: 'string', enum: ['red', 'blue'], default: 'red' }, Count: { type: 'integer', default: 3 }, Detailed: { type: 'boolean' } }) && JSON.stringify(inspected.result.input.required) === '["Name"]', 'four parameter types, choices, defaults and mandatory Name', inspected);
      check(!existsSync(marker) && readFileSync(script, 'utf8') === text, 'script not executed or modified', { marker: existsSync(marker), text: readFileSync(script, 'utf8') });
      await invoke('scripts.adopt', '--input', input);
      check(JSON.parse(out[0]!).approvalRequired === true, 'adoption requires approval', out);
      setShellApprover(async () => 'allow-once');
      await invoke('scripts.adopt', '--input', input);
      const adopted = JSON.parse(out[0]!).result.result;
      check(adopted.name === 'my.report' && adopted.kind === 'change' && adopted.title === 'Make a report', 'conflicting action adopted as my.report, default change', adopted);
      check(JSON.stringify(adopted.input.properties) === JSON.stringify({ Name: { type: 'string' }, Color: { type: 'string', enum: ['red', 'blue'], default: 'red' }, Count: { type: 'integer', default: 3 }, Detailed: { type: 'boolean' } }) && JSON.stringify(adopted.input.required) === '["Name"]' && adopted.run.personal.path === script && /^[a-f0-9]{64}$/.test(adopted.run.personal.sha256), 'descriptor contains parsed input, script path and digest', adopted);
      await invoke();
      check(JSON.parse(out[0]!).some((a: { name: string }) => a.name === 'my.report'), 'personal action listed with bundled actions', out);
      writeFileSync(input, JSON.stringify({ path: script, readOnly: true }));
      await invoke('scripts.adopt', '--input', input);
      const readonly = JSON.parse(out[0]!).result.result;
      check(readonly.name === 'my.my.report' && readonly.kind === 'read', 'declared read-only action and repeated collision', readonly);
      check(!existsSync(marker) && readFileSync(script, 'utf8') === text, 'adoption does not execute or modify the script', { marker: existsSync(marker) });
      // ps1-encoding: fixture for secret parameter refusal
      writeFileSync(script, 'param([SecureString]$Password)');
      await invoke('scripts.inspect', '--input', input);
      check(JSON.parse(out[0]!).result.error.message.includes('Password'), 'secret parameter rejected with its name', out);
      await invoke('scripts.adopt', '--input', input);
      check(err.some(line => line.includes('Password')), 'adoption rejects secret parameter with its name', err);
      // ps1-encoding: fixture for secret credential refusal
      writeFileSync(script, 'param([PSCredential]$Credential)');
      await invoke('scripts.adopt', '--input', input);
      check(err.some(line => line.includes('Credential')), 'adoption rejects credential parameter with its name', err);
      // ps1-encoding: fixture for parser diagnostics
      writeFileSync(script, 'param(\n[string]$Name\n');
      await invoke('scripts.inspect', '--input', input);
      check(/line [0-9]+/.test(JSON.parse(out[0]!).result.error.message), 'syntax error reports a line', out);
      ctx.recorder.event('script.inspected', { ok: true });
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
    finally { setShellApprover(null); console.log = originalLog; console.error = originalError; process.exitCode = exit; }
  },
}];
