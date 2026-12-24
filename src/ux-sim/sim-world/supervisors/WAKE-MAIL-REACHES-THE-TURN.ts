// Drive the shipped next TUI in a PTY; the only fake is the model provider.
import { copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { mockSeatPtySequence } from '../../mock-seat-pty-sequence.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const source = resolve(import.meta.dir, '../../../..');
const seat = 'SIM-OP';
const body = 'SC2718_MAIL_EXACT';
function linkTree(from: string, to: string): void {
  const stat = lstatSync(from);
  if (stat.isSymbolicLink()) { symlinkSync(readlinkSync(from), to); return; }
  if (stat.isDirectory()) { mkdirSync(to, { recursive: true }); for (const name of readdirSync(from)) linkTree(join(from, name), join(to, name)); return; }
  try { linkSync(from, to); } catch { copyFileSync(from, to); }
}
function fixture(base: string): string {
  const tree = join(base, 'tree');
  mkdirSync(tree, { recursive: true });
  for (const part of ['src', 'bin', 'graphs']) linkTree(join(source, part), join(tree, part));
  for (const name of readdirSync(source)) {
    if (name === '.git' || name === '.elanous-test' || existsSync(join(tree, name))) continue;
    symlinkSync(join(source, name), join(tree, name));
  }
  const policy = join(tree, 'graphs/policies/seat-roles.yaml');
  const original = readFileSync(policy, 'utf8');
  if (!original.includes('seats:\n')) throw new Error('expected seats mapping; observed none');
  unlinkSync(policy);
  writeFileSync(policy, original.replace('seats:\n', 'seats:\n  SIM-OP:\n    kind: coordinator\n    pool: false\n'));
  return tree;
}
const scenario: SimWorldScenario = {
  id: 'WAKE-MAIL-REACHES-THE-TURN', title: 'idle mail reaches the real TUI turn',
  async run(ctx) {
    const failures: string[] = [];
    let treeBase: string | undefined;
    let noMail = -1, mailCount = -1, mailId = 0, inputCount = -1, exit: number | null = null;
    try {
      treeBase = mkdtempSync(join(tmpdir(), 'sc2718-tree-'));
      const tree = fixture(treeBase), base = ctx.universeRoot, root = join(base, 'seats', seat), home = join(base, 'home');
      const capture = join(base, 'capture.jsonl');
      mkdirSync(join(root, 'msg'), { recursive: true });
      mkdirSync(join(home, 'elanous-hq', 'seat-state', seat), { recursive: true });
      writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }));
      const rows = (): string[] => !existsSync(capture) ? [] : readFileSync(capture, 'utf8').split('\n').filter(Boolean).map(line => {
        const row = JSON.parse(line) as { messages?: { role?: string; content?: unknown }[] };
        return JSON.stringify(row.messages?.filter(m => m.role === 'user').at(-1)?.content ?? '');
      });
      let deadline = 0, posted = false, after = 0;
      const result = await mockSeatPtySequence({
        executable: process.execPath, args: [join(tree, 'bin/elanous.mjs'), '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
        root, rows: 30, cols: 110, exitTimeoutMs: 15_000,
        env: { HOME: home, ELANOUS_SESSION_ROOT: join(root, 'sessions'), ELANOUS_CONFIG_DIR: root,
          ELANOUS_TEST_SEAT: seat, ELANOUS_TEST_SEAT_ROOT: base, ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
          ELANOUS_TEST_FAKE_LLM_RESPONSE: 'SC2718_OK', ELANOUS_TEST_FAKE_LLM_CAPTURE: capture,
          ELANOUS_TUI_GOAL_CONTINUE: '0', ELANOUS_SEAT_STATE: join(base, 'seat-state') },
        ready: { label: 'boot', until: s => s.includes('○ idle'), timeoutMs: 60_000 },
        steps: [
          { label: 'observe without mail', timeoutMs: 12_000, until: () => { deadline ||= Date.now() + 4_000; if (Date.now() < deadline) return false; noMail = rows().length; return true; } },
          { label: 'post mail', timeoutMs: 10_000, until: () => { if (!posted) { const store = new MsgStore(join(root, 'msg', 'messages.db')); try { mailId = store.post({ from: 'TC', to: seat, body, intent: 'request' }).id; } finally { store.close(); } posted = true; } return true; } },
          { label: 'observe mail', timeoutMs: 35_000, until: () => { if (rows().some(s => s.includes(body) && s.includes(`msg:${mailId}`))) { after ||= Date.now() + 4_000; return Date.now() >= after; } return false; } },
        ],
      });
      exit = result.exitCode;
      inputCount = result.frames.filter(f => f.input.length > 0).length;
      mailCount = rows().filter(s => s.includes(body) && s.includes(`msg:${mailId}`)).length;
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      if (noMail < 0) failures.push(`E1 expected 0 turns without mail; observed unavailable (${detail.split('\n')[0]}).`);
      if (mailCount < 0) failures.push(`C1 expected 1 runtime turn with msg:${mailId || '<posted id>'}; observed ${mailCount < 0 ? 0 : mailCount} matching turns (${detail.split('\n')[0]}).`);
      failures.push(`U1 expected the shipped TUI to complete with no typed input; observed incomplete (${detail.split('\n')[0]}).`);
    }
    if (noMail >= 0 && noMail !== 0) failures.push(`E1 expected 0 turns without mail; observed ${noMail}.`);
    if (mailCount >= 0 && mailCount !== 1) failures.push(`C1 expected 1 runtime turn with msg:${mailId}; observed ${mailCount}.`);
    if (inputCount >= 0 && (inputCount !== 0 || exit !== 0 || mailCount !== 1)) failures.push(`U1 expected 1 turn with msg:${mailId}, 0 typed inputs and exit 0 through shipped TUI; observed ${mailCount} turns, ${inputCount} inputs and exit ${exit}.`);
    ctx.recorder.event('wake-mail-real-turn', { noMail, mailId, mailCount, inputCount, exit });
    if (treeBase) rmSync(treeBase, { recursive: true, force: true });
    return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
  },
};
export const simWorldScenarios: readonly SimWorldScenario[] = [scenario];
