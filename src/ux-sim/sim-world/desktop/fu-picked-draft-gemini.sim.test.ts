import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './fu-picked-draft-gemini.js';

test('Gemini scene escapes the runner fake and restores its mode', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gemini-scene-'));
  const mode = process.env.ELANOUS_LLM_MODE;
  const fetch = globalThis.fetch;
  const key = process.env.GEMINI_API_KEY;
  const events: string[] = [];
  try {
    process.env.ELANOUS_LLM_MODE = 'fake';
    const ctx = { universeRoot: root, recorder: { event: (name: string) => events.push(name) } } as unknown as SimWorldScenarioContext;
    // not-policy: This module exports its single scene first.
    const outcome = await simWorldScenarios[0]!.run(ctx);
    expect(outcome).toEqual({ ok: true });
    expect(events).toContain('gemini.scripted');
    expect(process.env.ELANOUS_LLM_MODE).toBe('fake');
    expect(globalThis.fetch).toBe(fetch);
    expect(process.env.GEMINI_API_KEY).toBe(key);
  } finally {
    if (mode === undefined) delete process.env.ELANOUS_LLM_MODE; else process.env.ELANOUS_LLM_MODE = mode;
    rmSync(root, { recursive: true, force: true });
  }
});

test('Gemini scene can run twice without leaking its scripted endpoint', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gemini-scene-repeat-'));
  const mode = process.env.ELANOUS_LLM_MODE;
  const key = process.env.GEMINI_API_KEY;
  const fetch = globalThis.fetch;
  const events: string[] = [];
  try {
    process.env.ELANOUS_LLM_MODE = 'fake';
    const ctx = { universeRoot: root, recorder: { event: (name: string) => events.push(name) } } as unknown as SimWorldScenarioContext;
    const first = await simWorldScenarios[0]!.run(ctx);
    const second = await simWorldScenarios[0]!.run(ctx);
    expect(first).toEqual({ ok: true });
    expect(second).toEqual({ ok: true });
    expect(events.filter(name => name === 'gemini.scripted')).toHaveLength(2);
    expect(process.env.ELANOUS_LLM_MODE).toBe('fake');
    expect(process.env.GEMINI_API_KEY).toBe(key);
    expect(globalThis.fetch).toBe(fetch);
  } finally {
    if (mode === undefined) delete process.env.ELANOUS_LLM_MODE; else process.env.ELANOUS_LLM_MODE = mode;
    if (key === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = key;
    rmSync(root, { recursive: true, force: true });
  }
});

test('Gemini scene restores globals when recording is cut during the pull request checks', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gemini-scene-cut-'));
  const mode = process.env.ELANOUS_LLM_MODE;
  const key = process.env.GEMINI_API_KEY;
  const fetch = globalThis.fetch;
  try {
    process.env.ELANOUS_LLM_MODE = 'fake';
    const ctx = {
      universeRoot: root,
      recorder: { event: (name: string) => { if (name === 'check') throw new Error('recording cut'); } },
    } as unknown as SimWorldScenarioContext;
    let failure: unknown;
    try {
      await simWorldScenarios[0]!.run(ctx);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe('recording cut');
    expect(process.env.ELANOUS_LLM_MODE).toBe('fake');
    expect(process.env.GEMINI_API_KEY).toBe(key);
    expect(globalThis.fetch).toBe(fetch);
  } finally {
    if (mode === undefined) delete process.env.ELANOUS_LLM_MODE; else process.env.ELANOUS_LLM_MODE = mode;
    if (key === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = key;
    rmSync(root, { recursive: true, force: true });
  }
});

test('Merged Gemini scene executes both main and pull request checks', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gemini-scene-merged-'));
  const events: Array<{ name: string; data: any }> = [];
  try {
    const ctx = { universeRoot: root, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as unknown as SimWorldScenarioContext;
    const outcome = await simWorldScenarios[0]!.run(ctx);
    expect(outcome).toEqual({ ok: true });
    expect(events.map(event => event.name)).toEqual(['gemini.scripted', 'check']);
    expect(events[1]?.data.name).toBe('C1 C2 E1 E2');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Restacked Gemini scene keeps the real scripted brain path', () => {
  expect(simWorldScenarios[0]).toMatchObject({
    id: 'FU-PICKED-DRAFT-GEMINI',
    brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  });
});

test('Gemini scene runs again after a recording interruption', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gemini-scene-recover-'));
  const events: string[] = [];
  try {
    const interrupted = {
      universeRoot: root,
      recorder: { event: (name: string) => { if (name === 'check') throw new Error('recording cut'); } },
    } as unknown as SimWorldScenarioContext;
    await expect(simWorldScenarios[0]!.run(interrupted)).rejects.toThrow('recording cut');
    const recovered = {
      universeRoot: root,
      recorder: { event: (name: string) => events.push(name) },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(recovered)).toEqual({ ok: true });
    expect(events).toEqual(['gemini.scripted', 'check']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Gemini scene stops before pull request checks when main recording fails and can recover', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gemini-scene-main-cut-'));
  const events: string[] = [];
  try {
    const interrupted = {
      universeRoot: root,
      recorder: { event: (name: string) => { events.push(name); if (name === 'gemini.scripted') throw new Error('main recording cut'); } },
    } as unknown as SimWorldScenarioContext;
    await expect(simWorldScenarios[0]!.run(interrupted)).rejects.toThrow('main recording cut');
    expect(events).toEqual(['gemini.scripted']);
    const recovered = {
      universeRoot: root,
      recorder: { event: (name: string) => events.push(name) },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(recovered)).toEqual({ ok: true });
    expect(events).toEqual(['gemini.scripted', 'gemini.scripted', 'check']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Gemini scene serializes concurrent runs that share process globals', async () => {
  const roots = [
    mkdtempSync(join(tmpdir(), 'gemini-scene-concurrent-a-')),
    mkdtempSync(join(tmpdir(), 'gemini-scene-concurrent-b-')),
  ];
  try {
    const run = (root: string, seed: string) => simWorldScenarios[0]!.run({
      universeRoot: root,
      seed,
      recorder: { event: () => undefined },
    } as unknown as SimWorldScenarioContext);
    const outcomes = await Promise.all(roots.map((root, index) => run(root, `concurrent-${index}`)));
    expect(outcomes).toEqual([{ ok: true }, { ok: true }]);
  } finally {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  }
});
