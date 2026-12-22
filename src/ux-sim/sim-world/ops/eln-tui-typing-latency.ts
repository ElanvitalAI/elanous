import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Terminal } from '@xterm/headless';
import { bunSpawnPty } from '../../../pty-shell/bun-native-pty.js';
import { appendMessage, createSession, loadSession } from '../../../session/index.js';
import { stateDirSourceForChild } from '../../../agent/identity-env.js';
import type { SimWorldScenario } from '../types.js';

export function isTypingTurnActive(pid: number, exited: boolean, screen: string): boolean {
  if (exited || !screen.includes('esc to interrupt')) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

export function typingVerdict(checks: Record<string, boolean>) {
  const failed = Object.keys(checks).filter(name => !checks[name]).sort();
  return failed.length === 0
    ? { ok: true as const }
    : { ok: false as const, diff: JSON.stringify(failed), reason: 'typing latency requirements not met' };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELN-TUI-TYPING-LATENCY',
  title: 'Typing stays responsive during tool-heavy turns on OP-size history',
  async run(ctx) {
    const root = ctx.universeRoot;
    const sessions = join(root, 'sessions');
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false }, llm: { memoryJudge: { enabled: false, crossRecall: false } } }));
    const session = createSession({ source: 'tui', title: 'Typing latency OP history' }, sessions);
    for (let i = 0; i < 300; i++) {
      const content = Array.from({ length: 50 }, (_, n) => `HISTORY ${i}-${n} ${'X'.repeat(56)}`).join('\n');
      appendMessage(session.id, { role: i % 2 ? 'assistant' : 'user', content, ts: new Date().toISOString() }, sessions);
    }
    const loaded = loadSession(session.id, sessions);
    const historyLines = loaded?.messages.reduce((sum, message) => sum + (typeof message.content === 'string' ? message.content.split('\n').length : 0), 0) ?? 0;
    const fixture = join(root, 'fixture.txt');
    writeFileSync(fixture, 'TOOL-RESULT-MARKER\n'.repeat(100));
    const bin = resolve(import.meta.dir, '../../../../bin/elanous.mjs');
    const env = { PATH: process.env.PATH ?? '', HOME: root, LANG: 'C.UTF-8', TERM: 'xterm-256color', ELANOUS_SKIP_LOGIN_ENV: '1', ELANOUS_SESSION_ROOT: sessions, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(root), ELANOUS_UX_SIM_RUN_ID: 'typing-latency', ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1', ELANOUS_LLM_MODE: 'fake', ELANOUS_TEST_FAKE_LLM_RESPONSE: Array.from({ length: 2400 }, (_, i) => `STREAM-${i}`).join(' '), ELANOUS_TEST_FAKE_LLM_RESPONSE_RULES: JSON.stringify([{ when: 'Transcript to summarise:', text: 'Compacted summary.' }]), ELANOUS_TEST_FAKE_LLM_DELAY_MS: '350', ELANOUS_TEST_FAKE_LLM_DELAY_WHEN: 'RUN-TYPING', ELANOUS_TEST_FAKE_LLM_CHUNK_SIZE: '24', ELANOUS_TEST_FAKE_LLM_CHUNK_DELAY_MS: '40', ELANOUS_TEST_FAKE_LLM_TOOL_CALL: JSON.stringify({ when: 'RUN-TYPING', calls: Array.from({ length: 10 }, () => ({ name: 'Read', args: { file_path: fixture } })) }) };
    const terminal = new Terminal({ rows: 24, cols: 200, scrollback: 0, allowProposedApi: true });
    const pty = bunSpawnPty(process.execPath, [bin, `--test=${root}`, '--config-dir', root, '--test-state-dir', root, '--tui', 'next', '--resume', session.id], { cwd: root, cols: 200, rows: 24, env });
    const typed = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    const writes: number[] = [];
    const echoes: (number | undefined)[] = [];
    let pending = Promise.resolve();
    let screen = '';
    let exited = false;
    let activeAtLastEcho = false;
    pty.onExit(() => { exited = true; });
    pty.onData(chunk => {
      const at = performance.now();
      pending = pending.then(() => new Promise<void>(done => terminal.write(chunk, done))).then(() => {
        const b = terminal.buffer.active;
        screen = Array.from({ length: terminal.rows }, (_, row) => b.getLine(b.viewportY + row)?.translateToString(true) ?? '').join('\n');
        for (let i = 0; i < writes.length; i++) {
          if (echoes[i] === undefined && at >= writes[i]! && screen.includes(`❯ ${typed.slice(0, i + 1)}`)) {
            echoes[i] = at - writes[i]!;
            if (i === typed.length - 1) activeAtLastEcho = isTypingTurnActive(pty.pid, exited, screen);
          }
        }
      });
    });
    const wait = async (condition: () => boolean, label: string) => {
      const deadline = performance.now() + 30000;
      while (!condition()) {
        if (exited || performance.now() > deadline) throw new Error(`${label}: exited=${exited} screen=${screen.slice(-1500)}`);
        await Bun.sleep(50);
      }
    };
    try {
      await wait(() => screen.includes('❯ ') && screen.includes('Ctrl+Q'), 'ready');
      const historyVisible = screen.includes('HISTORY 299-');
      pty.write('RUN-TYPING\r');
      await wait(() => screen.includes('esc to interrupt'), 'turn');
      const startWall = Date.now();
      const start = performance.now();
      for (let i = 0; i < typed.length; i++) {
        const remaining = start + i * (1000 / 9) - performance.now();
        if (remaining > 0) await Bun.sleep(remaining);
        writes.push(performance.now());
        pty.write(typed[i]!);
      }
      const endWall = Date.now();
      await Bun.sleep(500);
      await pending;
      const activeAtEnd = activeAtLastEcho && !exited;
      pty.write('\x1b');
      await Bun.sleep(1000);
      pty.write('\x11');
      await Bun.sleep(500);
      const after = loadSession(session.id, sessions);
      const toolMessages = (after?.messages ?? []).filter(m => m.role === 'tool' && m.toolName === 'Read');
      const calls = toolMessages.length;
      const results = toolMessages.filter(m => typeof m.toolResult === 'string' && m.toolResult.includes('TOOL-RESULT-MARKER')).length;
      const callsDuringTyping = toolMessages.filter(m => Date.parse(m.ts) >= startWall && Date.parse(m.ts) <= endWall).length;
      const logPath = join(root, 'logs', 'logs.db');
      let logStalls = -1;
      if (existsSync(logPath)) {
        const db = new Database(logPath, { readonly: true });
        try { logStalls = (db.query("SELECT count(*) AS n FROM logs WHERE category = 'tui.loop-stall'").get() as { n: number }).n; } finally { db.close(); }
      }
      const diag = join(root, 'tui-loop-stall');
      const diagnosticStalls = existsSync(diag) ? readdirSync(diag).reduce((sum, name) => sum + (readFileSync(join(diag, name), 'utf8').match(/tui\.loop-stall/g)?.length ?? 0), 0) : 0;
      const samples = echoes.filter((n): n is number => n !== undefined).sort((a, b) => a - b);
      const p95 = samples[Math.ceil(samples.length * 0.95) - 1] ?? Infinity;
      const evidence = { historyLines, historyVisible, samples: samples.length, expectedSamples: typed.length, intervalMs: 1000 / 9, p95, calls, results, callsDuringTyping, logStalls, diagnosticStalls, activeAtEnd };
      writeFileSync(join(root, 'typing-diagnostics.json'), JSON.stringify({ ...evidence, samples: echoes, p95 }, null, 2));
      const checks = { history: historyLines >= 15000 && historyVisible, echoes: samples.length === typed.length, latency: p95 < 50, tools: calls >= 10 && results >= 10 && callsDuringTyping > 0, stalls: logStalls === 0 && diagnosticStalls === 0, activeAtEnd };
      ctx.recorder.event('typing.observed', checks);
      return typingVerdict(checks);
    } finally {
      if (!exited) pty.kill();
      terminal.dispose();
    }
  },
}];
