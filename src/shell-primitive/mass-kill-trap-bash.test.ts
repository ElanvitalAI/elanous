// MASS-KILL-TRAP live scene — the Bash tool (every surface dispatches through dispatchBash) refuses the 12-06 15:15 outage
// command before any process is signalled.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { massKillRefusal } from './mass-kill-trap.js';
import { dispatchBash } from '../skills/tools/index.js';
import { runShellInvocationHold } from './runshell-invocation-hold.js';

describe('MASS-KILL-TRAP — the Bash tool refuses before any process is signalled', () => {
  test('SCENE live: a decoy process whose argv carries «-n» survives the incident command', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mass-kill-'));
    // A harmless stand-in for an els holder: its argv carries «-n» (holders carry --generation-nonce), so the incident command,
    // had it run, would have matched it.
    const decoy = spawn('bash', ['-c', 'sleep 30; true', 'mass-kill-decoy', '-n'], { detached: true, stdio: 'ignore' });
    try {
      // precondition: the BSD trap is real here — the trailing «-n» pattern selects the decoy
      if (process.platform === 'darwin') {
        const { spawnSync } = await import('node:child_process');
        const listed = spawnSync('pgrep', ['-f', 'zz-mass-kill-decoy-none.sh', '-n'], { encoding: 'utf8' }).stdout.split(/\s+/u);
        expect(listed).toContain(String(decoy.pid));
      }
      const result = await dispatchBash({ command: 'pkill -f "zz-mass-kill-decoy-none.sh" -n 2>/dev/null; echo ran' }, { cwd: dir });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('MASS-KILL-TRAP');
      expect(result.stdout).not.toContain('ran');
      // the decoy is still alive — nothing was signalled
      expect(() => process.kill(decoy.pid!, 0)).not.toThrow();
    } finally {
      try { process.kill(decoy.pid!, 'SIGKILL'); } catch { /* gone */ }
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test('refusal names the safe form', () => {
    expect(massKillRefusal({ program: 'pkill', reason: 'x' })).toContain('kill <pid>');
  });
});

describe('MASS-KILL-TRAP — the RunShell entry holds it', () => {
  test('RunShell entry (runShellInvocationHold): pipe, wrapper and incident forms are held destructive', () => {
    expect(runShellInvocationHold('bash', ['-c', 'pgrep -f holder-main | xargs kill'], '/tmp')?.class).toBe('destructive');
    expect(runShellInvocationHold('pkill', ['-f', 'rest.sh', '-n'], '/tmp')?.class).toBe('destructive');
    expect(runShellInvocationHold('sudo', ['-u', 'joosung', 'pkill', '-f', 'holder-main'], '/tmp')?.class).toBe('destructive');
    expect(runShellInvocationHold('pkill', ['-f', 'rail-asap-on-merge.sh'], '/tmp')).toBeNull();
  });
});
