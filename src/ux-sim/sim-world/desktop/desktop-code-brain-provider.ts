import { simWorldFailure, type SimWorldScenario } from '../types.js';

// The boot fixture checks the persisted config and setup status. The replay also
// sends a runtime chat to a fake OpenRouter that authenticates the vault key.
const checks = [
  'the daemon boot step (loadBrainKeys',
  'replay 12-11',
  'a provider the person chose that works',
  'empty vault on restart',
  'a code applied on a PC',
  'heal skips a first key row',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-CODE-BRAIN-PROVIDER',
  title: 'Daemon selects a usable vault provider and preserves signed-in Codex',
  async run(ctx) {
    const child = Bun.spawn({
      cmd: [process.execPath, 'test', 'src/onboarding/brain-route.cli.sim.test.ts',
        'src/kit/compute-grant/code-brain.sim.test.ts', '--test-name-pattern', 'DESKTOP-CODE-BRAIN-PROVIDER'],
      env: { PATH: process.env.PATH, HOME: ctx.universeRoot, TMPDIR: ctx.universeRoot, NO_COLOR: '1' },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    // Reject empty/partial discovery even when Bun exits successfully. Keep raw
    // output out of the receipt because failed assertions can include key data.
    const passed = (out + err).split('\n').filter(line => line.startsWith('(pass) DESKTOP-CODE-BRAIN-PROVIDER'));
    const missing = checks.filter(check => !passed.some(line => line.includes(check)));
    ctx.recorder.event('desktop.brain.boot', { code, passed: passed.length, missing });
    if (code !== 0 || missing.length) return simWorldFailure(`Provider tests exited ${code}, missing passes: ${missing.join(', ')}`);
    return { ok: true };
  },
}];
