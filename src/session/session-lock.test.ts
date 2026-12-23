// OP-LONG-SESSION-COMPACT-LOCK — cross-process per-session lock tests:
// - Timeout fails closed (never appends/rewrites after deadline; no proceedWhenBusy).
// - Bounded retry respects wall-clock deadline and never steals from a live holder on age alone.
// - Dead holder (SIGKILL / bare dead PID / expired corrupt lock) is cleaned up safely, including
//   under multi-process reclamation races.
// - Compaction and concurrent cross-process appends lose zero messages.

import { expect, spyOn, test } from 'bun:test';
import { spawn, type ChildProcess } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { CHAT_DEFAULTS } from '../user-config/chat.js';
import type { CompactProvider } from '../compact/provider.js';
import { debug } from '../debug/log.js';
import { compactSessionHistory } from './compact-session.js';
import {
  appendMessage,
  createSession,
  loadSession,
  onMessageAppended,
  rewriteSessionMessages,
  sessionFile,
  sessionLockPath,
  SessionLockTimeoutError,
  withSessionLock,
  withSessionLockDefaults,
} from './index.js';
import { acquireSessionLock } from './session-lock.js';

const indexModuleUrl = resolve(import.meta.dir, 'index.ts');
const lockModuleUrl = resolve(import.meta.dir, 'session-lock.ts');

interface HeldChild {
  child: ChildProcess;
  pid: number;
  releaseAndWait: () => Promise<number | null>;
  killAndWait: () => Promise<void>;
}

/** Spawn a real child process that acquires the per-session lock and holds it until signaled or SIGKILLed. */
async function spawnLockHolder(root: string, id: string): Promise<HeldChild> {
  const script = `
    const { acquireSessionLock } = await import(${JSON.stringify(lockModuleUrl)});
    const handle = acquireSessionLock(${JSON.stringify(id)}, ${JSON.stringify(root)});
    process.stdout.write('LOCKED\\n');
    await new Promise((done) => {
      process.stdin.resume();
      process.stdin.once('data', () => done(undefined));
      process.stdin.once('end', () => done(undefined));
    });
    handle.release();
  `;
  const child = spawn(process.execPath, ['-e', script], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr!.on('data', (chunk) => { stderr += String(chunk); });

  await new Promise<void>((ok, fail) => {
    let stdout = '';
    const onData = (chunk: Buffer) => {
      stdout += String(chunk);
      if (stdout.includes('LOCKED')) {
        child.stdout!.off('data', onData);
        ok();
      }
    };
    child.stdout!.on('data', onData);
    child.once('exit', (code) => {
      if (!stdout.includes('LOCKED')) fail(new Error(`holder exited early (${code}): ${stderr}`));
    });
  });

  const exited = new Promise<number | null>((done) => {
    child.once('exit', (code) => done(code));
  });

  return {
    child,
    pid: child.pid!,
    async releaseAndWait() {
      try { child.stdin!.write('go\n'); child.stdin!.end(); } catch { /* already closed */ }
      return exited;
    },
    async killAndWait() {
      try { child.kill('SIGKILL'); } catch { /* already dead */ }
      await exited;
    },
  };
}

/** Obtain a real PID that has already exited (guaranteed ESRCH). */
async function spawnExitedPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' });
  const pid = child.pid!;
  await new Promise<void>((done) => { child.once('exit', () => done()); });
  return pid;
}

function spawnAppender(root: string, id: string, tag: string, count: number): Promise<{ code: number | null; stderr: string }> {
  const script = `
    const { appendMessage } = await import(${JSON.stringify(indexModuleUrl)});
    for (let i = 0; i < ${count}; i++) {
      appendMessage(
        ${JSON.stringify(id)},
        { role: 'user', content: ${JSON.stringify(tag)} + '-' + i, ts: new Date().toISOString() },
        ${JSON.stringify(root)},
      );
    }
  `;
  return new Promise((done) => {
    const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    child.on('exit', (code) => done({ code, stderr }));
  });
}

test('timeout fails closed: live child holder blocks appendMessage, rewriteSessionMessages, and compactSessionHistory without touching the store', async () => {
  const root = mkdtempSync(join(tmpdir(), 'session-lock-timeout-'));
  let holder: HeldChild | null = null;
  let listenerFired = 0;
  const unsub = onMessageAppended(() => { listenerFired += 1; });
  try {
    const session = createSession({ title: 'lock-timeout' }, root);
    for (let i = 0; i < 4; i++) {
      appendMessage(session.id, {
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: `seed-row-${i} ${'s'.repeat(200)}`,
        ts: new Date().toISOString(),
        from: i % 2 === 0 ? { kind: 'system', seat: 'SYNTH' } : undefined,
      }, root);
    }
    const beforeRaw = readFileSync(sessionFile(session.id, root), 'utf-8');
    listenerFired = 0;

    holder = await spawnLockHolder(root, session.id);

    // Backdate lock file mtime by 1 hour — a live PID must NEVER be stolen on age alone.
    const lockFile = sessionLockPath(session.id, root);
    const oneHourAgo = new Date(Date.now() - 3_600_000);
    utimesSync(lockFile, oneHourAgo, oneHourAgo);

    const started = Date.now();
    expect(() => withSessionLockDefaults(
      { timeoutMs: 120, retryMs: 10, uninitializedStaleMs: 10 },
      () => appendMessage(
        session.id,
        { role: 'user', content: 'must-not-append', ts: new Date().toISOString() },
        root,
      ),
    )).toThrow(SessionLockTimeoutError);
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(90);
    expect(elapsed).toBeLessThan(3_000);

    // No bytes written, index untouched, listener not fired.
    expect(readFileSync(sessionFile(session.id, root), 'utf-8')).toBe(beforeRaw);
    expect(listenerFired).toBe(0);
    const afterAppendTimeout = loadSession(session.id, root)!;
    expect(afterAppendTimeout.messages).toHaveLength(4);
    expect(afterAppendTimeout.meta.messageCount).toBe(4);

    // rewriteSessionMessages also fails closed.
    expect(() => withSessionLockDefaults(
      { timeoutMs: 80, retryMs: 10 },
      () => rewriteSessionMessages(
        session.id,
        [{ role: 'user', content: 'must-not-rewrite', ts: new Date().toISOString() }],
        root,
        'test',
      ),
    )).toThrow(SessionLockTimeoutError);
    expect(readFileSync(sessionFile(session.id, root), 'utf-8')).toBe(beforeRaw);

    // compactSessionHistory also fails closed as lock-timeout without rewriting the store.
    const summarizer: CompactProvider = {
      summarize: async (args) => ({
        summary: 'synthetic summary',
        sourceMessageCount: args.messages.length,
      }),
      getContextWindow: () => 128_000,
      getAutoCompactThreshold: () => 0.85,
    };
    const compacted = await compactSessionHistory(session.id, {
      root,
      modelId: 'synth-model',
      config: { ...CHAT_DEFAULTS.autoCompact, preserveLastN: 1 },
      force: true,
      provider: summarizer,
      lockOpts: { timeoutMs: 80, retryMs: 10 },
    });
    expect(compacted.fired).toBe(false);
    expect(compacted.reason).toBe('lock-timeout');
    expect(readFileSync(sessionFile(session.id, root), 'utf-8')).toBe(beforeRaw);

    // After the live holder releases cleanly, appendMessage succeeds normally.
    expect(await holder.releaseAndWait()).toBe(0);
    holder = null;

    appendMessage(session.id, { role: 'user', content: 'after-release', ts: new Date().toISOString() }, root);
    const finalSession = loadSession(session.id, root)!;
    expect(finalSession.messages).toHaveLength(5);
    expect(finalSession.messages.at(-1)?.content).toBe('after-release');
    expect(finalSession.meta.messageCount).toBe(5);
    expect(existsSync(lockFile)).toBe(false);
  } finally {
    unsub();
    if (holder) await holder.killAndWait();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('dead holder (SIGKILL) is cleaned up immediately and concurrent reclaimers lose zero appends', async () => {
  const root = mkdtempSync(join(tmpdir(), 'session-lock-dead-holder-'));
  try {
    const session = createSession({ title: 'dead-holder' }, root);
    const holder = await spawnLockHolder(root, session.id);
    const lockFile = sessionLockPath(session.id, root);
    expect(existsSync(lockFile)).toBe(true);

    // Kill holder with SIGKILL so the lock file remains orphaned on disk.
    await holder.killAndWait();
    expect(existsSync(lockFile)).toBe(true);

    // Four processes race to reclaim the dead lock and append 10 rows each.
    const results = await Promise.all([0, 1, 2, 3].map((n) => spawnAppender(root, session.id, `p${n}`, 10)));
    for (const r of results) expect(r.stderr, r.stderr).toBe('');
    for (const r of results) expect(r.code).toBe(0);

    const loaded = loadSession(session.id, root)!;
    expect(loaded.messages).toHaveLength(40);
    expect(loaded.meta.messageCount).toBe(40);
    for (const n of [0, 1, 2, 3]) {
      for (let i = 0; i < 10; i++) {
        expect(loaded.messages.some((m) => m.content === `p${n}-${i}`)).toBe(true);
      }
    }

    // No orphaned lock, reclaim, acquisition staging, or tmp files remain.
    const leftovers = readdirSync(root).filter((f) => f.includes('.lock') || f.endsWith('.tmp') || f.endsWith('.acq'));
    expect(leftovers).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('bare-PID dead lock and expired corrupt lock are reclaimed, while fresh empty lock is respected', async () => {
  const root = mkdtempSync(join(tmpdir(), 'session-lock-corrupt-'));
  try {
    const session = createSession({ title: 'bare-and-corrupt' }, root);
    const lockFile = sessionLockPath(session.id, root);

    // 1. Bare dead PID (no token) is cleaned up even with timeoutMs=0.
    const deadPid = await spawnExitedPid();
    writeFileSync(lockFile, `${deadPid}\n`, 'utf-8');
    withSessionLockDefaults(
      { timeoutMs: 0 },
      () => appendMessage(session.id, { role: 'user', content: 'after-bare-dead', ts: new Date().toISOString() }, root),
    );
    expect(loadSession(session.id, root)!.messages.map((m) => m.content)).toEqual(['after-bare-dead']);
    expect(existsSync(lockFile)).toBe(false);

    // 2. Fresh empty (unparseable) lock is NOT stolen before uninitializedStaleMs.
    writeFileSync(lockFile, '', 'utf-8');
    expect(() => withSessionLockDefaults(
      { timeoutMs: 60, retryMs: 10, uninitializedStaleMs: 60_000 },
      () => appendMessage(
        session.id,
        { role: 'user', content: 'must-wait-for-fresh-empty', ts: new Date().toISOString() },
        root,
      ),
    )).toThrow(SessionLockTimeoutError);
    expect(loadSession(session.id, root)!.messages).toHaveLength(1);

    // 3. Once the empty lock exceeds uninitializedStaleMs, it is reclaimed cleanly.
    const oldTime = new Date(Date.now() - 5_000);
    utimesSync(lockFile, oldTime, oldTime);
    withSessionLockDefaults(
      { timeoutMs: 200, retryMs: 10, uninitializedStaleMs: 100 },
      () => appendMessage(
        session.id,
        { role: 'user', content: 'after-expired-empty', ts: new Date().toISOString() },
        root,
      ),
    );
    expect(loadSession(session.id, root)!.messages.map((m) => m.content)).toEqual(['after-bare-dead', 'after-expired-empty']);
    expect(existsSync(lockFile)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('cross-process appends concurrent with async compaction are never lost', async () => {
  const root = mkdtempSync(join(tmpdir(), 'session-lock-compact-race-'));
  try {
    const session = createSession({ title: 'compact-race' }, root);
    for (let i = 0; i < 6; i++) {
      appendMessage(session.id, {
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: `history-turn-${i} ${'a'.repeat(400)}`,
        ts: new Date().toISOString(),
        from: i % 2 === 0 ? { kind: 'system', seat: 'SYNTH' } : undefined,
      }, root);
    }

    let childPromise: Promise<{ code: number | null; stderr: string }> | null = null;
    const summarizer: CompactProvider = {
      summarize: async (args) => {
        // Launch cross-process appenders while summarization is in flight and overlaps rewrite.
        childPromise = Promise.all([
          spawnAppender(root, session.id, 'concurrent-a', 15),
          spawnAppender(root, session.id, 'concurrent-b', 15),
        ]).then((rows) => {
          const bad = rows.find((r) => r.code !== 0 || r.stderr !== '');
          return bad ?? { code: 0, stderr: '' };
        });
        await new Promise((r) => setTimeout(r, 80));
        return {
          summary: 'compacted summary',
          sourceMessageCount: args.messages.length,
        };
      },
      getContextWindow: () => 128_000,
      getAutoCompactThreshold: () => 0.85,
    };

    const result = await compactSessionHistory(session.id, {
      root,
      modelId: 'synth-model',
      config: { ...CHAT_DEFAULTS.autoCompact, preserveLastN: 2 },
      force: true,
      provider: summarizer,
    });
    expect(result.fired).toBe(true);
    const childResult = await childPromise!;
    expect(childResult.stderr, childResult.stderr).toBe('');
    expect(childResult.code).toBe(0);

    const loaded = loadSession(session.id, root)!;
    expect(loaded.meta.messageCount).toBe(loaded.messages.length);
    for (const tag of ['concurrent-a', 'concurrent-b']) {
      for (let i = 0; i < 15; i++) {
        expect(loaded.messages.some((m) => m.content === `${tag}-${i}`)).toBe(true);
      }
    }
    const leftovers = readdirSync(root).filter((f) => f.includes('.lock') || f.endsWith('.tmp') || f.endsWith('.acq'));
    expect(leftovers).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('same-process withSessionLock re-entry does not deadlock and releases only on outermost exit', () => {
  const root = mkdtempSync(join(tmpdir(), 'session-lock-reenter-'));
  try {
    const session = createSession({ title: 'reenter' }, root);
    const lockFile = sessionLockPath(session.id, root);

    withSessionLock(session.id, root, () => {
      expect(existsSync(lockFile)).toBe(true);
      withSessionLock(session.id, root, () => {
        appendMessage(session.id, { role: 'user', content: 'nested', ts: new Date().toISOString() }, root);
        expect(existsSync(lockFile)).toBe(true);
      });
      // Still held after inner frame returns.
      expect(existsSync(lockFile)).toBe(true);
    });
    expect(existsSync(lockFile)).toBe(false);
    expect(loadSession(session.id, root)!.messages.map((m) => m.content)).toEqual(['nested']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('structural guard: session-lock and session index code have no proceedWhenBusy fallback', () => {
  for (const file of [lockModuleUrl, indexModuleUrl]) {
    const codeLines = readFileSync(file, 'utf-8')
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('//') && !line.trimStart().startsWith('*'));
    expect(codeLines.join('\n')).not.toMatch(/\bproceedWhenBusy\b/);
  }
});

// SESSION-LOCK-OWN-LEAK: a removal that fails once (here: the folder refuses deletes) must not block this process for good.
test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a lock whose removal failed is freed by the next acquire, and only by its own token', () => {
  const root = mkdtempSync(join(tmpdir(), 'session-lock-own-leak-'));
  const warned: unknown[] = [];
  const spy = spyOn(debug, 'log').mockImplementation((...args: unknown[]) => { if (args[0] === 'session.lock') warned.push(args); });
  try {
    const session = createSession({ title: 'own-leak' }, root);
    const lockFile = sessionLockPath(session.id, root);
    const handle = acquireSessionLock(session.id, root);
    chmodSync(root, 0o500);
    handle.release();
    chmodSync(root, 0o700);
    expect(existsSync(lockFile)).toBe(true); // the leak is real: our own live pid stays in the file

    withSessionLockDefaults({ timeoutMs: 200, retryMs: 10 }, () =>
      appendMessage(session.id, { role: 'assistant', content: 'saved', ts: new Date().toISOString() }, root));
    expect(loadSession(session.id, root)!.messages.map((m) => m.content)).toEqual(['saved']);
    expect(existsSync(lockFile)).toBe(false);

    expect(warned).toEqual([['session.lock', 'remove-failed', { path: lockFile, stage: 'release', code: 'EACCES' }, { level: 'warn' }]]);

    // The same pid with a token we did not abandon is another holder (a worker thread): never taken, also while a leaked token of
    // ours is still on record.
    const again = acquireSessionLock(session.id, root);
    chmodSync(root, 0o500);
    again.release();
    chmodSync(root, 0o700);
    expect(existsSync(lockFile)).toBe(true);
    writeFileSync(lockFile, `${process.pid}:someone-else\n`, 'utf-8');
    expect(() => acquireSessionLock(session.id, root, { timeoutMs: 60, retryMs: 10 })).toThrow('timed out after 60ms');
    expect(readFileSync(lockFile, 'utf-8')).toBe(`${process.pid}:someone-else\n`);
  } finally {
    chmodSync(root, 0o700);
    spy.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a reclaim guard whose removal failed is freed by the next acquire, and only by its own token', () => {
  const root = mkdtempSync(join(tmpdir(), 'session-lock-guard-leak-'));
  const warned: unknown[] = [];
  const spy = spyOn(debug, 'log').mockImplementation((...args: unknown[]) => { if (args[0] === 'session.lock') warned.push(args[2]); });
  const deadPid = Bun.spawnSync(['true']).pid;
  const kill = process.kill.bind(process);
  let looks = 0;
  // The second look at the dead holder comes after our guard is published: from there the folder refuses both removals.
  const look = spyOn(process, 'kill').mockImplementation((pid, signal) => {
    if (pid === deadPid && ++looks === 2) chmodSync(root, 0o500);
    return kill(pid, signal as number);
  });
  try {
    const lockFile = sessionLockPath('guard-leak', root);
    const guard = `${lockFile}.reclaim.tok-gone`;
    writeFileSync(lockFile, `${deadPid}:gone\n`, 'utf-8');
    expect(() => acquireSessionLock('guard-leak', root, { timeoutMs: 0, retryMs: 10 })).toThrow();
    chmodSync(root, 0o700);
    expect(readFileSync(lockFile, 'utf-8')).toBe(`${deadPid}:gone\n`);
    const leaked = readFileSync(guard, 'utf-8');
    expect(leaked.startsWith(`${process.pid}:`)).toBe(true); // both removals failed: the guard names our own live pid
    expect(warned).toEqual([
      { path: lockFile, stage: 'dead-holder', code: 'EACCES' },
      { path: guard, stage: 'release', code: 'EACCES' },
    ]);

    // Another holder's guard under the same pid is kept.
    writeFileSync(guard, `${process.pid}:someone-else\n`, 'utf-8');
    expect(() => acquireSessionLock('guard-leak', root, { timeoutMs: 60, retryMs: 10 })).toThrow('timed out after 60ms');
    expect(readFileSync(guard, 'utf-8')).toBe(`${process.pid}:someone-else\n`);

    writeFileSync(guard, leaked, 'utf-8');
    const handle = acquireSessionLock('guard-leak', root, { timeoutMs: 200, retryMs: 10 });
    expect(readFileSync(lockFile, 'utf-8').startsWith(`${process.pid}:`)).toBe(true);
    expect(existsSync(guard)).toBe(false);
    handle.release();
    expect(existsSync(lockFile)).toBe(false);
  } finally {
    chmodSync(root, 0o700);
    look.mockRestore();
    spy.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a program replaced in place (execve, same pid) frees the lock its earlier image held; a lock of this image stays', () => {
  const root = mkdtempSync(join(tmpdir(), 'session-lock-image-')), lock = join(root, 's.jsonl.lock');
  try {
    const script = join(root, 'image.ts');
    writeFileSync(script, `
      import { readFileSync, writeFileSync } from 'node:fs';
      import { acquireSessionLock } from ${JSON.stringify(resolve(import.meta.dir, 'session-lock.ts'))};
      const SHORT = { timeoutMs: Number(process.argv[2]) }; // a free lock takes one try: this is only how long the refusal takes
      if (!process.env.IMAGE_2) {
        acquireSessionLock('s', ${JSON.stringify(root)});
        process.execve(process.execPath, [process.execPath, ...process.argv.slice(1)], { ...process.env, IMAGE_2: String(process.pid) });
      }
      const before = readFileSync(${JSON.stringify(lock)}, 'utf8').split(':')[0], h = acquireSessionLock('s', ${JSON.stringify(root)}, SHORT);
      h.release();
      writeFileSync(${JSON.stringify(lock)}, process.pid + ':of-this-image\\n');
      let busy = false; try { acquireSessionLock('s', ${JSON.stringify(root)}, SHORT); } catch { busy = true; }
      console.log(JSON.stringify({ same: before === process.env.IMAGE_2 && before === String(process.pid), busy }));`);
    const ran = Bun.spawnSync([process.execPath, script, '300']);
    expect(JSON.parse(ran.stdout.toString() || ran.stderr.toString())).toEqual({ same: true, busy: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
