// SIM-WORLD supervisors · GRANT-CLAUDE-SETTINGS-BACKUP-R2 (0.4.11 P1 · OP)
// Proves: apply -> human edit -> re-apply -> undo restores human original bytes,
// and re-apply never overwrites the original backup with a class-key file.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyClaudeCode,
  claudeSettingsPath,
  undoClaudeCode,
  type RelayConnection,
  type ToolConnectDeps,
} from '../../../kit/compute-grant/tool-connect.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const ID = 'GRANT-CLAUDE-SETTINGS-BACKUP-R2';
const TOKEN_1 = 'egs_SEATTOKENsim0123456789abcdefgh11';
const TOKEN_2 = 'egs_SEATTOKENsim0123456789abcdefgh22';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function run({ seed, recorder }: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), `grant-cc-backup-r2-s${seed}-`));
  try {
    // C1: existing original settings -> apply -> human edit -> re-apply -> undo == human original bytes
    const home1 = join(root, 'home-existing');
    const deps1: ToolConnectDeps = { home: home1, platform: 'linux', env: {} };
    const settings1 = claudeSettingsPath(deps1);
    const backup1 = `${settings1}.eln-class-backup`;
    mkdirSync(join(home1, '.claude'), { recursive: true });
    const origBytes = `{\n  "theme": "dark",\n  "seed": ${seed},\n  "env": { "ANTHROPIC_BASE_URL": "https://my-own.example", "FOO": "1" }\n}\r\n`;
    writeFileSync(settings1, origBytes);

    const conn1: RelayConnection = {
      relay: 'http://relay.test/',
      token: TOKEN_1,
      claudeModel: 'relay-model-under-test', // opaque: the scene checks backup bytes, not the model (llm-catalog-literals ratchet)
      owner: 'grant_a',
    };
    const a1 = applyClaudeCode(conn1, deps1);
    if (!a1.ok) return fail('c1-first-apply-failed', JSON.stringify(a1));

    // Human modifies settings.json while class setup is active (file still has class keys)
    const edited = JSON.parse(readFileSync(settings1, 'utf8')) as Record<string, unknown>;
    edited.permissions = { allow: ['Bash(ls)'] };
    writeFileSync(settings1, `${JSON.stringify(edited, null, 2)}\n`);

    // Re-apply class setup (e.g. rotated token)
    const conn2: RelayConnection = { ...conn1, token: TOKEN_2 };
    const a2 = applyClaudeCode(conn2, deps1);
    if (!a2.ok) return fail('c1-reapply-failed', JSON.stringify(a2));

    const backupAfterReapply = readFileSync(backup1, 'utf8');
    if (backupAfterReapply !== origBytes) {
      return fail('c1-backup-overwritten', JSON.stringify({ expected: origBytes, actual: backupAfterReapply }));
    }

    const u1 = undoClaudeCode(deps1, 'grant_a');
    if (!u1.changed) return fail('c1-undo-not-changed', JSON.stringify(u1));

    const restored = readFileSync(settings1, 'utf8');
    if (restored !== origBytes) {
      return fail('c1-restored-bytes-mismatch', JSON.stringify({ expected: origBytes, actual: restored }));
    }

    // C1b: absent original -> apply -> human edit -> re-apply -> undo removes settings.json and never writes class-key backup
    const home2 = join(root, 'home-absent');
    const deps2: ToolConnectDeps = { home: home2, platform: 'linux', env: {} };
    const settings2 = claudeSettingsPath(deps2);
    const backup2 = `${settings2}.eln-class-backup`;
    if (!applyClaudeCode(conn1, deps2).ok) return fail('c1b-first-apply-failed', 'apply failed');
    const edited2 = JSON.parse(readFileSync(settings2, 'utf8')) as Record<string, unknown>;
    edited2.theme = 'light';
    writeFileSync(settings2, `${JSON.stringify(edited2, null, 2)}\n`);
    if (!applyClaudeCode(conn2, deps2).ok) return fail('c1b-reapply-failed', 'reapply failed');
    if (existsSync(backup2)) {
      return fail('c1b-unexpected-backup-created', readFileSync(backup2, 'utf8'));
    }
    const u2 = undoClaudeCode(deps2, 'grant_a');
    if (!u2.changed || existsSync(settings2)) {
      return fail('c1b-undo-should-remove-file', JSON.stringify({ u2, exists: existsSync(settings2) }));
    }

    // E1: out-of-scope inputs keep baseline behavior (invalid JSON untouched; foreign owner not undone; no-state undo untouched)
    const home3 = join(root, 'home-edges');
    const deps3: ToolConnectDeps = { home: home3, platform: 'linux', env: {} };
    const settings3 = claudeSettingsPath(deps3);
    mkdirSync(join(home3, '.claude'), { recursive: true });
    writeFileSync(settings3, '{ broken');
    const invalidRes = applyClaudeCode(conn1, deps3);
    if (invalidRes.ok || readFileSync(settings3, 'utf8') !== '{ broken') {
      return fail('e1-invalid-json-changed', JSON.stringify(invalidRes));
    }

    const home4 = join(root, 'home-owner');
    const deps4: ToolConnectDeps = { home: home4, platform: 'linux', env: {} };
    applyClaudeCode(conn1, deps4);
    const foreignUndo = undoClaudeCode(deps4, 'grant_other');
    if (foreignUndo.changed !== false || foreignUndo.notOwner !== true) {
      return fail('e1-foreign-owner-undone', JSON.stringify(foreignUndo));
    }

    const home5 = join(root, 'home-no-state');
    const deps5: ToolConnectDeps = { home: home5, platform: 'linux', env: {} };
    const settings5 = claudeSettingsPath(deps5);
    mkdirSync(join(home5, '.claude'), { recursive: true });
    writeFileSync(settings5, origBytes);
    const noStateUndo = undoClaudeCode(deps5, 'grant_a');
    if (noStateUndo.changed !== false || readFileSync(settings5, 'utf8') !== origBytes) {
      return fail('e1-nostate-undo-touched', JSON.stringify(noStateUndo));
    }

    // U1: test-universe CLI (`simCli` with isolated stateRoot & CLAUDE_CONFIG_DIR) restores exact human original bytes after apply -> human edit -> re-apply -> undo
    const cliHome = join(root, 'u1-home');
    const cliClaudeDir = join(root, 'u1-claude');
    const cliStateRoot = join(root, 'u1-state');
    mkdirSync(cliHome, { recursive: true });
    mkdirSync(cliClaudeDir, { recursive: true });
    mkdirSync(cliStateRoot, { recursive: true });
    const depsCli: ToolConnectDeps = { home: cliHome, platform: 'linux', env: { CLAUDE_CONFIG_DIR: cliClaudeDir } };
    const settingsCli = claudeSettingsPath(depsCli);
    const backupCli = `${settingsCli}.eln-class-backup`;
    writeFileSync(settingsCli, origBytes);
    if (!applyClaudeCode(conn1, depsCli).ok) return fail('u1-apply1-failed', 'apply1 failed');
    const cliEdited = JSON.parse(readFileSync(settingsCli, 'utf8')) as Record<string, unknown>;
    cliEdited.permissions = { allow: ['Bash(pwd)'] };
    writeFileSync(settingsCli, `${JSON.stringify(cliEdited, null, 2)}\n`);
    if (!applyClaudeCode(conn2, depsCli).ok) return fail('u1-reapply-failed', 'reapply failed');
    if (readFileSync(backupCli, 'utf8') !== origBytes) {
      return fail('u1-backup-overwritten', readFileSync(backupCli, 'utf8'));
    }
    const cliUndo = await simCli(['grant', 'tools', '--undo', 'claude-code'], {
      mode: 'in-process',
      stateRoot: cliStateRoot,
      allowPaths: [['grant', 'tools']],
      env: { CLAUDE_CONFIG_DIR: cliClaudeDir },
    });
    if (cliUndo.exitCode !== 0 || readFileSync(settingsCli, 'utf8') !== origBytes) {
      return fail('u1-cli-undo-failed', JSON.stringify({ exitCode: cliUndo.exitCode, stdout: cliUndo.stdout, stderr: cliUndo.stderr }));
    }

    recorder.event('sup:grant-claude-settings-backup-r2', {
      seed,
      restoredExactBytes: restored === origBytes,
      absentRemoved: !existsSync(settings2),
      u1CliExitCode: cliUndo.exitCode,
    });
    return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: ID,
    title: 'GRANT-CLAUDE-SETTINGS-BACKUP-R2: re-apply after human edit preserves original backup and undo restores human original bytes',
    run,
  },
];
