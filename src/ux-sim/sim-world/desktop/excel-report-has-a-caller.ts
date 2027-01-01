import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { Command } from 'commander';
import { registerWinDoCommands } from '../../../cli/win-do-cli.js';
import { setShellApprover } from '../../../shell-primitive/runtime.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EXCEL-REPORT-HAS-A-CALLER', title: 'Excel reports keep a copy and read-only actions need no approval',
  async run(ctx) {
    const out: string[] = [], errors: string[] = [];
    const oldLog = console.log, oldError = console.error, oldExit = process.exitCode, oldCwd = process.cwd();
    const oldEnv = { ...process.env };
    try {
      const lock = parse(readFileSync(join(oldCwd, 'graphs/policies/win-pwsh-runtime.lock.yaml'), 'utf8'));
      const device = 'C:\\sim-excel';
      process.chdir(ctx.universeRoot);
      process.env.ELANOUS_BUNDLED_PWSH_DIR = device;
      process.env.LOCALAPPDATA = 'C:\\sim-local';
      process.env.PROCESSOR_ARCHITECTURE = 'AMD64';
      delete process.env.PROCESSOR_ARCHITEW6432;
      process.env.PATH = `${ctx.universeRoot}:${oldEnv.PATH ?? ''}`;
      process.env.SIM_EXCEL_ARGS = join(ctx.universeRoot, 'args.json');
      writeFileSync(`${device}\\.elanous-runtime.json`, JSON.stringify({ schema: 1, version: lock.version, arch: 'x64', zipSha256: lock.arch.x64.sha256 }));
      const executable = `${device}\\pwsh.exe`;
      // Fake only the external PowerShell/Excel device; input and workbook remain in the scene universe.
      writeFileSync(executable, `#!${process.execPath}\n` + String.raw`
const fs = require('node:fs');
const job = JSON.parse(fs.readFileSync(0, 'utf8'));
fs.writeFileSync(process.env.SIM_EXCEL_ARGS, JSON.stringify(process.argv.slice(2)));
if (process.env.SIM_EXCEL_STATUS) { console.log(JSON.stringify({status: process.env.SIM_EXCEL_STATUS})); process.exit(0); }
const rows = JSON.parse(fs.readFileSync(job.file, 'utf8'));
if (job.write) {
  const changed = structuredClone(rows);
  changed[job.write.row - 1][job.write.column - 1] = job.write.value;
  fs.writeFileSync(job.file, JSON.stringify(changed));
}
console.log(JSON.stringify({status: job.write ? 'saved' : 'read', rows}));
`);
      chmodSync(executable, 0o755);
      const file = join(ctx.universeRoot, 'report.xlsx');
      const input = join(ctx.universeRoot, 'input.json');
      writeFileSync(file, '[["Item","Qty"],["Pen",3]]');
      console.log = (...v) => out.push(v.join(' ')); console.error = (...v) => errors.push(v.join(' '));
      const check = (condition: boolean, expected: string, observed: unknown) => { if (!condition) throw Error(`expected ${expected}; observed ${JSON.stringify(observed)}`); };
      const invoke = async (name: string, data: unknown) => {
        writeFileSync(input, JSON.stringify(data)); out.length = 0; errors.length = 0; process.exitCode = 0;
        const program = new Command(); registerWinDoCommands(program, { root: oldCwd });
        await program.parseAsync(['node', 'eln', 'win', 'do', name, '--input', input]);
        return JSON.parse(out[0] ?? '{}');
      };
      const read = { file, sheet: 'Inventory', table: 'Stock' };
      const write = { ...read, write: { row: 2, column: 2, value: 7 } };
      setShellApprover(null);
      const denied = await invoke('excel.report', write);
      check(denied.approvalRequired === true, 'change requires approval', { denied, errors });
      const before = await invoke('excel.read-table', read);
      check(JSON.stringify(before.result?.result?.table) === '{"name":"Stock","rows":[["Item","Qty"],["Pen",3]]}', 'read-only table without approval', { before, errors });
      check(readFileSync(file, 'utf8') === '[["Item","Qty"],["Pen",3]]', 'read-only workbook unchanged', readFileSync(file, 'utf8'));
      setShellApprover(async () => 'allow-once');
      const saved = await invoke('excel.report', write);
      check(JSON.stringify(saved.result?.result?.table) === '{"name":"Stock","rows":[["Item","Qty"],["Pen",3]]}', 'original named table', { saved, errors });
      check(readFileSync(file, 'utf8') === '[["Item","Qty"],["Pen",7]]', 'saved cell value 7', readFileSync(file, 'utf8'));
      const backup = saved.result?.result?.backup;
      check(typeof backup === 'string' && backup.startsWith(join(ctx.universeRoot, 'report.before-')) && readFileSync(backup, 'utf8') === '[["Item","Qty"],["Pen",3]]', 'named sibling backup contains original', backup);
      const args = readFileSync(process.env.SIM_EXCEL_ARGS!, 'utf8');
      check(!args.includes(file) && !args.includes('Inventory') && !args.includes('Stock'), 'user input absent from PowerShell command line', args);
      const after = await invoke('excel.read-table', read);
      check(JSON.stringify(after.result?.result?.table) === '{"name":"Stock","rows":[["Item","Qty"],["Pen",7]]}', 'read reflects saved cell', { after, errors });
      process.env.SIM_EXCEL_STATUS = 'locked';
      const locked = await invoke('excel.report', write);
      check(locked.result?.error?.code === 'locked' && readFileSync(file, 'utf8') === '[["Item","Qty"],["Pen",7]]', 'locked workbook untouched and identified', { locked, errors });
      process.env.SIM_EXCEL_STATUS = 'missing-app';
      const missing = await invoke('excel.report', write);
      check(missing.result?.error?.code === 'missing-excel' && missing.result.error.message.includes('another spreadsheet'), 'missing Excel and alternative named', { missing, errors });
      ctx.recorder.event('excel.report', { saved: true, backup: true, readOnly: true });
      return { ok: true };
    } catch (e) { return { ok: false, diff: String(e) }; }
    finally {
      setShellApprover(null); console.log = oldLog; console.error = oldError; process.exitCode = oldExit;
      process.chdir(oldCwd);
      for (const key of Object.keys(process.env)) if (!(key in oldEnv)) delete process.env[key];
      Object.assign(process.env, oldEnv);
    }
  },
}];
