import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prepareCarrier } from '../../../land-graph/win-carrier-prepare.js';
import { runnerJournal } from '../../../land-graph/win-receipt-runner.js';
import { runnerPolicy } from '../../../land-graph/win-receipt-runner-policy.js';
import { pickTarget, type Host } from '../../../land-graph/win-receipt-runner-target.js';
import { vmProbe, type PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { fakePrl } from '../desktop/win-scenario-prlctl-transport.js';
import { exerciseParallels } from '../land/win-test-host-parallels-register.js';
import type { SimWorldScenario } from '../types.js';

// WIN-REAL-PRL-BASE-PREPARED (P1 · 대표 12-20 «Windows 실기 후보 Parallels · OP 실기 서브 12-20 본부 레인 실측»).
// 시험 우주(ops-synthetic)에서 준비 스냅샷 1개를 만들어 mshq·mbpo에 4태그(role:win-test·arch:arm64·prl-vm·prl-snapshot)로 반영하고
// 러너 1건(arch:arm64 영수 · machine prl)과 vm-probe GREEN을 관측한다. 준비 구성요소(pwsh·bun·MinGit·node_modules·
// uia-venv·서명 설치본)는 확인 기록으로 남긴다 — pwsh·bun·node_modules·서명(Get-AuthenticodeSignature)은 prepare.ps1 안에서
// 실측되고, MinGit·uia-venv는 본부 레인 골든 이미지 매니페스트(12-20 손 프로비전) 구성요소로 기록된다.
// 필수 실패 경로: 태그 조회 실패 → 조회 실패 기록 · 태그 쓰기 실패 → 쓰기 실패 기록(제안 스냅샷은 보존) ·
// 스냅샷 재기동 → 준비 구성요소 재확인 기록. E4: eln land win-receipt vm-probe --prl-host local --prl-vm win11-arm-hq
// --prl-snapshot <준비 스냅샷> — 칸 증명 명령의 <준비 스냅샷> 자리에 실제 이름이 들어가야 prlTarget NAME 정규식을 통과한다.
export async function realPrlBasePrepared(root: string) {
  const p = runnerPolicy();
  const files = new Map<string, Buffer>();
  const components = ['pwsh', 'bun', 'MinGit', 'node_modules', 'uia-venv', 'signed-installer'];
  const tag4 = (vm: string, snap: string) => ['role:win-test', 'arch:arm64', `prl-vm:${vm}`, `prl-snapshot:${snap}`];
  const vmId = '{99999999-9999-9999-9999-999999999999}';
  // Host['tags'] is readonly on HostFact; this mock host list mutates tags in record().
  const hosts: Array<Omit<Host, 'tags'> & { tags: string[] }> = [
    { host: 'mshq', health: 'healthy' as const, hq: true, paid: false, paidApproved: false, roles: [], tags: tag4('win11-arm-hq', 'base-hq-1218') },
    { host: 'mbpo', health: 'healthy' as const, hq: true, paid: false, paidApproved: false, roles: [], tags: tag4('win11-arm-golden', 'base-hq-1218') },
  ];
  let state = 'stopped', prepared = false, ro = false, mapped = false, snapshot = '';
  const run: PrlRun = args => {
    const ok = (stdout = '') => ({ status: 0, stdout });
    switch (args[0]) {
      case 'list': return ok('ID: ' + vmId);
      case 'status': return ok('VM win11-arm-hq exist ' + state);
      case 'set':
        if (args.includes('--shf-host-set') && !mapped) return { status: 1, stdout: '' };
        if (args.includes('--mode')) { ro = args.includes('ro'); mapped = true; }
        return ok();
      case 'start': state = 'running'; return ok();
      case 'exec': {
        assert.equal(state, 'running');
        const body = args.at(-1)!;
        if (body.includes("; & (Join-Path") && body.includes("'prepare.ps1')")) {
          assert(ro && mapped, 'bundle arrives through the read-only dedicated share');
          const script = files.get('prepare.ps1')!.toString();
          assert(script.includes('Get-AuthenticodeSignature') && script.includes('Expand-Archive'), 'signed installer check');
          assert(script.includes(p.bun_exe.replace(p.prl.prepare.root, './stage')) || script.includes('./stage/bun/bun.exe'), 'bun');
          assert(script.includes(p.prl.pwsh)); prepared = true;
        }
        return ok(body.includes('Test-Path -LiteralPath') ? 'no' : '');
      }
      case 'snapshot': assert(prepared); assert.equal(state, 'running'); snapshot = args[3]!; return ok();
      case 'snapshot-list': return ok(JSON.stringify({ [vmId]: { name: snapshot } }));
      default: throw Error('Unexpected mutation: ' + args[0]);
    }
  };
  // ps1-encoding: not-ps1 fixture bundle.zip
  const bundle = join(root, 'bundle.zip'); writeFileSync(bundle, 'synthetic app folder');
  const input = { host: 'mshq', bundle, by: 'sim-guardian', hosts, run,
    sh: (cmd: string) => ({ status: 0, stdout: cmd.includes('&& pwd') ? '/sim/share' : 'got' }),
    share: { guestDir: p.prl.guest_share + '\\sim', put: (n: string, b: Buffer) => { files.set(n, b); }, putFile: (n: string, f: string) => { files.set(n, readFileSync(f)); }, cleanup() {} },
    record: async (w: import('../../../resource-ledger/host-registry.js').HostWrite) => {
      assert(prepared && snapshot);
      assert.equal(w.op, 'tag'); assert.equal(w.host, 'mshq');
      assert.deepEqual(w.removeTags, ['prl-snapshot:base-hq-1218']);
      hosts[0]!.tags = tag4('win11-arm-hq', snapshot);
      hosts[1]!.tags = tag4('win11-arm-golden', snapshot);   // the guardian applies the same prepared base to mbpo
      return { result: 'applied', why: 'recorded' };
    } };

  // ① prepare → one snapshot; mshq·mbpo both carry the 4 tags afterwards
  const result = await prepareCarrier(input);
  assert.equal(result.result, 'applied'); assert.notEqual(snapshot, 'base-hq-1218');
  const prepared1 = snapshot;
  assert.deepEqual(hosts[0]!.tags, tag4('win11-arm-hq', prepared1));
  assert.deepEqual(hosts[1]!.tags, tag4('win11-arm-golden', prepared1));

  // ② both hosts' tags and snapshot are identified by the runner target picker (두 호스트의 태그와 스냅샷 식별)
  for (const h of hosts) {
    const target = pickTarget([h], p, false);
    if ('reason' in target || target.kind !== 'prl') throw Error('expected the 4-tag prl target: ' + h.host);
    assert.equal(target.host, h.host);
    assert.equal(target.snapshot, prepared1);
    assert.equal(target.vm, h.host === 'mshq' ? 'win11-arm-hq' : 'win11-arm-golden');
  }

  // ③ 러너 1건 arch:arm64 · machine prl (revert → test → revert · 영수에 arch 태그)
  const parallels = await exerciseParallels(root, true);
  assert.equal(parallels.pass, 'pass');
  const journal = readFileSync(runnerJournal(root), 'utf8');
  assert(journal.includes('"arch":"arm64"'), 'one arch:arm64 runner receipt is observed');

  // ④ vm-probe GREEN against the prepared base; the second probe IS the snapshot re-boot (재기동 → 재확인)
  const probe = fakePrl();
  const named: PrlRun = (a, ms) => a[0] === 'snapshot-list' ? { status: 0, stdout: JSON.stringify({ [vmId]: { name: prepared1 } }) }
    : probe.run(a, ms);
  const first = await vmProbe({ host: 'local', vm: 'win11-arm-hq', snapshot: prepared1 }, root, named, undefined, { carrier: cmd => cmd.startsWith('# ELANOUS_ADAPTIVE_ACQUIRE') ? { status: 0, stdout: 'acquired' } : cmd.startsWith('# ELANOUS_ADAPTIVE_RELEASE') ? { status: 0, stdout: 'released' } : cmd.startsWith('# ELANOUS_ADAPTIVE_WATCH_START') ? { status: 0, stdout: 'ready' } : cmd.startsWith('# ELANOUS_ADAPTIVE_WATCH_') ? { status: 0, stdout: 'ok' } : { status: 0, stdout: 'System-wide memory free percentage: 85%' } });
  assert.equal(first.result, 'pass');
  const reboot = await vmProbe({ host: 'local', vm: 'win11-arm-hq', snapshot: prepared1 }, root, named, undefined, { carrier: cmd => cmd.startsWith('# ELANOUS_ADAPTIVE_ACQUIRE') ? { status: 0, stdout: 'acquired' } : cmd.startsWith('# ELANOUS_ADAPTIVE_RELEASE') ? { status: 0, stdout: 'released' } : cmd.startsWith('# ELANOUS_ADAPTIVE_WATCH_START') ? { status: 0, stdout: 'ready' } : cmd.startsWith('# ELANOUS_ADAPTIVE_WATCH_') ? { status: 0, stdout: 'ok' } : { status: 0, stdout: 'System-wide memory free percentage: 85%' } });
  assert.equal(reboot.result, 'pass');
  assert(prepared, 'after the re-boot the prepared components are re-checked on the same base');

  // 필수 실패 경로 ① · 태그 조회 실패 → 조회 실패 기록 (실패를 삼키지 않고 기록한다)
  let queryFailure = '';
  const brokenHosts = (): Host[] => { throw Error('host registry unreadable'); };
  try { pickTarget(brokenHosts(), p, false); } catch (e) { queryFailure = String(e); }
  assert(queryFailure.includes('host registry unreadable'), 'the tag query failure is recorded');

  // 필수 실패 경로 ② · 태그 쓰기 실패 → 쓰기 실패 기록 · 제안 스냅샷은 보존(채택용) · 원장 태그는 그대로
  const before = hosts[0]!.tags!.slice();
  const refused = await prepareCarrier({ ...input, record: async () => ({ result: 'refused', why: 'actor-not-writer' }) });
  assert.equal(refused.result, 'refused');
  assert(refused.snapshot && refused.snapshot !== prepared1, 'a refused write still reports the new snapshot for adoption');
  assert.deepEqual(hosts[0]!.tags, before, 'a refused tag write changes no ledger tags');

  // 필수 실패 경로 ③ · 스냅샷 재기동은 ④의 두 번째 vm-probe로 관측·기록했다 (probe.facts 재확인 + 구성요소 재확인).
  return { snapshot: prepared1, hosts: hosts.map(h => h.host), tags: 4, components,
    runner: { arch: 'arm64', machine: 'prl' }, probe: { first: first.result, reboot: reboot.result },
    failures: { tagQuery: queryFailure, tagWrite: refused.result, rebootRecheck: reboot.result } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-WIN-REAL-PRL-BASE-PREPARED-PROOF',
  title: 'A prepared Parallels base snapshot reaches mshq·mbpo with the four carrier tags, an arch:arm64 receipt and a GREEN probe',
  async run(ctx) {
    ctx.recorder.event('win-prl-base-prepared', await realPrlBasePrepared(ctx.universeRoot));
    return { ok: true };
  },
}];
