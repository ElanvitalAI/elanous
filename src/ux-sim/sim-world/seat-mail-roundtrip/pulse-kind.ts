/**
 * OP-PULSE-MAIL-KIND-CONTRACT-E4 (0.4.7 P2) — E4 sim-world scenes in `seat-mail-roundtrip`.
 *
 * Reuses the real `op-pulse` brief renderer (`renderPulseBrief` + `loadRhythm`), the real
 * Commander `msg post` parser (`registerMsgCommands`), real SQLite `MsgStore`, and real
 * `verifyBeats` inside an isolated `ctx.universeRoot` (0 live HQ writes, 0 LLM calls).
 *
 * Scenes:
 *   - `R-PULSE-KIND` (normal): op-pulse suggested command is accepted by real msg parser and
 *     `verifyBeats` records `goal: "met"` for ONLY the original window (wrong window returns ok=false).
 *   - `R-PULSE-KIND-UNMARKED` (edge): unmarked `--kind beat` mail and ordinary `--kind info`
 *     self-wake produce 0 verified beats and write no ledger row; documented self-beat dedupes cleanly.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import { registerMsgCommands } from '../../../cli/msg-cli.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { loadRhythm, renderPulseBrief } from '../../../loops/op-pulse.js';
import { verifyBeats } from '../../../loops/op-pulse-run.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
// TC is an act-door organ since #49641/#49601-era mail gating: a beat to it is refused or becomes bus context, never a stored mail.
// The mail-store contract is exercised with a conversational seat.
const LEADER = 'MK';
const RHYTHM_PATH = join(REPO_ROOT, 'graphs', 'triggers', 'op-pulse.rhythm.yaml');

interface IsolatedMsgCli {
  readonly dbPath: string;
  readonly ledgerPath: string;
  readonly errors: string[];
  readonly exits: number[];
  run(argv: readonly string[]): Promise<void>;
  list(seat: string): Array<{ id: number; from: string; to: string; body: string; kind?: string | null }>;
}

function createIsolatedMsgCli(universeRoot: string, subdir: string): IsolatedMsgCli {
  const root = join(universeRoot, subdir);
  mkdirSync(root, { recursive: true });
  const dbPath = join(root, 'messages.db');
  const ledgerPath = join(root, 'pulse.jsonl');
  const errors: string[] = [];
  const exits: number[] = [];

  const cli = new Command();
  cli.exitOverride();
  registerMsgCommands(cli, {
    openStore: () => new MsgStore(dbPath),
    out: { log: () => {}, error: (line) => errors.push(line) },
    setExitCode: (code) => exits.push(code),
    callerSeat: () => null,
    registerLogSink: async () => undefined,
    saveAckDigest: async () => {},
    wake: async (address, msgId) => ({
      wake: 'none',
      source: 'unresolved',
      address,
      msgId,
      result: 'skipped-test-universe',
    }),
    wakeDeps: { seatStateRoot: root, stateRoot: root, live: false },
  });

  return {
    dbPath,
    ledgerPath,
    errors,
    exits,
    async run(argv: readonly string[]) {
      await cli.parseAsync([...argv], { from: 'user' });
    },
    list(seat: string) {
      const store = new MsgStore(dbPath);
      try {
        return store.list(seat);
      } finally {
        store.close();
      }
    },
  };
}

function seedWindow(seed: number): { window: string; nextWindow: string; now: Date } {
  const hour = ((Math.abs(seed) - 1) % 20) + 1;
  const hh = String(hour).padStart(2, '0');
  const nextHh = String(hour + 1).padStart(2, '0');
  return {
    window: `2026-12-01T${hh}:00:00.000Z`,
    nextWindow: `2026-12-01T${nextHh}:00:00.000Z`,
    now: new Date(`2026-12-01T${hh}:05:00.000Z`),
  };
}

function renderSuggestedPostTokens(window: string, leader: string, note: string): string[] | null {
  const rhythm = loadRhythm(RHYTHM_PATH).rows.get('build');
  if (!rhythm) return null;
  const brief = renderPulseBrief({
    window,
    phase: { phase: 'build', evidence: 'sim-world-e4' },
    row: rhythm,
    gaps: [{ metric: 'landed/h', space: leader, value: 3, target: '≥ 10' }],
    table: 'sim-table',
    phaseChanged: null,
    tablePath: '/sim/op-pulse.rhythm.yaml',
  });
  const suggested = /`(eln msg post [^`]+)`/.exec(brief)?.[1];
  if (!suggested) return null;
  const filled = suggested.replace('<리더>', leader).replace('…', note);
  const rawTokens = filled.match(/(?:[^\s"]+|"[^"]*")+/g);
  if (!rawTokens) return null;
  return rawTokens.map((token) => token.replace(/^"|"$/g, ''));
}

export const pulseKindScenarios: readonly SimWorldScenario[] = [
  {
    id: 'R-PULSE-KIND',
    title: 'op-pulse 안내 명령을 실제 msg parser 가 수용하고 verifyBeats 가 원 window goal 만 기록한다',
    devices: [],
    async run(ctx) {
      const { window, nextWindow, now } = seedWindow(ctx.seed);
      const note = `seed-${ctx.seed} beat`;
      const tokens = renderSuggestedPostTokens(window, LEADER, note);
      if (!tokens || tokens.slice(0, 3).join(' ') !== 'eln msg post') {
        return { ok: false, reason: 'R-PULSE-KIND-no-suggested-command', diff: `tokens=${JSON.stringify(tokens)}` };
      }

      const env = createIsolatedMsgCli(ctx.universeRoot, `r-pulse-kind-s${ctx.seed}`);
      await env.run(tokens.slice(1));

      const kindRefusals = env.errors.filter((e) => /refused|unknown --kind/i.test(e));
      if (env.exits.length !== 0 || kindRefusals.length !== 0) {
        return {
          ok: false,
          reason: 'R-PULSE-KIND-parser-rejected',
          diff: `exits=${JSON.stringify(env.exits)} errors=${JSON.stringify(env.errors)}`,
        };
      }

      const mails = env.list(LEADER);
      const expectedBody = `[pulse ${window}] ${note}`;
      const stored = mails.find((m) => m.body === expectedBody);
      if (!stored || stored.from !== 'OP' || stored.to !== LEADER || stored.kind !== 'beat') {
        return {
          ok: false,
          reason: 'R-PULSE-KIND-mail-mismatch',
          diff: `expected from=OP to=${LEADER} kind=beat body=${expectedBody}; got=${JSON.stringify(mails)}`,
        };
      }

      const verified = verifyBeats({ ledger: env.ledgerPath, window, mails, now });
      if (!verified.ok || verified.beats.length !== 1 || verified.beats[0]?.id !== stored.id || verified.beats[0]?.to !== LEADER) {
        return {
          ok: false,
          reason: 'R-PULSE-KIND-verify-failed',
          diff: `verified=${JSON.stringify(verified)} storedId=${stored.id}`,
        };
      }

      const ledgerRows = existsSync(env.ledgerPath)
        ? readFileSync(env.ledgerPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
        : [];
      const row0 = ledgerRows[0];
      const expectedBeatTag = `#${stored.id}→${LEADER}`;
      if (
        ledgerRows.length !== 1 ||
        row0?.goal !== 'met' ||
        row0?.window !== window ||
        !Array.isArray(row0?.beats) ||
        row0.beats.length !== 1 ||
        row0.beats[0] !== expectedBeatTag ||
        row0?.at !== now.toISOString()
      ) {
        return {
          ok: false,
          reason: 'R-PULSE-KIND-ledger-mismatch',
          diff: `ledgerRows=${JSON.stringify(ledgerRows)} expectedTag=${expectedBeatTag}`,
        };
      }

      const wrongWindow = verifyBeats({ ledger: env.ledgerPath, window: nextWindow, mails, now });
      if (wrongWindow.ok !== false || wrongWindow.beats.length !== 0) {
        return {
          ok: false,
          reason: 'R-PULSE-KIND-wrong-window-accepted',
          diff: `wrongWindow=${JSON.stringify(wrongWindow)}`,
        };
      }

      return { ok: true };
    },
  },
  {
    id: 'R-PULSE-KIND-UNMARKED',
    title: '표식 없는 우편·일반 self-wake 는 통과 0 이며 중복 self-beat 는 1건으로 집계된다',
    devices: [],
    async run(ctx) {
      const { window, nextWindow, now } = seedWindow(ctx.seed);
      const env = createIsolatedMsgCli(ctx.universeRoot, `r-pulse-unmarked-s${ctx.seed}`);

      // 1. Real parsed `--kind beat` mail WITHOUT the `[pulse <window>]` mark -> must pass 0 & write no ledger.
      await env.run(['msg', 'post', '--from', 'OP', '--to', LEADER, '--kind', 'beat', '--body', `unmarked seed-${ctx.seed}`]);
      const tcMails = env.list(LEADER);
      if (tcMails.length !== 1) {
        return { ok: false, reason: 'R-PULSE-KIND-UNMARKED-store-count', diff: `tcMails=${JSON.stringify(tcMails)}` };
      }
      const unmarkedCheck = verifyBeats({ ledger: env.ledgerPath, window, mails: tcMails, now });
      if (unmarkedCheck.ok !== false || unmarkedCheck.beats.length !== 0 || existsSync(env.ledgerPath)) {
        return {
          ok: false,
          reason: 'R-PULSE-KIND-UNMARKED-passed',
          diff: `unmarkedCheck=${JSON.stringify(unmarkedCheck)} ledgerExists=${existsSync(env.ledgerPath)}`,
        };
      }

      // 2. Ordinary self-wake (`--kind info`) even with `[pulse <window>]` must not produce a beat row.
      await env.run(['msg', 'post', '--from', 'OP', '--to', 'OP', '--kind', 'info', '--body', `[pulse ${window}] ordinary wake`]);
      const opAfterWake = env.list('OP');
      if (opAfterWake.length !== 0) {
        return { ok: false, reason: 'R-PULSE-KIND-UNMARKED-wake-stored', diff: `opAfterWake=${JSON.stringify(opAfterWake)}` };
      }
      const wakeOnlyCheck = verifyBeats({
        ledger: env.ledgerPath,
        window,
        mails: [{ id: 900 + ctx.seed, from: 'OP', to: 'OP', kind: 'info', body: `[pulse ${window}] ordinary wake` }],
        now,
      });
      if (wakeOnlyCheck.ok !== false || wakeOnlyCheck.beats.length !== 0) {
        return { ok: false, reason: 'R-PULSE-KIND-UNMARKED-wake-verified', diff: `wakeOnlyCheck=${JSON.stringify(wakeOnlyCheck)}` };
      }

      // 3. Documented self-beat (`OP -> OP --kind beat`) survives the parser and deduplicates retries to 1 beat.
      const selfTokens = renderSuggestedPostTokens(window, 'OP', `self seed-${ctx.seed}`);
      if (!selfTokens) {
        return { ok: false, reason: 'R-PULSE-KIND-UNMARKED-no-self-tokens', diff: 'renderSuggestedPostTokens returned null' };
      }
      await env.run(selfTokens.slice(1));
      await env.run(selfTokens.slice(1));
      const opBeats = env.list('OP');
      if (opBeats.length < 1 || opBeats[0]?.from !== 'OP' || opBeats[0]?.to !== 'OP' || opBeats[0]?.kind !== 'beat') {
        return { ok: false, reason: 'R-PULSE-KIND-UNMARKED-self-beat-missing', diff: `opBeats=${JSON.stringify(opBeats)}` };
      }
      const duplicated = [...tcMails, ...opBeats, { ...opBeats[0]!, id: opBeats[0]!.id + 1000 }];
      const dedupedCheck = verifyBeats({ ledger: env.ledgerPath, window, mails: duplicated, now });
      if (!dedupedCheck.ok || dedupedCheck.beats.length !== 1 || dedupedCheck.beats[0]?.to !== 'OP') {
        return { ok: false, reason: 'R-PULSE-KIND-UNMARKED-dedupe-failed', diff: `dedupedCheck=${JSON.stringify(dedupedCheck)}` };
      }
      const wrongWin = verifyBeats({ ledger: env.ledgerPath, window: nextWindow, mails: duplicated, now });
      if (wrongWin.ok !== false) {
        return { ok: false, reason: 'R-PULSE-KIND-UNMARKED-wrong-window', diff: `wrongWin=${JSON.stringify(wrongWin)}` };
      }

      return { ok: true };
    },
  },
];

export const simWorldScenarios = pulseKindScenarios;
