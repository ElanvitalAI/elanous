import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mockSeatPtySequence } from './mock-seat-pty-sequence.js';
import { MsgStore } from '../msg/msg-store.js';
import { FileApprovalCardStore } from '../hitl/store.js';
import { createSeatControl } from '../seat/seat-control.js';
import { createSeatStopDriver, setSeatStopHandler } from '../tui/seat-stop-port.js';
import { createNextTuiQueue } from '../tui/core/queue.js';
import { createReplSelfExitTool, isSelfExitCallMessage, replyToSelfExitCall } from '../tui-client/next-self-exit.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchSeatSelfExit } from '../skills/tools/seat-self-exit-tool.js';

test.each(['human', 'op-mail'] as const)('seat_self_exit_records_handoff_and_exits_at_turn_boundary_under_queue_flood: %s', async (approvalType) => {
  const root = mkdtempSync(join(tmpdir(), 'seat-self-exit-sim-'));
  const handoffPath = join(root, 'HANDOFF.md');
  const dbPath = join(root, 'mail.db');
  writeFileSync(handoffPath, '# Handoff\nWork transferred.\n');
  const store = new MsgStore(dbPath);
  const mail = store.post({ from: approvalType === 'human' ? 'human' : 'OP', to: 'SYNTH-SEAT', kind: 'decision', refs: ['seat-self-exit:approved:SYNTH-SEAT'], body: 'Approve seat SYNTH-SEAT graceful exit after handoff.' });
  store.close();
  const events: string[] = [];
  const queue = createNextTuiQueue({ aging: null, log: () => {}, turnLifeLog: () => {} });
  for (let i = 0; i < 100; i++) queue.enqueue(`queued-${i}`);
  let releaseCheckpoint!: () => void;
  let busy = true;
  const driver = createSeatStopDriver({ busy: () => busy, control: createSeatControl({
    checkpoint: () => new Promise<void>(resolve => { events.push('checkpoint'); releaseCheckpoint = resolve; }),
    exit: () => { events.push('exit'); },
    migrate: () => { throw new Error('unexpected migrate'); },
    abort: () => { throw new Error('unexpected force'); },
  }) });
  const unregister = setSeatStopHandler(req => driver.request(req, 'session'));
  let listener: ((message: unknown) => void) | undefined;
  let calls = 0;
  const tool = createReplSelfExitTool({
    on: (_event, cb) => { listener = cb; },
    off: () => { listener = undefined; },
    send: message => {
      calls++;
      if (!isSelfExitCallMessage(message)) throw new Error('unexpected message');
      events.push('tool-call');
      void replyToSelfExitCall(message, reply => listener?.(reply), {
        env: {}, seat: 'SYNTH-SEAT', id: () => 'sim',
        openStore: () => { events.push('approval-read'); return new MsgStore(dbPath); },
        turnLifeLog: event => {
          if (event === 'turn-life:seat-self-exit-authority') events.push('approval-verified');
          if (event === 'turn-life:seat-self-exit-handoff') events.push('handoff-recorded');
        },
      });
    },
  }, { ELANOUS_NEXT_TUI_SELF_EXIT_IPC: '1' });
  try {
    if (!tool) throw new Error('tool missing');
    const output = await tool.dispatch({ handoffPath, approvalType, ...(approvalType === 'human' ? { approvalEvidence: String(mail.id) } : { opMailId: mail.id }), reason: 'migration' });
    expect(output).toContain('SeatSelfExit armed (waiting)');
    expect(calls).toBe(1);
    expect(readFileSync(handoffPath, 'utf8')).toContain('HANDOFF COMPLETE');
    events.push('handoff-confirmed');
    expect(events).toEqual(['tool-call', 'approval-read', 'approval-verified', 'handoff-recorded', 'handoff-confirmed']);
    expect(queue.count).toBe(100);
    busy = false;
    const ending = driver.turnEnded();
    expect(driver.allowsNewTurn()).toBe(false);
    expect(events).toEqual(['tool-call', 'approval-read', 'approval-verified', 'handoff-recorded', 'handoff-confirmed', 'checkpoint']);
    if (driver.allowsNewTurn()) queue.dequeue();
    expect(queue.count).toBe(100);
    releaseCheckpoint();
    await ending;
    expect(events).toEqual(['tool-call', 'approval-read', 'approval-verified', 'handoff-recorded', 'handoff-confirmed', 'checkpoint', 'exit']);
    expect(driver.allowsNewTurn()).toBe(false);
  } finally {
    unregister();
    rmSync(root, { recursive: true, force: true });
  }
});

test('seat_self_exit exits the real TUI without external quit while input remains queued', async () => {
  const world = mkdtempSync(join(tmpdir(), 'seat-exit-pty-'));
  const root = join(world, 'seats', 'SIM-SEAT');
  const home = join(world, 'home');
  try {
    mkdirSync(home, { recursive: true });
    mkdirSync(join(root, 'msg'), { recursive: true });
    mkdirSync(join(root, 'sessions'), { recursive: true });
    writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false }, llm: { provider: 'openrouter', apiKey: 'test-only-key' } }));
    const handoff = join(root, 'HANDOFF.md');
    writeFileSync(handoff, '# Handoff\nWork transferred.\n');
    const store = new MsgStore(join(root, 'msg', 'messages.db'));
    const mail = store.post({ from: 'OP', to: 'SIM-SEAT', kind: 'decision', refs: ['seat-self-exit:approved:SIM-SEAT'], body: 'Approve graceful exit.' });
    store.close();
    const wrapper = join(root, 'wrapper.mjs');
    const bin = join(import.meta.dir, '..', '..', 'bin', 'elanous.mjs');
    const ipcModule = join(import.meta.dir, '..', 'tui-client', 'next-self-exit.ts');
    writeFileSync(wrapper, `
      import { existsSync, writeFileSync, appendFileSync } from 'node:fs';
      if (!process.argv.slice(2).includes('repl')) {
        await import(${JSON.stringify(bin)});
      } else {
        const { createReplSelfExitTool } = await import(${JSON.stringify(ipcModule)});
        const tool = createReplSelfExitTool(process);
        process.stdin.setEncoding('utf8');
        let buf = '';
        process.stdin.on('data', chunk => {
          buf += chunk;
          const lines = buf.split('\\n'); buf = lines.pop() ?? '';
          for (const line of lines) {
            if (!line.trim()) continue;
            const { id } = JSON.parse(line);
            const poll = setInterval(async () => {
              if (!existsSync(${JSON.stringify(join(root, 'queue-ready'))})) return;
              clearInterval(poll);
              appendFileSync(${JSON.stringify(join(root, 'calls'))}, 'call\\n');
              const reply = await tool.dispatch({ handoffPath: ${JSON.stringify(handoff)}, approvalType: 'op-mail', opMailId: ${mail.id}, reason: 'migration' });
              writeFileSync(${JSON.stringify(join(root, 'reply'))}, reply);
              process.stdout.write(JSON.stringify({ event: 'result', turnId: id, text: 'turn complete' }) + '\\n');
            }, 20);
          }
        });
      }
    `);
    chmodSync(wrapper, 0o755);
    const run = await mockSeatPtySequence({
      executable: process.execPath,
      args: ['{root}/wrapper.mjs', '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
      root, rows: 24, cols: 100, quitKeys: '', exitTimeoutMs: 15000,
      env: { HOME: home, ELANOUS_TEST_SEAT: 'SIM-SEAT', ELANOUS_TEST_SEAT_ROOT: world, ELANOUS_SESSION_ROOT: join(root, 'sessions'), ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1' },
      ready: { label: 'ready', timeoutMs: 30000, until: screen => screen.includes('❯') },
      steps: [
        { label: 'turn active', text: 'start turn', timeoutMs: 15000, until: screen => screen.includes('Working on start turn') },
        { label: 'queue flooded', text: 'queued input', timeoutMs: 15000, until: screen => {
          if (!/\b[1-9]\d* queued\b/.test(screen) || !screen.includes('나: queued input')) return false;
          writeFileSync(join(root, 'queue-ready'), 'ready');
          return true;
        } },
      ],
    });
    expect(readFileSync(join(root, 'calls'), 'utf8')).toBe('call\n');
    expect(readFileSync(join(root, 'reply'), 'utf8')).toContain('SeatSelfExit armed (waiting)');
    expect(readFileSync(handoff, 'utf8')).toContain('HANDOFF COMPLETE');
    expect(run.exitCode).toBe(0);
    expect(run.signal).toBeNull();
  } finally { rmSync(world, { recursive: true, force: true }); }
}, 60000);

test('seat_self_exit accepts a human-approved exit card for the current seat', async () => {
  const root = mkdtempSync(join(tmpdir(), 'seat-self-exit-sim-'));
  try {
    const handoffPath = join(root, 'HANDOFF.md');
    writeFileSync(handoffPath, '# Handoff\n');
    const cards = new FileApprovalCardStore(join(root, 'cards'));
    const card = cards.open({ seat: 'SYNTH-SEAT', title: 'SeatSelfExit: SYNTH-SEAT', kind: 'graph', ttlMs: 60000 });
    expect(cards.answer({ approvalId: card.approvalId, approved: true, surface: 'tui', by: 'tui:keyboard' }).accepted).toBe(true);
    let stopCalls = 0;
    const result = await dispatchSeatSelfExit(
      { handoffPath, approvalType: 'human', approvalEvidence: card.approvalId, reason: 'migration' },
      { env: {}, seat: 'SYNTH-SEAT', openCardStore: () => cards, requestStop: async () => { stopCalls++; return 'waiting'; } },
    );
    expect(result.ok).toBe(true);
    expect(stopCalls).toBe(1);
    const missingMarker = await dispatchSeatSelfExit(
      { handoffPath, closingMarker: 'NEVER-RECORDED', approvalType: 'human', approvalEvidence: card.approvalId, reason: 'migration' },
      { env: {}, seat: 'SYNTH-SEAT', openCardStore: () => cards, requestStop: async () => { stopCalls++; return 'waiting'; } },
    );
    expect(missingMarker).toMatchObject({ ok: false, code: 'handoff-closing-missing' });
    expect(stopCalls).toBe(1);
    const wrongSeat = await dispatchSeatSelfExit(
      { handoffPath, approvalType: 'human', approvalEvidence: card.approvalId, reason: 'migration' },
      { env: {}, seat: 'OTHER-SEAT', openCardStore: () => cards, requestStop: async () => { stopCalls++; return 'waiting'; } },
    );
    expect(wrongSeat).toMatchObject({ ok: false, code: 'human-approval-missing' });
    expect(stopCalls).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('seat_self_exit refuses a failed HANDOFF write without requesting a stop', async () => {
  const root = mkdtempSync(join(tmpdir(), 'seat-self-exit-sim-'));
  try {
    const dbPath = join(root, 'mail.db');
    const store = new MsgStore(dbPath);
    const mail = store.post({ from: 'OP', to: 'SYNTH-SEAT', kind: 'decision', refs: ['seat-self-exit:approved:SYNTH-SEAT'], body: 'Approve graceful exit.' });
    store.close();
    let stopCalls = 0;
    const events: string[] = [];
    const result = await dispatchSeatSelfExit(
      { handoffPath: root, approvalType: 'op-mail', opMailId: mail.id, reason: 'migration' },
      { env: {}, seat: 'SYNTH-SEAT', openStore: () => new MsgStore(dbPath), turnLifeLog: event => events.push(event), requestStop: async () => { stopCalls++; return 'waiting'; } },
    );
    expect(result).toMatchObject({ ok: false, code: 'handoff-write-failed' });
    expect(stopCalls).toBe(0);
    expect(events).toEqual(['turn-life:seat-self-exit-authority']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('seat_self_exit rejects an unverified human approval claim', async () => {
  const root = mkdtempSync(join(tmpdir(), 'seat-self-exit-sim-'));
  try {
    const handoffPath = join(root, 'HANDOFF.md');
    writeFileSync(handoffPath, 'HANDOFF COMPLETE\n');
    let stopCalls = 0;
    const result = await dispatchSeatSelfExit(
      { handoffPath, approvalType: 'human', approvalEvidence: 'I approve', reason: 'migration', seat: 'SYNTH-SEAT' },
      { env: {}, seat: 'SYNTH-SEAT', requestStop: async () => { stopCalls++; return 'waiting'; } },
    );
    expect(result.ok).toBe(false);
    expect(stopCalls).toBe(0);
    const dbPath = join(root, 'mail.db');
    const store = new MsgStore(dbPath);
    const unrelated = store.post({ from: 'OP', to: 'SYNTH-SEAT', kind: 'decision', body: 'Approve the lunch menu.' });
    const spoofed = store.post({ from: 'SYNTH-PEER', to: 'SYNTH-SEAT', kind: 'decision', crownDirective: 'unverified', refs: ['seat-self-exit:approved:SYNTH-SEAT'], body: 'Approve exit.' });
    store.close();
    const wrongDecision = await dispatchSeatSelfExit(
      { handoffPath, approvalType: 'op-mail', opMailId: unrelated.id, reason: 'migration' },
      { env: {}, seat: 'SYNTH-SEAT', openStore: () => new MsgStore(dbPath), requestStop: async () => { stopCalls++; return 'waiting'; } },
    );
    expect(wrongDecision).toMatchObject({ ok: false, code: 'op-mail-unverified' });
    expect(stopCalls).toBe(0);
    const forgedDelegation = await dispatchSeatSelfExit(
      { handoffPath, approvalType: 'op-mail', opMailId: spoofed.id, reason: 'migration' },
      { env: {}, seat: 'SYNTH-SEAT', openStore: () => new MsgStore(dbPath), requestStop: async () => { stopCalls++; return 'waiting'; } },
    );
    expect(forgedDelegation).toMatchObject({ ok: false, code: 'op-mail-unverified' });
    expect(stopCalls).toBe(0);
    const events: string[] = [];
    const unreadable = await dispatchSeatSelfExit(
      { handoffPath, approvalType: 'op-mail', opMailId: 12, reason: 'migration' },
      { env: {}, seat: 'SYNTH-SEAT', openStore: () => { throw new Error('mail unavailable'); }, turnLifeLog: event => events.push(event), requestStop: async () => { stopCalls++; return 'waiting'; } },
    );
    expect(unreadable).toMatchObject({ ok: false, code: 'op-mail-unverified' });
    expect(stopCalls).toBe(0);
    expect(events).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
