// SEAT-AREA-GUARD — the seat-roles reader and rule. Expectations are independent literals (rule 11).
import { describe, expect, test } from 'bun:test';
import { areaCellOf, cellAreaPaths, globMatch, isPoolSeat, legacySeatRoles, loadSeatRoles, looksLikeRepoPath, parseSeatRoles, pickByArea, seatRuleOf, seatTakesCell } from './index.js';

const shipped = loadSeatRoles();

describe('shipped graphs/policies/seat-roles.yaml', () => {
  test('the 11-28 incident cells never fit MK; MK docs cells do', () => {
    const cases: Array<[string, string]> = [
      ['RES-ABSORB-GUARDIAN', '자원국 흡수: 정책 설정화 · 수호자 순찰 실가동 · 그림자 1일(eln res shadow-report) → RES 탭 잠재움'],
      ['ELS-REMOTE-TAB-RELAY', 'Remote tabs stage 2: through the relay (no direct ssh/tailnet) — OIDC auth, relay route, host badge, same new/attach/close/list'],
      ['ELN-OP-SELF-HEAL-LOOP', '셀프 인지로 스스로 고치는 능력 — eln OP 상주 루프'],
      ['LAND-RECEIPT-RAW-RETENTION', '착지 전 pregate focused 원문이 보존 정리로 지워져 «raw swept → re-run pregate» 대기 12건'],
    ];
    for (const [id, title] of cases) expect([id, seatTakesCell('MK', { id, title, owner: 'OP' }, shipped).ok]).toEqual([id, false]);
    for (const id of ['DOCS-USER-FIRST', 'DOCS-ELS', 'WEB-DEPLOY-ONE-PLACE', 'SIM-DOCS']) expect([id, seatTakesCell('MK', { id, title: 'x', owner: 'OP' }, shipped).ok]).toEqual([id, true]);
  });

  test('rule strings name what matched', () => {
    expect(seatTakesCell('MK', { id: 'DOCS-ELS', title: 'els section' }, shipped)).toEqual({ ok: true, rule: 'cell DOCS-ELS ~ DOCS-*', area: true });
    expect(seatTakesCell('MK', { id: 'PUBLIC-NOTES', title: 'notes', body: '대상 경로: release/public/docs/start.md' }, shipped)).toEqual({ ok: true, rule: 'path release/public/docs/start.md ~ release/public/**', area: true });
    expect(seatTakesCell('UX', { id: 'SIDE-TAB-HANG', title: '대상 경로: src/els/side-tab.ts — attach never hangs' }, shipped)).toEqual({ ok: true, rule: 'path src/els/side-tab.ts ~ src/els/**', area: true });
    expect(seatTakesCell('UX', { id: 'PWA-REACHABLE-NARROW', title: 'narrow screens' }, shipped)).toEqual({ ok: true, rule: 'cell PWA-REACHABLE-NARROW ~ PWA-*', area: true });
    expect(seatTakesCell('TC-H-3', { id: 'ANY-CELL', title: 'no path' }, shipped)).toEqual({ ok: true, rule: 'pool hand (any area)', area: false });
    // DSP-DISPATCHER (대표 11-30 10:0x): TC answers «how», it is not handed general cells (its own cells still fit)
    expect(seatTakesCell('TC', { id: 'ANY-CELL', title: 'no path' }, shipped)).toEqual({ ok: false, code: 'not-pool', reason: 'TC is a coordinator seat outside the hand pool (seat-roles.yaml TC: pool false)' });
    expect(seatTakesCell('TC', { id: 'ANY-CELL', title: 'no path', owner: 'TC' }, shipped).ok).toBe(true);
  });

  test('refusals: no area · off area · not in the pool · the owner always fits', () => {
    expect(seatTakesCell('MK', { id: 'LAND-X', title: 'no path here' }, shipped)).toMatchObject({ ok: false, code: 'no-area' });
    expect(seatTakesCell('MK', { id: 'LAND-Y', title: '대상 경로: src/land-graph/land-graph.ts' }, shipped)).toMatchObject({ ok: false, code: 'off-area' });
    expect(seatTakesCell('UX', { id: 'LAND-Y', title: '대상 경로: src/land-graph/land-graph.ts' }, shipped)).toMatchObject({ ok: false, code: 'off-area' });
    expect(seatTakesCell('OP', { id: 'ANY', title: 'x' }, shipped)).toMatchObject({ ok: false, code: 'not-pool' });
    expect(seatTakesCell('MK', { id: 'LAND-X', title: 'no path here', owner: 'MK/docs' }, shipped)).toEqual({ ok: true, rule: 'owner (MK holds LAND-X)', area: true });
    expect(seatTakesCell('JUD-3', { id: 'ANY', title: 'x' }, shipped).ok).toBe(true); // maker ≠ judge rules decide
  });

  test('pool seats', () => {
    expect(['OP', 'MK', 'UX', 'TC', 'TC-H-1', 'JUD', 'JUD-B', 'REVIEW-2'].map((s) => [s, isPoolSeat(s, shipped)])).toEqual([
      ['OP', false], ['MK', true], ['UX', true], ['TC', false], ['TC-H-1', true], ['JUD', false], ['JUD-B', false], ['REVIEW-2', false]]);
    expect(seatRuleOf('judge-a', shipped).key).toBe('JUD*');
  });
});

describe('SEAT-AREA-GUARD-ALL-PATHS — every known path must fit (11-29 RELEASE-GRAPH-POSTPUB-SOFTFAILS-0337 → MK twice)', () => {
  // The cell exactly as the board held it (title · body · done-when) when the resource steward handed it to MK at 16:24Z and 18:49Z.
  const incident = {
    id: 'RELEASE-GRAPH-POSTPUB-SOFTFAILS-0337',
    title: 'release graph post-publish soft fails: docs HEAD-not-on-main · traffic-knob restore not allowlisted · dev-bump scope-revert-guard · update-all operator-seat-required',
    owner: 'TC',
    body: '0.3.37 run: docs step refuses because cut head 3fe9928 is not on origin/main (deploy from main or allow release head); traffic-restore calls traffic-knob.sh restore which is not in the allow list; dev-bump 0.3.38-dev.0 pr land --hold refused by scope-revert-guard (integrations/acp-registry/elanous/agent.json) so main stays 0.3.37-dev.0; els update-all refuses outside the operator seat; verify fails only on missing release/public/docs/releases/0.3.37.md.',
    doneCriterion: 'next release run has docs, traffic-restore, dev-bump, update-all, verify rc=0',
  };

  test('the incident cell is refused for MK and names the paths outside its areas', () => {
    expect(seatTakesCell('MK', incident, shipped)).toEqual({ ok: false, code: 'off-area',
      reason: 'RELEASE-GRAPH-POSTPUB-SOFTFAILS-0337 paths integrations/acp-registry/elanous/agent.json are outside MK\'s areas (1 of 2 inside — every path must fit) (seat-roles.yaml MK)' });
    // the TC coordinator (any area) and a general hand still take it
    expect(seatTakesCell('TC', incident, shipped)).toEqual({ ok: true, rule: 'owner (TC holds RELEASE-GRAPH-POSTPUB-SOFTFAILS-0337)', area: true });
    expect(seatTakesCell('TC-H-9', incident, shipped)).toEqual({ ok: true, rule: 'pool hand (any area)', area: false });
  });

  test('one docs path beside code paths is a code cell — for MK and for UX', () => {
    expect(seatTakesCell('MK', { id: 'POSTPUB-NOTES-FIX', title: '대상 경로: release/next.md', body: 'and src/release-loop/docs-node.ts' }, shipped)).toEqual({ ok: false, code: 'off-area',
      reason: 'POSTPUB-NOTES-FIX paths src/release-loop/docs-node.ts are outside MK\'s areas (1 of 2 inside — every path must fit) (seat-roles.yaml MK)' });
    expect(seatTakesCell('UX', { id: 'TAB-LAND-HOOK', title: '대상 경로: src/els/side-tab.ts', body: 'calls src/land-graph/land-graph.ts' }, shipped)).toMatchObject({ ok: false, code: 'off-area' });
  });

  test('every path inside → fits, the rule lists each path and its glob', () => {
    expect(seatTakesCell('MK', { id: 'PUBLIC-START-PAGE', title: 'start page', body: 'edit website/docs/start.md and release/next.md' }, shipped)).toEqual({ ok: true,
      rule: 'all 2 paths website/docs/start.md ~ website/** · release/next.md ~ release/next.md', area: true });
  });

  test('prose is not a path: origin/main · 3/3 · and/or never count · files, dirs and deep paths do', () => {
    expect(cellAreaPaths(incident)).toEqual(['integrations/acp-registry/elanous/agent.json', 'release/public/docs/releases/0.3.37.md']);
    expect(cellAreaPaths({ id: 'X', title: '대상 경로: src/els/side-tab.ts — attach', doneCriterion: 'attach 3/3 on origin/main and/or a pool host' })).toEqual(['src/els/side-tab.ts']);
    expect(['website/', 'release/next.md', 'src/release-loop/x', 'origin/main', '3/3', 'and/or', 'src/tui'].map(looksLikeRepoPath)).toEqual([true, true, true, false, false, false, false]);
  });

  test('areaCellOf: a slim row (labelled paths ⊕ areaPaths) is judged on every path', () => {
    expect(areaCellOf({ id: 'C', title: 't', owner: 'OP', paths: ['release/next.md'], areaPaths: ['release/next.md', 'src/release-loop/docs-node.ts'] }))
      .toEqual({ id: 'C', title: 't', owner: 'OP', paths: ['release/next.md', 'src/release-loop/docs-node.ts'] });
    expect(seatTakesCell('MK', areaCellOf({ id: 'C', title: 't', paths: ['release/next.md'], areaPaths: ['src/release-loop/docs-node.ts'] }), shipped)).toMatchObject({ ok: false, code: 'off-area' });
  });

  test('the id namespace still decides alone · no path known → only by id', () => {
    expect(seatTakesCell('MK', { id: 'DOCS-RELEASE-GRAPH', title: 'x', body: 'mentions src/release-loop/docs-node.ts' }, shipped)).toEqual({ ok: true, rule: 'cell DOCS-RELEASE-GRAPH ~ DOCS-*', area: true });
    expect(seatTakesCell('MK', { id: 'RELEASE-GRAPH-X', title: 'docs step soft fails — no path here' }, shipped)).toMatchObject({ ok: false, code: 'no-area' });
  });
});

describe('reader', () => {
  test('legacy board: every seat a pool hand, any cell', () => {
    expect(seatTakesCell('MK', { id: 'LAND-X', title: 'x' }, legacySeatRoles())).toEqual({ ok: true, rule: 'pool hand (any area)', area: false });
  });
  test('malformed files are refused with the field named', () => {
    expect(() => parseSeatRoles('version: 2\n')).toThrow('version must be 1');
    expect(() => parseSeatRoles('version: 1\nseats:\n  MK: { kind: boss, pool: true }\n')).toThrow('seats.MK.kind');
    expect(() => parseSeatRoles('version: 1\nseats:\n  MK: { kind: hand }\n')).toThrow('seats.MK.pool');
    expect(() => parseSeatRoles('version: 1\nseats:\n  MK: { kind: hand, pool: true, areas: {} }\n')).toThrow('needs paths or cells');
  });
  test('pickByArea: the area fit first, else the first general fit, else -1 · no fit = the first', () => {
    const hands = ['TC-H-1', 'TC-H-2', 'UX', 'MK'];
    const docs = { id: 'DOCS-ELS', title: 'x' };
    const infra = { id: 'LAND-X', title: 'x' };
    expect(pickByArea(hands, (h) => h, (seat) => seatTakesCell(seat, docs, shipped))).toBe(3);
    expect(pickByArea(hands, (h) => h, (seat) => seatTakesCell(seat, infra, shipped))).toBe(0);
    expect(pickByArea(['MK', 'UX'], (h) => h, (seat) => seatTakesCell(seat, infra, shipped))).toBe(-1);
    expect(pickByArea(['MK', 'UX'], (h) => h)).toBe(0);
  });
  test('globs', () => {
    expect([globMatch('website/**', 'website'), globMatch('website/**', 'website/a/b.md'), globMatch('src/els/**', 'src/elsx/a.ts'), globMatch('release/next.md', 'release/next.md'),
      globMatch('src/*.ts', 'src/a/b.ts'), globMatch('DOCS-*', 'DOCS-ELS', { segments: false }), globMatch('*-DOCS', 'SIM-DOCS', { segments: false })]).toEqual([true, true, false, true, false, true, true]);
  });
  test('area paths: labelled line ⊕ path tokens in title/body/done-when · no urls · no ..', () => {
    expect(cellAreaPaths({ id: 'X', title: 'docs.elanous.ai(website/ Docusaurus)', body: 'see https://x.y/z and ../up', doneCriterion: '`release/next.md` updated' }).sort())
      .toEqual(['release/next.md', 'website']);
  });
});
