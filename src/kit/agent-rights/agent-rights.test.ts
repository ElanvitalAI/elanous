// JUDGE-BUTLER-RIGHTS — the rights kit: a YAML table → prompt lines · closed argument kinds · deny list · four ports.
// Expectations are independent literals (rule 11): ids, argv and lines are written out here, never rebuilt from the kit.
import { describe, expect, test } from 'bun:test';
import { loadRights, parseRights, rightsPrompt, runRight, type RightsPorts } from './index.js';

const TABLE = {
  agent: 'judge-butler',
  deny: [{ id: 'merge', why: '비가역' }, { id: 'security-hold-lift', why: '보안 HOLD = OP' }],
  actions: [
    { id: 'accept-handoff', describe: '인계 접수', args: { msg: 'msg', items: 'text' },
      steps: [{ port: 'record', kind: 'rights', subject: 'handoff msg:{msg}', why: '담당 {agent} · {items}' }, { port: 'receipt', msg: '{msg}', state: 'accepted' }] },
    { id: 'take-cell', describe: '칸 이관', args: { cell: 'cell' }, steps: [{ port: 'eln', argv: ['release', 'checklist', 'set', '{cell}', '--owner', 'JUDGE-BUTLER'] }] },
    { id: 'cell-note', describe: '근거 덧붙임', args: { cell: 'cell', note: 'text' }, steps: [{ port: 'eln', argv: ['release', 'checklist', 'set', '{cell}', '--evidence', '{evidence:cell}\nJB {note}'] }] },
    { id: 'hold-lift', describe: 'HOLD 풀기', args: { hold: 'hold', reason: 'text' }, deny_if: { guard: 'security-hold', arg: 'hold', as: 'security-hold-lift' },
      steps: [{ port: 'eln', argv: ['hold', 'lift', '{hold}', '--reason', '{reason}'] }] },
    { id: 'return-rework', describe: '반송', args: { to: 'seat', cell: 'cell' }, steps: [{ port: 'mail', to: '{to}', body: '{cell} 반송' }] },
    { id: 'dispose', describe: '처분', args: { subject: 'text' }, steps: [{ port: 'eln', argv: ['{subject}'] }] },
  ],
};

function ports() {
  const calls: string[] = [];
  const p: RightsPorts = {
    record: (kind, subject, why) => { calls.push(`record ${kind} ${subject} | ${why}`); return 'case:rights:1'; },
    receipt: (m, s) => { calls.push(`receipt ${m} ${s}`); return m === 10; },
    mail: (to, body) => { calls.push(`mail ${to} ${body}`); return 77; },
    eln: argv => { calls.push(`eln ${JSON.stringify(argv)}`); return { ok: true, out: '' }; },
    evidence: cell => (cell === 'C-1' ? '#41000 merged' : ''),
    guard: (name, v) => name === 'security-hold' && v === 'H-9',
  };
  return { calls, p };
}

describe('agent-rights', () => {
  test('parse: a valid table · prompt lists every action and the deny list', () => {
    const r = parseRights(TABLE);
    expect(r.errors).toEqual([]);
    expect(r.table!.agent).toBe('JUDGE-BUTLER');
    const text = rightsPrompt(r.table!);
    expect(text).toContain('{"cmd":"accept-handoff","msg":"<msg>","items":"<text>"} — 인계 접수');
    expect(text).toContain('merge(비가역)');
    expect(text).toContain('security-hold-lift(보안 HOLD = OP)');
  });

  test('parse refuses: unknown port · unknown arg kind · template arg not declared · deny_if to a missing deny row · shared id', () => {
    const bad = parseRights({ agent: 'X', deny: [{ id: 'merge', why: 'w' }], actions: [
      { id: 'a-one', describe: 'd', args: { x: 'shell' }, steps: [{ port: 'bash', argv: ['x'] }] },
      { id: 'a-two', describe: 'd', args: {}, steps: [{ port: 'eln', argv: ['{nope}'] }] },
      { id: 'a-three', describe: 'd', args: { h: 'hold' }, deny_if: { guard: 'g', arg: 'h', as: 'absent' }, steps: [{ port: 'eln', argv: ['x'] }] },
      { id: 'merge', describe: 'd', args: {}, steps: [{ port: 'eln', argv: ['x'] }] },
    ] });
    expect(bad.table).toBeNull();
    expect(bad.errors.join('\n')).toContain('rights.actions[0].args.x: kind must be');
    expect(bad.errors.join('\n')).toContain('rights.actions[0].steps[0].port must be record|receipt|mail|eln');
    expect(bad.errors.join('\n')).toContain('rights.actions[1].steps[0]: {nope} is not one of args');
    expect(bad.errors.join('\n')).toContain('rights.actions[2].deny_if.as absent is not a deny row');
    expect(bad.errors.join('\n')).toContain('rights.actions[3]: duplicate id merge');
  });

  test('run: accept-handoff = record ⊕ accepted receipt · done line names the case', async () => {
    const t = parseRights(TABLE).table!; const { calls, p } = ports();
    const r = await runRight(t, { cmd: 'accept-handoff', msg: '#10', items: '#40944@393a4d08f8f6' }, p);
    expect(r).toEqual({ status: 'done', id: 'accept-handoff', line: 'accept-handoff 10 #40944@393a4d08f8f6 — 기록 case:rights:1 · msg:10 accepted', refs: ['case:rights:1', 'msg:10'] });
    expect(calls).toEqual(['record rights handoff msg:10 | 담당 JUDGE-BUTLER · #40944@393a4d08f8f6', 'receipt 10 accepted']);
  });

  test('run: evidence template appends to the current evidence (never overwrites)', async () => {
    const t = parseRights(TABLE).table!; const { calls, p } = ports();
    await runRight(t, { cmd: 'cell-note', cell: 'C-1', note: '인계 접수' }, p);
    expect(calls).toEqual(['eln ["release","checklist","set","C-1","--evidence","#41000 merged\\nJB 인계 접수"]']);
  });

  test('deny list: a deny command and a guarded target are denied (no port runs) · a guard that throws denies', async () => {
    const t = parseRights(TABLE).table!; const { calls, p } = ports();
    expect(await runRight(t, { cmd: 'merge', pr: 41000 }, p)).toMatchObject({ status: 'denied', id: 'merge', why: '비가역' });
    expect(await runRight(t, { cmd: 'hold-lift', hold: 'h-9', reason: 'x' }, p)).toMatchObject({ status: 'denied', id: 'security-hold-lift' });
    expect(calls).toEqual([]);
    expect(await runRight(t, { cmd: 'hold-lift', hold: 'H-2', reason: '인계 처분' }, p)).toMatchObject({ status: 'done' });
    expect(calls).toEqual(['eln ["hold","lift","H-2","--reason","인계 처분"]']);
    const boom = { ...p, guard: () => { throw new Error('ledger'); } };
    expect(await runRight(t, { cmd: 'hold-lift', hold: 'H-2', reason: 'x' }, boom)).toMatchObject({ status: 'denied', id: 'security-hold-lift' });
  });

  test('refusals: bad argument kind · option injection · mail to itself · unknown command = null', async () => {
    const t = parseRights(TABLE).table!; const { calls, p } = ports();
    expect(await runRight(t, { cmd: 'take-cell', cell: '; rm -rf /' }, p)).toMatchObject({ status: 'refused', line: 'take-cell: 인자 cell 가 cell 꼴이 아니다(; rm -rf /)' });
    expect(await runRight(t, { cmd: 'dispose', subject: '--force' }, p)).toMatchObject({ status: 'refused', line: 'dispose: 인자가 «-» 로 시작한다' });
    expect(await runRight(t, { cmd: 'return-rework', to: 'JUDGE-BUTLER', cell: 'C-1' }, p)).toMatchObject({ status: 'refused' });
    expect(await runRight(t, { cmd: 'shell', run: 'ls' }, p)).toBeNull();
    expect(calls).toEqual([]);
  });

  test('the repo table (judge-standards.yaml#rights) loads: 8 actions · 4 deny rows · hold-lift guarded', () => {
    const t = loadRights('graphs/policies/judge-standards.yaml#rights');
    expect(t.agent).toBe('JUDGE-BUTLER');
    expect(t.actions.map(a => a.id)).toEqual(['accept-handoff', 'take-cell', 'cell-note', 'hold-add', 'hold-lift', 'request-review', 'return-rework', 'dispose']);
    expect(t.deny.map(d => d.id)).toEqual(['merge', 'direct-land', 'security-hold-lift', 'criteria-relax']);
    expect(t.actions.find(a => a.id === 'hold-lift')!.denyIf).toEqual({ guard: 'security-hold', arg: 'hold', as: 'security-hold-lift' });
  });
});
