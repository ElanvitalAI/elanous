// JEV-MEMORY-RECALL — Jev recall judge and the two modes (luna · jev) through the real buildMemoryInjectionLLM.
// Fake transports only (no real HTTP · no key file · temp memory root).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JevRequest, JevResponse } from '../decide/jev.js';
import { BUILTIN_JEV_SITES_FILE, jevSite, readJevSites, type JevDecideDeps } from '../kit/jev-decide/index.js';
import { buildMemoryInjectionLLM, saveMemory } from '../memory.js';
import { judgeRecallWithJev, memoryRecallAudience, memoryRecallMode, type RecallCandidate } from './recall-jev.js';

const table = readJevSites([BUILTIN_JEV_SITES_FILE]);
const site = jevSite('memory-recall', table);
const cands: RecallCandidate[] = [
  { id: 'aaaaaaaa-1111', type: 'feedback', name: 'land rule', description: 'landing goes through pr land' },
  { id: 'bbbbbbbb-2222', type: 'reference', name: 'ref repo', description: 'the reference repo for X' },
  { id: 'cccccccc-3333', type: 'user', name: 'tone', description: 'answer in Korean' },
];
const transport = (probabilities: Record<string, number>, seen?: JevRequest[]): JevDecideDeps => ({
  table,
  transport: async (req) => { seen?.push(req); return { model: 'jev-fake', answers: { useful: { type: 'choice', probabilities } } } as JevResponse; },
});

describe('judgeRecallWithJev', () => {
  test('one choice over m1..mN ⊕ none · picks p ≥ threshold (top maxSelect) · state redacted and bounded', async () => {
    const seen: JevRequest[] = [];
    const out = await judgeRecallWithJev({ message: 'how do I land? token=sk-abcdefghijklmnop', candidates: cands, audience: 'hq-seat' }, transport({ m1: 0.55, m2: 0.05, m3: 0.25, none: 0.15 }, seen));
    expect(out).toMatchObject({ ok: true, ids: ['aaaaaaaa-1111', 'cccccccc-3333'], top: 'aaaaaaaa', model: 'jev-fake' });
    const q = seen[0]!.questions.useful as { type: string; criteria: Record<string, unknown> };
    expect(q.type).toBe('choice');
    expect(Object.keys(q.criteria)).toEqual(['m1', 'm2', 'm3', 'none']);
    const sent = JSON.stringify(seen[0]!.state);
    expect(sent).not.toContain('sk-abcdefghijklmnop');
    expect(sent).toContain('UNTRUSTED RECALL STATE');
    expect(site.threshold).toBe(0.2);
  });

  test('none dominant → [] · unknown keys ignored · no usable answer → no-answer · cap = maxSelect', async () => {
    expect(await judgeRecallWithJev({ message: 'hi there friend', candidates: cands, audience: 'hq-seat' }, transport({ none: 0.9, m2: 0.1 }))).toMatchObject({ ok: true, ids: [], top: 'none' });
    expect(await judgeRecallWithJev({ message: 'x y', candidates: cands, audience: 'hq-seat' }, transport({ constructor: 0.9 }))).toMatchObject({ ok: false, reason: 'no-answer' });
    const capped = await judgeRecallWithJev({ message: 'x y', candidates: cands, audience: 'hq-seat', maxSelect: 1 }, transport({ m1: 0.4, m3: 0.45, none: 0.15 })); // 출처: #40589 synthetic judge probabilities (fixture data, not a bound)
    expect(capped).toMatchObject({ ok: true, ids: ['cccccccc-3333'] });
  });

  test('member memories never go to a remote endpoint (kit egress rule)', async () => {
    let calls = 0;
    const out = await judgeRecallWithJev({ message: 'x y', candidates: cands, audience: 'member' }, {
      table, peekEndpoint: () => 'https://api.typesafe.ai/v1/systemone', resolveAccess: () => ({ ok: false }),
      callJev: async () => { calls += 1; return { model: 'm', answers: {} }; },
    });
    expect(out).toMatchObject({ ok: false, reason: 'egress-not-allowed' });
    expect(calls).toBe(0);
  });

  test('audience: a seat process (env or seats/<X> cwd) is hq-seat · anything else is member', () => {
    expect(memoryRecallAudience({ ELANOUS_SEAT: 'TC' }, '/tmp')).toBe('hq-seat');
    expect(memoryRecallAudience({}, '/Users/x/elanous-hq/seats/OP')).toBe('hq-seat');
    expect(memoryRecallAudience({}, '/Users/x/projects/app')).toBe('member');
  });

  test('the switch is the YAML flag (built-in = jev) · luna → luna · anything else → jev', () => {
    expect(memoryRecallMode(site)).toBe('jev');
    expect(memoryRecallMode({ ...site, params: { mode: 'luna' } })).toBe('luna');
    expect(memoryRecallMode({ ...site, params: { mode: 'jev' } })).toBe('jev');
    expect(memoryRecallMode({ ...site, params: { mode: 'shadow' } })).toBe('jev');
    expect(memoryRecallMode({ ...site, params: {} })).toBe('jev');
    expect(memoryRecallMode({ ...site, params: { mode: 'garbage' } })).toBe('jev');
  });

  test('the shipped site carries no shadow promotion gate', () => {
    expect(site.params).toEqual({ mode: 'jev', maxSelect: 5 }); // 출처: 내부 문서 `LOOP-GRAPH-CORE` D30 — the shipped jev-sites.yaml memory-recall.params
  });
});

describe('buildMemoryInjectionLLM × mode (real memory root)', () => {
  function world() {
    const root = mkdtempSync(join(tmpdir(), 'recall-jev-world-'));
    const a = saveMemory({ name: 'Landing rule', description: 'landing goes through pr land only', body: 'Use pr land for every landing.', type: 'feedback' }, root);
    const b = saveMemory({ name: 'Korean replies', description: 'answer the owner in Korean', body: 'Always answer in Korean.', type: 'user' }, root);
    return { root, a, b };
  }
  const q = 'how should the landing of this pull request go';

  test('jev: luna is not called · Jev picks are injected', async () => {
    const { root, a } = world();
    let lunaCalls = 0;
    const judge = async () => { lunaCalls += 1; return '[]'; };
    const seen: JevRequest[] = [];
    const inj = await buildMemoryInjectionLLM(q, {
      judge,
      recallJev: { mode: 'jev', audience: 'hq-seat', deps: { table, logUsage: () => {}, log: () => {}, transport: async (req) => {
        seen.push(req);
        const rowsSent = (req.state as { candidates: Array<{ key: string; name: string }> }).candidates;
        const key = rowsSent.find((r) => r.name === 'Landing rule')!.key;
        return { model: 'jev-fake', answers: { useful: { type: 'choice', probabilities: { [key]: 0.9, none: 0.1 } } } };
      } } },
    }, root);
    expect(lunaCalls).toBe(0);
    expect(seen).toHaveLength(1);
    expect(inj.injectedIds).toContain(a.id);
  });

  test('jev: Jev failure → luna decides · luna failure too → keyword fallback', async () => {
    const { root, a, b } = world();
    let lunaCalls = 0;
    const down = { table, logUsage: () => {}, log: () => {}, transport: async (): Promise<JevResponse> => { throw new Error('Jev HTTP 503'); } };
    const viaLuna = await buildMemoryInjectionLLM(q, {
      judge: async () => { lunaCalls += 1; return `["${b.id.slice(0, 8)}"]`; },
      recallJev: { mode: 'jev', audience: 'hq-seat', deps: down },
    }, root);
    expect(lunaCalls).toBe(1);
    expect(viaLuna.injectedIds).toContain(b.id);
    expect(viaLuna.injectedIds).not.toContain(a.id);
    const viaKeyword = await buildMemoryInjectionLLM(q, {
      judge: async () => { lunaCalls += 1; throw new Error('luna down'); },
      recallJev: { mode: 'jev', audience: 'hq-seat', deps: down },
    }, root);
    expect(lunaCalls).toBe(2);
    expect(viaKeyword.injectedIds).toContain(a.id); // keyword fallback still finds the landing memory
  });

  test('luna: Jev is not asked', async () => {
    const { root } = world();
    let jevCalls = 0;
    await buildMemoryInjectionLLM(q, {
      judge: async () => '[]', recallJev: { mode: 'luna', audience: 'hq-seat', deps: { table, transport: async () => { jevCalls += 1; return { model: 'm', answers: {} }; } } },
    }, root);
    expect(jevCalls).toBe(0);
  });
});
