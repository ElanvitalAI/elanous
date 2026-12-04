import { describe, expect, test } from 'bun:test';
import { detectOfficeCut, detectOfficeReturn, planRelease, planScaleUp, planShrink, type HostProbe, type LiveVmHand, type OccupancyRow, type OfficeCutPolicy } from './office-cut.js';

// CLOUD-HQ-OFFICE-CUT-VM-HANDS doneCriterion: 합성 이벤트 — 로컬 4호스트 하트비트 끊김 주입 → 5분 안에
// VM 손 증설 계획(≤6/VM) ⊕ 끊긴 자리 점유 해제 원장 줄 ⊕ 복귀 주입 시 축소 계획.
const policy: OfficeCutPolicy = {
  office: { hosts: ['msb1', 'mbp', 'minim5', 'minih'], cutAfterMin: 5 },
  vm: { hosts: ['aws2', 'gcp3'], maxHands: 6, modelsPrefer: ['glm', 'glm-flash'], grokCapPct: 80, modelsExclude: ['terra'] }, // 출처: #42156 graphs/policies/office-cut-vm-hands.yaml VM fixture 상한
  release: { reason: 'host-lost', carryoverMail: true },
  shrink: { after: 'cell-finished', idleFirst: true },
};

const T0 = Date.parse('2026-12-02T12:00:00.000Z');
const probe = (host: string, ok: boolean, at = T0): HostProbe => ({ host, ok, at });

describe('CLOUD-HQ-OFFICE-CUT-VM-HANDS', () => {
  test('합성 이벤트: 4호스트 하트비트 끊김 주입 → 5분 안 office_cut 판정 + VM 증설 계획(≤6/VM · glm 우선 · terra 제외) + 점유 해제 원장 줄', () => {
    const cutProbes: HostProbe[] = [ // 4호스트 전부 5분 연속 불통 — 끊김 주입
      probe('msb1', false, T0), probe('mbp', false, T0), probe('minim5', false, T0), probe('minih', false, T0),
      probe('msb1', false, T0 - 5 * 60_000), probe('mbp', false, T0 - 5 * 60_000),
      probe('minim5', false, T0 - 5 * 60_000), probe('minih', false, T0 - 5 * 60_000),
    ];
    expect(detectOfficeCut(cutProbes, policy)).toBe(true);

    const live: LiveVmHand[] = [ // aws2에 이미 2손(그 중 grok 1)
      { seat: 'HAND-11', host: 'aws2', model: 'glm', working: false, openCell: null },
      { seat: 'HAND-12', host: 'aws2', model: 'grok', working: true, openCell: 'X-1' },
    ];
    const plan = planScaleUp(live, policy);
    expect(plan.phase).toBe('office_cut');
    expect(plan.total).toBe(10);                    // aws2 room 4 + gcp3 room 6
    const aws2 = plan.spawn.find((s) => s.host === 'aws2')!;
    const gcp3 = plan.spawn.find((s) => s.host === 'gcp3')!;
    expect(aws2.count).toBe(4); expect(gcp3.count).toBe(6);
    expect([aws2.model, gcp3.model]).not.toContain('terra');
    expect(policy.vm.modelsPrefer).toContain(gcp3.model);
    expect(plan.why).toContain('office cut');

    const occupancy: OccupancyRow[] = [
      { seat: 'HAND-01', host: 'msb1', cellId: 'WIP-CELL' },   // 끊긴 로컬 WIP 점유
      { seat: 'HAND-02', host: 'mbp', cellId: null },
      { seat: 'HAND-11', host: 'aws2', cellId: null },           // VM 손 — 해제 금지
    ];
    const rel = planRelease(occupancy, policy);
    expect(rel.release).toHaveLength(2);
    expect(rel.release.every((r) => policy.office.hosts.includes(r.host) && r.reason === 'host-lost' && r.carryoverMail)).toBe(true);
    expect(rel.release.map((r) => r.seat)).toContain('HAND-01'); // WIP 점유도 줄로 남는다(VM 손이 work next 로 집는다)
  });

  test('5분 미만·일부 호스트 생존·미관측은 office_cut 아님 (false positive 0)', () => {
    const short: HostProbe[] = [ // 4호스트 전부 3분 연속 불통 — 창 미달
      probe('msb1', false, T0), probe('msb1', false, T0 - 3 * 60_000),
      probe('mbp', false, T0), probe('mbp', false, T0 - 3 * 60_000),
      probe('minim5', false, T0), probe('minim5', false, T0 - 3 * 60_000),
      probe('minih', false, T0), probe('minih', false, T0 - 3 * 60_000),
    ];
    expect(detectOfficeCut(short, policy)).toBe(false);                        // 3분 = 아직
    const partial: HostProbe[] = [ // 3호스트가 6분 불통이어도 minih 생존 = 사무실 아님
      probe('msb1', false, T0), probe('msb1', false, T0 - 6 * 60_000),
      probe('mbp', false, T0), probe('mbp', false, T0 - 6 * 60_000),
      probe('minim5', false, T0), probe('minim5', false, T0 - 6 * 60_000),
      probe('minih', true, T0),
    ];
    expect(detectOfficeCut(partial, policy)).toBe(false);                      // 1호스트 살아 있으면 사무실 아님
    const unknown: HostProbe[] = [probe('msb1', false, T0), probe('mbp', false, T0), probe('minim5', false, T0)];
    expect(detectOfficeCut(unknown, policy)).toBe(false);                      // 미관측 ≠ 불통
  });

  test('복귀 주입 시 축소 계획 — idle 손 정지·칸 든 손 유지(로컬 우선 복귀·마무리 후)', () => {
    const probes: HostProbe[] = [probe('msb1', true, T0), probe('mbp', true, T0), probe('minim5', true, T0), probe('minih', true, T0)];
    expect(detectOfficeReturn(probes)).toBe(true);
    const live: LiveVmHand[] = [
      { seat: 'HAND-11', host: 'aws2', model: 'glm', working: false, openCell: null },        // idle → 정지
      { seat: 'HAND-12', host: 'aws2', model: 'grok', working: true, openCell: 'CLOUD-9' },   // 칸 진행 중 → 유지
      { seat: 'HAND-01', host: 'msb1', model: 'glm', working: true, openCell: 'WIP-2' },      // 로컬 손 — 축소 대상 아님
    ];
    const plan = planShrink(live, policy);
    expect(plan.phase).toBe('returned');
    expect(plan.stop).toEqual(['HAND-11']);
    expect(plan.keep).toEqual(['HAND-12']);
    expect(plan.stop).not.toContain('HAND-01');
    expect(plan.why).toContain('local-first');
  });

  test('grok 80% 상한·VM 상한 거부 — 가득한 VM 은 refused 로 남는다', () => {
    const full: LiveVmHand[] = Array.from({ length: 6 }, (_, i) => ({ seat: `HAND-2${i}`, host: 'aws2', model: i < 5 ? 'glm' : 'grok', working: false, openCell: null }));
    const plan = planScaleUp(full, policy);
    const aws2 = plan.spawn.find((s) => s.host === 'aws2');
    expect(aws2).toBeUndefined();
    expect(plan.refused).toContain('aws2');
    const gcp3 = plan.spawn.find((s) => s.host === 'gcp3')!;
    expect(gcp3.count).toBe(6);
  });
});
