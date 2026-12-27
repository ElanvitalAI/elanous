// kit/org-change — ORG-CHANGE-ALWAYS-TO-OP. Fixed literals (rule 11 — independent of the product's constants and renderers).
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  attribute, batchLayout, cardBody, diffDocs, flattenKeys, layoutEvents, layoutSnap, loadOrgChangePack, opsCards, opsSnapshot, orgMapLiteral,
  ORG_CHANGE_POLICY_NAMES, parseOrgChangePack, pathMatches, prOfSubject, renderOrgCurrent, repoCards, type JournalLike, type OrgChangePack,
} from './index.js';

const REPO = resolve(import.meta.dir, '../../..');
const pack = (): OrgChangePack => { const r = loadOrgChangePack(); if (!r.pack) throw new Error(r.error ?? 'pack'); return r.pack; };

describe('pack', () => {
  test('the shipped pack parses · every number the kind reads is in the graph body', () => {
    const p = pack();
    expect(p.cardTo).toBe('OP');
    expect(p.cardKind).toBe('urgent');
    expect(p.incidentOwner).toBe('AUD');
    expect(p.sources.map(s => s.id)).toEqual(['seat-roles', 'org-map', 'loop-agent', 'addresses', 'hand-routes']);
    expect(p.ops.map(s => s.id)).toEqual(['seat-registry', 'address-override']);
    const g = readGraphFile(join(REPO, 'graphs/triggers/org-change-notify.yaml')) as { body: { policies: Record<string, number>; address: string } };
    expect(ORG_CHANGE_POLICY_NAMES.filter(n => typeof g.body.policies[n] !== 'number')).toEqual([]);
    expect(g.body.address).toBe('AUD');
  });
  test('a broken pack is an error, never a default', () => {
    expect(parseOrgChangePack({ version: 2 }).error).toContain('version');
    expect(parseOrgChangePack({ version: 1, card_to: 'OP' }).pack).toBeNull();
  });
});

describe('structure', () => {
  test('flatten: `*` = every key · a child is one value · key order never matters', () => {
    const a = flattenKeys({ seats: { OP: { kind: 'coordinator', pool: false }, BRD: { pool: false, kind: 'hand' } }, hands: { home_workspace: 'HND' } }, ['seats.*', 'hands.home_workspace']);
    expect(a).toEqual({ 'seats.BRD': '{"kind":"hand","pool":false}', 'seats.OP': '{"kind":"coordinator","pool":false}', 'hands.home_workspace': '"HND"' });
    const b = flattenKeys({ seats: { BRD: { kind: 'hand', pool: false } } }, ['seats.*']);
    expect(b['seats.BRD']).toBe(a['seats.BRD']);
  });
  test('diff: BOARD → BRD rename is two key facts with their seat', () => {
    const src = pack().sources.find(s => s.id === 'seat-roles')!;
    const out = diffDocs(src, 'graphs/policies/seat-roles.yaml', { seats: { BOARD: { kind: 'hand', pool: false, scope: 'OP' } } }, { seats: { BRD: { kind: 'hand', pool: false, scope: 'OP' } } });
    expect(out.map(c => `${c.who} ${c.key} ${c.from ?? '-'} > ${c.to ?? '-'}`)).toEqual([
      'BOARD seats.BOARD {"kind":"hand","pool":false,"scope":"OP"} > -',
      'BRD seats.BRD - > {"kind":"hand","pool":false,"scope":"OP"}',
    ]);
  });
  test('agent.yaml: the directory names the agent · only the declared keys count', () => {
    const src = pack().sources.find(s => s.id === 'loop-agent')!;
    const out = diffDocs(src, 'graphs/loop-agents/steward-mail/agent.yaml', { identity: { address: 'STEWARD-MAIL' }, space: 'OP', goal: 'a' }, { identity: { address: 'COS' }, space: 'OP', goal: 'b' });
    expect(out.map(c => `${c.who}:${c.key}:${c.from}>${c.to}`)).toEqual(['steward-mail:identity.address:"STEWARD-MAIL">"COS"']);
  });
  test('path globs and the PR trailer', () => {
    expect(pathMatches('graphs/loop-agents/*/agent.yaml', 'graphs/loop-agents/guardian/agent.yaml')).toBe(true);
    expect(pathMatches('graphs/loop-agents/*/agent.yaml', 'graphs/loop-agents/guardian/knowhow.md')).toBe(false);
    expect(prOfSubject('chore(seat): BOARD → BRD — the 3-letter name (#40935)')).toBe(40935);
    expect(prOfSubject('Continue after failed delegation')).toBeNull();
  });
  test('org-map.ts DEFAULT_ORG is read as the object (TypeScript AST · no eval)', () => {
    const o = orgMapLiteral(readFileSync(join(REPO, 'src/org/org-map.ts'), 'utf8')) as { seats: Record<string, { role: string }>; duties: Record<string, string> };
    expect(o.seats.OP!.role).toBe('coo');
    expect(o.duties.veto).toBe('JUD');
    expect(orgMapLiteral('export const DEFAULT_ORG = { seats: { X: { role: f() } } };')).toBeNull();
    expect(orgMapLiteral('export const OTHER = {};')).toBeNull();
  });
});

describe('cards', () => {
  test('one landed PR touching three canon files = ONE card · a non-canon file adds nothing', () => {
    const cards = repoCards([
      { sha: 'a'.repeat(40), at: '2026-11-30T01:00:00Z', subject: 'feat: TC moves to its own space (#41001)', files: [
        { path: 'graphs/policies/seat-roles.yaml', before: { seats: { TC: { kind: 'coordinator', pool: true } } }, after: { seats: { TC: { kind: 'coordinator', pool: false } } } },
        { path: 'graphs/loop-agents/guardian/agent.yaml', before: { space: 'OP' }, after: { space: 'SUP' } },
        { path: 'src/kit/mail-door/addresses.yaml', before: { addresses: {} }, after: { addresses: { DOC: { forward: 'RUN-DOCTOR' } } } },
        { path: 'README.md', before: 'x', after: 'y' },
      ] },
      { sha: 'b'.repeat(40), at: '2026-11-30T01:05:00Z', subject: 'docs: nothing (#41002)', files: [{ path: 'README.md', before: 'x', after: 'y' }] },
    ], pack(), pr => pr === 41001);
    expect(cards.map(c => c.key)).toEqual(['pr:41001']);
    expect(cards[0]!.who).toEqual(['TC', 'guardian', 'DOC']);
    expect(cards[0]!.lines.length).toBe(3);
    expect(cards[0]!.evidence).toContain('PR #41001 (aaaaaaaaaaaa) · 착지 원장 landed');
    const body = cardBody(cards[0]!, 'AUD', 2, 'org-current');
    expect(body.split('\n')[0]).toBe('[보직 변경 · AUD] TC · guardian · DOC — 3건');
    expect(body).toContain('· … 외 1건');
    expect(body).toContain('근거: PR #41001');
  });
  test('an unreadable canon file still makes a card (never silent)', () => {
    const cards = repoCards([{ sha: 'c'.repeat(40), at: '2026-11-30T02:00:00Z', subject: 'x (#41003)', files: [{ path: 'src/org/org-map.ts', before: undefined, after: undefined, unreadable: 'DEFAULT_ORG object literal not found' }] }], pack());
    expect(cards.length).toBe(1);
    expect(cards[0]!.lines[0]).toContain('구조로 못 읽음');
  });
  test('ops: a seat rename is one OP card · a pool hand row goes to DSP', () => {
    const p = pack();
    const before = opsSnapshot(p, { 'seat-registry': { seats: [{ address: 'BOARD', host: 'local' }, { address: 'HAND-07', host: 'local' }] }, 'address-override': undefined });
    const after = opsSnapshot(p, { 'seat-registry': { seats: [{ address: 'BRD', host: 'local', aliases: ['BOARD'] }, { address: 'HAND-07', host: 'host-b' }] }, 'address-override': undefined });
    const r = opsCards(p, before, after, seat => seat.startsWith('HAND-'), new Date('2026-11-30T03:00:00Z'));
    expect(r.cards.length).toBe(1);
    expect(r.cards[0]!.who).toEqual(['BOARD', 'BRD']);
    expect(r.dsp.map(c => `${c.who}:${c.key}`)).toEqual(['HAND-07:seats.HAND-07.host']);
  });
});

describe('els layout', () => {
  const ws = [{ id: 'w1', name: 'OP' }, { id: 'w2', name: 'TC' }, { id: 'w3', name: 'HND' }];
  const journal = (where: Record<string, string>, extra: JournalLike['panes'] = []): JournalLike => ({
    workspaces: ws,
    tabs: Object.entries(where).map(([seat, w]) => ({ id: `t-${seat}`, workspaceId: w })),
    panes: [...Object.keys(where).map(seat => ({ id: `p-${seat}`, tabId: `t-${seat}`, seatIdentity: seat })), ...extra],
  });
  const hand = (s: string) => s.startsWith('HAND-');
  const noLoop = () => undefined;
  test('five seat tabs moved by OP inside two minutes → ONE card once OP is quiet · a hand restart → DSP only', () => {
    const t0 = Date.parse('2026-11-30T02:00:00Z');
    const prev = layoutSnap(journal({ TC: 'w1', UX: 'w1', MK: 'w1', BRD: 'w1', ADMIN: 'w1', 'HAND-03': 'w3' }), hand, noLoop);
    const next = layoutSnap(journal({ TC: 'w2', UX: 'w2', MK: 'w2', BRD: 'w2', ADMIN: 'w2' }), hand, noLoop);
    const rows = ['TC', 'UX', 'MK', 'BRD', 'ADMIN'].map((s, i) => ({ at: new Date(t0 + i * 25_000).toISOString(), op: 'move-tab', actor: 'OP', tab: `t-${s}`, ws: 'TC' }));
    const evs = layoutEvents(prev, next, new Date(t0 + 3 * 60_000)).map(e => attribute(e, rows));
    expect(evs.filter(e => !e.hand).map(e => `${e.what}:${e.subject}:${e.actor}`)).toEqual(['tab-move:ADMIN:OP', 'tab-move:BRD:OP', 'tab-move:MK:OP', 'tab-move:TC:OP', 'tab-move:UX:OP']);
    expect(evs.filter(e => e.hand).map(e => `${e.what}:${e.subject}`)).toEqual(['tab-close:HAND-03']);
    const early = batchLayout(evs.filter(e => !e.hand), new Date(t0 + 2 * 60_000 + 30_000), 3);
    expect(early.ready.length).toBe(0);
    const late = batchLayout(evs.filter(e => !e.hand), new Date(t0 + 6 * 60_000), 3);
    expect(late.ready.length).toBe(1);
    expect(late.ready[0]!.lines.length).toBe(5);
    expect(late.ready[0]!.evidence).toContain('명령 주체 OP');
  });
  test('spaces: create · rename · close are facts · a worker child is never a subject', () => {
    const prev = layoutSnap({ workspaces: [{ id: 'w1', name: 'OP' }, { id: 'w9', name: 'OLD' }], tabs: [], panes: [] }, hand, noLoop);
    const next = layoutSnap({ workspaces: [{ id: 'w1', name: 'HQ' }, { id: 'w4', name: 'SUP' }], tabs: [{ id: 't1', workspaceId: 'w4' }], panes: [{ id: 'p1', tabId: 't1', parentPane: 'p0', seatIdentity: 'X' }] }, hand, noLoop);
    expect(layoutEvents(prev, next, new Date('2026-11-30T02:00:00Z')).map(e => `${e.what}:${e.from ?? '-'}>${e.to ?? '-'}`)).toEqual(['ws-rename:OP>HQ', 'ws-open:->SUP', 'ws-close:OLD>-']);
  });
});

describe('memory card', () => {
  test('regenerated from the canon · the ref alone never changes the hash', () => {
    const p = pack();
    const canon = [
      { path: 'src/org/org-map.ts', doc: { seats: { OP: { role: 'coo' }, TC: { role: 'cto' } }, spaces: { hq: { leader: 'OP' } }, duties: { board: 'OP' } } },
      { path: 'graphs/loop-agents/steward-mail/agent.yaml', doc: { identity: { address: 'COS' }, space: 'OP' } },
    ];
    const a = renderOrgCurrent(p, canon, 'a'.repeat(40), '2026-11-30T02:00:00Z');
    const b = renderOrgCurrent(p, canon, 'b'.repeat(40), '2026-11-30T03:00:00Z');
    expect(a.description).toContain('OP=coo · TC=cto');
    expect(a.body).toContain('- steward-mail: identity.address=COS · space=OP');
    expect(a.hash).toBe(b.hash);
    const c = renderOrgCurrent(p, [{ ...canon[0]!, doc: { seats: { OP: { role: 'coo' }, TC: { role: 'leader' } } } }], 'a'.repeat(40), '2026-11-30T02:00:00Z');
    expect(c.hash).not.toBe(a.hash);
  });
});
