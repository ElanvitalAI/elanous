// MAC-SERVICE-OTHER-HOME-ASK — Ask before replacing launchd service from another home
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LAUNCHD_LABEL, installLaunchd, renderLaunchdPlist } from '../../../nexus/install/launchd.js';
import { makeStubRunCli } from '../../../nexus/config/secrets/cli-helper.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MAC-SERVICE-OTHER-HOME-ASK',
    title: 'Ask before replacing launchd service from another home',
    async run(ctx) {
      const homeA = join(ctx.universeRoot, 'home-a');
      const homeB = join(ctx.universeRoot, 'home-b');
      const plistDir = join(ctx.universeRoot, 'LaunchAgents');
      mkdirSync(plistDir, { recursive: true });
      const plistPath = join(plistDir, `${LAUNCHD_LABEL}.plist`);

      const homeAEnv = {
        HOME: homeA,
        ELANOUS_HOME: join(homeA, '.local/share/elanous'),
        ELANOUS_STATE_DIR: join(homeA, '.elanous'),
        ELANOUS_STATE_DIR_SOURCE: 'explicit',
      };
      const homeBEnv = {
        HOME: homeB,
        ELANOUS_HOME: join(homeB, '.local/share/elanous'),
        ELANOUS_STATE_DIR: join(homeB, '.elanous'),
        ELANOUS_STATE_DIR_SOURCE: 'explicit',
      };
      const initialPlist = renderLaunchdPlist({
        command: [join(homeA, '.local/share/elanous/bin/elanous'), 'nexus', 'run'],
        workingDirectory: homeA,
        stdoutPath: join(homeA, '.elanous/nexus/logs/nexus-stdout.log'),
        stderrPath: join(homeA, '.elanous/nexus/logs/nexus-stderr.log'),
        env: homeAEnv,
      });

      let completed = 0;

      // 1. Different home + interactive decline -> leaves service and plist unchanged
      ctx.recorder.step('other-home-interactive-decline');
      writeFileSync(plistPath, initialPlist, 'utf8');
      const calls1: string[][] = [];
      let askedCount1 = 0;
      const res1 = await installLaunchd({
        platformOverride: 'darwin',
        uid: 501,
        plistDir,
        env: homeBEnv,
        isInteractive: true,
        askReplaceOtherHome: async () => { askedCount1 += 1; return false; },
        runCli: makeStubRunCli({
          launchctl: (cmd) => {
            calls1.push(cmd);
            return cmd[1] === 'print'
              ? { exitCode: 0, stdout: `state = running\npid = 9001\npath = ${plistPath}\n`, stderr: '' }
              : { exitCode: 0, stdout: '', stderr: '' };
          },
        }),
      });
      if (
        res1.outcome !== 'skipped-other-home'
        || res1.headless !== false
        || askedCount1 !== 1
        || calls1.length !== 1
        || calls1[0]?.[1] !== 'print'
        || !initialPlist.includes('<key>ELANOUS_STATE_DIR_SOURCE</key>\n    <string>explicit</string>')
        || readFileSync(plistPath, 'utf8') !== initialPlist
      ) {
        return simWorldFailure('interactive decline did not leave other-home service unchanged');
      }
      completed += 1;

      // 2. Different home + headless -> leaves unchanged, records reason, stops
      ctx.recorder.step('other-home-headless-stop');
      const calls2: string[][] = [];
      const recorded2: string[] = [];
      const res2 = await installLaunchd({
        platformOverride: 'darwin',
        uid: 501,
        plistDir,
        env: homeBEnv,
        isInteractive: false,
        recordReason: (r) => { recorded2.push(r); },
        runCli: makeStubRunCli({
          launchctl: (cmd) => {
            calls2.push(cmd);
            return cmd[1] === 'print'
              ? { exitCode: 0, stdout: `state = running\npid = 9001\npath = ${plistPath}\n`, stderr: '' }
              : { exitCode: 0, stdout: '', stderr: '' };
          },
        }),
      });
      if (
        res2.outcome !== 'skipped-other-home'
        || res2.headless !== true
        || recorded2.length !== 1
        || !res2.reason.includes('another home')
        || calls2.length !== 1
        || readFileSync(plistPath, 'utf8') !== initialPlist
      ) {
        return simWorldFailure('headless install did not stop and record reason for other-home service');
      }
      completed += 1;

      // 3. Different home + interactive confirm -> replaces plist and relaunches
      ctx.recorder.step('other-home-interactive-confirm');
      const calls3: string[][] = [];
      const res3 = await installLaunchd({
        platformOverride: 'darwin',
        uid: 501,
        plistDir,
        env: homeBEnv,
        isInteractive: true,
        askReplaceOtherHome: async () => true,
        runCli: makeStubRunCli({
          launchctl: (cmd) => {
            calls3.push(cmd);
            return cmd[1] === 'print'
              ? { exitCode: 0, stdout: `state = running\npid = 9001\npath = ${plistPath}\n`, stderr: '' }
              : { exitCode: 0, stdout: '', stderr: '' };
          },
        }),
      });
      if (
        res3.outcome !== 'installed'
        || !res3.bootstrapped
        || calls3.map((c) => c[1]).join(',') !== 'print,bootout,bootstrap'
        || !readFileSync(plistPath, 'utf8').includes(`<string>${homeB}</string>`)
        || !readFileSync(plistPath, 'utf8').includes('<key>ELANOUS_STATE_DIR_SOURCE</key>\n    <string>explicit</string>')
      ) {
        return simWorldFailure('interactive confirm did not replace and relaunch service');
      }
      completed += 1;

      // 4. Same home -> relaunches as before without asking
      ctx.recorder.step('same-home-relaunch');
      const calls4: string[][] = [];
      let askedCount4 = 0;
      const res4 = await installLaunchd({
        platformOverride: 'darwin',
        uid: 501,
        plistDir,
        env: homeBEnv,
        isInteractive: true,
        askReplaceOtherHome: async () => { askedCount4 += 1; return false; },
        runCli: makeStubRunCli({
          launchctl: (cmd) => {
            calls4.push(cmd);
            return cmd[1] === 'print'
              ? { exitCode: 0, stdout: `state = running\npid = 9002\npath = ${plistPath}\n`, stderr: '' }
              : { exitCode: 0, stdout: '', stderr: '' };
          },
        }),
      });
      if (
        askedCount4 !== 0
        || res4.outcome !== 'installed'
        || !res4.bootstrapped
        || calls4.map((c) => c[1]).join(',') !== 'print,bootout,bootstrap'
      ) {
        return simWorldFailure('same-home install did not relaunch without asking');
      }
      completed += 1;

      ctx.recorder.event('simkit.metric', { tasks: 4, completed });
      return { ok: true };
    },
  },
];
