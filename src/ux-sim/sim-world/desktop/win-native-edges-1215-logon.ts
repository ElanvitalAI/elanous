import assert from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { installResidentDaemon } from '../../../nexus/install/index.js';

async function observe() {
  const dir = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? join(sep, 'tmp') : tmpdir(), 'logon-priority-'));
  try {
    const common = join(dir, 'common.jsonl');
    const nested = join(dir, 'windows.jsonl');
    const opts = { platformOverride: 'win32' as const, ledgerPath: common, windowsLogon: {
      ledgerPath: nested, localAppData: 'C:\\Users\\tester\\AppData\\Local',
      readFile: () => '@echo off\r\nrem elanous-wrapper\r\n"C:\\Users\\tester\\AppData\\Local\\elanous\\bun\\bun.exe" "%~dp0..\\current\\node_modules\\elanous\\bin\\elanous.mjs" %*\r\n',
      runCli: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    } };
    const install = await installResidentDaemon(opts);
    assert.equal(install.result.outcome, 'installed');
    assert.equal(existsSync(common), false);
    const first = readFileSync(nested, 'utf8');
    assert.match(first, /ElanousNexus/);
    return { common: existsSync(common), windows: existsSync(nested) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-NATIVE-EDGES-1215-LOGON',
  title: 'Windows logon ledger overrides the common ledger',
  async run(ctx) {
    ctx.recorder.event('windows.logon', await observe());
    return { ok: true };
  },
}];
