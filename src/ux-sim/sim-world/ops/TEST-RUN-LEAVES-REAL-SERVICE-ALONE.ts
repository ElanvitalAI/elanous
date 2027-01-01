// TEST-RUN-LEAVES-REAL-SERVICE-ALONE — a run inside a work folder never writes, starts or removes the person's background service
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { spawnElanous } from '../../../instance/spawn-elanous.js';
import { passingStateFolder } from '../../../instance/real-user-service.js';
import { EXTRA_OPS_ROOTS_ENV } from '../../../instance/test-write-guard.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const OLD = 'the service file of the person\n';
const SYSTEMS = [
  { os: 'linux', flag: '--systemd-user', command: 'systemctl', dir: '.config/systemd/user', file: 'elanous-nexus.service', update: 'elanous-update' },
  { os: 'darwin', flag: '--launchd', command: 'launchctl', dir: 'Library/LaunchAgents', file: 'com.elanous.nexus.plist', update: 'com.elanous.update' },
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TEST-RUN-LEAVES-REAL-SERVICE-ALONE',
    title: 'A run inside a work folder leaves the background service of the person alone',
    async run(ctx) {
      let completed = 0;
      for (const system of SYSTEMS) {
        const root = join(ctx.universeRoot, system.os);
        const home = join(root, 'home');
        const bin = join(root, 'bin');
        const services = join(home, system.dir);
        const file = join(services, system.file);
        const preload = join(root, 'platform.cjs');
        const work = join(home, 'repo', '.worktrees', 'capsule', 'run-1');
        for (const dir of [bin, services, work, join(home, '.elanous')]) mkdirSync(dir, { recursive: true });
        writeFileSync(preload, `Object.defineProperty(process, 'platform', { value: '${system.os}' });\n`);
        for (const name of [system.command, 'loginctl']) {
          writeFileSync(join(bin, name), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$SIM_CALL_LOG"\n[ "$1" = print ] && exit 113\nexit 0\n');
          chmodSync(join(bin, name), 0o755);
        }
        let asked = 0;
        const run = async (args: readonly string[], stateDir: string, realHome: boolean) => {
          const callLog = join(root, `calls-${asked += 1}`);
          writeFileSync(callLog, '');
          const child = spawnElanous(args, {
            stateDir, timeout: 60_000, cwd: work, stdio: ['ignore', 'pipe', 'pipe'],
            env: {
              NODE_ENV: 'development', HOME: home, PATH: [bin, '/usr/bin', '/bin'].join(delimiter), ELANOUS_HOME: join(home, '.local/share/elanous'),
              ELANOUS_KEY_CACHE_DIR: join(root, 'keys'), SIM_CALL_LOG: callLog, BUN_OPTIONS: `--preload ${preload}`,
              // This home counts as the home of the account, so the run stands before a real service.
              ...(realHome ? { [EXTRA_OPS_ROOTS_ENV]: join(home, '.elanous') } : {}),
            },
          });
          let said = '';
          for (const out of [child.stdout, child.stderr]) out?.on('data', (part: Buffer) => { said += part.toString(); });
          const status = await new Promise<number | null>((done, fail) => { child.on('close', done); child.on('error', fail); });
          return { args, status, said: said.trim(), calls: readFileSync(callLog, 'utf8').trim() };
        };

        ctx.recorder.step(`${system.os}-work-folder`);
        writeFileSync(file, OLD);
        const state = join(work, '.elanous-test');
        const asks = [['nexus', 'install', system.flag], ['nexus', 'install', system.flag, '--no-start'], ['nexus', 'uninstall', system.flag], ['update', '--auto', 'on']];
        for (const seen of await Promise.all(asks.map((args) => run(args, state, true)))) {
          const told = seen.said.split('\n').filter((line) => line.includes('the background service of this computer was left as it is'));
          if (seen.status !== 1 || told.length !== 1 || !told[0]!.includes(state) || seen.calls !== '' || readFileSync(file, 'utf8') !== OLD
            || readdirSync(services).some((name) => name.startsWith(system.update))) {
            return simWorldFailure(`${system.os}: «${seen.args.join(' ')}» from a work folder must exit 1, say one line and touch nothing; observed ${JSON.stringify(seen)}`);
          }
          completed += 1;
        }

        // The same command of a person with a lasting data folder still works (service program and home are stand-ins here).
        ctx.recorder.step(`${system.os}-person`);
        const lasting = join(home, 'elanous-data');
        const person = await run(['nexus', 'install', system.flag], lasting, false);
        const written = readFileSync(file, 'utf8');
        if (person.status !== 0 || written === OLD || !written.includes(lasting) || !/bootstrap|start/.test(person.calls)) {
          return simWorldFailure(`${system.os}: a person's own install must write and start the service; observed ${JSON.stringify(person)}`);
        }
        completed += 1;
      }

      ctx.recorder.step('which-folders');
      const linked = join(ctx.universeRoot, 'linked');
      mkdirSync(linked, { recursive: true });
      writeFileSync(join(linked, '.git'), 'gitdir: elsewhere\n');
      const folders: readonly (readonly [string, string | null])[] = [
        ['/home/person/.elanous', null], ['/Users/person/.elanous', null], ['/srv/elanous-data', null],
        ['/home/person/.elanous-test', 'test'], ['/home/person/repo/.worktrees/a/state', 'work'], [join(linked, 'state'), 'work'], ['/tmp/some-run', 'temporary'],
      ];
      for (const [dir, want] of folders) {
        const got = passingStateFolder(dir);
        if (got !== want) return simWorldFailure(`${dir}: expected ${want}, observed ${got}`);
        completed += 1;
      }
      if (existsSync(join(dirname(linked), 'state'))) return simWorldFailure('asking about a folder must not make it');
      ctx.recorder.event('simkit.metric', { tasks: 17, completed });
      return { ok: true };
    },
  },
];
