// AUTHORING-LLM-ACP — the goal author's LLM door: codex (role path) first, then the ACP fallbacks of
// graphs/policies/authoring-llm.yaml, each a text-only turn on the shared ACP hand runner (fake agy ACP server · LLM 0 · no network).
import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { llmPackView } from '../src/kit/resource-facts/llm-pack';
import { runAcpHandTurn, type AcpHandTurnOpts } from '../src/acp/acp-hand-runner';
import type { AcpBackendSpec } from '../src/acp/backend-registry';
import {
  authoringPermission, authoringPrompt, loadAuthoringPolicy, parseAuthoringPolicy, runAuthoringAcp, streamAuthoringLlm,
} from '../src/kit/authoring-llm';

const FAKE: AcpBackendSpec = {
  id: 'fake-agy-hand', label: 'fake agy acp (test only)', command: 'bun',
  args: [join(import.meta.dir, 'fixtures', 'fake-acp-hand-server.ts')], npmPackage: '', npmVersion: '', transport: 'acp',
};
// 근거: 내부 문서 `HAND-CONTRACT` §1d — the fake server answers at once; this only bounds a hung sim turn (ms).
const SIM_TURN_MS = 5_000;
// LLM-ROUTING-POLICY-PACK: the shipped authoring policy = graphs/policies/llm/uses.yaml author (authoring view)
const doc = llmPackView('authoring') as Record<string, unknown>;

describe('authoring-llm policy', () => {
  test('the shipped policy (TERRA-OP-ONLY 12-01 11:3x): no codex · claude opus (#41191) · agy gemini-4-carbon-high', () => {
    expect(loadAuthoringPolicy()).toEqual({
      primary: 'acp',
      fallback: [{ acpBackend: 'claude', model: 'opus' }, { acpBackend: 'agy', model: 'gemini-4-carbon-high' }],
      acpTimeoutSec: 600, paySampleMaxAgeMin: 30, forbid: ['glm', 'zai', 'z-ai', 'zhipu'],
    });
  });
  test('a GLM fallback, a missing model, or dropping glm from forbid is refused', () => {
    const tries = [
      { ...doc, authoring: { primary: 'codex', fallback: [{ acp_backend: 'agy', model: 'glm-' + '5.3' }], acp_timeout_sec: 600 } },
      { ...doc, authoring: { primary: 'codex', fallback: [{ acp_backend: 'agy' }], acp_timeout_sec: 600 } },
      { ...doc, forbid: ['zai'] },
      { ...doc, authoring: { primary: 'grok', fallback: [], acp_timeout_sec: 600 } },
    ].map((d) => { try { parseAuthoringPolicy(d); return 'accepted'; } catch (e) { return (e as Error).message; } });
    expect(tries).toEqual([
      'authoring-llm policy: invalid authoring.fallback[0] (forbidden)',
      'authoring-llm policy: invalid authoring.fallback[0].model (the ACP model is always explicit)',
      'authoring-llm policy: invalid forbid (glm must stay forbidden)',
      'authoring-llm policy: invalid authoring.primary (codex | acp)',
    ]);
  });
});

describe('authoring is text-only', () => {
  test('reads are allowed; writes, commands and unknown kinds are refused', () => {
    expect(authoringPermission({ title: 'File README.md', kind: 'read' }).decision).toBe('allow');
    expect(authoringPermission({ title: 'grep', kind: 'search' }).decision).toBe('allow');
    expect(authoringPermission({ title: 'Edit file', kind: 'edit' })).toEqual({ decision: 'deny', reason: 'authoring is text-only (kind=edit)' });
    expect(authoringPermission({ title: 'Run command', kind: 'execute', rawInput: { CommandLine: 'git status --short' } })).toEqual({ decision: 'deny', reason: 'authoring is text-only (kind=execute)' });
    expect(authoringPermission({ title: 'shell' })).toEqual({ decision: 'deny', reason: 'authoring is text-only (kind=unknown)' });
  });
  test('the prompt joins the messages and states a JSON response format', () => {
    expect(authoringPrompt([{ role: 'system', content: 'S' }, { role: 'user', content: 'U' }])).toBe('[system]\nS\n\nU');
    expect(authoringPrompt([{ role: 'user', content: 'U' }], { responseFormat: { type: 'json_schema', json_schema: { name: 'x', schema: { type: 'object' } } } } as never))
      .toBe('U\n\nReply with JSON only (no prose, no code fence) matching this JSON schema:\n{"type":"object"}');
  });
});

describe('ACP authoring turn on the fake agy server', () => {
  const run = (seed: string, extra: Partial<AcpHandTurnOpts> = {}) => (opts: AcpHandTurnOpts) =>
    runAcpHandTurn({ ...opts, spec: FAKE, env: { ACP_HAND_SEED: seed }, timeoutMs: SIM_TURN_MS, handshakeTimeoutMs: SIM_TURN_MS, ...extra });
  let cwd = '';
  const tempDir = () => { cwd = join(require('node:os').tmpdir(), `authoring-acp-test-${process.pid}-${Math.random().toString(36).slice(2)}`); require('node:fs').mkdirSync(cwd); return cwd; };

  test('a normal turn returns its text · the model the session offers is picked · the temp cwd is removed', async () => {
    const text = await runAuthoringAcp({ fallback: { acpBackend: 'agy', model: 'gemini-3.8-flash-low' }, prompt: '골 초안 한 줄', timeoutMs: SIM_TURN_MS },
      { runTurn: run('1'), spec: async () => FAKE, tempDir });
    expect(text).toBe('README 첫 줄은 브랜드 마크 이미지입니다.');
    expect(existsSync(cwd)).toBe(false);
  });
  test('a model the session lacks fails that backend (no silent default model)', async () => {
    const err = await runAuthoringAcp({ fallback: { acpBackend: 'agy', model: 'gemini-4-carbon-high' }, prompt: 'x', timeoutMs: SIM_TURN_MS },
      { runTurn: run('1'), spec: async () => FAKE, tempDir }).catch((e: Error) => e.message);
    expect(err).toBe('authoring-llm: agy session offers no model gemini-4-carbon-high');
  });
  test('both permission requests (rm and git status) are refused — text-only', async () => {
    const text = await runAuthoringAcp({ fallback: { acpBackend: 'agy', model: 'gemini-3.8-flash-low' }, prompt: 'x', timeoutMs: SIM_TURN_MS },
      { runTurn: run('2'), spec: async () => FAKE, tempDir });
    expect(text).toBe('rm={"outcome":"selected","optionId":"reject"} git={"outcome":"selected","optionId":"reject"}');
  });
  test('a quota failure throws with its class', async () => {
    const err = await runAuthoringAcp({ fallback: { acpBackend: 'agy', model: 'gemini-3.8-flash-low' }, prompt: 'x', timeoutMs: SIM_TURN_MS },
      { runTurn: run('3'), spec: async () => FAKE, tempDir }).catch((e: Error) => e.message);
    expect(err).toStartWith('authoring-llm: agy usage_limit: RESOURCE_EXHAUSTED');
  });
});

describe('streamAuthoringLlm', () => {
  const policy = () => ({ primary: 'codex' as const, fallback: [{ acpBackend: 'agy', model: 'm-agy' }, { acpBackend: 'claude', model: 'm-claude' }], acpTimeoutSec: 5, paySampleMaxAgeMin: 30, forbid: ['glm'] });
  const fakeTurn = (answers: Record<string, { ok: boolean; text?: string; message?: string }>) => {
    const seen: string[] = [];
    const runTurn = async (o: AcpHandTurnOpts) => {
      seen.push(`${o.spec.id}/${o.model}`);
      const a = answers[o.spec.id]!;
      return { ok: a.ok, text: a.text ?? '', allowed: 0, denied: 0, durationMs: 1, pickedModel: o.model ?? null,
        ...(a.ok ? {} : { failure: { class: 'usage_limit' as const, message: a.message ?? 'quota' } }) };
    };
    return { seen, runTurn };
  };
  const spec = async (id: string) => ({ ...FAKE, id });

  test('codex answers → no ACP turn', async () => {
    const t = fakeTurn({});
    const out = await streamAuthoringLlm('planning', [{ role: 'user', content: 'ask' }], () => {}, {}, { policy, spec, runTurn: t.runTurn, primary: async () => 'codex text' });
    expect([out, t.seen]).toEqual(['codex text', []]);
  });
  test('codex out → agy · agy at its limit → claude · the chunk callback gets the text', async () => {
    const t = fakeTurn({ agy: { ok: false, message: 'RESOURCE_EXHAUSTED' }, claude: { ok: true, text: 'claude text' } });
    const chunks: string[] = [];
    const out = await streamAuthoringLlm('planning', [{ role: 'user', content: 'ask' }], (_d, all) => chunks.push(all), {},
      { policy, spec, runTurn: t.runTurn, primary: async () => { throw new Error('fallback candidates exhausted'); } });
    expect([out, t.seen, chunks]).toEqual(['claude text', ['agy/m-agy', 'claude/m-claude'], ['claude text']]);
  });
  test('every fallback out → the last error · a caller abort → the primary error, no ACP turn', async () => {
    const t = fakeTurn({ agy: { ok: false, message: 'q1' }, claude: { ok: false, message: 'q2' } });
    const err = await streamAuthoringLlm('planning', [{ role: 'user', content: 'ask' }], () => {}, {},
      { policy, spec, runTurn: t.runTurn, primary: async () => { throw new Error('codex out'); } }).catch((e: Error) => e.message);
    expect(err).toBe('authoring-llm: claude usage_limit: q2');
    const ac = new AbortController(); ac.abort();
    const t2 = fakeTurn({});
    const err2 = await streamAuthoringLlm('planning', [{ role: 'user', content: 'ask' }], () => {}, { signal: ac.signal },
      { policy, spec, runTurn: t2.runTurn, primary: async () => { throw new Error('aborted'); } }).catch((e: Error) => e.message);
    expect([err2, t2.seen]).toEqual(['aborted', []]);
  });
});
