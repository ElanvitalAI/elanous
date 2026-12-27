import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runBrowserScript } from './browser-script.js';

async function withScript(source: string, check: (path: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'browser-script-'));
  try {
    const path = join(dir, 'script.ts');
    writeFileSync(path, source);
    await check(path);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('unawaited calls drain in order and share identity and the selected instance', async () => {
  await withScript('browser.open(); browser.snapshot();', async path => {
    const seen: Array<[string, Record<string, unknown>]> = [];
    const result = await runBrowserScript(path, ['open', 'snapshot'], async (verb, args) => {
      seen.push([verb, args]);
      await Promise.resolve();
      return { ok: true, instance: 'fixture-instance' };
    });
    expect(result.ok).toBe(true);
    expect(seen.map(([verb]) => verb)).toEqual(['open', 'snapshot']);
    expect(seen[1]![1]).toEqual({ runId: result.runId, actorId: result.actorId, instance: 'fixture-instance' });
  });
});

test('caught refusals and queued actions cannot resume a failed run', async () => {
  await withScript('try { await browser.open(); } catch {} browser.snapshot();', async path => {
    const calls: string[] = [];
    const result = await runBrowserScript(path, ['open', 'snapshot'], async verb => {
      calls.push(verb);
      return { ok: false, code: 'refused' };
    });
    expect(result.ok).toBe(false);
    expect(calls).toEqual(['open']);
    expect(result.results[0]!.result.code).toBe('refused');
  });
});

test('pending handoff stops and retains its result', async () => {
  await withScript('await browser.handoff(); await browser.snapshot();', async path => {
    const result = await runBrowserScript(path, ['handoff', 'snapshot'], async () =>
      ({ ok: true, handoff: { mode: 'handed-off' } }));
    expect(result.ok).toBe(false);
    expect(result.results.map(r => r.verb)).toEqual(['handoff']);
  });
});

test('unreadable scripts, syntax errors and unknown verbs return failure', async () => {
  for (const source of ['const =', 'await browser.unknown();']) {
    await withScript(source, async path => {
      let calls = 0;
      const invoke = async () => { calls++; return { ok: true }; };
      expect((await runBrowserScript(path, ['open'], invoke)).ok).toBe(false);
      expect((await runBrowserScript(path + '.missing', ['open'], invoke)).ok).toBe(false);
      expect(calls).toBe(0);
    });
  }
});

test('a step whose answer is late says what the script waits for, and a quick one says nothing', async () => {
  await withScript('await browser.open(); await browser.snapshot();', async path => {
    const said: string[] = [];
    const late = Promise.withResolvers<void>();
    const result = await runBrowserScript(path, ['open', 'snapshot'], async verb => {
      if (verb === 'open') await late.promise;
      return { ok: true };
    }, undefined, undefined, { afterMs: 5, say: text => { said.push(text); late.resolve(); } });
    expect(result.ok).toBe(true);
    expect(said).toEqual(['Waiting for the Elanous browser to finish: step 1 (open)']);
    const [open, snapshot] = result.results;
    expect(open!.ms > snapshot!.ms).toBe(true);
  });
});
