// SIGNAL-TICK-EXTERNAL-RECEPTORS sim — fake adapters only (no network): seed policy loads · dedupe · per-run cap ·
// budget cap · privacy refusal · routing · no invented URL · adapter failure → SLO breach → «unmeasured» · perception freshness.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { judgeTick, loadPolicy, parseFeed, pluck, readLedger, readPerception, tick, type Adapter, type JudgeDecl, type JudgeLlm, type ReceptorPolicy } from './index.js';

const SEED = join(import.meta.dir, '../../../graphs/policies/signal-receptors.yaml');
const T0 = new Date('2026-12-09T10:00:00Z');
const at = (min: number): Date => new Date(T0.getTime() + min * 60_000);

const policy = (over: Partial<ReceptorPolicy> = {}): ReceptorPolicy => ({
  schema: 'signal-receptors/1', ledger: 'signals/external.jsonl', budget: { total_credits_per_day: 5 },
  // 출처: 내부 문서 `WORLD-GUIDE` — sim fixture values (cap 2 forces the per-run cap path · SLO 60 the breach path)
  defaults: { lookback_h: 72, max_new_per_run: 2, freshness_slo_min: 60 },
  adapters: { fake: { kind: 'fake' }, paid: { kind: 'paid', credits_per_call: 2 } },
  receptors: [
    { id: 'tool', kind: 'external', topic: 'toolchain', routes: ['TC', 'GUARDIAN'], cadence_min: 30, freshness_slo_min: 60,
      sources: [{ adapter: 'fake', entity: 'agy', url: 'x' }],
      severity: [{ match: '(?i)permission|breaking', level: 'high' }, { match: '.', level: 'info' }] },
    { id: 'macro', kind: 'external', topic: 'macro', routes: ['invest'], cadence_min: 1, credits_per_day: 4,
      sources: [{ adapter: 'paid', entity: 'macro', query: 'rates headlines' }], severity: [{ match: '.', level: 'info' }] },
  ],
  ...over,
});

const items = [
  { url: 'https://example.test/r/1.5.27', title: 'agy 1.5.27', text: 'Changed permission preset format', published: '2026-12-09T08:00:00Z', id: 'r1527' },
  { url: 'https://example.test/r/1.5.26', title: 'agy 1.5.26', text: 'Fixed a typo', published: '2026-12-08T08:00:00Z', id: 'r1526' },
  { url: 'https://example.test/r/1.5.25', title: 'agy 1.5.25', text: 'Faster startup', published: '2026-12-07T08:00:00Z', id: 'r1525' },
  { url: 'https://example.test/r/old', title: 'agy 1.0', text: 'ancient', published: '2026-10-01T00:00:00Z', id: 'r10' },
];
let fakeUp = true;
const fake: Adapter = async () => (fakeUp ? { ok: true, items, credits: 0 } : { ok: false, items: [], credits: 0, error: 'http 503' });
const paid: Adapter = async () => ({ ok: true, items: [{ url: 'https://news.test/a', title: 'Fed holds', text: 'rates unchanged', published: null }], credits: 2 });

describe('signal receptors (sim · fake adapters)', () => {
  test('seed policy loads: 3 receptors · every receptor routed · omni-crawl is a cli-json instance', () => {
    const p = loadPolicy(SEED);
    expect(p.receptors.map(r => r.id)).toEqual(['toolchain-releases', 'provider-status', 'market-macro']);
    expect(p.adapters['omni-crawl']!.kind).toBe('cli-json');
    // 출처: 내부 문서 `WORLD-GUIDE` — a receptor with no route is an orphan (loadPolicy refuses it)
    expect(p.receptors.every(r => r.routes.length > 0)).toBe(true);
    expect(p.receptors.find(r => r.id === 'toolchain-releases')!.routes).toContain('TC');
  });

  test('extract · severity · per-run cap (high first) · lookback · dedupe across runs · routing', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sigrx-'));
    fakeUp = true;
    const r1 = await tick({ stateRoot: root, policy: policy(), now: T0, adapters: { fake, paid }, only: 'tool' });
    expect(r1.signals.map(s => s.severity)).toEqual(['high', 'info']); // cap 2 · old item dropped by lookback
    expect(r1.signals[0]!.evidence_url).toBe('https://example.test/r/1.5.27');
    expect(r1.signals[0]!.routes).toEqual(['TC', 'GUARDIAN']);
    const r2 = await tick({ stateRoot: root, policy: policy(), now: at(31), adapters: { fake, paid }, only: 'tool' });
    expect(r2.signals.map(s => s.entity + ':' + s.change.slice(0, 10))).toEqual(['agy:agy 1.5.25']); // the capped remainder, once
    const r3 = await tick({ stateRoot: root, policy: policy(), now: at(62), adapters: { fake, paid }, only: 'tool' });
    expect(r3.signals).toEqual([]);
    const tc = readPerception({ stateRoot: root, policy: policy(), route: 'TC', now: at(62) });
    expect(tc.signals.length).toBe(3);
    expect(tc.freshness[0]!.stale).toBe(false);
    expect(readPerception({ stateRoot: root, policy: policy(), route: 'invest', now: at(62) }).signals).toEqual([]);
  });

  test('exclude: pre-release titles never become signals', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sigrx-'));
    const pre: Adapter = async () => ({ ok: true, items: [{ url: 'https://x.test/a', title: '0.177.0-alpha.1', text: 'permission', published: null }], credits: 0 });
    const p = policy({ receptors: [{ ...policy().receptors[0]!, exclude: '(?i)-(alpha|beta|rc)\\b' }] });
    expect((await tick({ stateRoot: root, policy: p, now: T0, adapters: { fake: pre, paid }, only: 'tool' })).signals).toEqual([]);
  });

  test('cadence: not due → skipped', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sigrx-'));
    await tick({ stateRoot: root, policy: policy(), now: T0, adapters: { fake, paid }, only: 'tool' });
    expect((await tick({ stateRoot: root, policy: policy(), now: at(5), adapters: { fake, paid }, only: 'tool' })).skipped).toEqual(['tool']);
  });

  test('budget cap: receptor 4/day → third call capped (budget-capped row · no spend)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sigrx-'));
    const a = await tick({ stateRoot: root, policy: policy(), now: T0, adapters: { fake, paid }, only: 'macro' });
    const b = await tick({ stateRoot: root, policy: policy(), now: at(2), adapters: { fake, paid }, only: 'macro' });
    const c = await tick({ stateRoot: root, policy: policy(), now: at(4), adapters: { fake, paid }, only: 'macro' });
    expect([a.credits, b.credits, c.credits]).toEqual([2, 2, 0]);
    expect(c.notes[0]!.t).toBe('budget-capped');
    expect(b.signals).toEqual([]); // same url = deduped
  });

  test('privacy: a query naming a denylisted customer never runs', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sigrx-'));
    const p = policy();
    const r = await tick({ stateRoot: root, policy: p, now: T0, adapters: { fake, paid }, only: 'macro', denylist: ['rates'] });
    expect(r.ran).toEqual([]);
    expect(r.notes[0]).toMatchObject({ t: 'refused', receptor: 'macro' });
  });

  test('no invented URL: an item whose url is not http(s) never becomes evidence', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sigrx-'));
    const bad: Adapter = async () => ({ ok: true, items: [{ url: 'javascript:alert(1)', title: 'x', text: 'permission', published: null }], credits: 0 });
    expect((await tick({ stateRoot: root, policy: policy(), now: T0, adapters: { fake: bad, paid }, only: 'tool' })).signals).toEqual([]);
  });

  test('freshness breach: adapter down past SLO → one «unmeasured» signal to owner ⊕ GUARDIAN per window', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sigrx-'));
    fakeUp = true;
    await tick({ stateRoot: root, policy: policy(), now: T0, adapters: { fake, paid }, only: 'tool' });
    fakeUp = false;
    expect((await tick({ stateRoot: root, policy: policy(), now: at(40), adapters: { fake, paid }, only: 'tool' })).unmeasured).toEqual([]);
    const late = await tick({ stateRoot: root, policy: policy(), now: at(75), adapters: { fake, paid }, only: 'tool' });
    expect(late.unmeasured).toEqual(['tool']);
    const u = late.signals.find(s => s.entity === 'receptor')!;
    expect(u).toMatchObject({ severity: 'warn', evidence_url: null });
    expect(u.change).toContain('http 503');
    expect((await tick({ stateRoot: root, policy: policy(), now: at(76), adapters: { fake, paid }, only: 'tool', force: true })).unmeasured).toEqual([]);
    expect(readPerception({ stateRoot: root, policy: policy(), route: 'TC', now: at(76) }).freshness[0]!.stale).toBe(true);
    fakeUp = true;
    expect(readLedger(join(root, 'signals/external.jsonl')).filter(r => r.t === 'run').length).toBe(4);
  });

  test('parseFeed: atom (GitHub releases) and rss items · pluck over omni-crawl shape', () => {
    const atom = `<feed><entry><id>tag:github.com,2008:Repository/1/v1.5.27</id><updated>2026-12-08T01:00:00Z</updated>
      <link rel="alternate" type="text/html" href="https://github.com/o/r/releases/tag/v1.5.27"/><title>v1.5.27</title>
      <content type="html">&lt;li&gt;Changed &lt;code&gt;Permission Preset&lt;/code&gt;&lt;/li&gt;</content></entry></feed>`;
    const a = parseFeed(atom);
    expect(a[0]).toMatchObject({ url: 'https://github.com/o/r/releases/tag/v1.5.27', title: 'v1.5.27', published: '2026-12-08T01:00:00Z' });
    expect(a[0]!.text).toContain('Permission Preset');
    const rss = parseFeed('<rss><channel><item><title>Outage</title><link>https://status.test/i/1</link><pubDate>Tue, 08 Dec 2026 10:00:00 GMT</pubDate><description>Investigating</description></item></channel></rss>');
    expect(rss[0]).toMatchObject({ url: 'https://status.test/i/1', published: '2026-12-08T10:00:00.000Z' });
    expect(pluck({ results: [{ items: [{ url: 'a' }, { url: 'b' }] }, { items: [{ url: 'c' }] }] }, 'results[].items[]').length).toBe(3);
  });

  describe('think lane judge (slice 3)', () => {
    // 출처: 내부 문서 `WORLD-GUIDE` — sim judge block (cap 12 = the seed policy value)
    const J: JudgeDecl = { lane: 'think', role: 'classify', levels: ['high'], max_per_run: 12, timeout_s: 5, max_tokens: 500, context: 'sim', receptors: ['tool'] };
    const seeded = async (): Promise<{ root: string; p: ReceptorPolicy; keys: string[] }> => {
      const root = mkdtempSync(join(tmpdir(), 'sigrx-j-'));
      // 출처: 내부 문서 `WORLD-GUIDE` — cap 9 lets both sim items through so the judge sees two highs
      const p = policy({ judge: J, defaults: { lookback_h: 72, max_new_per_run: 9, freshness_slo_min: 60 } });
      const both: Adapter = async () => ({ ok: true, credits: 0, items: [
        { url: 'https://x.test/1', title: 'v2', text: 'Changed permission preset format; request review removed', published: '2026-12-09T08:00:00Z', id: 'a' },
        { url: 'https://x.test/2', title: 'v3', text: 'Not breaking: added sandbox screenshots to the docs viewer', published: '2026-12-09T08:00:00Z', id: 'b' },
      ] });
      const r = await tick({ stateRoot: root, policy: p, now: T0, adapters: { fake: both, paid }, only: 'tool' });
      return { root, p, keys: r.signals.map(x => x.key) };
    };
    const llm = (reply: (keys: string[]) => unknown): JudgeLlm => ({ complete: async (_s, u) => ({ text: JSON.stringify(reply((JSON.parse(u) as { key: string }[]).map(x => x.key))), model: 'fake/classify' }) });

    test('lowers a noisy high · keeps the real break · perception reads the verdict', async () => {
      const { root, p, keys } = await seeded();
      expect(keys.length).toBe(2);
      const r = await judgeTick({ stateRoot: root, policy: p, now: at(1), llm: llm(ks => ks.map(k => k.endsWith(keys[0]!.split(':').pop()!)
        ? { key: k, severity: 'high', why: 'permission format changed', quote: 'permission preset format' }
        : { key: k, severity: 'info', why: 'docs feature', quote: 'sandbox screenshots' })) });
      expect(r).toMatchObject({ judged: 2, lowered: 1, refused: 0, pending: 0 });
      const sev = readPerception({ stateRoot: root, policy: p, route: 'TC', now: at(2) }).signals.map(x => x.severity).sort();
      expect(sev).toEqual(['high', 'info']);
      expect((await judgeTick({ stateRoot: root, policy: p, now: at(3), llm: llm(() => { throw new Error('must not be asked'); }) })).judged).toBe(0); // nothing pending
    });

    test('never raises · invented quote refused · unknown key ignored · LLM down = pending kept', async () => {
      const { root, p, keys } = await seeded();
      const down = await judgeTick({ stateRoot: root, policy: p, now: at(1), llm: null });
      expect(down).toMatchObject({ judged: 0, pending: 2 });
      const r = await judgeTick({ stateRoot: root, policy: p, now: at(2), llm: llm(() => [
        { key: keys[0], severity: 'low', why: 'x', quote: 'not in the text at all' },
        { key: 'toolchain:ghost:123', severity: 'low', why: 'x', quote: 'x' },
      ]) });
      expect(r).toMatchObject({ judged: 0, refused: 1, pending: 2 });
      expect(readLedger(join(root, 'signals/external.jsonl')).filter(x => x.t === 'judgment')).toEqual([]);
    });

    test('scope: highs of a receptor outside judge.receptors are never sent', async () => {
      const { root, p } = await seeded();
      const r = await judgeTick({ stateRoot: root, policy: { ...p, judge: { ...J, receptors: ['macro'] } }, now: at(1), llm: llm(() => { throw new Error('must not be asked'); }) });
      expect(r).toMatchObject({ judged: 0, pending: 0 });
    });

    test('garbage reply = no judgment rows (fail-soft)', async () => {
      const { root, p } = await seeded();
      const r = await judgeTick({ stateRoot: root, policy: p, now: at(1), llm: { complete: async () => ({ text: 'sure! here you go', model: 'm' }) } });
      expect(r.error).toBe('unparseable judge reply');
      expect(r.pending).toBe(2);
    });
  });
});
