// MAC-ONBOARD-DOCTOR-TOOLS — `eln doctor --onboarding` on synthetic macOS machines through the real CLI entry:
//   brew present · nothing installed → Codex CLI / Claude Desktop rows carry the brew cask fix lines · Codex desktop says `codex app`
//   brew absent → the same rows become download steps (never a brew line that cannot run) · installed apps in /Applications read ✓
import assert from 'node:assert/strict';
import { Command } from 'commander';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import type { OnboardingDeps } from '../../../cli/doctor-onboarding.js';
import type { SimWorldScenario } from '../types.js';

function mac(files: string[], brew: boolean, onPath: Record<string, string> = {}): OnboardingDeps {
  const set = new Set(files);
  return {
    platform: 'darwin', env: { PATH: '/usr/bin:/bin:/Users/student/.local/bin' }, home: '/Users/student', exists: (p) => set.has(p),
    run: (cmd, args) => {
      if (cmd === 'sh' && args[1] === 'command -v brew') return brew ? { code: 0, stdout: '/opt/homebrew/bin/brew\n' } : { code: 1, stdout: '' };
      if (cmd === 'sh') { const name = args[1]!.replace('command -v ', ''); return onPath[name] ? { code: 0, stdout: `${onPath[name]}\n` } : { code: 1, stdout: '' }; }
      if (cmd === 'curl') return { code: 0, stdout: '{"v":1,"channels":{"dev":{"version":"0.0.0-test"}},"test_only":true}' };
      if (args[0] === '--version') return { code: 0, stdout: `${cmd.split('/').pop()} 1.0.0\n` };
      return null;
    },
  };
}

type Report = { env: { id: string; status: string }[]; tools: { tool: string; status: string; installed: boolean; fix?: string; human?: string }[] };
async function doctor(probe: OnboardingDeps): Promise<Report> {
  const lines: string[] = [];
  const program = new Command().exitOverride();
  registerDoctorCommand(program, { out: { log: async (v: string) => { lines.push(v); } }, err: { error: () => {} }, setExitCode: () => {}, onboardingDeps: probe } as never);
  await program.parseAsync(['node', 'eln', 'doctor', '--onboarding', '--json']);
  return JSON.parse(lines.join('\n')) as Report;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MAC-ONBOARD-DOCTOR-TOOLS',
    title: 'macOS: brew present → cask fix lines · brew absent → download steps · installed apps read ✓',
    async run(ctx) {
      const withBrew = await doctor(mac([], true));
      assert.equal(withBrew.env.find((e) => e.id === 'brew')?.status, 'ok');
      assert.equal(withBrew.tools.find((t) => t.tool === 'codex-cli')?.fix, 'brew install --cask codex');
      assert.equal(withBrew.tools.find((t) => t.tool === 'claude-desktop')?.fix, 'brew install --cask claude');
      assert.match(withBrew.tools.find((t) => t.tool === 'codex-desktop')?.human ?? '', /codex app/);
      const noBrew = await doctor(mac([], false));
      assert.equal(noBrew.env.find((e) => e.id === 'brew')?.status, 'human');
      const cd = noBrew.tools.find((t) => t.tool === 'claude-desktop')!;
      assert.equal(cd.fix, undefined);
      assert.match(cd.human ?? '', /https:\/\/claude\.ai\/download/);
      const installed = await doctor(mac(['/Applications/Claude.app', '/Applications/Antigravity.app', '/Users/student/.codex/auth.json'], true, { codex: '/opt/homebrew/bin/codex' }));
      for (const id of ['claude-desktop', 'antigravity-app', 'codex-cli']) assert.ok(installed.tools.find((t) => t.tool === id)?.installed, `${id} installed`);
      assert.equal(installed.tools.find((t) => t.tool === 'codex-cli')?.status, 'ok');
      ctx.recorder.event('onboarding.mac.rows', { withBrew: withBrew.tools.map((t) => `${t.tool}:${t.status}`), noBrew: noBrew.tools.map((t) => `${t.tool}:${t.status}`) });
      return { ok: true };
    },
  },
];
