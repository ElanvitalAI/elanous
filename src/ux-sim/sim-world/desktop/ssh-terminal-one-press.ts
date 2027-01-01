// SSH-TERMINAL-ONE-PRESS — the computers of the person's ssh config and tailnet reach the picker through the real door, and
// one press types a line that really starts els (or a shell) there. ssh itself is a stand-in that writes down what it was given.
// 출처: 내부 문서 `SIMPLE-VIEW` «다른 컴퓨터의 터미널»
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { simWorldFailure } from '../types.js';
import { handleDesktopTerminalLaunchers, loadDesktopTerminalLaunchers, type DesktopTerminalLaunchersBody } from '../../../nexus/api/desktop-terminal-launchers-route.js';
import { readSshHosts } from '../../../nexus/api/ssh-hosts.js';
import { mergeSshHosts, sshLauncher, sshLauncherStatuses, sshPickerHosts, tailnetHosts } from '../../../maturity/ssh-launchers.js';
import { launcherStartLine } from '../../../../apps/pwa/src/lib/terminal-pane-tree.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SSH-TERMINAL-ONE-PRESS',
  title: 'The other computers stand in the new-pane list and open els or a shell in one press',
  async run(ctx) {
    const home = mkdtempSync(join(tmpdir(), 'ssh-one-press-'));
    try {
      mkdirSync(join(home, '.ssh', 'conf.d'), { recursive: true });
      writeFileSync(join(home, '.ssh', 'config'), 'Include conf.d/*\nHost studio mini\n  HostName 10.0.0.9\n  User secret-user\n  IdentityFile ~/.ssh/private-key\nHost *\n  ServerAliveInterval 30\nHost github.com\n  User git\nHost -oProxyCommand=evil "a;b"\n');
      writeFileSync(join(home, '.ssh', 'conf.d', 'work'), 'Host build-box\n  HostName build.example\n');
      const tailnet = { Peer: { a: { DNSName: 'studio.tail.ts.net.', OS: 'macOS', Online: true }, b: { DNSName: 'mini.tail.ts.net.', OS: 'linux', Online: false }, c: { DNSName: 'phone.tail.ts.net.', OS: 'iOS', Online: true }, d: { DNSName: 'lab.tail.ts.net.', OS: 'linux', Online: true }, e: { DNSName: 'off.tail.ts.net.', OS: 'linux', Online: false } } };
      const own = join(home, 'an install', 'stand-in');
      const ask = async (allowed: boolean, tailscale: () => Promise<unknown>) => handleDesktopTerminalLaunchers(new Request('http://x/v1/desktop/terminal-launchers'), {
        elanous: () => own, authorize: () => allowed, policy: () => loadDesktopTerminalLaunchers(), which: (command) => command, agyOptions: { env: { PATH: '' }, homedir: home }, sshHosts: () => readSshHosts(home, tailscale),
      });
      const text = await (await ask(true, async () => tailnet)).text();
      const body = JSON.parse(text) as DesktopTerminalLaunchersBody;
      const names = body.sshHosts.map((host) => `${host.name}:${host.source}:${host.online}`).join(' ');
      const bare = JSON.parse(await (await ask(true, async () => null)).text()) as DesktopTerminalLaunchersBody;
      const broken = JSON.parse(await (await ask(true, async () => { throw new Error('no tailscale'); })).text()) as DesktopTerminalLaunchersBody;
      const checks: [string, boolean][] = [
        ['config order, the tailnet word on each, then the tailnet computers that are on', names === 'studio:config:true mini:config:false build-box:config:null lab:tailnet:true'],
        ['the computers people sit at stand first, servers a program named stand last', mergeSshHosts(['spot-12301054-e8ca', 'build-box', 'office'], tailnetHosts({ Peer: {
          a: { DNSName: 'office.tail.ts.net.', OS: 'macOS', Online: false }, b: { DNSName: 'spot-12301055-aa.tail.ts.net.', OS: 'linux', Online: true }, c: { DNSName: 'desk.tail.ts.net.', OS: 'windows', Online: true } } })).map((host) => host.name).join() === 'office,desk,build-box,spot-12301054-e8ca,spot-12301055-aa'],
        ['no address, user or key file leaves', !/10\.0\.0\.9|secret-user|private-key|build\.example/.test(text)],
        ['without a tailnet the config still shows', bare.sshHosts.length === 3],
        ['a failing list never takes the agents away', broken.launchers.length > 0 && broken.sshHosts.length === 0],
        ['nobody without the door reads it', (await ask(false, async () => tailnet)).status === 401],
        ['a computer opened lately stands first', sshPickerHosts(body.sshHosts, ['els:lab'])[0]?.name === 'lab'],
        ['a name that is an option or shell text is no launcher', !sshLauncher('els:-oProxyCommand=x') && !sshLauncher('ssh:a;b') && !sshLauncher('ssh:a b')],
      ];
      // The typed line, run by a real shell with a stand-in ssh that writes its arguments down.
      const log = join(home, 'argv');
      writeFileSync(join(home, 'ssh'), `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > '${log}'\n`);
      chmodSync(join(home, 'ssh'), 0o755);
      const typed = (id: string): string => {
        const line = launcherStartLine(loadDesktopTerminalLaunchers(), id, sshLauncherStatuses(body.sshHosts)) ?? '';
        spawnSync('/bin/sh', ['-c', line.replace(/\r$/, '')], { env: { ...process.env, PATH: `${home}:/usr/bin:/bin` } });
        return line.endsWith('\r') ? readFileSync(log, 'utf8') : 'the line was not sent';
      };
      const els = typed('els:studio'), shell = typed('ssh:studio');
      // The service says where its own elanous is: that one holds the terminal, and opens the screen again after a lost line.
      const ownLog = join(home, 'own-argv');
      mkdirSync(join(home, 'an install')); writeFileSync(own, `#!/bin/sh\nprintf '%s ' "$@" > '${ownLog}'\n`); chmodSync(own, 0o755);
      const held = launcherStartLine(loadDesktopTerminalLaunchers(), 'els:studio', body.launchers) ?? '';
      spawnSync('/bin/sh', ['-c', held.replace(/\r$/, '')], { env: { PATH: '/usr/bin:/bin', NODE_ENV: 'test' } });
      checks.push(['els on another computer is held by the elanous of this one', readFileSync(ownLog, 'utf8') === 'side --on studio ']);
      // What the far computer does with that line: a home with els in its folder and a shell whose interactive start asks a question.
      const far = join(home, 'far');
      mkdirSync(join(far, '.local/share/elanous/bin'), { recursive: true });
      writeFileSync(join(far, '.local/share/elanous/bin/els'), '#!/bin/sh\nprintf "els came"\n');
      chmodSync(join(far, '.local/share/elanous/bin/els'), 0o755);
      writeFileSync(join(far, '.bashrc'), 'printf "Would you like to update? "; read answer\n');
      const reached = spawnSync('/bin/sh', ['-c', els.split('\n')[2] ?? ''], { env: { HOME: far, SHELL: '/bin/bash', PATH: '/usr/bin:/bin', NODE_ENV: 'test' }, encoding: 'utf8' }).stdout;
      checks.push(['els really starts there, from its own folder, and no start-up question stands before it', reached === 'els came'], ['els runs in the login shell there, on a terminal', els === '-t\nstudio\nexec $SHELL -lc PATH=\\$HOME/.local/share/elanous/bin:\\$PATH\\;els\n'], ['the shell is a plain ssh', shell === 'studio\n']);
      for (const [name, ok] of checks) ctx.recorder.event('desktop.ssh-terminal.check', { name, ok });
      const failed = checks.filter(([, ok]) => !ok).map(([name]) => name);
      return failed.length === 0 ? { ok: true as const } : simWorldFailure(failed.join('; '), JSON.stringify({ names, els, shell }));
    } finally { rmSync(home, { recursive: true, force: true }); }
  },
}];
