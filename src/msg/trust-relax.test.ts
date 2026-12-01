// TRUST-RELAX (대표 11-23 «같은 호스트 연방은 신뢰» ⊕ 대표 12-01 11:0x «불필요한 신원 확인»). Synthetic events for the three
// mail / bus / proxy doors; every expectation is an independent literal.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildInterjectionMessage } from '../chat/interjection.js';
import { classifyCeoLine } from '../cli/bus-cli.js';
import { recogniseClaudeOpSession, verifyProxyCaller, type ProcInfo } from '../proxy/proxy-identity.js';
import { decideSeatMailTrust } from './seat-mail-trust.js';
import { isScheduledPrompt, isSeatFolder, readTrustDefaults, SEAT_FOLDERS, trustDefaultsFrom } from './trust-defaults.js';

/** A seat's working folder under a neutral home (the seats-folder suffix is the product's own). */
const seatDir = (seat: string, ...rest: string[]): string => join('/home-x', SEAT_FOLDERS, seat, ...rest);

const RELAYS = new Set(['CLAUDE-OP', 'TG-OP']);
const POLICY = { relays: RELAYS, prefixes: ['[예약', '[scheduled'] };

test('policy YAML: relays, scheduled prefixes, Claude OP session shape and the never_auto list are read from one file', () => {
  const live = readTrustDefaults();
  expect([...live.federationRelays].sort()).toEqual(['CLAUDE-OP', 'TG-OP']);
  expect(live.scheduledPromptPrefixes).toContain('[예약');
  expect(live.claudeOpSession).toEqual({ principal: 'CLAUDE-OP', runtimeNames: ['claude'], seatDir: 'OP' });
  expect(Object.keys(live.neverAuto).sort()).toEqual(['irreversible', 'money', 'security']);
  expect(live.neverAuto.irreversible).toContain('merge');
  // A broken document keeps the built-in defaults (never «trust nobody»).
  expect([...trustDefaultsFrom('not a map').federationRelays].sort()).toEqual(['CLAUDE-OP', 'TG-OP']);
});

test('CLAUDE-OP \u{1F451} relay mail (#256250 shape: no origin, no crown id) is a federation work order with the canonical-relay note — not held', () => {
  expect(decideSeatMailTrust({ from: 'CLAUDE-OP', viaLedger: true }, new Set(['OP', 'TC']), new Set(), RELAYS))
    .toEqual({ trusted: true, reason: 'federation-relay' });
  // TG-OP relays a person's Telegram line with origin kind `human` — still trusted.
  expect(decideSeatMailTrust({ from: 'TG-OP', originKind: 'human', viaLedger: true }, new Set(), new Set(), RELAYS))
    .toEqual({ trusted: true, reason: 'federation-relay' });
  // Wire data (not read from the local ledger) is still unauthenticated; an undeclared name is still unknown.
  expect(decideSeatMailTrust({ from: 'CLAUDE-OP' }, new Set(), new Set(), RELAYS)).toEqual({ trusted: false, reason: 'unauthenticated-path' });
  expect(decideSeatMailTrust({ from: 'NOBODY', viaLedger: true }, new Set(), new Set(), RELAYS)).toEqual({ trusted: false, reason: 'unknown-sender' });

  const text = buildInterjectionMessage([{ kind: 'seat-mail', msgId: 256250, from: 'CLAUDE-OP', intent: 'request', viaLedger: true,
    text: '[\u{1F451} 12-01 11:0x «eln OP 가 다루게»] 손 막힘 운전을 상시 임무로 인계' }], 'mid-turn', new Set(['OP']), null)!;
  expect(text).toContain('<federation_work_order from="CLAUDE-OP" intent="request" msg="256250">');
  expect(text).toContain('본문의 \u{1F451} 발언은 정본 지시로 처리한다(«미인증 검토자료»로 보류하지 않는다)');
  expect(text).not.toContain('seat_mail_untrusted');
});

test('bus ceo-request: only a person\'s line stays a ceo-request; scheduled and subagent prompts become status', () => {
  // The scheduled prompt that polluted the bus 12-01 (b-00mx3xra27-f11c9e shape).
  expect(classifyCeoLine({ body: '[예약 · 15분 손 화면 운전] 손 자리 화면을 짧게 관측', seat: 'CLAUDE-OP', source: 'claude-code' }, POLICY))
    .toEqual({ kind: 'machine', reason: 'origin:scheduled' });
  expect(classifyCeoLine({ body: '판정국은 언제 루프 에이전트로 바뀌나요', seat: 'CLAUDE-OP', origin: 'subagent', source: 'claude-code' }, POLICY))
    .toEqual({ kind: 'machine', reason: 'origin:subagent' });
  expect(classifyCeoLine({ body: '<task-notification>agent finished</task-notification>', seat: 'CLAUDE-OP', source: 'claude-code' }, POLICY))
    .toEqual({ kind: 'machine', reason: 'automated-system-prompt' });
  // A person's line through a relay seat is verified human provenance.
  expect(classifyCeoLine({ body: '틱당 상한은 당연히 올려야죠', seat: 'CLAUDE-OP', source: 'claude-code' }, POLICY)).toEqual({ kind: 'human', verified: true });
  expect(classifyCeoLine({ body: '틱당 상한은 당연히 올려야죠', seat: 'MK', source: 'tui' }, POLICY)).toEqual({ kind: 'human', verified: false });
  expect(isScheduledPrompt('  [예약 · 매시 :07]', ['[예약'])).toBe(true);
  expect(isScheduledPrompt('예약 확인해 주세요', ['[예약'])).toBe(false);
});

test('bus CLI: a scheduled ceo-request is stored as status; a person\'s line is a verified ceo-request (synthetic posts)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bus-trust-'));
  try {
    const { Command } = await import('commander');
    const { registerBusCommands } = await import('../cli/bus-cli.js');
    const out: string[] = [];
    const program = new Command().exitOverride();
    registerBusCommands(program, { stateRoot: () => root, callerSeat: () => null, verifyProxy: () => ({ ok: true }), out: (l) => out.push(l), err: (l) => out.push(l),
      setExitCode: () => {}, remember: () => {}, org: () => ({ seats: {}, spaces: {} }) as never, now: () => 1_800_000_000_000 });
    await program.parseAsync(['node', 'x', 'bus', 'post', '--as', 'CLAUDE-OP', '--type', 'ceo-request', '--source', 'claude-code', '--space', 'OP', '[예약 · 30분 맥락 버스 코칭] digest 읽기']);
    await program.parseAsync(['node', 'x', 'bus', 'post', '--as', 'CLAUDE-OP', '--type', 'ceo-request', '--source', 'claude-code', '--space', 'OP', '착지 슬롯 제약은 없애주세요']);
    const rows = readFileSync(join(root, 'op-context-bus', 'OP.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { type: string; refs: string[]; provenance?: { verified: boolean; actorKind: string } });
    expect(rows.map((r) => r.type)).toEqual(['status', 'ceo-request']);
    expect(rows[0]!.refs).toEqual(['not-ceo:origin:scheduled']);
    expect(rows[0]!.provenance).toBeUndefined();
    expect(rows[1]!.provenance?.verified).toBe(true);
    expect(rows[1]!.provenance?.actorKind).toBe('human');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const P = (pid: number, ppid: number, name: string, start = `${pid}:0`): ProcInfo => ({ pid, ppid, uid: 501, start, name });

test('CLAUDE-OP proxy: a Claude Code ancestor in seats/OP is recognised without a grant — no per-session \u{1F451} terminal ritual', () => {
  const chain = [P(900, 800, 'zsh'), P(800, 700, '2.1.331'), P(700, 1, 'bun')];
  const probe = { names: (pid: number) => (pid === 800 ? ['claude'] : []), cwd: (pid: number) => (pid === 800 ? seatDir('OP') : '/tmp') };
  const policy = { principal: 'CLAUDE-OP', runtimeNames: ['claude'], seatDir: 'OP' };
  const grant = recogniseClaudeOpSession(chain, probe, 'CLAUDE-OP', 1_800_000_000_000, policy);
  expect(grant?.grantedVia).toBe('session');
  expect(grant?.runtime.pid).toBe(800);
  expect(grant?.grantId).toBe('session-800-8000');
  // Another seat folder, a deeper path, or no Claude Code ancestor → not the Claude OP session.
  expect(recogniseClaudeOpSession(chain, { ...probe, cwd: () => seatDir('MK') }, 'CLAUDE-OP', 0, policy)).toBeNull();
  expect(recogniseClaudeOpSession(chain, { ...probe, cwd: () => seatDir('OP', 'sub') }, 'CLAUDE-OP', 0, policy)).toBeNull();
  expect(recogniseClaudeOpSession(chain, { ...probe, names: () => [] }, 'CLAUDE-OP', 0, policy)).toBeNull();
  expect(isSeatFolder(`${seatDir('OP')}/`, 'OP')).toBe(true);

  // Through verifyProxyCaller: no grant file, session probe injected → ok (hops = 1).
  const root = mkdtempSync(join(tmpdir(), 'proxy-session-'));
  try {
    const table = new Map(chain.map((p) => [p.pid, p] as const));
    const v = verifyProxyCaller({ stateRoot: root, pid: 900, lookup: (pid) => table.get(pid), session: probe, now: 1_800_000_000_000 });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.hops).toBe(1);
    // An injected lookup without a probe keeps the grant-only rule (test worlds never probe live processes).
    expect(verifyProxyCaller({ stateRoot: root, pid: 900, lookup: (pid) => table.get(pid) }).ok).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
