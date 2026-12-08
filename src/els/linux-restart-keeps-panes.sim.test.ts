// ELS-LINUX-RESTART-KEEPS-PANES 완료 경계(칸 doneProof · 시뮬 우주): 리눅스 systemd 의 종료 의미론을 모형으로 두고
// 실제 판정 경로(createHolderScope)로 홀더를 띄운 뒤 유닛 재기동 3회 — 자리 pane 홀더가 3/3 산다. 같은 모형에서
// scope 를 못 만드는 호스트(옛 동작)는 첫 재기동에 전부 죽는다(대조 · gcp1 12-02 10:37 UTC 실측 꼴).
// 모형 규칙(systemd.kill(5) KillMode=control-group 기본): 유닛 stop = 그 유닛 cgroup 의 모든 프로세스 종료.
// setsid 는 cgroup 을 옮기지 않는다. `systemd-run --user --scope` 로 시작한 프로세스는 자기 scope cgroup 에 든다.
// 실호스트 영수(aws2 · 시험 유닛 · 5/5)는 PR #42089 본문.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { requestEls } from './client.js';
import { createHolderScope } from './holder-cgroup.js';
import {
  captureLinuxPaneTokenHolder,
  createLinuxSocketPeerCredDeps,
  proveLinuxPaneTokenWrite,
} from './linux-pane-token-proof.js';
import { AUTH_OWNER_TOKEN_ENV, AUTH_PANE_TOKEN_ENV } from './server-auth.js';
import { elsSocketPath, elsSocketPathProblem, startElsServer } from './server.js';

const UNIT = 'dev.elanous.els.service';
const SEATS = ['OP', 'TC', 'MK', 'UX'] as const;

class SystemdModel {
  private next = 1000;
  readonly cgroupOf = new Map<number, string>();
  serverPid = 0;
  constructor(private readonly scopesWork: boolean) {}
  private spawnIn(cgroup: string): number { const pid = ++this.next; this.cgroupOf.set(pid, cgroup); return pid; }
  start(): void { this.serverPid = this.spawnIn(UNIT); }
  /** The server's holder spawn: the argv decides the cgroup (scope prefix → own scope; otherwise the server's own). */
  spawnHolder(argv: readonly string[]): number {
    const unit = argv[0] === 'systemd-run' ? argv.find((part) => part.startsWith('--unit='))?.slice('--unit='.length) : undefined;
    return this.spawnIn(unit ? `${unit}.scope` : UNIT);
  }
  restart(): void {
    for (const [pid, cgroup] of [...this.cgroupOf]) if (cgroup === UNIT) this.cgroupOf.delete(pid);
    this.start();
  }
  alive(pid: number): boolean { return this.cgroupOf.has(pid); }
  probe(): number { return this.scopesWork ? 0 : 1; }
}

function bootServer(model: SystemdModel) {
  model.start();
  let n = 0;
  return createHolderScope({
    platform: 'linux',
    readCgroup: () => `0::/user.slice/user-1000.slice/user@1000.service/app.slice/${model.cgroupOf.get(model.serverPid)}\n`,
    run: () => ({ code: model.probe(), output: model.probe() ? 'Failed to connect to bus' : '' }),
    warn: () => {},
    suffix: () => `s${++n}`,
  });
}

test('Linux sim: 3 unit restarts — every seat pane holder survives 3/3 (each in its own scope)', () => {
  const model = new SystemdModel(true);
  const scope = bootServer(model);
  const holders = SEATS.map((seat) => model.spawnHolder([...scope.prefix(`p-${seat}`), 'bun', 'holder-main.ts']));
  const survived: boolean[] = [];
  for (let round = 1; round <= 3; round++) {
    const before = model.serverPid;
    model.restart();
    bootServer(model); // the new server decides again; it adopts the same holders (no new spawn)
    expect(model.serverPid).not.toBe(before);
    survived.push(holders.every((pid) => model.alive(pid)));
  }
  expect(survived).toEqual([true, true, true]);
  expect(holders.map((pid) => model.cgroupOf.get(pid))).toEqual(SEATS.map((seat, i) => `els-holder-p-${seat}-s${i + 1}.scope`));
});

test('Linux sim control: no user manager for scopes (old behavior) — the first restart ends every seat pane', () => {
  const model = new SystemdModel(false);
  const scope = bootServer(model);
  const holders = SEATS.map((seat) => model.spawnHolder([...scope.prefix(`p-${seat}`), 'bun', 'holder-main.ts']));
  model.restart();
  expect(holders.filter((pid) => model.alive(pid))).toEqual([]);
});

function writeLinuxProcFixture(
  procRoot: string,
  entries: ReadonlyArray<{ pid: number; ppid: number; session: number; ticks: number; uid?: number }>,
): void {
  const bootId = join(procRoot, 'sys', 'kernel', 'random', 'boot_id');
  mkdirSync(dirname(bootId), { recursive: true });
  writeFileSync(bootId, 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee\n');
  writeFileSync(join(procRoot, 'uptime'), '120.00 120.00\n');
  for (const entry of entries) {
    const uid = entry.uid ?? 1000;
    const pidDir = join(procRoot, String(entry.pid));
    mkdirSync(pidDir, { recursive: true });
    writeFileSync(
      join(pidDir, 'stat'),
      `${entry.pid} (sh) S ${entry.ppid} ${entry.session} ${entry.session} 34817 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 ${entry.ticks} 1000000 100\n`,
    );
    writeFileSync(join(pidDir, 'status'), `Name:\tsh\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\n`);
  }
}

test('ELS-LINUX-PANE-TOKEN-PROOF-1: matching Linux peer PID and /proc start time prove the pane token for a pane write', async () => {
  const root = mkdtempSync(join(tmpdir(), 'els-lxpt-'));
  const socketRoot = elsSocketPathProblem(elsSocketPath(root)) ? mkdtempSync('/tmp/els-lxpt-') : root;
  const procRoot = join(root, 'proc');
  const proc = { procRoot };
  const holderPid = 71001;
  const childPid = 71002;
  const outsiderPid = 71003;
  const prevOwner = process.env[AUTH_OWNER_TOKEN_ENV];
  const prevPane = process.env[AUTH_PANE_TOKEN_ENV];
  let close: (() => Promise<void>) | undefined;

  try {
    writeLinuxProcFixture(procRoot, [
      { pid: holderPid, ppid: 1, session: holderPid, ticks: 500, uid: 1000 },
      { pid: childPid, ppid: holderPid, session: holderPid, ticks: 650, uid: 1000 },
      { pid: outsiderPid, ppid: 1, session: outsiderPid, ticks: 700, uid: 1000 },
    ]);

    const holder = captureLinuxPaneTokenHolder({
      pane: 'p-lx-1',
      pid: holderPid,
      generation: 'gen-1',
      proc,
    });
    expect(holder).toEqual({
      pane: 'p-lx-1',
      pid: holderPid,
      start: expect.stringMatching(/^\d+:500$/),
      generation: 'gen-1',
      uid: 1000,
    });

    expect(
      proveLinuxPaneTokenWrite({
        pane: 'p-lx-1',
        peerPid: holderPid,
        peerUid: 1000,
        generation: 'gen-1',
        holder: () => holder,
        proc,
      }),
    ).toEqual({
      schema: 'linux-pane-token-proof@1',
      proven: true,
      pane: 'p-lx-1',
      peerPid: holderPid,
      holderPid,
      holderStart: holder!.start,
      generation: 'gen-1',
      chain: [holderPid],
    });

    expect(
      proveLinuxPaneTokenWrite({
        pane: 'p-lx-1',
        peerPid: childPid,
        peerUid: 1000,
        generation: 'gen-1',
        holder: () => holder,
        proc,
      }),
    ).toEqual({
      schema: 'linux-pane-token-proof@1',
      proven: true,
      pane: 'p-lx-1',
      peerPid: childPid,
      holderPid,
      holderStart: holder!.start,
      generation: 'gen-1',
      chain: [childPid, holderPid],
    });

    expect(
      proveLinuxPaneTokenWrite({
        pane: 'p-lx-1',
        peerPid: outsiderPid,
        peerUid: 1000,
        generation: 'gen-1',
        holder: () => holder,
        proc,
      }),
    ).toMatchObject({
      schema: 'linux-pane-token-proof@1',
      proven: false,
      reason: 'ancestry-broken',
    });

    let activePeer: number | undefined = childPid;
    let mintedToken: string | undefined;
    const writes: string[] = [];
    const server = await startElsServer({
      stateRoot: socketRoot,
      stall: false,
      mailWake: false,
      seatLookup: async () => undefined,
      claudeOpMasterPeer: () => undefined,
      peerCredDeps: createLinuxSocketPeerCredDeps({
        proc,
        socketReader: (_fd, _level, _opt, out) => {
          if (activePeer === undefined) return { rc: -1, len: 0 };
          out.set([activePeer, 1000, 1000]);
          return { rc: 0, len: 12 };
        },
      }),
      spawn: (_cmd, _cwd, _title, env) => {
        mintedToken = env[AUTH_PANE_TOKEN_ENV];
        return {
          id: 'pty-lx-1',
          pid: holderPid,
          processBinding: { pid: holderPid, start: holder!.start, generation: 'gen-1' },
          isAlive: () => true,
          write: (bytes) => { writes.push(bytes); },
          renderScreen: async () => '',
          onExit: () => {},
          kill: () => {},
        };
      },
    });
    if ('exitCode' in server) throw new Error(server.message);
    close = server.close;

    const created = server.core.newPane({ ws: 'sim', cwd: root, command: ['sh'], parent: { kind: 'op' } });
    expect(created.exitCode).toBe(0);
    const { pane } = JSON.parse(created.message) as { pane: string };
    process.env[AUTH_PANE_TOKEN_ENV] = mintedToken!;

    const allowed = await requestEls(elsSocketPath(socketRoot), { op: 'input', pane, bytes: 'linux-ok' }, 2_000);
    expect(allowed.exitCode).toBe(0);

    activePeer = outsiderPid;
    const denied = await requestEls(elsSocketPath(socketRoot), { op: 'input', pane, bytes: 'linux-bad' }, 2_000);
    expect(denied.exitCode).toBe(1);
    expect(denied.message).toContain('pane token could not be proven');
    expect(writes).toEqual(['linux-ok']);
  } finally {
    try {
      await close?.();
    } finally {
      if (prevOwner === undefined) delete process.env[AUTH_OWNER_TOKEN_ENV];
      else process.env[AUTH_OWNER_TOKEN_ENV] = prevOwner;
      if (prevPane === undefined) delete process.env[AUTH_PANE_TOKEN_ENV];
      else process.env[AUTH_PANE_TOKEN_ENV] = prevPane;
      if (socketRoot !== root) rmSync(socketRoot, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  }
});
