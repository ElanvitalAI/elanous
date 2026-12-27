import { expect, test } from 'bun:test';
import { loadSmartMergeGraphPolicy } from './live.js';
import { serverBrains } from './server-brains.js';

test('a relay stream that goes silent ends at the time limit, so the next brain is asked', async () => {
  const relay = Bun.serve({ port: 0, hostname: '127.0.0.1', idleTimeout: 0, fetch: () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"admitted":{}}\n')); } }), { headers: { 'content-type': 'application/x-ndjson' } }) });
  const before = process.env.ELANOUS_BRAIN_RELAY_TOKEN; process.env.ELANOUS_BRAIN_RELAY_TOKEN = 'key';
  try {
    const policy = loadSmartMergeGraphPolicy();
    const b = serverBrains({ ...policy, llm: { ...policy.llm, relayAnswerSec: 0.3 } }, undefined, { ELANOUS_BRAIN_RELAY_URL: `http://127.0.0.1:${relay.port}` });
    const t = Date.now();
    await expect(b.brain('door', ['src/a.ts'])!('src/a.ts', '<<<<<<< a\n1\n=======\n2\n>>>>>>> b\n', '/', '')).rejects.toThrow();
    expect(Date.now() - t).toBeLessThan(8_000);
  } finally { relay.stop(true); if (before === undefined) delete process.env.ELANOUS_BRAIN_RELAY_TOKEN; else process.env.ELANOUS_BRAIN_RELAY_TOKEN = before; }
}, 10_000);

test('the lost lines go to another brain than the one that answered, and a guarded file asks nobody', async () => {
  const before = process.env.ELANOUS_BRAIN_RELAY_TOKEN; process.env.ELANOUS_BRAIN_RELAY_TOKEN = 'key';
  const asked: string[] = []; let instead: string | undefined;
  const relay = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: async req => {
    const { backend } = await req.json() as { backend: string }; asked.push(backend);
    return new Response([{ admitted: { backend: instead ?? backend, ref: 'sim', waitedMs: 0 } }, { event: { type: 'text', delta: '1 STANDS line 3' } }, { done: {} }].map(f => JSON.stringify(f)).join('\n'), { headers: { 'content-type': 'application/x-ndjson' } });
  } });
  try {
    const policy = loadSmartMergeGraphPolicy(), [first, second] = policy.llm.relayBrains;
    const b = serverBrains(policy, undefined, { ELANOUS_BRAIN_RELAY_URL: `http://127.0.0.1:${relay.port}` });
    const ask = (path: string, solver: string) => b.namedLines({ path, solver, own: '@@ -1,1 +1,1 @@\n-a\n+b\n', main: '', solved: '' }, ['// one']);
    expect(await ask('src/a.ts', policy.llm.brains[0]!)).toBeNull();
    expect(await ask('src/a.ts', policy.llm.brains[1]!)).toBeNull();
    expect(asked).toEqual([second!, first!]);
    // CLASH-SAME-BRAIN-READS-IN-NEW-TALK: a full relay lets the solver's brain answer; it reads in a new conversation and the row says so
    instead = first;
    expect(await ask('src/a.ts', policy.llm.brains[0]!)).toBeNull();
    expect(b.notes().some(n => n.includes(`${first} read the lost lines in a new conversation, the same as the solver`))).toBe(true);
    asked.length = 0; instead = undefined;
    expect(await ask('src/vault/secrets.ts', policy.llm.brains[0]!)).toContain('guarded');
    expect(asked).toEqual([]);
  } finally { relay.stop(true); if (before === undefined) delete process.env.ELANOUS_BRAIN_RELAY_TOKEN; else process.env.ELANOUS_BRAIN_RELAY_TOKEN = before; }
});

test('a follow-up edit is asked of a brain that costs nothing, and a guarded file is never shown', async () => {
  const before = process.env.ELANOUS_BRAIN_RELAY_TOKEN; process.env.ELANOUS_BRAIN_RELAY_TOKEN = 'key';
  const asked: string[] = []; let shown = '';
  const relay = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: async req => {
    const raw = await req.text(), { backend } = JSON.parse(raw) as { backend: string }; asked.push(backend); shown = raw;
    return new Response([{ admitted: { backend, ref: 'sim', waitedMs: 0 } }, { event: { type: 'text', delta: JSON.stringify({ edits: [{ path: 'src/a.ts', find: 'one()', replace: 'await one()' }] }) } }, { done: {} }].map(f => JSON.stringify(f)).join('\n'), { headers: { 'content-type': 'application/x-ndjson' } });
  } });
  try {
    const policy = loadSmartMergeGraphPolicy();
    const b = serverBrains(policy, undefined, { ELANOUS_BRAIN_RELAY_URL: `http://127.0.0.1:${relay.port}` });
    const q = { pr: 7, error: 'src/a.ts(1,1): error', intent: '' }; // not-policy: fixture pull request number
    expect(await b.fixup({ ...q, files: { 'src/a.ts': 'const x = one();\n', 'src/vault/secrets.ts': 'const key = one();\n' } })).toEqual({ 'src/a.ts': 'const x = await one();\n' });
    expect(asked).toEqual([policy.llm.relayBrains[0]!]);
    expect(shown).not.toContain('const key');
    const part = (f: string, line: string) => `diff --git a/${f} b/${f}\n--- a/${f}\n+++ b/${f}\n@@ -1 +1 @@\n-old\n+${line}\n`;
    await b.fixup({ ...q, files: { 'src/a.ts': 'const x = one();\n' }, mainChange: part('src/one.ts', 'export const one = async () => 1;') + part('src/vault/secrets.ts', 'export const pin = 2;') + part('src/two.ts', 'export const two = 2;') });
    expect(shown).toContain('export const one = async () => 1;');
    expect(shown).toContain('export const two = 2;');
    expect(shown).not.toContain('export const pin = 2;');
    expect(shown).not.toContain('src/vault/secrets.ts');
    asked.length = 0;
    await expect(b.fixup({ ...q, files: { 'src/vault/secrets.ts': 'const key = one();\n' } })).rejects.toThrow('guarded');
    expect(asked).toEqual([]);
  } finally { relay.stop(true); if (before === undefined) delete process.env.ELANOUS_BRAIN_RELAY_TOKEN; else process.env.ELANOUS_BRAIN_RELAY_TOKEN = before; }
});
