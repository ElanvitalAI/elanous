// ELS-LINUX-RESTART-KEEPS-PANES (대표 12-02 20:4x · 리눅스 본부 gcp1 실측 10:37 UTC): pane 홀더가 els 서버의
// 재기동을 견디는 것은 «홀더가 서버의 종료 범위 밖에 있다»는 전제 위에 선다(D1a · holder.ts).
//   - macOS launchd(kickstart -k): 잡의 프로세스 그룹만 죽인다 — 홀더는 detached(setsid)라 그 밖에 있다.
//   - Linux systemd(restart): 유닛의 cgroup 전체를 죽인다(KillMode=control-group 기본) — setsid 는 cgroup 을
//     벗어나지 못하므로 홀더·pane 자식(eln TUI)이 서버와 함께 죽는다(실측: 자리 pane 4개 EXITED).
// 수리 = 서버가 systemd 서비스 cgroup 안에서 돌 때만 홀더를 자기 transient scope(`systemd-run --user --scope`)로
// 띄운다 — setsid 가 launchd 에서 하는 일을 cgroup 에서 한다. 유닛 파일(KillMode 드롭인)에 기대지 않으므로 손으로
// 만든 유닛·다른 호스트에서도 같은 동작이다. scope 를 못 만드는 호스트(유저 버스 없음)는 옛 동작 + stderr 한 줄.

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** `/proc/self/cgroup` 본문 → 이 프로세스가 든 systemd 서비스 유닛 이름(cgroup v2 `0::` 줄의 마지막 조각이 `.service`).
 *  세션 scope(ssh·터미널)·v1 혼합·읽기 실패는 undefined — 그때는 서버 재기동이 홀더를 함께 죽이지 않는다. */
export function serviceUnitOfCgroup(text: string): string | undefined {
  const line = text.split('\n').find((row) => row.startsWith('0::'));
  const last = line?.slice(3).trim().split('/').pop();
  return last && last.endsWith('.service') ? last : undefined;
}

export interface HolderScopeDeps {
  readonly platform: NodeJS.Platform;
  /** `/proc/self/cgroup` 본문(없으면 undefined). */
  readonly readCgroup: () => string | undefined;
  /** argv 를 돌리고 종료 코드·출력을 돌려준다(scope 를 실제로 만들 수 있는지 한 번 재 본다). */
  readonly run: (argv: readonly string[]) => { readonly code: number; readonly output: string };
  readonly warn: (line: string) => void;
  readonly suffix: () => string;
}

const realDeps: HolderScopeDeps = {
  platform: process.platform,
  readCgroup: () => { try { return readFileSync('/proc/self/cgroup', 'utf8'); } catch { return undefined; } },
  run: (argv) => {
    const done = spawnSync(argv[0]!, argv.slice(1), { encoding: 'utf8', timeout: 10_000 });
    return { code: done.status ?? 127, output: `${done.stdout ?? ''}${done.stderr ?? ''}${done.error ? String(done.error) : ''}` };
  },
  warn: (line) => { process.stderr.write(`${line}\n`); },
  suffix: () => randomBytes(4).toString('hex'),
};

const SCOPE_BASE = ['systemd-run', '--user', '--scope', '--quiet', '--collect'] as const;

/** 한 서버 프로세스 안의 판정(서비스 cgroup 여부 ⊕ scope 생성 가능)은 한 번만 잰다 — 홀더마다 재지 않는다. */
export function createHolderScope(deps: HolderScopeDeps = realDeps): { prefix(paneId: string): readonly string[] } {
  let decided: { readonly use: boolean } | undefined;
  const decide = (): boolean => {
    if (decided) return decided.use;
    if (deps.platform !== 'linux') { decided = { use: false }; return false; }
    const unit = serviceUnitOfCgroup(deps.readCgroup() ?? '');
    if (!unit) { decided = { use: false }; return false; }
    const probe = deps.run([...SCOPE_BASE, '--', 'true']);
    if (probe.code !== 0) {
      deps.warn(`els holder: running inside ${unit} but systemd-run --user --scope failed (${probe.code}: ${probe.output.trim().slice(0, 160)}) — pane holders stay in the service cgroup; a restart of ${unit} ends them unless the unit has KillMode=process`);
      decided = { use: false };
      return false;
    }
    decided = { use: true };
    return true;
  };
  return {
    prefix: (paneId) => {
      if (!decide()) return [];
      // 관측용 이름: `systemctl --user list-units 'els-holder-*'` 로 pane 홀더가 보인다(같은 pane 의 옛 scope 와 겹치지 않게 접미사).
      const safe = paneId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
      return [...SCOPE_BASE, `--unit=els-holder-${safe}-${deps.suffix()}`, '--'];
    },
  };
}

let shared: ReturnType<typeof createHolderScope> | undefined;
/** 서버 프로세스의 판정(실제 /proc · systemd-run). */
export function holderScopePrefix(paneId: string): readonly string[] {
  shared ??= createHolderScope();
  return shared.prefix(paneId);
}
