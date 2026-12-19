import { Database } from 'bun:sqlite';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mockSeatPtySequence } from './mock-seat-pty-sequence.js';

// Conversation volume: one five-minute slot per prompt. The exit-arm expiry uses real time.
const turns = 48;
const limitChars = 400_000; // chat.requestSize default for text requests
const hint = '한 번 더 누르면 나갑니다';
const done = (n: number) => (screen: string) => screen.includes('ACK-' + n + '!') && /Turn done|턴 완료|○ done/.test(screen);
// A deliberate repeat of the queued prompt must produce its own reply and session row.
const prompt = (n: number) => 'SOAK-' + (n === 3 ? 10 : n * 5) + '!';

interface Receipt {
  pid: number; session?: string; removed?: boolean; chars: number; sha256: string;
  marker?: string; turn: number; result: boolean; previous?: string; toolOK: boolean;
}
interface LogRow {
  sessionId: string; turnSessionId: string; turnId: string; tuiPid: number; source: string;
  reason: string; responded: boolean; queued: number; surface: string; provider: string;
  requestChars: number; requestSha256: string; compacted: boolean; beforeChars: number; afterChars: number;
}
interface Message { role: string; content: string; turn_id: string; replyFinal?: boolean }

function rows<T>(path: string): T[] {
  return readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line));
}

export async function runNextSoak(root: string, mutation: boolean, seed = 1) {
  const burst = seed % 2 ? 12 : 18;
  const capture = join(root, 'wire.jsonl');
  const preload = join(import.meta.dir, '../../test/fixtures/next-context-soak-preload.ts');
  // No shared Bun configuration: the CLI and its real fast-repl-child inherit this fresh cwd.
  writeFileSync(join(root, 'bunfig.toml'), 'preload = ' + JSON.stringify([preload]), { flag: 'wx' });
  writeFileSync(join(root, 'sample.txt'), 'SOAK-READ-OK', { flag: 'wx' });
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    onboarding: { completed: true }, errorReports: { enabled: false },
    llm: { provider: 'openai-codex', memoryJudge: { enabled: false, crossRecall: false } },
    chat: { autoCompact: { enabled: true, preserveLastN: 2 }, compact: { archiveEnabled: true } },
  }), { flag: 'wx' });
  const run = await mockSeatPtySequence({
    executable: process.execPath,
    args: [join(import.meta.dir, '../../bin/elanous.mjs'), '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
    root, rows: 24, cols: 110, artifactPath: join(root, 'frames.json'),
    env: {
      ELANOUS_SOAK_BURST: String(burst), ELANOUS_SOAK_MUTATION: mutation ? '1' : '0',
      ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
      ELANOUS_SESSION_ROOT: join(root, 'sessions'), ELANOUS_CONFIG_DIR: root,
    },
    ready: { label: 'boot', until: screen => screen.includes('❯') && /Ctrl\+Q (quit|종료)/.test(screen) },
    steps: [
      { label: 'empty', keys: '\r', until: '❯' },
      { label: 'arm', keys: '\x03', until: hint },
      { label: 'expiry', until: s => !s.includes(hint) && /○ idle|Turn idle/.test(s) },
      { label: 'rearm', keys: '\x03', until: hint },
      { label: 'first held', keys: prompt(1) + '\r', until: () =>
        existsSync(capture) && readFileSync(capture, 'utf8').includes('"marker":"SOAK-5!"') },
      { label: 'busy submit', keys: prompt(2) + '\r', until: s => /Steer 1|S1·Q0|1 queued/.test(s) },
      { label: 'panel', keys: '\x1b[A', until: 'steer · SOAK-10!' },
      { label: 'queue', keys: '\t', until: 'queued · SOAK-10!' },
      { label: 'release', keys: '\x1b', until: s => {
        if (s.includes('queued · SOAK-10!')) return false;
        writeFileSync(join(root, 'release'), '1');
        return true;
      } },
      { label: 'drained', until: done(2) },
      ...Array.from({ length: turns - 2 }, (_, i) => ({
        label: 'minute-' + (i + 3) * 5, keys: prompt(i + 3) + '\r', until: done(i + 3),
      })),
    ],
  });
  if (run.exitCode !== 0) throw Error('Next TUI exit ' + run.exitCode);
  const receipts = rows<Receipt>(capture);
  const { session, pid } = receipts[0]!;
  if (!session || receipts.filter(r => r.session).length !== 1 || receipts.some(r => r.pid !== pid)
    || receipts.filter(r => r.removed).length !== Number(mutation)) throw Error('Unexpected Next REPL or mutation count');
  const posts = receipts.filter(r => !r.session && !r.removed);
  const main = posts.filter(r => r.marker && !r.result);
  const followUps = posts.filter(r => r.result);
  const messages = rows<Message>(join(root, 'sessions', session + '.jsonl'));
  const users = messages.filter(r => r.role === 'user');
  const replies = messages.filter(r => r.replyFinal);
  const db = new Database(join(root, 'logs/logs.db'), { readonly: true });
  try {
    const events = (category: string, event: string): LogRow[] =>
      db.query<{ data: string }, [string, string]>('SELECT data FROM logs WHERE category=? AND event=? ORDER BY id')
        .all(category, event).map(row => JSON.parse(row.data));
    const starts = events('turn-life', 'turn-life:turn-start');
    const ends = events('turn-life', 'turn-life:turn-end');
    const frames = events('tui.local-chat', 'result-frame-accepted');
    const routes = events('llm.route-decision', 'local-chat-executed');
    const counts = [starts, ends, frames, routes, users, replies, main].map(list => list.length);
    if (counts.some(count => count !== turns) || new Set(users.map(r => r.turn_id)).size !== turns
      || new Set(frames.map(r => r.turnId)).size !== turns) throw Error('Expected 48 distinct Next turns, saw ' + counts);
    for (const [i, row] of main.entries()) {
      const n = i + 1;
      const route = routes[i]!;
      const end = ends[i]!;
      if (starts[i]!.turnSessionId !== session || end.turnSessionId !== session || frames[i]!.sessionId !== session
        || route.sessionId !== session || route.provider !== 'openai-codex' || route.surface !== 'tui-local'
        || end.reason !== 'completed' || !end.responded || row.turn !== n || row.marker !== prompt(n)
        || users[i]!.content !== prompt(n) || !replies[i]!.content.endsWith('ACK-' + n + '!')
        || replies[i]!.content.length < 12_000 || (i > 0 && row.previous !== 'ACK-' + i + '!')) {
        throw Error('Broken Next session or POST continuity at turn ' + n + ' ' + JSON.stringify(row));
      }
    }
    if (ends[0]!.queued !== 1 || starts[1]!.source !== 'queue-user' || ends[1]!.queued !== 0) {
      throw Error('Held turn did not drain the queued input exactly once');
    }
    if (followUps.length !== 2 || followUps.some((r, i) =>
      !r.toolOK || r.turn !== burst + 24 * i || r.marker !== prompt(r.turn))) throw Error('Missing real Read follow-up');

    // The standalone log sink also relays rows without a PID. Match the child originals only.
    const childEvents = (event: string) => events('llm.request', event).filter(r => r.tuiPid === pid);
    const sent = childEvents('request-size');
    if (sent.length !== posts.length || posts.some((r, i) => sent[i]!.requestChars !== r.chars
      || sent[i]!.requestSha256 !== r.sha256 || sent[i]!.provider !== 'openai-codex')) {
      throw Error('Provider and HTTP body receipts disagree: ' + sent.length + '/' + posts.length);
    }
    const measurements = childEvents('request-size-compact');
    const compacted = measurements.filter(r => r.compacted && r.beforeChars > limitChars && r.afterChars <= limitChars);
    const report = {
      seed, mutation, session, turns, simulatedMinutes: turns * 5, requests: posts.length,
      maxWireChars: Math.max(...posts.map(r => r.chars)), limitChars,
      overCap: posts.filter(r => r.chars > limitChars).length,
      firstOverMinute: (posts.find(r => r.chars > limitChars)?.turn ?? 0) * 5 || null,
      compactions: compacted.length, followUpChars: followUps.map(r => r.chars),
      beforeChars: compacted.map(r => r.beforeChars),
    };
    // Both modes use the same oracle. A mutation must reach the transport before it can demonstrate a breach.
    if (report.overCap) return { report, diff: 'Codex POST exceeded cap ' + JSON.stringify(report) };
    if (measurements.length !== turns + followUps.length || compacted.length !== followUps.length
      || followUps.some((r, i) => compacted[i]!.afterChars !== r.chars)) {
      return { report, diff: 'Missing live request compaction ' + JSON.stringify(report) };
    }
    return { report, diff: null };
  } finally {
    db.close();
  }
}
