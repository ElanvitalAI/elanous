// MAC-SERVICE-OTHER-HOME-ASK — Ask before replacing launchd service from another home
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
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
        || !recorded2[0]?.includes(homeA)
        || !recorded2[0]?.includes('left it unchanged')
        || !res2.reason.includes('another home')
        || calls2.length !== 1
        || readFileSync(plistPath, 'utf8') !== initialPlist
      ) {
        return simWorldFailure(`headless install: expected one reason naming ${homeA} and saying left it unchanged, skipped-other-home, one launchctl call, unchanged plist; observed outcome=${res2.outcome}, reasons=${JSON.stringify(recorded2)}, calls=${JSON.stringify(calls2)}, plist unchanged=${readFileSync(plistPath, 'utf8') === initialPlist}`);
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

      // Exercise the shipped CLI as a child. Only the OS/TTY and launchctl are synthetic.
      ctx.recorder.step('shipped-command-other-home-and-same-home');
      const cliHome = join(ctx.universeRoot, 'cli-home');
      const cliPlist = join(cliHome, 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`);
      const fakeBin = join(ctx.universeRoot, 'fake-bin');
      const callLog = join(ctx.universeRoot, 'launchctl-calls');
      const preload = join(ctx.universeRoot, 'mac-environment.cjs');
      mkdirSync(join(cliHome, 'Library', 'LaunchAgents'), { recursive: true });
      mkdirSync(fakeBin, { recursive: true });
      writeFileSync(preload, `Object.defineProperty(process, 'platform', { value: 'darwin' });\nrequire('node:os').homedir = () => process.env.HOME; require('node:module').syncBuiltinESMExports();\nif (process.env.SIM_SCREEN === 'yes') { Object.defineProperty(process.stdin, 'isTTY', { value: true }); Object.defineProperty(process.stdout, 'isTTY', { value: true }); }\n`);
      writeFileSync(join(fakeBin, 'launchctl'), '#!/bin/sh\nprintf "%s\\n" "$1" >> "$SIM_CALL_LOG"\nif [ "$1" = print ]; then printf "state = running\\npid = 9001\\npath = %s\\n" "$SIM_PLIST"; fi\n', { mode: 0o755 });
      const cliEnv = {
        NODE_ENV: 'production' as const,
        HOME: cliHome,
        PATH: `${fakeBin}:/usr/bin:/bin`,
        ELANOUS_HOME: join(cliHome, '.local/share/elanous'),
        ELANOUS_STATE_DIR: join(cliHome, 'state'),
        ELANOUS_STATE_DIR_SOURCE: 'explicit',
        SIM_CALL_LOG: callLog,
        SIM_PLIST: cliPlist,
        SIM_SCREEN: 'yes',
        BUN_OPTIONS: `--preload ${preload}`,
      };
      const cli = () => spawnElanousSync(['--config-dir', cliEnv.ELANOUS_STATE_DIR, 'nexus', 'install', '--launchd'], {
        stateDir: cliEnv.ELANOUS_STATE_DIR, env: cliEnv, input: 'n\n', encoding: 'utf8', timeout: 20000,
      });
      writeFileSync(cliPlist, initialPlist);
      writeFileSync(callLog, '');
      const decline = cli();
      const declineCalls = readFileSync(callLog, 'utf8').trim().split('\n');
      const declineUnchanged = readFileSync(cliPlist, 'utf8') === initialPlist;
      if (decline.status !== 0 || !decline.stdout.includes('Replace it with') || !decline.stdout.includes(homeA)
        || declineCalls.join(',') !== 'print' || !declineUnchanged) {
        return simWorldFailure(`command other home: expected prompt naming ${homeA}, exit 0, print only and unchanged plist; observed status=${decline.status}, stdout=${JSON.stringify(decline.stdout)}, stderr=${JSON.stringify(decline.stderr)}, calls=${JSON.stringify(declineCalls)}, unchanged=${declineUnchanged}, error=${decline.error?.message}`);
      }
      completed += 1;
      writeFileSync(callLog, '');
      const headless = spawnElanousSync(['--config-dir', cliEnv.ELANOUS_STATE_DIR, 'nexus', 'install', '--launchd'], {
        stateDir: cliEnv.ELANOUS_STATE_DIR, env: { ...cliEnv, SIM_SCREEN: 'no' }, encoding: 'utf8', timeout: 20000,
      });
      const headlessCalls = readFileSync(callLog, 'utf8').trim().split('\n');
      const headlessOutput = `${headless.stdout}${headless.stderr}`;
      if (headless.status !== 1 || !headlessOutput.includes(homeA) || !headlessOutput.includes('unchanged')
        || headlessCalls.join(',') !== 'print' || readFileSync(cliPlist, 'utf8') !== initialPlist) {
        return simWorldFailure(`command headless: expected exit 1, reason naming ${homeA}, print only and unchanged plist; observed status=${headless.status}, output=${JSON.stringify(headlessOutput)}, calls=${JSON.stringify(headlessCalls)}, error=${headless.error?.message}`);
      }
      completed += 1;
      const sameHomePlist = renderLaunchdPlist({ command: ['elanous', 'nexus', 'run'], workingDirectory: cliHome,
        stdoutPath: join(cliHome, 'stdout'), stderrPath: join(cliHome, 'stderr'), env: cliEnv });
      writeFileSync(cliPlist, sameHomePlist);
      writeFileSync(callLog, '');
      const same = cli();
      const sameCalls = readFileSync(callLog, 'utf8').trim().split('\n');
      if (same.status !== 0 || same.stdout.includes('Replace it with') || !same.stdout.includes('nexus is starting')
        || sameCalls.join(',') !== 'print,bootout,bootstrap') {
        return simWorldFailure(`command same home: expected exit 0, no prompt, nexus starting and print,bootout,bootstrap; observed status=${same.status}, stdout=${JSON.stringify(same.stdout)}, stderr=${JSON.stringify(same.stderr)}, calls=${JSON.stringify(sameCalls)}, error=${same.error?.message}`);
      }
      completed += 1;

      // The settings file of the running service is gone: nobody can say whose it is, so nothing is touched and the person gets the next step.
      ctx.recorder.step('shipped-command-owner-unread');
      const beforeUnread = readFileSync(cliPlist, 'utf8');
      const unread = (settings: string) => {
        writeFileSync(callLog, '');
        const run = spawnElanousSync(['--config-dir', cliEnv.ELANOUS_STATE_DIR, 'nexus', 'install', '--launchd'], {
          stateDir: cliEnv.ELANOUS_STATE_DIR, env: { ...cliEnv, SIM_PLIST: settings }, input: 'y\n', encoding: 'utf8', timeout: 20000,
        });
        return { status: run.status, said: `${run.stdout}${run.stderr}`, calls: readFileSync(callLog, 'utf8').trim().split('\n').join(',') };
      };
      const damaged = join(ctx.universeRoot, 'damaged.plist');
      writeFileSync(damaged, 'broken line');
      const noHome = join(ctx.universeRoot, 'no-home.plist');
      writeFileSync(noHome, '<plist><dict></dict></plist>');
      for (const settings of [join(cliHome, 'gone.plist'), damaged, noHome]) {
        const seen = unread(settings);
        const next = ['Nothing was changed', settings, settings === noHome ? 'does not identify its home' : 'could not be read', 'launchctl print gui/', 'If it is yours, stop it and install again: launchctl bootout gui/', 'elanous nexus install --launchd'];
        if (seen.status !== 1 || seen.calls !== 'print' || next.some(words => !seen.said.includes(words)) || readFileSync(cliPlist, 'utf8') !== beforeUnread) {
          return simWorldFailure(`command with an unread owner: expected exit 1, print only, an unchanged plist and the next step; observed ${JSON.stringify(seen)}`);
        }
      }
      completed += 1;

      ctx.recorder.event('simkit.metric', { tasks: 8, completed });
      return { ok: true };
    },
  },
];
