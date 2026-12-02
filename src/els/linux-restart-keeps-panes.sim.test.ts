// ELS-LINUX-RESTART-KEEPS-PANES 완료 경계(칸 doneProof · 시뮬 우주): 리눅스 systemd 의 종료 의미론을 모형으로 두고
// 실제 판정 경로(createHolderScope)로 홀더를 띄운 뒤 유닛 재기동 3회 — 자리 pane 홀더가 3/3 산다. 같은 모형에서
// scope 를 못 만드는 호스트(옛 동작)는 첫 재기동에 전부 죽는다(대조 · gcp1 12-02 10:37 UTC 실측 꼴).
// 모형 규칙(systemd.kill(5) KillMode=control-group 기본): 유닛 stop = 그 유닛 cgroup 의 모든 프로세스 종료.
// setsid 는 cgroup 을 옮기지 않는다. `systemd-run --user --scope` 로 시작한 프로세스는 자기 scope cgroup 에 든다.
// 실호스트 영수(aws2 · 시험 유닛 · 5/5)는 PR #42089 본문.
import { expect, test } from 'bun:test';
import { createHolderScope } from './holder-cgroup.js';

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
