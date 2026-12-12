// CANVAS-PORT-BROWSER-PROFILE proof (0.4.12 · ops-synthetic · WORKFLOW-CANVAS §6 ④).
// C1 — a browser port value names a profile (session machine = app cookie jar · human = shared tabs with first-use consent) and
//      the browser node runs in that profile; never the default browser profile. (lowering ⊕ the real graph runner ⊕ a browser
//      capability provider wrapped by withBrowserProfile)
// E1 — human session without consent → needs-human consent card, no tab touched (the inner provider is never called).
// U1 — synthetic node with profile research-1 → actions recorded against that profile id.
// Sim — seeded synthetic weaves (profile names · sessions · consent states) through the real runner.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lowerGraphV2 } from './lower.js';
import { fileBrowserProfileBooks, parseBrowserPort, withBrowserProfile, type BrowserPort } from './browser-profile-port.js';
import { runGraph } from '../graph-runner/runner.js';
import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from '../graph-runner/capabilities.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const weave = (port: string) => `apiVersion: elanous.dev/graph/v2
graph: { id: browse-port, version: 1.0.0, layer: flow, purpose: Read a page in a named browser box }
entry: open
nodes:
  - { id: open, type: store, requires: browser.act@1, with: { url: "https://example.test" }${port} }
edges:
  - { from: open, on: outcome, map: { ok: done, needs-human: failed, failed: failed } }
terminal: [done, failed]
`;

/** One weave run through the real runner; the browser body records which box it was opened in. */
async function run(port: string, opts: { consent?: string[]; runId?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'browser-port-'));
  dirs.push(dir);
  const path = join(dir, 'graph.yaml');
  writeFileSync(path, weave(port));
  writeFileSync(join(dir, 'recipes.yaml'), '{}\n');
  const books = fileBrowserProfileBooks(join(dir, 'state'));
  for (const p of opts.consent ?? []) books.grantConsent(p, 'person');
  const tabs: Array<{ partition: string; url: unknown }> = [];
  const body = { id: 'sim-browser-body', provides: ['browser.act@1' as const], tier: 'free' as const,
    invoke: (ctx: { browser?: BrowserPort; nodeInput?: unknown; input?: unknown }) => {
      // the body opens exactly the box it is handed; without one it would be the default jar
      tabs.push({ partition: ctx.browser?.partition ?? 'DEFAULT', url: (ctx.nodeInput as { url?: unknown } | undefined)?.url ?? (ctx.input as { url?: unknown } | undefined)?.url });
      return { ok: true, outcome: 'ok', result: { title: 'Example' } };
    } };
  const registry = registerGraphCapabilityProviderDeclaration(
    registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), { id: 'browser.act@1', input: { type: 'object' }, output: { type: 'object' } }),
    withBrowserProfile(body as never, books));
  const state = await runGraph(path, { runId: opts.runId ?? 'browse-run', deps: { root: join(dir, 'state'), capabilityProviders: registry } });
  const rows = (file: string) => existsSync(join(books.dir, file)) ? readFileSync(join(books.dir, file), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : [];
  return { state, tabs, actions: rows('actions.jsonl'), cards: rows('cards.jsonl'), statePath: state.statePath };
}

describe('C1 — the port names a profile; never the default box', () => {
  test('lowering: name · session · partition; default / malformed / doubled ports refused at load', () => {
    const ok = lowerGraphV2(weave(', browser: { profile: research-1, session: human }'), { label: 'browse-port' });
    expect(ok.errors).toEqual([]);
    const input = ok.template?.nodes.find((n) => n.nodeId === 'open')?.input as Record<string, unknown>;
    expect(input.browser).toEqual({ profile: 'research-1', session: 'human', partition: 'persist:elanous-browser-research-1' });
    expect(parseBrowserPort('shop-us').port).toEqual({ profile: 'shop-us', session: 'machine', partition: 'persist:elanous-browser-shop-us' });
    for (const bad of [', browser: default', ', browser: { profile: Research_1 }', ', browser: { profile: a, session: shared }', ', browser: { profile: a, cookies: x }'])
      expect(lowerGraphV2(weave(bad), { label: 'browse-port' }).errors.map((e) => e.path)).toContain('browse-port/nodes/0/browser');
    const doubled = weave(', browser: research-1').replace('with: { url: "https://example.test" }', 'with: { url: "https://example.test", browser: x }');
    expect(lowerGraphV2(doubled, { label: 'browse-port' }).errors.map((e) => e.path)).toContain('browse-port/nodes/0/browser');
  });

  test('machine session: the body opens the profile partition (app jar), no consent asked', async () => {
    const r = await run(', browser: { profile: research-1, session: machine }');
    expect(r.state.status).toBe('done');
    expect(r.tabs).toEqual([{ partition: 'persist:elanous-browser-research-1', url: 'https://example.test' }]);
    expect(r.cards).toEqual([]);
  });

  test('no port → refused before the body runs (no default profile fallback)', async () => {
    const r = await run('');
    expect(r.state.status).toBe('failed');
    expect(r.tabs).toEqual([]);
    expect(JSON.stringify(r.state.nodes)).toContain('browser-profile-required');
  });
});

describe('review r1 — the port only comes from browser: · a body that throws still leaves a row', () => {
  test('with.browser alone is a load error · a graph input naming a box picks nothing', async () => {
    const onlyWith = weave('').replace('with: { url: "https://example.test" }', 'with: { url: "https://example.test", browser: research-1 }');
    expect(lowerGraphV2(onlyWith, { label: 'browse-port' }).errors.map((e) => e.path)).toContain('browse-port/nodes/0/browser');
    const books = fileBrowserProfileBooks(mkdtempSync(join(tmpdir(), 'browser-books-')));
    dirs.push(books.dir.replace(/\/browser-profiles$/u, ''));
    let called = 0;
    const wrapped = withBrowserProfile({ id: 'b', provides: ['browser.act@1'], tier: 'free', invoke: () => { called++; return { ok: true, outcome: 'ok' }; } } as never, books);
    const ctx = { graphId: 'g', runId: 'r', nodeId: 'n', outputs: {}, input: { url: 'x' }, graphInput: { browser: { profile: 'research-1', session: 'machine', partition: 'persist:elanous-browser-research-1' } } };
    const out = await wrapped.invoke(ctx as never);
    expect(out).toMatchObject({ ok: false, error: 'browser-profile-required' });
    // a hand-written { profile } without the lowered partition is not a port either
    expect(await wrapped.invoke({ ...ctx, nodeInput: { browser: { profile: 'research-1', session: 'machine' } } } as never)).toMatchObject({ ok: false, error: 'browser-profile-required' });
    expect(called).toBe(0);
  });

  test('a body that touches a tab and then throws → one action row with outcome error, the throw goes on', async () => {
    const books = fileBrowserProfileBooks(mkdtempSync(join(tmpdir(), 'browser-books-')));
    dirs.push(books.dir.replace(/\/browser-profiles$/u, ''));
    const wrapped = withBrowserProfile({ id: 'b', provides: ['browser.act@1'], tier: 'free', invoke: () => { throw new Error('tab crashed'); } } as never, books);
    const port = parseBrowserPort('research-1').port!;
    await expect(wrapped.invoke({ graphId: 'g', runId: 'r', nodeId: 'n', outputs: {}, input: {}, nodeInput: { browser: port } } as never)).rejects.toThrow('tab crashed');
    const rows = readFileSync(join(books.dir, 'actions.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(rows).toEqual([expect.objectContaining({ profile: 'research-1', outcome: 'error', nodeId: 'n', runId: 'r' })]);
  });
});

describe('E1 — human session without consent', () => {
  test('→ needs-human consent card · no tab touched · after consent the same node runs', async () => {
    const r = await run(', browser: { profile: research-1, session: human }');
    expect(r.tabs).toEqual([]);
    expect(r.actions).toEqual([]);
    expect(r.cards).toEqual([expect.objectContaining({ kind: 'browser-consent', profile: 'research-1', session: 'human', nodeId: 'open' })]);
    expect(JSON.stringify(r.state.nodes)).toContain('browser-consent-required');
    const after = await run(', browser: { profile: research-1, session: human }', { consent: ['research-1'] });
    expect(after.state.status).toBe('done');
    expect(after.tabs.map((t) => t.partition)).toEqual(['persist:elanous-browser-research-1']);
    expect(after.cards).toEqual([]);
  });
});

describe('U1 — synthetic node with profile research-1', () => {
  test('→ actions recorded against that profile id', async () => {
    const r = await run(', browser: research-1', { runId: 'u1-run' });
    expect(r.actions).toEqual([expect.objectContaining({ profile: 'research-1', session: 'machine', partition: 'persist:elanous-browser-research-1',
      provider: 'sim-browser-body', nodeId: 'open', runId: 'u1-run', outcome: 'ok' })]);
    // the run ledger names the box too (node evidence)
    const out = JSON.parse(r.state.nodes.find((n) => n.nodeId === 'open')!.output as string) as { evidence: Record<string, unknown> };
    expect(out.evidence).toMatchObject({ profile: 'research-1', session: 'machine' });
  });
});

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const SIM_SEEDS = 24;
describe(`sim — ${SIM_SEEDS} seeded weaves through the real runner`, () => {
  test('box = the port profile · human without consent = card and no tab · every action row names the profile', async () => {
    let pass = 0;
    const seen = { machine: 0, humanConsented: 0, humanAsked: 0, noPort: 0 };
    for (let seed = 1; seed <= SIM_SEEDS; seed++) {
      const r = rng(seed);
      const profile = `box-${seed}-${Math.floor(r() * 1000)}`;
      const kind = Math.floor(r() * 4);
      const port = kind === 3 ? '' : `, browser: { profile: ${profile}, session: ${kind === 0 ? 'machine' : 'human'} }`;
      const res = await run(port, { consent: kind === 1 ? [profile] : [], runId: `sim-${seed}` });
      let ok: boolean;
      if (kind === 3) { seen.noPort++; ok = res.state.status === 'failed' && res.tabs.length === 0 && res.actions.length === 0; }
      else if (kind === 2) { seen.humanAsked++; ok = res.tabs.length === 0 && res.actions.length === 0 && res.cards.length === 1 && res.cards[0]!.profile === profile; }
      else {
        if (kind === 0) seen.machine++; else seen.humanConsented++;
        ok = res.state.status === 'done' && res.tabs.length === 1 && res.tabs[0]!.partition === `persist:elanous-browser-${profile}`
          && res.actions.length === 1 && res.actions[0]!.profile === profile && res.cards.length === 0;
      }
      expect({ seed, kind, ok }).toEqual({ seed, kind, ok: true });
      if (ok) pass++;
    }
    expect(pass).toBe(SIM_SEEDS);
    for (const k of Object.keys(seen) as Array<keyof typeof seen>) expect(seen[k]).not.toBe(0);
    console.log(`browser-port sim: seeds ${SIM_SEEDS} · pass ${pass} · ${JSON.stringify(seen)}`);
  }, 120_000); // 출처: 내부 문서 `WORKFLOW-CANVAS` §6 — 24 real runner runs on a loaded host
});
