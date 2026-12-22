// WIN-NATIVE-REMOTE-FEDERATION — Native Windows (WSL blocked) user entrypoint classification & win32 seam proofs.
// Out of scope (§7): HQ operational scripts (scripts/*.sh, kit/hq/fleet/task-orchestrator), self-implement, TA, pod.
// Security model: SystemRoot\System32\OpenSSH is trusted under the standard Windows privilege boundary (modifying SystemRoot/System32 requires an already-privileged administrator).
//
// | #  | Surface    | User Entrypoint                                                    | Source                                              | Class | Reason                                                               |
// |----|------------|--------------------------------------------------------------------|-----------------------------------------------------|-------|----------------------------------------------------------------------|
// | 1  | CLI        | eln nexus connect|list|switch|remove                               | src/cli/remotes-cli.ts, src/cli/remotes.ts          | a     | HTTP /v1/health + /v1/nexus/connect-info + local JSON store          |
// | 2  | CLI        | eln control join|leave|status                                      | src/cli/control-join-cli.ts                         | a     | HTTP /v1/resources + local control/join.json                         |
// | 3  | CLI        | eln resources list|where                                           | src/cli/control-cli.ts                              | a     | HTTP GET /v1/resources with bounded timeout                          |
// | 4  | CLI        | eln hosts list / eln hosts heartbeat --url                         | src/cli/hosts-cli.ts, host-registry/heartbeat-http  | a     | Local host ledger JSON + HTTP POST /v1/hosts/heartbeat               |
// | 5  | CLI        | eln side ls (remote hosts in els/hosts.json)                       | src/els/federation.ts, src/els/hosts.ts             | a     | HTTP GET /els/ls succeeds even when local els.sock is absent         |
// | 6  | CLI        | eln side pane read / status (host:ws/tab/pane)                     | src/els/federation.ts                               | a     | HTTP GET /els/read over tailnet/loopback                             |
// | 7  | CLI        | eln side send / do / new --host / pane close (remote target)       | src/els/federation.ts, src/els/control-cli.ts       | a     | HTTP POST /els/do|new|close (skips local els.sock & local uid door)  |
// | 8  | CLI        | eln side attach <host/pane> (HTTP window stream)                   | src/els/remote-attach-client.ts                     | a     | HTTP chunked NDJSON POST /els/attach/<pane>                          |
// | 9  | Daemon/PWA | GET /v1/els/agents (PWA /agents federated host view)               | src/nexus/api/els-agents-route.ts                   | a     | Federated HTTP GET /els/ls renders remote hosts without local socket |
// | 10 | Daemon API | GET /v1/els/remote-hosts · POST /v1/hosts/heartbeat · /v1/workers  | src/nexus/api/http-server.ts, worker-registry/api   | a     | Pure HTTP/JSON/SQLite daemon routes                                  |
// | 11 | CLI        | eln machine connect|connected|disconnect                           | src/cli/machine-cli.ts, src/machines/my-machines.ts | a     | Local JSON personal machine ledger (my-machines.json)                |
// | 12 | CLI        | eln side attach <host:ws/tab/pane> (pinned SSH attach bridge)      | src/els/attach-ssh.ts, src/els/hosts.ts             | b     | Small repair: Windows ssh.exe, C:\ known_hosts path/stat mode, NUL   |
// | 13 | CLI/TUI    | SSH remote file browser (listRemoteDir/readRemoteFile/stat/scp)    | src/ssh/ssh-fs.ts, src/ssh/ssh-hosts.ts             | b     | Small repair: Windows ssh.exe/scp.exe resolution via platform helper |
// | 14 | CLI        | eln pty inventory --all-hosts                                      | src/cli/remote-eln-pty.ts                           | b     | Small repair: Windows ssh.exe resolution (ControlPath=none already)  |
// | 15 | CLI/Daemon | eln side serve · local els.sock/ctl.sock · local /els/agents/stop  | src/els/server.ts, src/els/client.ts                | c     | WSL required: Unix domain sockets + SO_PEERCRED/peerUid + holder PTY |
// | 16 | Host       | This Windows PC as a remote hand host (sshd + tmux + els serve)    | src/els/server.ts, src/els/http.ts                  | c     | WSL required: inbound sshd + local tmux/POSIX login shell            |
// | 17 | CLI/TUI    | els files SSH ControlMaster=auto · eln work workers <pane> --send  | src/els/files-remote.ts, src/cli/work-cli.ts        | c     | WSL required: OpenSSH Unix ControlPath socket / local els.sock       |
// | 18 | CLI        | eln federation up · eln machine join --yes                         | federation-up-command.ts, machine-membership.ts     | c     | WSL required: launchctl/crontab/local els.sock · wsl.exe bash script |

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ChildProcess } from 'node:child_process';
import { Command } from 'commander';
import { sanitizeOutput } from '../../../../scripts/win/remote-federation-probe.js';
import { runControlJoin } from '../../../cli/control-join-cli.js';
import { runDoctor } from '../../../cli/doctor-cli.js';
import { registerMachineMembershipCommands } from '../../../cli/machine-membership.js';
import { createRemoteElnSshExec, queryRemoteHostInventory } from '../../../cli/remote-eln-pty.js';
import { connectRemote, listRemotesCmd } from '../../../cli/remotes-cli.js';
import { RemotesStore } from '../../../cli/remotes.js';
import { attachElsOverSsh, pinnedElsSshArgv } from '../../../els/attach-ssh.js';
import type { AttachFrame } from '../../../els/attach-client.js';
import { requestEls } from '../../../els/client.js';
import { elsSocketPathProblem } from '../../../els/protocol.js';
import { controlledDo } from '../../../els/control-cli.js';
import { ELS_CONTROL_TOOL_NAME } from '../../../els/els-control-tool.js';
import { createFederation } from '../../../els/federation.js';
import { createRemoteFiles } from '../../../els/files-remote.js';
import { loadHostRegistry } from '../../../els/hosts.js';
import { createElsAgentsRoute } from '../../../nexus/api/els-agents-route.js';
import { isAbsoluteSshPath, resolveSshExecutable, sshNullDevice, type SshHostEnv } from '../../../platform/ssh-command.js';
import { winNativeCaps } from '../../../platform/win-native-caps.js';
import { readMachineProfile } from '../../../roles/machine-profile.js';
import { listRemoteDir, readRemoteFile, scpDownload, scpUpload } from '../../../ssh/ssh-fs.js';
import { limitedModeFromHealth, limitedModeText } from '../../../ui/windows-limited-mode.js';
import type { SimWorldScenario } from '../types.js';

export type EntryClass = 'a' | 'b' | 'c';
export interface RemoteFederationAuditRow {
  readonly id: number;
  readonly surface: 'CLI' | 'Daemon/PWA' | 'Daemon API' | 'CLI/TUI' | 'CLI/Daemon' | 'Host';
  readonly entrypoint: string;
  readonly classification: EntryClass;
}

export const REMOTE_FEDERATION_AUDIT: readonly RemoteFederationAuditRow[] = [
  { id: 1, surface: 'CLI', entrypoint: 'eln nexus connect|list|switch|remove', classification: 'a' },
  { id: 2, surface: 'CLI', entrypoint: 'eln control join|leave|status', classification: 'a' },
  { id: 3, surface: 'CLI', entrypoint: 'eln resources list|where', classification: 'a' },
  { id: 4, surface: 'CLI', entrypoint: 'eln hosts list / heartbeat --url', classification: 'a' },
  { id: 5, surface: 'CLI', entrypoint: 'eln side ls (remote hosts)', classification: 'a' },
  { id: 6, surface: 'CLI', entrypoint: 'eln side pane read / status (remote)', classification: 'a' },
  { id: 7, surface: 'CLI', entrypoint: 'eln side send / do / new --host / pane close (remote)', classification: 'a' },
  { id: 8, surface: 'CLI', entrypoint: 'eln side attach <host/pane> (HTTP window stream)', classification: 'a' },
  { id: 9, surface: 'Daemon/PWA', entrypoint: 'GET /v1/els/agents (PWA /agents federated view)', classification: 'a' },
  { id: 10, surface: 'Daemon API', entrypoint: 'GET /v1/els/remote-hosts · /v1/hosts/heartbeat · /v1/workers', classification: 'a' },
  { id: 11, surface: 'CLI', entrypoint: 'eln machine connect|connected|disconnect', classification: 'a' },
  { id: 12, surface: 'CLI', entrypoint: 'eln side attach <host:ws/tab/pane> (pinned SSH attach)', classification: 'b' },
  { id: 13, surface: 'CLI/TUI', entrypoint: 'ssh-fs listRemoteDir/readRemoteFile/stat/scp', classification: 'b' },
  { id: 14, surface: 'CLI', entrypoint: 'eln pty inventory --all-hosts', classification: 'b' },
  { id: 15, surface: 'CLI/Daemon', entrypoint: 'eln side serve · local els.sock/ctl.sock · local /els/agents/stop', classification: 'c' },
  { id: 16, surface: 'Host', entrypoint: 'This Windows PC as a remote hand host (sshd + tmux + els serve)', classification: 'c' },
  { id: 17, surface: 'CLI/TUI', entrypoint: 'els files SSH ControlMaster=auto · eln work workers <pane> --send', classification: 'c' },
  { id: 18, surface: 'CLI', entrypoint: 'eln federation up · eln machine join --yes', classification: 'c' },
];

function winHostWithSystemSsh(): SshHostEnv {
  return {
    platform: 'win32',
    env: {
      NODE_ENV: 'test',
      PATH: 'C:\\Program Files\\Git\\usr\\bin;C:\\Windows\\System32',
      SystemRoot: 'C:\\Windows',
    },
    existsSync: (filePath) => filePath === 'C:\\Windows\\System32\\OpenSSH\\ssh.exe'
      || filePath === 'C:\\Windows\\System32\\OpenSSH\\scp.exe'
      || filePath === 'C:\\Program Files\\Git\\usr\\bin\\ssh.exe'
      || filePath === 'C:\\Program Files\\Git\\usr\\bin\\scp.exe',
  };
}

function winHostWithoutSsh(): SshHostEnv {
  return {
    platform: 'win32',
    env: { NODE_ENV: 'test', PATH: 'C:\\Windows\\System32', SystemRoot: 'C:\\Windows' },
    existsSync: () => false,
  };
}

function fakeSpawnChild(stdout: string, exitCode = 0): ChildProcess {
  const child = new EventEmitter() as ChildProcess;
  child.stdout = new EventEmitter() as ChildProcess['stdout'];
  child.stderr = new EventEmitter() as ChildProcess['stderr'];
  child.stdin = Object.assign(new EventEmitter(), { end() {} }) as ChildProcess['stdin'];
  child.kill = () => true;
  queueMicrotask(() => {
    if (stdout) child.stdout?.emit('data', Buffer.from(stdout, 'utf8'));
    child.emit('close', exitCode);
  });
  return child;
}

function hangingSpawnChild(onKill: () => void): ChildProcess {
  const child = new EventEmitter() as ChildProcess;
  child.stdout = new EventEmitter() as ChildProcess['stdout'];
  child.stderr = new EventEmitter() as ChildProcess['stderr'];
  child.stdin = Object.assign(new EventEmitter(), { end() {} }) as ChildProcess['stdin'];
  child.kill = () => {
    onKill();
    return true;
  };
  return child;
}

function headerTableRowCount(): number {
  const source = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  return source.split('\n').filter((line) => /^\/\/\s*\|\s*\d+\s*\|/.test(line)).length;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-NATIVE-REMOTE-FEDERATION',
    title: 'Native Windows remote-federation audit + client attach, status, and mission dispatch over HTTP and ssh.exe',
    async run(ctx) {
      // 1. Audit table header rows match the exported audit rows verbatim.
      assert.equal(headerTableRowCount(), 18);
      assert.equal(REMOTE_FEDERATION_AUDIT.length, headerTableRowCount());
      assert.equal(REMOTE_FEDERATION_AUDIT.filter((r) => r.classification === 'a').length, 11);
      assert.equal(REMOTE_FEDERATION_AUDIT.filter((r) => r.classification === 'b').length, 3);
      assert.equal(REMOTE_FEDERATION_AUDIT.filter((r) => r.classification === 'c').length, 4);

      const stateRoot = join(ctx.universeRoot, 'state');
      mkdirSync(join(stateRoot, 'els'), { recursive: true });
      const winKnownHosts = 'C:\\Users\\alice\\.ssh\\known_hosts';
      const hostsFile = join(stateRoot, 'els', 'hosts.json');
      writeFileSync(hostsFile, JSON.stringify({
        hosts: [{
          name: 'remote-mac',
          baseUrl: 'http://remote-mac.tail0001.ts.net:8790',
          attach: { sshTarget: 'alice@remote-mac.tail0001.ts.net', knownHostsFile: winKnownHosts },
        }],
      }));

      // 2. b-path repair #1: Windows knownHostsFile path accepted by els host registry on win32; POSIX stays /-only.
      const loaded = loadHostRegistry(hostsFile, 'win32');
      assert.equal(loaded.rejected.length, 0, `expected 0 rejected hosts, got: ${loaded.rejected.join('; ')}`);
      assert.equal(loaded.hosts.length, 1);
      assert.equal(loadHostRegistry(hostsFile, 'linux').rejected.length, 1);

      // 3. a-path core flow: attach remote machine (eln nexus connect + eln control join) -> status -> send mission.
      const secretToken = 'a'.repeat(64);
      const tokenFile = join(ctx.universeRoot, 'member.token');
      writeFileSync(tokenFile, secretToken, { mode: 0o600 });
      const store = new RemotesStore({
        remotesFilePath: join(stateRoot, 'remotes.json'),
        tokensDir: join(stateRoot, 'remotes'),
      });
      const logs: string[] = [];
      const mockFetch = (async (input: URL | RequestInfo) => {
        const url = String(input);
        if (url.endsWith('/v1/health')) return new Response(JSON.stringify({ ok: true }), { status: 200 });
        if (url.endsWith('/v1/nexus/connect-info')) {
          return new Response(JSON.stringify({
            acp_url: 'ws://remote-mac.tail0001.ts.net:8790/v1/acp',
            voice_url: null,
            token_required: true,
            server_label: 'remote-mac',
            auto_token: null,
          }), { status: 200 });
        }
        if (url.includes('/v1/resources')) {
          return new Response(JSON.stringify({ resources: [{ kind: 'machine', name: 'remote-mac' }] }), { status: 200 });
        }
        return new Response('not found', { status: 404 });
      }) as typeof fetch;

      assert.equal(await connectRemote({
        host: 'remote-mac.tail0001.ts.net:8790',
        tokenFile,
        setDefault: true,
        store,
        fetchImpl: mockFetch,
        stdout: { log: (line) => logs.push(line), error: (line) => logs.push(line) },
      }), 0);
      assert.equal(await listRemotesCmd({
        store,
        fetchImpl: mockFetch,
        stdout: { log: (line) => logs.push(line), error: (line) => logs.push(line) },
      }), 0);
      assert.equal(await runControlJoin({
        url: 'http://127.0.0.1:41999',
        machine: 'win-client',
        tokenFile,
      }, { root: stateRoot, fetch: mockFetch }), 0);

      // Remote status + mission dispatch via HTTP federation even while local els.sock is absent.
      const posted: Array<{ path: string; payload: unknown }> = [];
      const fed = createFederation({
        localHost: 'win-client',
        askLocal: async () => ({ exitCode: 1, message: 'els: no els server is running' }),
        registry: loaded,
        fetchJson: async (_host, path) => {
          if (path === '/els/ls') {
            return {
              status: 200,
              body: {
                host: 'remote-mac',
                panes: [{ ws: 'work', tab: 't1', pane: 'p1', title: 'hand-1', cwd: '/srv/repo', state: 'running', kind: 'codex', activityState: 'idle' }],
              },
            };
          }
          if (path.startsWith('/els/read')) return { status: 200, body: { screen: 'ready> ', screenState: 'running' } };
          return { status: 404, body: { error: 'not found' } };
        },
        postJson: async (_host, path, payload) => {
          posted.push({ path, payload });
          if (path === '/els/new') return { status: 200, body: { address: 'work/t2/p2', pane: 'p2' } };
          return { status: 200, body: { message: 'delivered' } };
        },
      });
      const listed = await fed.list();
      assert.equal(listed.exitCode, 0);
      const parsedList = JSON.parse(listed.message) as { hosts: Array<{ name: string; reach: string }>; panes: Array<{ address: string }> };
      assert.equal(parsedList.hosts.find((h) => h.name === 'win-client')?.reach, 'down');
      assert.equal(parsedList.hosts.find((h) => h.name === 'remote-mac')?.reach, 'up');
      assert.equal(parsedList.panes[0]?.address, 'remote-mac:work/t1/p1');

      const agentsRoute = createElsAgentsRoute({
        list: () => fed.list(),
        stop: async () => ({ tool: ELS_CONTROL_TOOL_NAME, action: 'stop', ok: false, allowed: false, exitCode: 1, message: 'local socket unavailable' }),
        refuse: () => {},
      });
      const agentsRes = await agentsRoute.list();
      assert.equal(agentsRes.status, 200);

      const readRes = await fed.read('remote-mac:work/t1/p1');
      assert.equal(readRes.exitCode, 0);
      assert.equal(readRes.message, 'ready> ');

      const dispatched = await controlledDo({
        stateDir: join(stateRoot, 'els'),
        from: 'user',
        uid: 0,
        lookup: async () => undefined,
        send: (pane, text, from) => fed.do(pane, text, from),
      }, 'remote-mac:work/t1/p1', 'run read-only status check');
      assert.equal(dispatched.exitCode, 0);
      const opened = await fed.new(fed.newTarget('remote-mac/work'), { ws: 'work', cwd: '/srv/repo', command: ['eln'] }, 'user');
      assert.equal(opened.exitCode, 0);
      const closed = await fed.close('remote-mac:work/t2/p2', 'user');
      assert.equal(closed.exitCode, 0);
      assert.deepEqual(posted.map((entry) => entry.path), ['/els/do', '/els/new', '/els/close']);

      // 4. b-path repair #2: attach-ssh resolves System32\OpenSSH\ssh.exe ahead of Git PATH, accepts 0o666 on win32, and passes NUL.
      const winSsh = winHostWithSystemSsh();
      const expectedWinSsh = resolveSshExecutable('ssh', winSsh);
      const expectedWinScp = resolveSshExecutable('scp', winSsh);
      assert.equal(expectedWinSsh, 'C:\\Windows\\System32\\OpenSSH\\ssh.exe');
      assert.equal(expectedWinScp, 'C:\\Windows\\System32\\OpenSSH\\scp.exe');
      const attachFrames: AttachFrame[] = [];
      let attachExe: string | undefined;
      let attachArgv: readonly string[] = [];
      const remoteHost = loaded.hosts[0]!;
      attachElsOverSsh(
        remoteHost,
        'p1',
        { cols: 100, rows: 30 },
        { onFrame: (frame) => attachFrames.push(frame), onEnd: () => {} },
        {
          host: winSsh,
          statFile: () => ({ isFile: () => true, mode: 0o100666 }),
          spawn: (argv, handlers, executable) => {
            attachExe = executable;
            attachArgv = argv;
            queueMicrotask(() => {
              handlers.onStdout(Buffer.from(`${JSON.stringify({ op: 'frame', pane: 'p1', seq: 1, cols: 100, rows: 30, screen: 'ok\n', back: 0 })}\n`, 'utf8'));
            });
            return { write: () => {}, kill: () => {}, end: () => {} };
          },
        },
      );
      await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(attachExe, expectedWinSsh);
      assert.equal(attachArgv[0], '-F');
      assert.equal(attachArgv[1], 'NUL');
      assert.ok(attachArgv.includes('GlobalKnownHostsFile=NUL'));
      assert.ok(attachArgv.includes(`UserKnownHostsFile=${winKnownHosts}`));
      assert.equal(attachFrames.length, 1);
      assert.equal(attachFrames[0]?.screen, 'ok\n');

      // 5. b-path repair #3: ssh-fs resolves System32\OpenSSH first, passes ControlPath=none on win32 only, and inserts -- before target/src.
      const spawnedCalls: Array<{ cmd: string; args: readonly string[] }> = [];
      const sshTargetHost = { name: 'remote-mac', host: 'remote-mac.tail0001.ts.net', user: 'alice' };
      const dirResult = await listRemoteDir(sshTargetHost, '/srv/repo', {
        ...winSsh,
        spawnImpl: ((cmd: string, args: readonly string[]) => {
          spawnedCalls.push({ cmd, args });
          return fakeSpawnChild('-rw-r--r-- 1 alice staff 12 1700000000 README.md\n');
        }) as typeof import('node:child_process').spawn,
      });
      assert.equal(dirResult.ok, true);
      if (dirResult.ok) assert.equal(dirResult.value[0]?.name, 'README.md');
      const fileResult = await readRemoteFile(sshTargetHost, '/srv/repo/README.md', {
        ...winSsh,
        spawnImpl: ((cmd: string, args: readonly string[]) => {
          spawnedCalls.push({ cmd, args });
          return fakeSpawnChild('hello\n');
        }) as typeof import('node:child_process').spawn,
      });
      assert.equal(fileResult.ok, true);
      const scpResult = await scpDownload(sshTargetHost, '/srv/repo/README.md', 'C:\\Users\\alice\\README.md', {
        ...winSsh,
        spawnImpl: ((cmd: string, args: readonly string[]) => {
          spawnedCalls.push({ cmd, args });
          return fakeSpawnChild('');
        }) as typeof import('node:child_process').spawn,
      });
      assert.equal(scpResult.ok, true);
      assert.deepEqual(spawnedCalls.map((c) => c.cmd), [expectedWinSsh, expectedWinSsh, expectedWinScp]);
      for (const call of spawnedCalls) {
        const dashIdx = call.args.indexOf('--');
        assert.ok(dashIdx > 0, `expected -- separator in ${call.args.join(' ')}`);
        assert.ok(call.args.includes('ControlPath=none'));
        assert.equal(call.args[dashIdx + 1]?.startsWith('alice@remote-mac.tail0001.ts.net'), true);
      }

      // POSIX ssh-fs keeps ControlPath pooling untouched (no win32-only ControlPath=none) while preserving --.
      let posixSshArgs: readonly string[] = [];
      const posixRead = await readRemoteFile(sshTargetHost, '/srv/repo/README.md', {
        platform: 'linux',
        spawnImpl: ((_cmd: string, args: readonly string[]) => {
          posixSshArgs = args;
          return fakeSpawnChild('hello\n');
        }) as typeof import('node:child_process').spawn,
      });
      assert.equal(posixRead.ok, true);
      assert.equal(posixSshArgs.includes('ControlPath=none'), false);
      assert.equal(posixSshArgs[posixSshArgs.indexOf('--') + 1], 'alice@remote-mac.tail0001.ts.net');

      // 6. b-path repair #4: eln pty inventory --all-hosts resolves Windows ssh.exe with ControlPath=none.
      const ptyExecCalls: Array<{ bin: string; args: readonly string[] }> = [];
      const ptyExec = createRemoteElnSshExec(winSsh, (async (bin: string, args: readonly string[]) => {
        ptyExecCalls.push({ bin, args });
        const remoteCmd = args.at(-1) ?? '';
        return {
          stdout: remoteCmd.includes('registry')
            ? JSON.stringify([{ ptyId: 'pty-1', host: 'remote-mac', name: 'hand-1', registeredBy: 'alice', registeredAt: 1 }])
            : JSON.stringify([{ id: 'pty-1', kind: 'tui', alive: true, ageMs: 100 }]),
          stderr: '',
        };
      }) as never);
      const inventory = await queryRemoteHostInventory('remote-mac', ptyExec);
      assert.equal(inventory.length, 1);
      assert.equal(inventory[0]?.ptyId, 'pty-1');
      assert.equal(ptyExecCalls[0]?.bin, expectedWinSsh);
      assert.ok(ptyExecCalls[0]?.args.includes('ControlPath=none'));

      // 7. POSIX invariants stay untouched.
      assert.equal(resolveSshExecutable('ssh', { platform: 'linux' }), 'ssh');
      assert.equal(sshNullDevice('linux'), '/dev/null');
      assert.equal(isAbsoluteSshPath('/etc/ssh/known_hosts', 'linux'), true);
      const posixArgv = pinnedElsSshArgv(
        { name: 'remote-mac', baseUrl: 'http://remote-mac.tail0001.ts.net:8790', attach: { sshTarget: 'alice@remote-mac.tail0001.ts.net', knownHostsFile: '/etc/ssh/known_hosts' } },
        { platform: 'linux', statFile: () => ({ isFile: () => true, mode: 0o100600 }) },
      );
      assert.equal(posixArgv[1], '/dev/null');
      assert.ok(posixArgv.includes('GlobalKnownHostsFile=/dev/null'));

      // 8. Capability ledger remote-federation row reflects measurement.
      const cap = winNativeCaps().find((row) => row.id === 'remote-federation');
      assert.ok(cap);
      assert.equal(cap.status, 'ok');
      assert.equal(cap.unlock, '0.4.20');
      assert.match(cap.evidence, /WIN-NATIVE-REMOTE-FEDERATION GREEN/);
      assert.match(cap.evidence, /els\.sock/);

      assert.equal(logs.join('\n').includes(secretToken), false);
      ctx.recorder.event('win-native-remote-federation.core', {
        auditRows: REMOTE_FEDERATION_AUDIT.length,
        capStatus: cap.status,
        capUnlock: cap.unlock,
        sshResolved: attachExe,
      });
      return { ok: true };
    },
  },
  {
    id: 'WIN-NATIVE-REMOTE-FEDERATION-EDGES',
    title: 'Missing ssh.exe guidance, unreachable remote timeout refusal, c-path WSL required, zero secret or host-key leak',
    async run(ctx) {
      const secretToken = 'f'.repeat(64);
      const fakeHostKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAISYNTHETICTESTKEYDATA00000000000000';
      const emitted: string[] = [];

      // 1. ssh.exe absent -> existing doctor catalog entry + actionable missing-ssh guidance (no spawn).
      const doctor = runDoctor({
        platform: 'win32',
        env: { ...process.env, NODE_ENV: 'test', PATH: '', SystemRoot: 'C:\\Windows' },
        exists: () => false,
        commandExists: () => false,
        discoverChromeBinary: () => null,
        resolveNativeModuleDir: () => null,
      });
      const sshRow = doctor.externalCommands.find((cmd) => cmd.name === 'ssh');
      assert.ok(sshRow);
      assert.equal(sshRow.status, 'missing');
      assert.equal(sshRow.tier, 'capability');

      const noSsh = winHostWithoutSsh();
      let spawnCount = 0;
      const missingDir = await listRemoteDir(
        { name: 'remote-mac', host: 'remote-mac.tail0001.ts.net', user: 'alice' },
        '/srv/repo',
        { ...noSsh, spawnImpl: (() => { spawnCount += 1; return fakeSpawnChild(''); }) as never },
      );
      assert.equal(missingDir.ok, false);
      if (!missingDir.ok) {
        assert.equal(missingDir.reason, 'spawn-failed');
        assert.match(missingDir.message, /ssh\.exe not found/);
        assert.match(missingDir.message, /OpenSSH\.Client/);
        assert.match(missingDir.message, /eln doctor/);
        emitted.push(missingDir.message);
      }
      assert.equal(spawnCount, 0);

      const attachEnds: Array<{ code: number | null; reason: string }> = [];
      attachElsOverSsh(
        {
          name: 'remote-mac',
          baseUrl: 'http://remote-mac.tail0001.ts.net:8790',
          attach: { sshTarget: 'alice@remote-mac.tail0001.ts.net', knownHostsFile: 'C:\\Users\\alice\\.ssh\\known_hosts' },
        },
        'p1',
        { cols: 80, rows: 24 },
        { onFrame: () => {}, onEnd: (code, reason) => attachEnds.push({ code, reason }) },
        {
          host: noSsh,
          statFile: () => ({ isFile: () => true, mode: 0o100666 }),
          spawn: () => { spawnCount += 1; return { write: () => {}, kill: () => {}, end: () => {} }; },
        },
      );
      await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(spawnCount, 0);
      assert.equal(attachEnds.length, 1);
      assert.equal(attachEnds[0]?.code, 1);
      assert.match(attachEnds[0]?.reason ?? '', /OpenSSH\.Client/);
      emitted.push(attachEnds[0]?.reason ?? '');

      const missingPtyExec = createRemoteElnSshExec(noSsh, (async () => { spawnCount += 1; return { stdout: '', stderr: '' }; }) as never);
      await assert.rejects(() => missingPtyExec('remote-mac', 'eln pty list --all --json'), /OpenSSH\.Client/);
      assert.equal(spawnCount, 0);

      // 2. Unresponsive remote -> refused within timeout (both ssh-fs and HTTP federation/control join).
      let killed = 0;
      const timedOut = await listRemoteDir(
        { name: 'remote-mac', host: 'remote-mac.tail0001.ts.net', user: 'alice' },
        '/srv/repo',
        {
          ...winHostWithSystemSsh(),
          timeoutMs: 25,
          spawnImpl: (() => hangingSpawnChild(() => { killed += 1; })) as never,
        },
      );
      assert.equal(timedOut.ok, false);
      if (!timedOut.ok) {
        assert.equal(timedOut.reason, 'timeout');
        emitted.push(timedOut.message);
      }
      assert.equal(killed, 1);

      const fedTimeout = createFederation({
        localHost: 'win-client',
        askLocal: async () => ({ exitCode: 1, message: 'els: no els server is running' }),
        registry: { hosts: [{ name: 'remote-mac', baseUrl: 'http://remote-mac.tail0001.ts.net:8790' }], rejected: [] },
        fetchJson: async () => { throw new Error('remote timed out'); },
        postJson: async () => { throw new Error('remote timed out'); },
      });
      const downList = await fedTimeout.list();
      assert.equal(downList.exitCode, 0);
      const downParsed = JSON.parse(downList.message) as { hosts: Array<{ name: string; reach: string }> };
      assert.equal(downParsed.hosts.find((h) => h.name === 'remote-mac')?.reach, 'down');
      const refusedDo = await fedTimeout.do('remote-mac:work/t1/p1', 'ping', 'user');
      assert.equal(refusedDo.exitCode, 1);
      assert.match(refusedDo.message, /not sent/);
      emitted.push(refusedDo.message);

      const tokenFile = join(ctx.universeRoot, 'edge.token');
      writeFileSync(tokenFile, secretToken, { mode: 0o600 });
      const origError = console.error;
      try {
        console.error = (msg?: unknown) => emitted.push(String(msg ?? ''));
        const joinRc = await runControlJoin({
          url: 'http://127.0.0.1:41999',
          machine: 'win-client',
          tokenFile,
        }, {
          root: join(ctx.universeRoot, 'edge-state'),
          fetch: async () => { throw new Error(`timeout ${secretToken} ${fakeHostKey}`); },
        });
        assert.equal(joinRc, 1);
      } finally {
        console.error = origError;
      }

      // 2b. ssh-fs argument injection refusal: leading "-" host/user is rejected before spawn (0 spawns, host value not echoed).
      const injectedHost = '-oProxyCommand=calc';
      let injectedSpawns = 0;
      const injectedSpawn = (() => { injectedSpawns += 1; return fakeSpawnChild(''); }) as never;
      for (const platform of ['win32', 'linux'] as const) {
        const hostDeps = platform === 'win32'
          ? { ...winHostWithSystemSsh(), spawnImpl: injectedSpawn }
          : { platform, spawnImpl: injectedSpawn };
        const rejectedList = await listRemoteDir({ name: 'bad', host: injectedHost }, '/srv/repo', hostDeps);
        assert.equal(rejectedList.ok, false);
        if (!rejectedList.ok) {
          assert.equal(rejectedList.reason, 'spawn-failed');
          assert.equal(rejectedList.message.includes(injectedHost), false);
          emitted.push(rejectedList.message);
        }
        const rejectedScp = await scpDownload({ name: 'bad-user', host: 'remote-mac', user: injectedHost }, '/a', '/b', hostDeps);
        assert.equal(rejectedScp.ok, false);
        if (!rejectedScp.ok) {
          assert.equal(rejectedScp.reason, 'spawn-failed');
          assert.equal(rejectedScp.message.includes(injectedHost), false);
          emitted.push(rejectedScp.message);
        }
        const rejectedBlankHost = await listRemoteDir({ name: 'blank-host', host: '', user: 'alice' }, '/srv/repo', hostDeps);
        assert.equal(rejectedBlankHost.ok, false);
        assert.equal((await listRemoteDir({ name: 'blank-user', host: 'remote-mac', user: ' ' }, '/srv/repo', hostDeps)).ok, false);
      }
      assert.equal(injectedSpawns, 0);

      // 2c. scpUpload places leading "-" localPath after "--" so scp never parses it as an option.
      let uploadArgs: readonly string[] = [];
      const dashLocalPath = '-oProxyCommand=calc.txt';
      const uploadRes = await scpUpload(
        { name: 'remote-mac', host: 'remote-mac.tail0001.ts.net', user: 'alice' },
        dashLocalPath,
        '/srv/repo/out.txt',
        {
          ...winHostWithSystemSsh(),
          spawnImpl: ((_cmd: string, args: readonly string[]) => {
            uploadArgs = args;
            return fakeSpawnChild('');
          }) as never,
        },
      );
      assert.equal(uploadRes.ok, true);
      assert.ok(uploadArgs.indexOf('--') > 0 && uploadArgs[uploadArgs.indexOf('--') + 1] === dashLocalPath);

      // 2d. Relative/malformed SystemRoot + drive-less \foo PATH are skipped in favor of drive-rooted fallback.
      assert.equal(
        resolveSshExecutable('ssh', {
          platform: 'win32',
          env: { SystemRoot: 'relative\\Windows', PATH: '\\foo;C:\\Program Files\\Git\\usr\\bin' },
          existsSync: (p) => p === 'relative\\Windows\\System32\\OpenSSH\\ssh.exe'
            || p === '\\foo\\ssh.exe'
            || p === 'C:\\Program Files\\Git\\usr\\bin\\ssh.exe',
        }),
        'C:\\Program Files\\Git\\usr\\bin\\ssh.exe',
      );

      // 2e. Probe sanitizeOutput redacts ecdsa-sha2-nistp*, sk-ssh-*, and sk-ecdsa-* host keys.
      const sanitizedKeys = sanitizeOutput([
        'ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAA',
        'sk-ssh-ed25519@openssh.com AAAAGnNrLXNzaC1lZDI1NTE5QG9wZW5zc2guY29t',
        'sk-ecdsa-sha2-nistp256@openssh.com AAAAInNrLWVjZHNhLXNoYTItbmlzdHAyNTY',
      ].join('\n'));
      assert.equal(sanitizedKeys, '[redacted-host-key]\n[redacted-host-key]\n[redacted-host-key]');

      // 3. c-path -> invokes real win32 refusal paths (machine join WSL block, files-remote ControlMaster error, missing local els.sock)
      //    and keeps existing «WSL 필요» / «WSL required» copy (0 new UI strings).
      const joinStateRoot = join(ctx.universeRoot, 'c-join-state');
      const joinErrors: string[] = [];
      const joinCalls: Array<{ command: string; args: readonly string[] }> = [];
      let joinExitCode = 0;
      const joinProgram = new Command().exitOverride();
      registerMachineMembershipCommands(joinProgram.command('machine'), {
        root: joinStateRoot,
        machine: () => 'win-client',
        platform: () => 'wsl',
        hostPlatform: 'win32',
        setup: () => ({ applied: true, failures: [] }),
        run: (command, args) => {
          joinCalls.push({ command, args });
          if (command === 'tailscale.exe') return { status: 0, stdout: '{"BackendState":"Running"}' };
          if (command === 'wsl.exe') return { status: null, errorCode: 'ENOENT' };
          return { status: 0 };
        },
        output: { log: (line) => emitted.push(line), error: (line) => { joinErrors.push(line); emitted.push(line); } },
        setExitCode: (code) => { joinExitCode = code; },
      });
      await joinProgram.parseAsync(['node', 'eln', 'machine', 'join', '--role', 'worker', '--capacity', '16', '--yes']);
      assert.equal(joinExitCode, 1);
      assert.ok(joinCalls.some((call) => call.command === 'wsl.exe' && call.args[0] === 'wslpath'));
      assert.equal(joinCalls.some((call) => call.command === 'wsl.exe' && call.args[0] === 'bash'), false);
      assert.match(joinErrors[0] ?? '', /machine join blocked · node-setup --check failed \(exit ENOENT\); local role not declared/);
      assert.equal(readMachineProfile(joinStateRoot), undefined);

      // c-path #17: els files SSH ControlMaster fails on Windows OpenSSH and surfaces existing classified error without raw stderr.
      let filesReady = 0;
      const rawControlPathErr = 'ControlSocket C:\\Users\\alice\\.elanous\\cm-1: operation not permitted';
      const remoteFiles = createRemoteFiles({
        registered: () => ['remote-mac'],
        sshConfig: () => '',
        onReady: () => { filesReady += 1; },
        run: async () => ({ code: 255, stdout: Buffer.alloc(0), stderr: rawControlPathErr, timedOut: false }),
      });
      assert.deepEqual(remoteFiles.listing('remote-mac', '', false), { state: 'loading' });
      await new Promise((resolve) => setTimeout(resolve, 10));
      const controlMasterRefusal = remoteFiles.listing('remote-mac', '', false);
      assert.equal(filesReady, 1);
      assert.deepEqual(controlMasterRefusal, { state: 'error', text: 'remote-mac: unreachable' });
      if (controlMasterRefusal.state === 'error') {
        assert.equal(controlMasterRefusal.text.includes('ControlSocket'), false);
        emitted.push(controlMasterRefusal.text);
      }
      remoteFiles.dispose();

      // c-path #15: local els.sock client refuses cleanly when no local els server is running (os.tmpdir() avoids POSIX /tmp hardcoding).
      const absentElsSock = join(tmpdir(), 'elanous-absent-els-c-path.sock');
      const localElsRefusal = await requestEls(absentElsSock, { op: 'ping' });
      assert.equal(localElsRefusal.exitCode, 1);
      assert.equal(localElsRefusal.transport?.outcome, 'not-sent');
      assert.match(
        localElsRefusal.message,
        elsSocketPathProblem(absentElsSock) ? /too deep for a Unix socket/ : /els: no els server is running/,
      );
      emitted.push(localElsRefusal.message);

      const agentsRoute = createElsAgentsRoute({
        list: async () => ({
          exitCode: 0,
          message: JSON.stringify({
            hosts: [{ name: 'win-client', reach: 'down' }, { name: 'remote-mac', reach: 'up' }],
            workspaces: [],
            tabs: [],
            panes: [{ host: 'remote-mac', reach: 'up', address: 'remote-mac:work/t1/p1', ws: 'work', tab: 't1', pane: 'p1', title: 'hand-1', cwd: '/srv/repo', state: 'running', kind: 'codex', activityState: 'working' }],
          }),
        }),
        stop: async () => ({ tool: ELS_CONTROL_TOOL_NAME, action: 'stop', ok: false, allowed: false, exitCode: 1, message: 'local socket unavailable' }),
        refuse: () => {},
      });
      const remoteStop = await agentsRoute.stop({ pane: 'remote-mac:work/t1/p1', mode: 'quit' });
      assert.equal(remoteStop.status, 409);
      assert.equal((remoteStop.body as { code?: string }).code, 'remote-stop');

      assert.equal(limitedModeText({ reasons: ['policy'] }, 'ko').needsTitle, 'WSL 필요');
      assert.equal(limitedModeText({ reasons: ['policy'] }, 'en').needsTitle, 'WSL required');
      // 0.4.20 네이티브로 범위 안 needs-wsl 0건 — 새 needs-wsl 행은 이 단언을 깨뜨려야 한다.
      const REMAINING_NEEDS_WSL = [] as const;
      const ledgerCaps = winNativeCaps();
      assert.deepEqual(ledgerCaps.filter((row) => row.status === 'needs-wsl').map((row) => row.id), [...REMAINING_NEEDS_WSL]);
      const healthMode = limitedModeFromHealth({
        limitedMode: { reasons: ['policy'], needsWslRoutes: [], winNativeCaps: ledgerCaps },
      });
      assert.equal(healthMode, null); // A verified ledger with no blocked routes removes the limited-mode gate.

      // 4. Zero secret token or host key leaked into any emitted output.
      const combined = emitted.join('\n');
      assert.equal(combined.includes(secretToken), false);
      assert.equal(combined.includes(fakeHostKey), false);

      ctx.recorder.event('win-native-remote-federation.edges', {
        sshDoctorStatus: sshRow.status,
        killedOnTimeout: killed,
        emittedLines: emitted.length,
      });
      return { ok: true };
    },
  },
];
