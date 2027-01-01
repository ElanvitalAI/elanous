import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { installResidentDaemon, statusResidentDaemon, uninstallResidentDaemon } from '../../../nexus/install/index.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldScenarios } from '../desktop/win-automations-logon.js';

const [operating, explicit, sentinel] = process.argv.slice(2);
assert.ok(operating && explicit && sentinel);
assert.equal(resourceLedgerPath(), operating);
const shim = 'C:\\Users\\student\\AppData\\Local\\elanous\\bin\\elanous.cmd';
const shimText = '@echo off\r\n"C:\\Users\\student\\AppData\\Local\\elanous\\bun\\bun.exe" "%~dp0..\\current\\node_modules\\elanous\\bin\\elanous.mjs" %*\r\n';
let installed = false;
const runCli = async (cmd: string[]) => {
  if (cmd[1] === '/Create') { installed = true; return { exitCode: 0, stdout: 'SUCCESS', stderr: '' }; }
  if (cmd[1] === '/Delete') { installed = false; return { exitCode: 0, stdout: 'SUCCESS', stderr: '' }; }
  if (cmd[1] === '/Query' && installed) return { exitCode: 0, stdout: 'TaskName: \\ElanousNexus\r\nStatus: Ready\r\n', stderr: '' };
  return { exitCode: 1, stdout: '', stderr: 'not found' };
};
const windowsLogon = { localAppData: 'C:\\Users\\student\\AppData\\Local', readFile: (path: string) => {
  if (path !== shim) throw new Error('unexpected shim');
  return shimText;
}, runCli, host: 'scene-host' };
for (let i = 0; i < 2; i++) {
  const result = await installResidentDaemon({ platformOverride: 'win32', windowsLogon });
  assert.equal(result.backend, 'windows-logon');
  assert.equal(result.result.outcome, 'installed');
  if (result.backend !== 'windows-logon' || result.result.outcome !== 'installed') throw new Error('install failed');
  assert.equal(result.result.registeredInLedger, false);
}
assert.equal((await statusResidentDaemon({ platformOverride: 'win32', windowsLogon })).result.outcome, 'installed');
assert.equal((await uninstallResidentDaemon({ platformOverride: 'win32', windowsLogon })).result.outcome, 'uninstalled');
const registered = await installResidentDaemon({ platformOverride: 'win32', ledgerPath: explicit, windowsLogon });
assert.equal(registered.backend, 'windows-logon');
if (registered.backend !== 'windows-logon' || registered.result.outcome !== 'installed') throw new Error('explicit install failed');
assert.equal(registered.result.registeredInLedger, true);
const rows = readFileSync(explicit, 'utf8').trim().split('\n').map(line => JSON.parse(line));
assert.equal(rows.length, 1);
assert.equal(rows[0].actor.id, 'win-logon:ElanousNexus@scene-host');
for (const scene of simWorldScenarios) {
  const result = await scene.run({ world: 'desktop', scenarioId: scene.id, engine: 'legacy', seed: 1, universeRoot: process.env.HOME!, random: () => 0, device: () => { throw new Error('unexpected device'); }, recorder: { event() {} } } as never);
  assert.equal(result.ok, true, scene.id);
}
if (sentinel === 'absent') assert.equal(existsSync(operating), false);
else assert.equal(readFileSync(operating, 'utf8'), sentinel);
