import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import type { SimWorldScenario } from '../types.js';

interface PowerCase {
  name: string;
  laptop: boolean;
  check: boolean;
  sleepDisabled: number;
  source: string;
  output: string;
  absent?: string;
  warning?: string;
  writes: boolean;
  sudo?: boolean;
}

const { fixture } = Bun.YAML.parse(readFileSync(new URL('../../worlds/packs/supervisors/ALWAYS-ON-LAPTOP-PROFILE.yaml', import.meta.url), 'utf8')) as {
  fixture: {
    script: string;
    laptop: string;
    desktop: string;
    timeoutMs: number;
    laptopCommand: string;
    desktopCommand: string;
    cases: PowerCase[];
  };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ALWAYS-ON-LAPTOP-PROFILE',
  title: 'Fleet setup reads laptop power state and applies the selected machine profile',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'fleet-power-'));
    try {
      const calls = join(dir, 'ssh-calls');
      writeFileSync(join(dir, 'ssh'), `#!/bin/bash
cmd="\${@: -1}"
printf '%s\\n' "$cmd" >> "$CALLS"
case "$cmd" in
  *'all_proxy; true'|*'sudo -n pmset -a '*) exit 0 ;;
  *'sudo -n true') test "$ALLOW_SUDO" = 1 ;;
  *'uname -s') echo Darwin ;;
  *'pmset -g batt') printf "Now drawing from '%s' \\t\\n" "$POWER_SOURCE" ;;
  *'pmset -g') printf 'System-wide power settings:\\n SleepDisabled %s\\n' "$SLEEP_DISABLED" ;;
  *'defaults read'*) echo 0 ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
      writeFileSync(join(dir, 'kubectl'), '#!/bin/bash\nexit 1\n', { mode: 0o755 });
      const bun = process.execPath;
      writeFileSync(join(dir, 'bun'), `#!/bin/bash
[ "$BLOCK_POLICY_PARSER" = 1 ] && [ "$1" = -e ] && exit 127
exec "$REAL_BUN" "$@"
`, { mode: 0o755 });
      const failures: string[] = [];
      for (const testCase of fixture.cases) {
        writeFileSync(calls, '');
        const host = testCase.laptop ? fixture.laptop : fixture.desktop;
        const result = spawnSync('bash', [fileURLToPath(new URL(fixture.script, new URL('../../../../', import.meta.url))), host, ...(testCase.check ? ['--check'] : [])], {
          encoding: 'utf8',
          timeout: fixture.timeoutMs,
          env: {
            ...process.env,
            HOME: dir,
            TMPDIR: dir,
            PATH: `${dir}:${process.env.PATH ?? ''}`,
            CALLS: calls,
            REAL_BUN: bun,
            ALLOW_SUDO: testCase.sudo === false ? '0' : '1',
            BLOCK_POLICY_PARSER: testCase.laptop ? '0' : '1',
            POWER_SOURCE: testCase.source,
            SLEEP_DISABLED: String(testCase.sleepDisabled),
          },
        });
        const commands = readFileSync(calls, 'utf8');
        const output = result.stdout + result.stderr;
        const expectedCommand = testCase.laptop ? fixture.laptopCommand : fixture.desktopCommand;
        const desktopRestart = commands.includes('systemsetup -setrestartpowerfailure');
        const powerWrites = commands.split('\n').filter(line => line.includes('pmset -a') || line.includes('defaults write') || line.includes('systemsetup -setrestartpowerfailure'));
        const updates = 'sudo -n defaults write /Library/Preferences/com.apple.SoftwareUpdate AutomaticInstallMacOSUpdates -bool false && sudo -n defaults write /Library/Preferences/com.apple.SoftwareUpdate AutomaticDownload -bool false';
        const restart = testCase.laptop ? '' : ' && sudo -n systemsetup -setrestartpowerfailure on';
        const expectedWrite = `unset HTTPS_PROXY https_proxy HTTP_PROXY http_proxy ALL_PROXY all_proxy; ${expectedCommand}${restart} && ${updates}`;
        const wrote = powerWrites.length > 0;
        const readLaptopState = commands.includes('; pmset -g batt\n') &&
          commands.includes('sudo -n pmset -g\n') === (testCase.sudo !== false);
        const resultOk = !result.error && output.includes(testCase.output) &&
          (!testCase.absent || !output.includes(testCase.absent)) &&
          (!testCase.warning || output.includes(testCase.warning)) &&
          wrote === testCase.writes &&
          desktopRestart === (testCase.writes && !testCase.laptop) &&
          (!testCase.writes || (powerWrites.length === 1 && powerWrites[0].endsWith(expectedWrite))) &&
          (!testCase.check || (readLaptopState && !commands.includes('defaults write')));
        ctx.recorder.event('power-profile', { case: testCase.name, output, wrote, desktopRestart, ok: resultOk });
        if (!resultOk) failures.push(`${testCase.name}: missing or incorrect ${testCase.output}; power writes=${wrote}; desktop restart=${desktopRestart}`);
      }
      return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
