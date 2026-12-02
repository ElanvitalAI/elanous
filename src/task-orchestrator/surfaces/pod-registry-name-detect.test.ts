import { describe, expect, it } from 'bun:test';
import { memberHasRegistry, memberRegistryReachable, probePoolImageFreshness } from './pod-pool.js';
import type { PodPoolMember, RemoteRun } from './pod-pool.js';

/**
 * TA-POD-REGISTRY-NAME-DETECT — 실측 원인(2026-11-18 · STATUSLINE 재발사 2회 실패):
 * `docker inspect k3d-elanous-registry` 가 aws1(podman · 실제 컨테이너명 `elanous-registry-5050`)에서
 * rc=125 → 멤버 자격 탈락 → «지정 digest 이미지 … 가 레지스트리에 없다». 레지스트리 자체는 응답(200).
 * 가짜 run 으로 두 판정 경로(k3d 명명 · HTTP 탐침)만 검증한다 — 바깥 세계(ssh·docker·curl)는 전부 가짜.
 */
const aws1Like = {
  context: 'pool-aws1',
  sshHost: 'aws1',
  registry: 'k3d-elanous-registry:5050',
} as unknown as PodPoolMember;

function fakeRun(scriptResults: Array<[string, number]>): RemoteRun & { calls: string[] } {
  const calls: string[] = [];
  const run = ((_host: string, script: string) => {
    calls.push(script);
    for (const [needle, status] of scriptResults) {
      if (script.includes(needle)) return { status, stdout: '', stderr: '' };
    }
    return { status: 1, stdout: '', stderr: '' };
  }) as RemoteRun;
  (run as RemoteRun & { calls: string[] }).calls = calls;
  return run as RemoteRun & { calls: string[] };
}

describe('TA-POD-REGISTRY-NAME-DETECT', () => {
  it('k3d 명명 계약은 그대로 — docker inspect 0 이면 HTTP 탐침 없이 참', () => {
    const run = fakeRun([['docker inspect k3d-elanous-registry', 0]]);
    expect(memberHasRegistry(aws1Like, run)).toBe(true);
    expect(run.calls.length).toBe(1);
  });

  it('aws1/podman — 컨테이너명 불일치로 docker inspect 가 막혀도 HTTP /v2/ 탐침이 참이면 멤버 자격 유지', () => {
    const run = fakeRun([
      ['docker inspect k3d-elanous-registry', 125],
      ['http://localhost:5050/v2/', 0],
    ]);
    expect(memberHasRegistry(aws1Like, run)).toBe(true);
    expect(run.calls[1]).toContain('curl -fsS --max-time 5 http://localhost:5050/v2/');
  });

  it('둘 다 실패하면 레지스트리 없음', () => {
    const run = fakeRun([['docker inspect k3d-elanous-registry', 125]]);
    expect(memberHasRegistry(aws1Like, run)).toBe(false);
    expect(memberRegistryReachable(aws1Like, run)).toBe(false);
  });

  it('로컬 멤버(sshHost 없음)는 원격 판정을 아예 돌리지 않음', () => {
    const run = fakeRun([]);
    expect(memberHasRegistry({ context: 'pool-local' } as unknown as PodPoolMember, run)).toBe(false);
    expect(run.calls.length).toBe(0);
  });

  it('syncPoolImages 쪽(probePoolImageFreshness)도 같은 판정 공유 — HTTP 탐침 경로와 실패 경로', () => {
    const run = fakeRun([
      ['docker inspect k3d-elanous-registry', 125],
      ['http://localhost:5050/v2/', 0],
    ]);
    expect(probePoolImageFreshness(aws1Like, 'elanous-harness:local', null, { run }).hasRegistry).toBe(true);
    const runFail = fakeRun([['docker inspect k3d-elanous-registry', 125]]);
    expect(probePoolImageFreshness(aws1Like, 'elanous-harness:local', null, { run: runFail }).hasRegistry).toBe(false);
  });
});
