// TRIGGER-STEWARD-MULTILANE 3차b — 주인 재배정 제안 행 ⊕ STOCK-OPS 레인 ⊕ addresses.yaml ↔ liaison-map 린트 한 줄.
// 장면: R1 실은 표(OP 68 · GUARDIAN 26 · 받는 이 = 지도 행위자 · 한 id 한 그룹) ⊕ 실측 숫자(GUARDIAN live 62 = 34%)
//       R2 제안 행 = 옛 주인일 때만 · 이미 옮겨짐 = 적용 · 지도에 없는 받는 이 = 행 없음 · retired 제외 · 사라진 id
//       R3 주기 ⊕ KPI 줄 ⊕ 같은 표 같은 창 = 다시 안 씀   R4 STOCK-OPS = 몸 없는 service 행위자 · 도메인 A · 우편은 deputy GUARDIAN
//       R5 린트: 전달 대상이 지도 행위자에 닿지 않으면 거부 · 실은 주소록은 0건(사슬 SUPERVISOR-AUDITOR → AUD → JUDGE-BUTLER 통과)
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { legacyReassignKey, newPrescriptions, parseReassign, reassignKey, reassignProposals, stewardCycle, stewardLine, writtenFromLedger, type StewardTriggerRow } from './index.js';
import { loadStewardPolicy } from './live.js';
import { LIAISON_MAP_PATH, lintLiaisonMap, parseLiaisonMap } from '../liaison/index.js';
import { readMailAddressBook } from '../mail-door/addresses.js';
import { readReaderRegistry, readerVerdict } from '../mail-door/readers.js';

const policy = loadStewardPolicy();
const NOW = Date.parse('2026-12-17T06:00:00Z');
const row = (graphId: string, owner: string, o: Partial<StewardTriggerRow> = {}): StewardTriggerRow =>
  ({ graphId, owner, stage: 'live', lastStatus: 'done', lastAt: new Date(NOW - 600_000).toISOString(), registeredAt: '2026-12-01T00:00:00Z', cadenceMs: 3_600_000, ...o });
const { map } = parseLiaisonMap(readFileSync(LIAISON_MAP_PATH, 'utf8'));

describe('3차b 재배정 제안 표', () => {
  test('R1 실은 표: OP 68(전부 · 자기 틱 트리거 = RUN-DOCTOR) · GUARDIAN 26 · 받는 이 모두 지도 행위자 · 한 id 는 한 그룹 · GUARDIAN live 68 → 62', () => {
    const r = policy.reassign;
    const n = (from: string) => r.filter(g => g.from === from).reduce((a, g) => a + g.ids.length, 0);
    expect(n('OP')).toBe(67);   // 68 → 67: 0237d665c6 (RAIL-EVENT-DRIVEN-INSTALL) dropped the rail-on-condition trigger from the table
    // 감독이 자기 틱 트리거의 주인인 꼴 금지(OP 12-17): trigger-steward-agent → RUN-DOCTOR
    expect(r.find(g => g.ids.includes('trigger-steward-agent'))!.to).toBe('RUN-DOCTOR');
    expect(n('GUARDIAN')).toBe(26);
    expect(map).not.toBeNull();
    for (const g of r) expect(map!.actors.has(g.to)).toBe(true);
    const ids = r.flatMap(g => g.ids);
    expect(new Set(ids).size).toBe(ids.length);
    const intoGuardian = r.filter(g => g.to === 'GUARDIAN').reduce((a, g) => a + g.ids.length, 0);
    expect(68 - n('GUARDIAN') + intoGuardian).toBe(62);   // 12-17 실측 GUARDIAN live 68 · 전체 live 183 → 34% (목표 40% 미만)
    expect(Math.round((62 / 183) * 100)).toBe(34);
    // 규칙: 자원·위생만 GUARDIAN · 주식 수집·신호 = STOCK-OPS · 관측·감사 = FED-AUDITOR
    expect(r.find(g => g.to === 'STOCK-OPS')!.ids.length).toBe(13);
    expect(r.filter(g => g.to === 'GUARDIAN').every(g => g.from === 'OP')).toBe(true);
  });

  test('R2 제안 = 옛 주인일 때만 · 적용 · 받는 이 없음 · retired 제외 · 사라진 id', () => {
    const rules = parseReassign([
      { from: 'OP', to: 'FED-AUDITOR', domain: '관측·감사', ids: ['a', 'b', 'c', 'gone1'] },
      { from: 'GUARDIAN', to: 'NOBODY', domain: 'x', ids: ['d'] },
      { from: 'OP', to: 'op', ids: ['e'] },          // from == to → 버림(반쪽 규칙 없음)
      { from: 'OP', to: 'COS', ids: [] },            // 빈 id → 버림
    ]);
    expect(rules.length).toBe(2);
    const rows = [row('a', 'OP'), row('b', 'fed-auditor'), row('c', 'OP', { stage: 'retired' }), row('d', 'GUARDIAN')];
    const r = reassignProposals(rows, rules, new Set(['OP', 'FED-AUDITOR', 'GUARDIAN']), policy);
    expect(r.rows.map(p => [p.key, p.kind, p.to, p.graphIds, p.count])).toEqual([['OP|reassign-proposal:FED-AUDITOR#관측·감사', 'reassign-proposal', 'OP', ['a'], 1]]);
    expect(r.rows[0]!.evidence).toEqual({ from: 'OP', proposedOwner: 'FED-AUDITOR', domain: '관측·감사', ids: ['a'] });
    // r1 m1: c = 등록부에 있으되 retired(은퇴 1) · gone1 = 등록부에 없는 id(사라진 id 1) — 따로 센다
    expect([r.proposed, r.applied, r.invalid, r.gone, r.retired]).toEqual([1, 1, 1, 1, 1]);
    // 지도를 못 읽었으면(null) 받는 이 판정 없이 제안만 — «받는 이 없음» 을 읽기 실패로 만들지 않는다
    expect(reassignProposals(rows, rules, null, policy).invalid).toBe(0);
  });

  test('R3 주기 ⊕ KPI 줄 ⊕ 같은 표 같은 창 = 다시 안 씀 · 받는 행 전체 id 는 evidence 에', () => {
    const ids = Array.from({ length: 12 }, (_, i) => `t${String(i).padStart(2, '0')}`);
    const p = { ...policy, reassign: parseReassign([{ from: 'OP', to: 'COS', domain: '알림', ids }]) };
    const c = stewardCycle({ rows: ids.map(id => row(id, 'OP')), drift: [], actors: new Set(['OP', 'COS']), prevRetryWait: {}, nowMs: NOW, policy: p });
    const rx = c.prescriptions.find(x => x.kind === 'reassign-proposal')!;
    expect(rx.graphIds.length).toBe(policy.topIds);
    expect((rx.evidence as { ids: string[] }).ids).toEqual(ids);
    expect(c.totals.reassign).toEqual({ proposed: 12, applied: 0, invalid: 0, gone: 0, retired: 0 });
    expect(stewardLine(c)).toContain('재배정 제안 12(적용 0)');
    const at = new Date(NOW).toISOString();
    const written = writtenFromLedger(c.prescriptions.map(x => ({ at, ...x })));
    expect(newPrescriptions(c.prescriptions, written, NOW + 60_000, p)).toEqual([]);
  });
  test('R2b r1 m1 — retired 와 미등록 id 를 함께 넣은 장면: KPI 줄이 «은퇴» 와 «사라진 id» 를 따로 센다', () => {
    const p = { ...policy, reassign: parseReassign([{ from: 'OP', to: 'COS', domain: '알림', ids: ['live1', 'ret1', 'ret2', 'nope1', 'nope2', 'nope3'] }]) };
    const rows = [row('live1', 'OP'), row('ret1', 'OP', { stage: 'retired' }), row('ret2', 'COS', { stage: 'retired' })];
    const c = stewardCycle({ rows, drift: [], actors: new Set(['OP', 'COS']), prevRetryWait: {}, nowMs: NOW, policy: p });
    expect(c.totals.reassign).toEqual({ proposed: 1, applied: 0, invalid: 0, gone: 3, retired: 2 });
    expect(stewardLine(c)).toContain('재배정 제안 1(적용 0 · 은퇴 2 · 사라진 id 3)');
  });

  test('R2c r1 m2 — 같은 OP → RUN-DOCTOR 두 그룹은 키가 다르다 · 한 그룹만 기록된 창에서 다른 그룹이 제안된다', () => {
    // 실은 표: OP → RUN-DOCTOR 가 두 그룹(응급·수호자 대리 · 기관 생존) — 키가 그룹마다 고유해야 한다
    const rd = policy.reassign.filter(g => g.from === 'OP' && g.to === 'RUN-DOCTOR');
    expect(rd.length).toBe(2);
    const allKeys = policy.reassign.map(reassignKey);
    expect(new Set(allKeys).size).toBe(allKeys.length);
    const p = { ...policy, reassign: rd };
    const rows = rd.flatMap(g => g.ids).map(id => row(id, 'OP'));
    const c = stewardCycle({ rows, drift: [], actors: new Set(['OP', 'RUN-DOCTOR']), prevRetryWait: {}, nowMs: NOW, policy: p });
    const rx = c.prescriptions.filter(x => x.kind === 'reassign-proposal');
    expect(rx.map(x => x.key)).toEqual(rd.map(reassignKey));
    // 한 그룹(응급·수호자 대리)만 원장에 기록된 상태 → 다음 주기에 다른 그룹(기관 생존)은 새로 제안된다
    const at = new Date(NOW).toISOString();
    const written = writtenFromLedger([{ at, ...rx[0]! }]);
    const next = newPrescriptions(rx, written, NOW + 60_000, p);
    expect(next.map(x => x.key)).toEqual([rx[1]!.key]);
    expect(next[0]!.graphIds).toEqual(['trigger-steward-agent']);
  });

  test('R2d r1c — 같은 id 가 접미사 없는 옛 키로 기록된 원장: 재개방 창 안 다시 안 씀 · 새 그룹만 제안', () => {
    const rd = policy.reassign.filter(g => g.from === 'OP' && g.to === 'RUN-DOCTOR');
    const p = { ...policy, reassign: rd };
    const rows = rd.flatMap(g => g.ids).map(id => row(id, 'OP'));
    const c = stewardCycle({ rows, drift: [], actors: new Set(['OP', 'RUN-DOCTOR']), prevRetryWait: {}, nowMs: NOW, policy: p });
    const rx = c.prescriptions.filter(x => x.kind === 'reassign-proposal');
    expect(legacyReassignKey(rx[0]!.key)).toBe('OP|reassign-proposal:RUN-DOCTOR');
    // 옛 키 행 = 첫 그룹(응급·수호자 대리)과 같은 id 집합
    const written = writtenFromLedger([{ at: new Date(NOW).toISOString(), key: 'OP|reassign-proposal:RUN-DOCTOR', graphIds: rx[0]!.graphIds }]);
    expect(newPrescriptions(rx, written, NOW + 60_000, p).map(x => x.key)).toEqual([rx[1]!.key]);
    // 재개방 창이 지나면 옛 키 행은 막지 않는다
    expect(newPrescriptions(rx, written, NOW + (p.reopenAfterMin + 1) * 60_000, p).map(x => x.key)).toEqual(rx.map(x => x.key));
  });
});

describe('3차b STOCK-OPS 레인 · 주소 린트', () => {
  test('R4 STOCK-OPS = 몸 없는 service 행위자 · 도메인 «주식 수집·신호» A · 우편은 deputy GUARDIAN', () => {
    const a = map!.actors.get('STOCK-OPS')!;
    expect([a.kind, a.up, a.deputy]).toEqual(['service', 'GUARDIAN', 'GUARDIAN']);
    const d = map!.rnr.domains.get('주식 수집·신호')!;
    expect(d.A).toEqual(['STOCK-OPS']);
    expect(d.R).toEqual(['GUARDIAN']);
    const reg = readReaderRegistry();
    expect(reg.problems ?? []).toEqual([]);
    expect(reg.rows.get('STOCK-OPS')?.owner).toBe('GUARDIAN');
    // 몸이 없으니(probe false) 기계 우편 = GUARDIAN 원장 보관 ⊕ 요약 · 턴 우편 = GUARDIAN 에 진짜 우편
    const v = readerVerdict(reg, { from: 'TRIGGER-STEWARD', to: 'STOCK-OPS', body: '원인 카드', door: 'trigger-steward', refs: [] }, () => false);
    expect(v.action === 'hold' || v.action === 'forward').toBe(true);
    if (v.action !== 'pass') expect((v as { owner?: string; to?: string }).owner ?? (v as { to?: string }).to).toBe('GUARDIAN');
  });

  test('R5 린트: addresses.yaml 전달 대상이 지도 행위자에 닿지 않으면 거부 · 실은 주소록 0건', () => {
    const base = { map: map!, orgSeats: [], loopAgents: [], targetKeys: [] };
    const f = (rows: [string, string][]) => lintLiaisonMap({ ...base, deadOrForwarded: new Map(rows) }).filter(x => x.code === 'liaison-forward-unknown');
    expect(f([['OLD', 'NOPE']]).map(x => x.message)).toEqual(['addresses.yaml OLD → NOPE: reaches NOPE, not a liaison-map actor — the mail has no reader']);
    expect(f([['SUPERVISOR-AUDITOR', 'AUD'], ['AUD', 'JUDGE-BUTLER']])).toEqual([]);     // 사슬은 통과
    expect(f([['X', 'Y'], ['Y', 'X']]).length).toBe(2);                                 // 고리 = 아무도 안 읽음
    // r1 m3: 사슬 끝까지 — 등록 행위자끼리 서로 전달하는 고리도 RED(지도 행위자에 닿았다고 멈추지 않는다)
    const loop = f([['OLD-A', 'AUD'], ['AUD', 'JUDGE-BUTLER'], ['JUDGE-BUTLER', 'AUD']]);
    expect(loop.length).toBe(3);
    expect(loop.every(x => x.message.includes('forward loop'))).toBe(true);
    // 등록 행위자가 다시 미등록 주소로 넘기면 끝(미등록)이 RED
    expect(f([['OLD-B', 'AUD'], ['AUD', 'NOPE']]).map(x => x.message)).toEqual([
      'addresses.yaml OLD-B → AUD: reaches NOPE, not a liaison-map actor — the mail has no reader',
      'addresses.yaml AUD → NOPE: reaches NOPE, not a liaison-map actor — the mail has no reader']);
    // 정상 종단 사슬(OLD → 미등록 중간 → 행위자 · 행위자는 더 넘기지 않음) = 통과
    expect(f([['OLD-C', 'MID'], ['MID', 'JUDGE-BUTLER']])).toEqual([]);
    expect(f([['RES', '']])).toEqual([]);                                               // answer: none(받는 이 없음 선언)은 따로 다룸
    const book = readMailAddressBook();
    const shipped = new Map([...book.rows.values()].map(r => [r.address, r.forward ?? r.automation ?? '']));
    expect(f([...shipped.entries()])).toEqual([]);                                       // 12-17 실측 불일치 0
  });
});
