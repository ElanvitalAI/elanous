import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerWinDoCommands } from '../../../cli/win-do-cli.js';
import { setShellApprover } from '../../../shell-primitive/runtime.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PRINTER-JOB-STUCK', title: 'An approved own print job can be cancelled without touching a colleague',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'printer-'));
    const state = join(dir, 'jobs.json'), wrapper = join(dir, 'windows.ps1'), input = join(dir, 'input.json');
    const oldLog = console.log, oldError = console.error, oldExit = process.exitCode;
    let out: string[] = [], err: string[] = [], starts = 0;
    try {
      writeFileSync(state, JSON.stringify([{ ID: 7, UserName: 'ACME\\alice', DocumentName: 'report.pdf' }, { ID: 8, UserName: 'ACME\\bob', DocumentName: 'private.pdf' }]));
      writeFileSync(wrapper, `
function Get-CimInstance { param($ClassName, $Filter) return @{ ProcessId = $PID } }
function Invoke-CimMethod { param($InputObject, $MethodName) return @{ ReturnValue = 0; Domain = 'ACME'; User = 'alice' } }
function Get-PrintJob { param($PrinterName) if ($PrinterName -ne 'Office') { throw 'offline' }; return @(Get-Content -Raw -LiteralPath $env:FAKE_JOBS | ConvertFrom-Json) }
function Remove-PrintJob { param($InputObject) $remaining = @(Get-Content -Raw -LiteralPath $env:FAKE_JOBS | ConvertFrom-Json | Where-Object { $_.ID -ne $InputObject.ID }); ConvertTo-Json -InputObject $remaining -Compress | Set-Content -LiteralPath $env:FAKE_JOBS }
. $env:PRINTER_SCRIPT
`);
      console.log = (...args) => out.push(args.join(' '));
      console.error = (...args) => err.push(args.join(' '));
      const invoke = async (value: object, approve: boolean) => {
        out = []; err = []; process.exitCode = 0;
        writeFileSync(input, JSON.stringify(value));
        setShellApprover(approve ? async () => 'allow-once' : null);
        const program = new Command();
        registerWinDoCommands(program, { root: process.cwd(), spawn: (_file, _args, env, data) => {
          starts++;
          return spawnSync('pwsh', ['-NonInteractive', '-File', wrapper], { env: { ...env, FAKE_JOBS: state, PRINTER_SCRIPT: join(process.cwd(), 'scripts/win-actions/printer-cancel.ps1') }, input: data, encoding: 'utf8' });
        } });
        await program.parseAsync(['node', 'test', 'win', 'do', 'printer.cancel', '--input', input]);
        if (out.length !== 1) throw Error(`expected one response; observed ${JSON.stringify({ out, err })}`);
        return JSON.parse(out[0]!);
      };
      const check = (condition: boolean, expected: string, observed: unknown) => { if (!condition) throw Error(`expected ${expected}; observed ${JSON.stringify(observed)}`); };
      const selected = { printer: 'Office', id: 7, document: 'report.pdf' };
      let result = await invoke(selected, false);
      check(result.approvalRequired === true && starts === 0, 'approval before execution', result);
      result = await invoke({ printer: 'Office', id: 8, document: 'private.pdf' }, true);
      check(result.ok === false && result.result?.error?.code === 'job_mismatch', 'colleague cancellation refused', result);
      result = await invoke({ ...selected, document: 'wrong.pdf' }, true);
      check(result.ok === false && result.result?.error?.code === 'job_mismatch', 'wrong document refused', result);
      result = await invoke(selected, true);
      check(result.ok === true && result.result?.result?.cancelled === true, 'approved own document cancelled', result);
      const remaining = JSON.parse(readFileSync(state, 'utf8'));
      check(remaining.length === 1 && remaining[0].ID === 8 && remaining[0].DocumentName === 'private.pdf', 'colleague job remains unchanged', remaining);
      result = await invoke(selected, true);
      check(result.ok === false && result.result?.error?.code === 'job_gone', 'missing job reported without removal', result);
      result = await invoke({ ...selected, printer: 'offline' }, true);
      check(result.ok === false && result.result?.error?.code === 'printer_cancel_failed', 'unavailable queue reported as failure', result);
      ctx.recorder.event('printer.cancel.approved', { ok: true });
      return { ok: true };
    } catch (e) { return { ok: false, diff: String(e) }; }
    finally { setShellApprover(null); console.log = oldLog; console.error = oldError; process.exitCode = oldExit; rmSync(dir, { recursive: true, force: true }); }
  },
}];
