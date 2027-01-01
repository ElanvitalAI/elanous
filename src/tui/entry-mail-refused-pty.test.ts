// The shipped screen receives real ledger mail while the person's draft holds its turn door.
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../msg/msg-store.js';
import { mockSeatPtySequence } from '../ux-sim/mock-seat-pty-sequence.js';

const bin = join(import.meta.dir, '../../bin/elanous.mjs');
const seat = 'SIM-TC';
const body = 'MAIL-REFUSED-PTY-BODY';

test('shipped screen holds an arriving mail while the start is refused, then starts it once', async () => {
  const base = mkdtempSync(join(tmpdir(), 'mail-refused-pty-'));
  const root = join(base, 'seats', seat);
  const home = join(base, 'home');
  mkdirSync(join(root, 'msg'), { recursive: true });
  const capture = join(root, 'provider.jsonl');
  const events = join(root, 'door.jsonl');
  const preload = join(root, 'observe.ts');
  const store = new MsgStore(join(root, 'msg', 'messages.db'));
  let mailId = 0;
  let beforeRelease = -1;
  let baseline = 0;
  const rows = (path: string): string[] => existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean) : [];
  try {
    mkdirSync(join(home, 'elanous-hq', 'seat-state', seat), { recursive: true });
    writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }));
    // Observe the real screen's diagnostic events without changing their behavior.
    writeFileSync(preload, `import { appendFileSync } from 'node:fs';\nimport { debug } from ${JSON.stringify(join(import.meta.dir, '../debug/log.js'))};\nconst original = debug.log.bind(debug);\ndebug.log = function(category, event, data, ...rest) { if (event === 'turn-life:door-hold' || category.includes('seat-mail')) appendFileSync(${JSON.stringify(events)}, JSON.stringify({event,data})+'\\n'); return original(category, event, data, ...rest); };\n`);
    const run = await mockSeatPtySequence({
      executable: process.execPath,
      args: ['--preload', preload, bin, '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
      root, rows: 30, cols: 110,
      env: { HOME: home, COORD_ID: seat, ELANOUS_CONFIG_DIR: root, ELANOUS_TEST_SEAT: seat, ELANOUS_TEST_SEAT_ROOT: base, ELANOUS_SESSION_ROOT: join(root, 'sessions'), ELANOUS_TEST_FAKE_LLM: '1',
        ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1', ELANOUS_TEST_FAKE_LLM_RESPONSE: 'MAIL-REFUSED-PTY-ANSWER', ELANOUS_TEST_FAKE_LLM_CAPTURE: capture },
      ready: { label: 'screen ready', until: s => s.includes('Enter send') },
      steps: [
        // Wait past the initial baseline poll so the posted mail is an arrival, not old mail.
        // source: src/tui/seat-mail-arrival.ts DEFAULT_SEAT_MAIL_POLL_MS.
        { label: 'baseline', timeoutMs: 30_000, until: () => { baseline ||= Date.now(); return Date.now() - baseline >= 16_000; } },
        { label: 'draft', text: 'person writing', enter: false, until: s => s.includes('person writing') },
        { label: 'mail refused', timeoutMs: 30_000, until: () => {
          if (!mailId) mailId = store.post({ from: 'OP', to: seat, body, intent: 'decision' }).id;
          const held = rows(events).some(line => { const e = JSON.parse(line); return e.data?.why === 'human-first'; });
          if (held) beforeRelease = rows(capture).filter(line => line.includes(body)).length;
          return held;
        } },
        { label: 'remove draft', keys: '\u0015', until: s => !s.includes('person writing') },
        { label: 'mail starts', timeoutMs: 45_000, until: () => rows(capture).some(line => line.includes(body) && line.includes(`msg:${mailId}`)) },
      ],
    });
    const held = rows(events).map(line => JSON.parse(line)).filter(e => e.data?.why === 'human-first');
    const starts = rows(capture).filter(line => line.includes(body) && line.includes(`msg:${mailId}`));
    expect(run.exitCode).toBe(0);
    expect(held.length).toBeGreaterThan(0);
    expect(beforeRelease).toBe(0);
    expect(starts).toHaveLength(1);
  } catch (error) { console.error('seat mail events:', rows(events).join('\n')); throw error; }
  finally { store.close(); rmSync(base, { recursive: true, force: true }); }
}, 120_000);
