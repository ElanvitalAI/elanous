// ELAN-SIM-TRIAD-DOOR — the door on a synthetic incident in a temp state root (test universe · the ops ledgers are never touched):
// diagnose (scene synthesized from the incident · brokenAt) → a fake fix (a scene patch: the request now reaches the owner) →
// verify GREEN → a verify row `pass` · a key found only in a rotated file · an owner with no binder / no loop body = «sim-blind».
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyFix, chainOf, classOf, diagnoseFromSource, doorExitCode, findIncident, loadSimDoorPolicy, postFh, readFh, renderDoor, sceneIdOf, verifyScene } from './door.js';

const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
const P = loadSimDoorPolicy();

function world(): string {
  const root = mkdtempSync(join(tmpdir(), 'sim-door-'));
  roots.push(root);
  mkdirSync(join(root, 'cases'), { recursive: true });
  const row = (id: string, owner: string, at: string, extra: Record<string, unknown> = {}) => JSON.stringify({ schema: 'case-ledger/1', id, domain: 'incident', state: 'detected', at, by: 'test', why: 'synthetic', subject: `[test] ${id}`, owner, slaMin: 30, meta: { severity: 'P0', count: 3 }, ...extra });
  // the current file holds only an unrelated case and a flood note — the cases under test live in the rotated file (.1)
  writeFileSync(join(root, 'cases', 'incident.jsonl'), [row('vm-roster-warn:x', 'GUARDIAN', '2026-12-13T07:00:00.000Z'),
    JSON.stringify({ schema: 'case-ledger/1', id: 'flood:WORK-STIMULUS-PULL', domain: 'incident', state: 'detected', note: true, at: '2026-12-13T07:01:00.000Z', by: 'x', why: 'merged', meta: { count: 3454 } })].join('\n') + '\n');
  writeFileSync(join(root, 'cases', 'incident.jsonl.1'), [
    row('land-stall:tc-front', 'TC', '2026-12-12T22:00:00.000Z'),
    JSON.stringify({ schema: 'case-ledger/1', id: 'land-stall:tc-front', domain: 'incident', state: 'detected', note: true, at: '2026-12-12T22:10:00.000Z', by: 'x', why: 'merged', meta: { count: 4 } }),
    row('stage-balance:cos', 'COS', '2026-12-12T22:00:00.000Z'),
    row('absent:outcome-mail-unseen', 'OPC', '2026-12-12T22:00:00.000Z'),
  ].join('\n') + '\n');
  return root;
}

describe('ELAN-SIM-TRIAD-DOOR · diagnose → fix → verify on the real tick door', () => {
  test('a key that lives only in a rotated file is found (the current file alone would lose it)', () => {
    const root = world();
    const s = findIncident(root, 'land-stall:tc-front', P)!;
    expect(s.file.endsWith('incident.jsonl.1')).toBe(true);
    expect(s.owner).toBe('TC');
    expect(s.measures).toEqual({ count: 4 });   // the later note's meta merges onto the episode
    expect(findIncident(root, 'nope', P)).toBeNull();
  });

  test('diagnose: TC with nothing in its inbox does not act → brokenAt act · diagnose row · scene saved · exit 0', async () => {
    const root = world();
    const d = await diagnoseFromSource('auto', 'land-stall:tc-front', { stateRoot: root, postAs: 'GUARDIAN', mail: () => [], expect: [{ kind: 'acted', row: 'fleet-goal', to: 'DSP' }], now: new Date('2026-12-13T08:00:00Z') });
    expect(d.door.agent).toBe('tc-super-agent');
    expect(d.door.brokenAt).toBe('act');
    expect(d.receipt!.verdict).toBe('fail');
    expect(d.door.sceneFile!.startsWith(join(root, P.sceneDir, `${sceneIdOf({ id: 'land-stall:tc-front' })}.`))).toBe(true);
    expect(existsSync(d.door.sceneFile!)).toBe(true);
    expect(d.door.receiptId).toMatch(/^sim:INC-LAND-STALL-[0-9A-F]{8}:[0-9a-f]{8}$/u);
    expect(doorExitCode(d)).toBe(0);
    const rows = readFh(root, P);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'diagnose', from: 'GUARDIAN', subject: 'land-stall:tc-front', owner: 'TC', severity: 'P0' });
    expect(rows[0]!.refs).toContain(d.door.receiptId!);
    // idempotent: the same minute twice writes once
    const again = await diagnoseFromSource('auto', 'land-stall:tc-front', { stateRoot: root, postAs: 'GUARDIAN', mail: () => [], expect: [{ kind: 'acted', row: 'fleet-goal', to: 'DSP' }], now: new Date('2026-12-13T08:00:30Z') });
    expect(again.posted!.written).toBe(false);
    expect(readFh(root, P)).toHaveLength(1);

    // a prescription on that diagnosis (written by another hand · the door only reads it)
    writeFileSync(join(root, P.ledgerPath), readFileSync(join(root, P.ledgerPath), 'utf8') + JSON.stringify({ v: 1, id: 'fh:prescribe:land-stall:tc-front:2026-12-13T08:05', at: '2026-12-13T08:05:00Z', kind: 'prescribe', from: 'GUARDIAN', class: 'other', subject: 'land-stall:tc-front', severity: 'P0', owner: 'TC', due: '2026-12-13T09:05:00Z', parent: rows[0]!.id, body: 'route the request to TC' }) + '\n');

    // verify without a fix: still RED → exit 1 · verify row fail
    const red = await verifyScene('auto', 'fh:prescribe:land-stall:tc-front:2026-12-13T08:05', { stateRoot: root, postAs: 'GUARDIAN', now: new Date('2026-12-13T08:10:00Z') });
    expect(red.receipt!.verdict).toBe('fail');
    expect(doorExitCode(red)).toBe(1);

    // the fake fix: the reader registry now routes BRD's request to TC (a world patch · the expect table is unchanged)
    const fix = join(root, 'fix.yaml');
    writeFileSync(fix, 'ticks:\n  - mail:\n      - { id: 2, from: BRD, kind: request, refs: ["incident:landing-audit-door:pregate-head:review-must-open"], body: "ready→claim 경로의 기술적 차단 요인을 확인해 칸으로 고쳐 주세요" }\n');
    const green = await verifyScene('auto', 'fh:prescribe:land-stall:tc-front:2026-12-13T08:05', { stateRoot: root, postAs: 'GUARDIAN', fix, now: new Date('2026-12-13T08:20:00Z') });
    expect(green.receipt!.verdict).toBe('pass');
    expect(green.door.brokenAt).toBe('none');
    expect(doorExitCode(green)).toBe(0);
    const v = readFh(root, P).filter(r => r.kind === 'verify');
    expect(v.map(r => r.verdict)).toEqual(['fail', 'pass']);
    expect(v[1]).toMatchObject({ parent: 'fh:prescribe:land-stall:tc-front:2026-12-13T08:05', from: 'GUARDIAN' });
    expect(v[1]!.refs![0]).toMatch(/^sim:INC-LAND-STALL-/u);
  });

  test('r1: an episode opened in .1 whose notes continue in the current file keeps owner · SLA · first time', () => {
    const root = world();
    writeFileSync(join(root, 'cases', 'incident.jsonl'), readFileSync(join(root, 'cases', 'incident.jsonl'), 'utf8')
      + JSON.stringify({ schema: 'case-ledger/1', id: 'land-stall:tc-front', domain: 'incident', state: 'detected', note: true, at: '2026-12-13T07:30:00.000Z', by: 'x', why: 'merged', meta: { count: 9 } }) + '\n');
    const s = findIncident(root, 'land-stall:tc-front', P)!;
    expect(s).toMatchObject({ owner: 'TC', slaMin: 30, at: '2026-12-12T22:00:00.000Z', measures: { count: 9 } });
    expect(s.file.endsWith('incident.jsonl.1')).toBe(true);
  });

  test('r1: a re-diagnosis never rewrites an earlier scene · a mail-door verify by scene id keeps the prescription parent', async () => {
    const root = world();
    const a = await diagnoseFromSource('auto', 'land-stall:tc-front', { stateRoot: root, postAs: 'OP', mail: () => [], now: new Date('2026-12-13T08:00:00Z') });
    const before = readFileSync(a.door.sceneFile!, 'utf8');
    const b = await diagnoseFromSource('auto', 'land-stall:tc-front', { stateRoot: root, postAs: 'OP', mail: () => [{ id: 9, from: 'OP', kind: 'bulletin', body: '공보' }], now: new Date('2026-12-13T09:00:00Z') });
    expect(b.door.sceneFile).not.toBe(a.door.sceneFile);
    expect(readFileSync(a.door.sceneFile!, 'utf8')).toBe(before);
    const diagA = readFh(root, P).find(r => r.kind === 'diagnose' && r.refs!.includes(a.door.sceneFile!))!;
    const rx = 'fh:prescribe:land-stall:tc-front:2026-12-13T08:05';
    writeFileSync(join(root, P.ledgerPath), readFileSync(join(root, P.ledgerPath), 'utf8') + JSON.stringify({ v: 1, id: rx, at: '2026-12-13T08:05:00Z', kind: 'prescribe', from: 'GUARDIAN', class: 'other', subject: 'land-stall:tc-front', severity: 'P0', owner: 'TC', parent: diagA.id, body: 'x' }) + '\n');
    // by prescription: the scene of ITS diagnosis (a), not the latest one of the subject (b)
    const byRx = await verifyScene('auto', rx, { stateRoot: root, postAs: 'OP', now: new Date('2026-12-13T09:10:00Z') });
    expect(byRx.door.sceneFile).toBe(a.door.sceneFile);
    // by the saved-scene NAME (what the mail door sim:verify:<name> carries): the verify row still answers that prescription
    expect(a.door.sceneName).toMatch(/^INC-LAND-STALL-[0-9A-F]{8}\.[0-9a-f]{8}$/u);
    await verifyScene('auto', a.door.sceneName!, { stateRoot: root, postAs: 'COS', now: new Date('2026-12-13T09:20:00Z') });
    const v = readFh(root, P).filter(r => r.kind === 'verify');
    expect(v.map(r => r.parent)).toEqual([rx, rx]);
    expect(v[1]!.refs).toContain(a.door.sceneFile!);
    // a second prescription on the same diagnosis: a scene name can no longer pick one — refused; the prescription id still can
    writeFileSync(join(root, P.ledgerPath), readFileSync(join(root, P.ledgerPath), 'utf8') + JSON.stringify({ v: 1, id: `${rx}b`, at: '2026-12-13T08:06:00Z', kind: 'prescribe', from: 'OP', class: 'other', subject: 'land-stall:tc-front', severity: 'P0', owner: 'TC', parent: diagA.id, body: 'y' }) + '\n');
    await expect(verifyScene('auto', a.door.sceneName!, { stateRoot: root })).rejects.toThrow('2 prescriptions answer the diagnoses of this scene');
    expect((await verifyScene('auto', `${rx}b`, { stateRoot: root })).door.sceneFile).toBe(a.door.sceneFile);
    // a bare scene id with two diagnoses saved is ambiguous — refused, never «the latest»
    await expect(verifyScene('auto', sceneIdOf({ id: 'land-stall:tc-front' }), { stateRoot: root })).rejects.toThrow('2 diagnoses saved this scene id');
  });

  test('r2: the prescription says what «fixed» means (--expect) — an unrelated act stays RED · the diagnosed link must read ok', async () => {
    const root = world();
    const d = await diagnoseFromSource('auto', 'land-stall:tc-front', { stateRoot: root, mail: () => [], expect: [{ kind: 'acted', row: 'fleet-goal', to: 'DSP' }] });
    expect(d.door.diagnosed).toBe('act');
    // unrelated: only a bulletin arrives → TC acks it (seen) and does nothing about the red
    const unrelated = join(root, 'u.yaml');
    writeFileSync(unrelated, 'ticks:\n  - mail:\n      - { id: 1, from: OP, kind: bulletin, body: "[연방 공보] KPI 착지 4/50h" }\n');
    const u = await verifyScene('auto', d.door.sceneFile!, { stateRoot: root, fix: unrelated });
    expect(doorExitCode(u)).toBe(1);
    // the real fix: the request reaches TC → a fleet goal to DSP
    const fix = join(root, 'f.yaml');
    writeFileSync(fix, 'ticks:\n  - mail:\n      - { id: 2, from: BRD, kind: request, refs: ["incident:landing-audit-door:pregate-head:review-must-open"], body: "ready→claim 경로의 기술적 차단 요인을 확인해 칸으로 고쳐 주세요" }\n');
    const g = await verifyScene('auto', d.door.sceneFile!, { stateRoot: root, fix });
    expect(g.door.chain.find(c => c.link === 'act')!.ok).toBe(true);
    expect(doorExitCode(g)).toBe(0);
  });

  test('r3: no incident-specific row = «pending», never pass (the common rows do not prove THIS red fixed)', async () => {
    const root = world();
    const d = await diagnoseFromSource('auto', 'land-stall:tc-front', { stateRoot: root, postAs: 'OP', mail: () => [], now: new Date('2026-12-13T08:00:00Z') });
    const fix = join(root, 'f.yaml');
    writeFileSync(fix, 'ticks:\n  - mail:\n      - { id: 2, from: BRD, kind: request, refs: ["incident:landing-audit-door:pregate-head:review-must-open"], body: "ready→claim 경로의 기술적 차단 요인을 확인해 칸으로 고쳐 주세요" }\n');
    const g = await verifyScene('auto', d.door.sceneFile!, { stateRoot: root, postAs: 'OP', fix, now: new Date('2026-12-13T08:30:00Z') });
    expect(g.receipt!.verdict).toBe('pass');
    expect(g.door.incidentExpect).toBe(0);
    expect(renderDoor(g).split('\n')[0]).toEndWith(' · pending');
    expect(doorExitCode(g)).toBe(1);
    expect(readFh(root, P).find(r => r.kind === 'verify')!.verdict).toBe('pending');
  });

  test('r1: an unreadable mail store is «unobserved» (mail-read ✗), never an empty inbox — verify cannot read GREEN', async () => {
    const root = world();
    const d = await diagnoseFromSource('auto', 'land-stall:tc-front', { stateRoot: root, mail: () => { throw new Error('SQLITE_BUSY'); } });
    expect(d.door.chain.find(c => c.link === 'mail-read')).toMatchObject({ ok: false });
    expect(d.door.chain.find(c => c.link === 'mail-read')!.why).toContain('SQLITE_BUSY');
    const fix = join(root, 'fix.yaml');
    writeFileSync(fix, 'ticks:\n  - mail:\n      - { id: 2, from: BRD, kind: request, refs: ["incident:landing-audit-door:pregate-head:review-must-open"], body: "ready→claim 경로의 기술적 차단 요인을 확인해 칸으로 고쳐 주세요" }\n');
    const v = await verifyScene('auto', d.door.sceneFile!, { stateRoot: root, fix });
    expect(v.receipt!.verdict).toBe('pass');      // the expect table alone is met …
    expect(renderDoor(v).split('\n')[0]).toEndWith(' · fail');
    expect(v.door.brokenAt).toBe('mail-read');    // … but the unobserved link stays broken
    expect(doorExitCode(v)).toBe(1);
  });

  test('r1: two processes posting the same row in the same minute leave one row', async () => {
    const root = world();
    const code = `import { postFh, loadSimDoorPolicy } from ${JSON.stringify(join(import.meta.dir, 'door.ts'))}; const r = postFh(${JSON.stringify(root)}, { kind: 'diagnose', from: 'COS', cls: 'other', subject: 'x', severity: 'P1', body: 'b', refs: [] }, new Date('2026-12-13T08:00:00Z'), loadSimDoorPolicy()); console.log(r.written);`;
    const ps = [0, 1, 2].map(() => Bun.spawn(['bun', '-e', code], { stdout: 'pipe', stderr: 'pipe' }));
    const outs = await Promise.all(ps.map(async x => { await x.exited; return (await new Response(x.stdout).text()).trim(); }));
    expect(outs.filter(x => x === 'true')).toHaveLength(1);
    expect(readFh(root, P)).toHaveLength(1);
    expect(postFh(root, { kind: 'diagnose', from: 'COS', cls: 'other', subject: 'x', severity: 'P1', body: 'b', refs: [] }, new Date('2026-12-13T08:00:10Z'), P).written).toBe(false);
  });

  test('r4: one scene file re-diagnosed — the verify answers the prescription of ITS diagnosis, never «the latest diagnose row»', async () => {
    const root = world();
    const at = (iso: string) => ({ stateRoot: root, postAs: 'OP', mail: () => [], now: new Date(iso) });
    const a = await diagnoseFromSource('auto', 'land-stall:tc-front', at('2026-12-13T08:00:00Z'));
    const b = await diagnoseFromSource('auto', 'land-stall:tc-front', at('2026-12-13T09:00:00Z'));
    expect(b.door.sceneFile).toBe(a.door.sceneFile);   // same text (clock = source.at) → the same immutable file
    const [diagA, diagB] = readFh(root, P).filter(r => r.kind === 'diagnose');
    // no prescription · two diagnose rows on one file = ambiguous → refused (the old door silently answered diagB)
    await expect(verifyScene('auto', a.door.sceneName!, { stateRoot: root, postAs: 'OP' })).rejects.toThrow('2 diagnose rows point at this scene');
    const rx = 'fh:prescribe:land-stall:tc-front:2026-12-13T08:05';
    writeFileSync(join(root, P.ledgerPath), readFileSync(join(root, P.ledgerPath), 'utf8') + JSON.stringify({ v: 1, id: rx, at: '2026-12-13T08:05:00Z', kind: 'prescribe', from: 'GUARDIAN', class: 'other', subject: 'land-stall:tc-front', severity: 'P0', owner: 'TC', parent: diagA!.id, body: 'x' }) + '\n');
    await verifyScene('auto', a.door.sceneName!, { stateRoot: root, postAs: 'COS', now: new Date('2026-12-13T09:30:00Z') });
    expect(readFh(root, P).find(r => r.kind === 'verify')!.parent).toBe(rx);
    expect(diagB!.id).not.toBe(diagA!.id);
  });

  test('r4: a scene diagnosed without --post has no parent — a verify row is refused, a dry verify still runs', async () => {
    const root = world();
    const d = await diagnoseFromSource('auto', 'land-stall:tc-front', { stateRoot: root, mail: () => [] });
    await expect(verifyScene('auto', d.door.sceneName!, { stateRoot: root, postAs: 'OP' })).rejects.toThrow('diagnose with --post first');
    expect(readFh(root, P).filter(r => r.kind === 'verify')).toHaveLength(0);
    expect((await verifyScene('auto', d.door.sceneName!, { stateRoot: root })).door.mode).toBe('verify');
  });

  test('r4: a prescription on an observe row answers the diagnosis before it — two such = refused, never «the latest»', async () => {
    const root = world();
    const obs = 'fh:observe:land-stall:tc-front:2026-12-13T07:50';
    mkdirSync(join(root, P.ledgerPath, '..'), { recursive: true });
    writeFileSync(join(root, P.ledgerPath), JSON.stringify({ v: 1, id: obs, at: '2026-12-13T07:50:00Z', kind: 'observe', from: 'OP', class: 'other', subject: 'land-stall:tc-front', severity: 'P0', owner: 'TC', body: 'o' }) + '\n');
    const d1 = await diagnoseFromSource('auto', obs, { stateRoot: root, postAs: 'OP', mail: () => [], now: new Date('2026-12-13T08:00:00Z') });
    await diagnoseFromSource('auto', obs, { stateRoot: root, postAs: 'COS', mail: () => [], now: new Date('2026-12-13T09:00:00Z') });   // after the prescription
    const rx = 'fh:prescribe:land-stall:tc-front:2026-12-13T08:30';
    const add = (row: Record<string, unknown>) => writeFileSync(join(root, P.ledgerPath), readFileSync(join(root, P.ledgerPath), 'utf8') + JSON.stringify(row) + '\n');
    add({ v: 1, id: rx, at: '2026-12-13T08:30:00Z', kind: 'prescribe', from: 'GUARDIAN', class: 'other', subject: 'land-stall:tc-front', severity: 'P0', owner: 'TC', parent: obs, body: 'x' });
    const v = await verifyScene('auto', rx, { stateRoot: root, postAs: 'OP', now: new Date('2026-12-13T09:30:00Z') });
    expect(v.door.sceneFile).toBe(d1.door.sceneFile);
    expect(readFh(root, P).find(r => r.kind === 'verify')!.parent).toBe(rx);
    // a second diagnosis before a later prescription — ambiguous
    await diagnoseFromSource('auto', obs, { stateRoot: root, postAs: 'GUARDIAN', mail: () => [], now: new Date('2026-12-13T09:40:00Z') });
    add({ v: 1, id: `${rx}b`, at: '2026-12-13T09:45:00Z', kind: 'prescribe', from: 'GUARDIAN', class: 'other', subject: 'land-stall:tc-front', severity: 'P0', owner: 'TC', parent: obs, body: 'y' });
    await expect(verifyScene('auto', `${rx}b`, { stateRoot: root })).rejects.toThrow('precede this prescription');
  });

  test('r4: an --expect row equal to a common row is refused · a policy copy does not count as incident-specific', async () => {
    const root = world();
    await expect(diagnoseFromSource('auto', 'land-stall:tc-front', { stateRoot: root, mail: () => [], expect: [{ kind: 'acted' }] })).rejects.toThrow('a common row');
    const cls = classOf('land-stall:tc-front', P);
    const policy = { ...P, expectByClass: { ...P.expectByClass, [cls]: [{ kind: 'alarm', none: true, alarm: 'silence' }] } };
    const d = await diagnoseFromSource('auto', 'land-stall:tc-front', { stateRoot: root, policy, mail: () => [] });
    expect(readFileSync(d.door.sceneFile!, 'utf8')).toContain('incident_expect: 0');
  });

  test('r4: postFh and another joint-ledger writer on the same <ledger>.lock leave one row (mixed parallel writers)', async () => {
    const root = world();
    const f = join(root, P.ledgerPath);
    const id = 'fh:diagnose:x:2026-12-13T08:00';
    const door = `import { postFh, loadSimDoorPolicy } from ${JSON.stringify(join(import.meta.dir, 'door.ts'))}; console.log(postFh(${JSON.stringify(root)}, { kind: 'diagnose', from: 'COS', cls: 'other', subject: 'x', severity: 'P1', body: 'b', refs: [] }, new Date('2026-12-13T08:00:00Z'), loadSimDoorPolicy()).written);`;
    // the joint-ledger kit's write door shape (#45910 appendFedHealthRow): withFileLockSync(<ledger>.lock) around check ⊕ append
    const kit = `import { withFileLockSync } from ${JSON.stringify(join(import.meta.dir, '../../storage/file-lock.ts'))}; import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'; import { dirname } from 'node:path'; const f = ${JSON.stringify(f)}; mkdirSync(dirname(f), { recursive: true }); console.log(withFileLockSync(f + '.lock', () => { if (existsSync(f) && readFileSync(f, 'utf8').includes(${JSON.stringify(JSON.stringify(id))})) return false; appendFileSync(f, JSON.stringify({ v: 1, id: ${JSON.stringify(id)}, at: '2026-12-13T08:00:00.000Z', kind: 'diagnose', from: 'GUARDIAN', class: 'other', subject: 'x', severity: 'P1', body: 'k', refs: [] }) + '\\n'); return true; }, { breakDeadHolder: true }));`;
    const ps = [door, kit, door, kit].map(code => Bun.spawn(['bun', '-e', code], { stdout: 'pipe', stderr: 'pipe' }));
    const outs = await Promise.all(ps.map(async x => { await x.exited; return (await new Response(x.stdout).text()).trim(); }));
    expect(outs.filter(x => x === 'true')).toHaveLength(1);
    expect(readFh(root, P).filter(r => r.id === id)).toHaveLength(1);
  });

  test('sim-blind: an owner whose body has no binder (COS · mail-queue.observe) · an owner with no loop body (OPC)', async () => {
    const root = world();
    const cos = await diagnoseFromSource('auto', 'stage-balance:cos', { stateRoot: root, mail: () => [] });
    expect(cos.door.agent).toBe('steward-mail');
    expect(cos.door.brokenAt).toBe('sim-blind');
    expect(cos.door.why).toContain('unsupported-kind mail-queue.observe');
    const opc = await diagnoseFromSource('auto', 'absent:outcome-mail-unseen', { stateRoot: root, postAs: 'OP', mail: () => [] });
    expect(opc.door.agent).toBeNull();
    expect(opc.door.brokenAt).toBe('sim-blind');
    expect(readFh(root, P)[0]).toMatchObject({ kind: 'diagnose', class: 'diagnosis-misjudge', owner: 'OPC' });
  });

  test('a caller outside the policy is refused · a fix may not touch the expect table', async () => {
    const root = world();
    await expect(diagnoseFromSource('auto', 'land-stall:tc-front', { stateRoot: root, postAs: 'HAND-01', mail: () => [] })).rejects.toThrow('not a sim-door caller');
    expect(() => applyFix('schema: elan-sim-scene@1\nexpect: []\n', 'expect: []\n')).toThrow('only overlay · ticks');
  });

  test('chainOf: no receipt = sim-blind · a KPI never read = judge', () => {
    expect(chainOf(null, 0, true).brokenAt).toBe('sim-blind');
    const r = { verdict: 'fail', reason: null, ticks: [{ kpi: { name: 'k', value: null, ok: null }, events: [] }] } as never;
    expect(chainOf(r, 0, true).brokenAt).toBe('judge');
  });
});
