// SIM-WORLD memory · JEV-MEMORY-RECALL live (CEO 11-29 21:0x «no shadow mode — pass the sim world, then straight live»).
// The REAL buildMemoryInjectionLLM over a temp memory root inside the universe, the REAL shipped jev-sites.yaml and the REAL
// jev-decide kit (timeout · egress · breaker); only the outside is faked: Jev's transport (no HTTP) and luna (opts.judge).
//   MEM-RECALL-JEV-LIVE       the shipped site reads jev · fake Jev picks m2 → exactly that memory is injected · luna not called
//   MEM-RECALL-JEV-DOWN       Jev hangs past the site timeout (kit reason timeout) → luna decides · luna also down → keyword fallback
//   MEM-RECALL-LEGACY-SHADOW  a legacy state override with `mode: shadow` (and the old flip gate) reads as jev · no shadow ledger
//                             is written under the universe · the recall module exports no shadow machinery
//   MEM-RECALL-QUALITY-LIVE   RECALL-QUALITY-LIVE: 10 cards written through the REAL write gate (on) — 6 old · 3 latest instructions ·
//                             1 correction (each newer card supersedes its near-duplicate predecessor) · 3 questions through the
//                             live Jev path (a fake Jev that likes every card of the asked topic, old ones included) → the latest
//                             instructions and the correction are recalled, superseded cards 0 times · the usage ledger `used`
//                             equals the injected count · ONE `memory.recall quality` hit/stale ratio row
// Literal expectations (OPS-RULES 11) · LLM 0 · no network · ctx.random only (never Math.random).
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import type { JevResponse } from '../../../decide/jev.js';
import { debug } from '../../../debug/log.js';
import { BUILTIN_JEV_SITES_FILE, jevSite, jevSitesOverrideFile, readJevSites, type JevDecideDeps, type JevSitesTable } from '../../../kit/jev-decide/index.js';
import { buildMemoryInjectionLLM, listMemories, recordMemoryTurnUsage, saveMemory, type InjectionResult } from '../../../memory.js';
import { memoryRecallMode, MEMORY_RECALL_SITE } from '../../../memory-triage/recall-jev.js';
import { memoryUsageDir, memoryUsageRef, type MemoryUsageLine } from '../../../memory-triage/usage-ledger.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// ── the world: three memories with fixed ids and a fixed newest-first order (m1 = LANDING · m2 = REPLY · m3 = DEPLOY) ──
const LANDING = '0000aaaa-0000-4000-8000-000000000001';
const REPLY = '0000bbbb-0000-4000-8000-000000000002';
const DEPLOY = '0000cccc-0000-4000-8000-000000000003';
const MEMORIES = [
  { id: LANDING, name: 'Landing rule', description: 'landing goes through pr land only', body: 'Use pr land for every landing.', type: 'feedback' as const, updated: '2026-11-29T00:03:00.000Z' },
  { id: REPLY, name: 'Reply language', description: 'reply language is Korean', body: 'Always reply in Korean.', type: 'user' as const, updated: '2026-11-29T00:02:00.000Z' },
  { id: DEPLOY, name: 'Deploy window', description: 'deploys happen at six', body: 'Deploy at six only.', type: 'project' as const, updated: '2026-11-29T00:01:00.000Z' },
];
/** Two or more keywords (not low-context) · only the landing memory shares a word with it (the keyword fallback's answer). */
const MESSAGE = 'landing pull request procedure';

interface World { readonly memRoot: string; readonly stateRoot: string }

/** Stamp the universe as the state root, write the three memories, run, restore the env on every path. */
async function inUniverse(ctx: SimWorldScenarioContext, run: (w: World) => Promise<SimWorldScenarioOutcome>): Promise<SimWorldScenarioOutcome> {
  const saved = process.env.ELANOUS_STATE_DIR;
  const stateRoot = join(ctx.universeRoot, 'state');
  const memRoot = join(ctx.universeRoot, 'memory');
  mkdirSync(stateRoot, { recursive: true });
  process.env.ELANOUS_STATE_DIR = stateRoot;
  try {
    for (const m of MEMORIES) {
      const e = saveMemory({ id: m.id, name: m.name, description: m.description, body: m.body, type: m.type }, memRoot, { origin: 'sim.recall-jev-live', mode: 'shadow' }); // the write gate is not under test — pinned to its default, not the env
      const file = join(memRoot, e.filename);
      writeFileSync(file, readFileSync(file, 'utf8').replace(/^updated: .*$/m, `updated: ${m.updated}`));
    }
    const order = listMemories({}, memRoot).map((e) => e.id);
    if (!eq(order, [LANDING, REPLY, DEPLOY])) return fail('world-order', { order });
    return await run({ memRoot, stateRoot });
  } finally {
    if (saved === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = saved;
  }
}

/** The retrieved (non-pinned) memories of an injection, by id, in order. The world has no pins. */
const retrieved = (inj: InjectionResult) => inj.injectedIds.filter((id) => !(inj.pinnedIds ?? []).includes(id));

/** A fake Jev transport answering one choice: `pick` at p 0.85 · the other keys below the site threshold (ctx.random). */
function fakeJev(ctx: SimWorldScenarioContext, pick: string, table: JevSitesTable) {
  const seen: Array<{ key: string; name: string }[]> = [];
  const deps: JevDecideDeps = {
    table, logUsage: () => {}, log: () => {},
    transport: async (req): Promise<JevResponse> => {
      const rows = (req.state as { candidates: Array<{ key: string; name: string }> }).candidates.map((r) => ({ key: r.key, name: r.name }));
      seen.push(rows);
      const probabilities: Record<string, number> = { none: 0.1 }; // not-policy: fixture probability (none stays below the pick)
      for (const r of rows) probabilities[r.key] = r.key === pick ? 0.85 : ctx.random() * 0.1; // not-policy: fixture probabilities around the shipped 0.2 threshold
      return { model: 'jev-sim', answers: { useful: { type: 'choice', probabilities } } } as JevResponse;
    },
  };
  return { deps, seen };
}

/** Collect the recall fallback debug lines while `fn` runs (the logger still receives every event). */
async function traced<T>(fn: () => Promise<T>): Promise<{ value: T; rows: Array<Record<string, unknown>> }> {
  const rows: Array<Record<string, unknown>> = [];
  const original = debug.log.bind(debug);
  (debug as { log: typeof debug.log }).log = ((category: string, event: string, data?: Record<string, unknown>, ...rest: unknown[]) => {
    if (category === 'agent.source' && event === 'recall-jev-fallback') rows.push({ ...(data ?? {}) });
    return (original as (...a: unknown[]) => unknown)(category, event, data, ...rest);
  }) as typeof debug.log;
  try { return { value: await fn(), rows }; } finally { (debug as { log: typeof debug.log }).log = original; }
}

const shipped = (): JevSitesTable => readJevSites([BUILTIN_JEV_SITES_FILE]);

async function live(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  return inUniverse(ctx, async ({ memRoot }) => {
    const table = shipped();
    const mode = memoryRecallMode(jevSite(MEMORY_RECALL_SITE, table));
    if (mode !== 'jev') return fail('shipped-mode', { mode });
    let lunaCalls = 0;
    const jev = fakeJev(ctx, 'm2', table);
    const inj = await buildMemoryInjectionLLM(MESSAGE, {
      judge: async () => { lunaCalls += 1; return `["${LANDING.slice(0, 8)}"]`; },
      recallJev: { mode, audience: 'hq-seat', deps: jev.deps },
    }, memRoot);
    ctx.recorder.event('recall-jev:live', { mode, lunaCalls, asked: jev.seen.length, retrieved: retrieved(inj) });
    if (lunaCalls !== 0) return fail('luna-called', { lunaCalls });
    if (!eq(jev.seen, [[{ key: 'm1', name: 'Landing rule' }, { key: 'm2', name: 'Reply language' }, { key: 'm3', name: 'Deploy window' }]])) return fail('jev-request', jev.seen);
    if (!eq(retrieved(inj), [REPLY])) return fail('injected', { retrieved: retrieved(inj) });
    if (!inj.block.includes('### [user] Reply language\n\nAlways reply in Korean.')) return fail('block', inj.block);
    if (inj.block.includes('Use pr land for every landing.') || inj.block.includes('Deploy at six only.')) return fail('block-extra', inj.block);
    return { ok: true };
  });
}

async function down(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  return inUniverse(ctx, async ({ memRoot }) => {
    const base = shipped();
    const site = jevSite(MEMORY_RECALL_SITE, base);
    // the shipped row with a sim-clock timeout: the real kit timeout fires on a Jev that never answers
    const table: JevSitesTable = { ...base, sites: { ...base.sites, [MEMORY_RECALL_SITE]: { ...site, timeoutMs: 5 } } }; // not-policy: sim clock (a hang past a 5 ms timeout)
    const kitLines: Array<Record<string, unknown>> = [];
    const hang: JevDecideDeps = {
      table, logUsage: () => {}, log: (_event, data) => { kitLines.push(data); },
      transport: (_req, signal) => new Promise<JevResponse>((_ok, reject) => { signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }); }),
    };
    let lunaCalls = 0;
    const viaLuna = await traced(() => buildMemoryInjectionLLM(MESSAGE, {
      judge: async () => { lunaCalls += 1; return `["${DEPLOY.slice(0, 8)}"]`; },
      recallJev: { mode: 'jev', audience: 'hq-seat', deps: hang },
    }, memRoot));
    const viaKeyword = await traced(() => buildMemoryInjectionLLM(MESSAGE, {
      judge: async () => { lunaCalls += 1; throw new Error('luna down'); },
      recallJev: { mode: 'jev', audience: 'hq-seat', deps: hang },
    }, memRoot));
    const reasons = kitLines.map((l) => l.reason);
    const fallbacks = [...viaLuna.rows, ...viaKeyword.rows].map((r) => r.reason);
    ctx.recorder.event('recall-jev:down', { reasons, fallbacks, lunaCalls, luna: retrieved(viaLuna.value), keyword: retrieved(viaKeyword.value) });
    if (!eq(reasons, ['timeout', 'timeout'])) return fail('kit-reason', { reasons });
    if (!eq(fallbacks, ['timeout', 'timeout'])) return fail('fallback-not-observed', { fallbacks });
    if (lunaCalls !== 2) return fail('luna-calls', { lunaCalls });
    if (!eq(retrieved(viaLuna.value), [DEPLOY])) return fail('luna-pick', { retrieved: retrieved(viaLuna.value) });
    if (!eq(retrieved(viaKeyword.value), [LANDING])) return fail('keyword-fallback', { retrieved: retrieved(viaKeyword.value) });
    if (!viaKeyword.value.block.includes('### [feedback] Landing rule')) return fail('keyword-block', viaKeyword.value.block);
    return { ok: true };
  });
}

/** Every file under `dir` (relative), sorted. */
function walk(dir: string, prefix = ''): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${d.name}` : d.name;
    if (d.isDirectory()) out.push(...walk(join(dir, d.name), rel)); else out.push(rel);
  }
  return out.sort();
}

async function legacyShadow(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  return inUniverse(ctx, async ({ memRoot, stateRoot }) => {
    // Write the legacy override in its original, standalone format.
    const shippedSite = jevSite(MEMORY_RECALL_SITE, shipped());
    const override = jevSitesOverrideFile(join(stateRoot, 'jev'));
    mkdirSync(join(stateRoot, 'jev'), { recursive: true });
    writeFileSync(override, stringify({
      version: 1,
      sites: {
        [MEMORY_RECALL_SITE]: {
          usageSite: shippedSite.usageSite,
          audience: shippedSite.audience,
          timeoutSeconds: shippedSite.timeoutMs / 1000,
          threshold: shippedSite.threshold,
          questions: shippedSite.questions,
          params: { ...shippedSite.params, mode: 'shadow', flipAgreement: 0.9, flipMinTurns: 500 },
        },
      },
    }));
    const table = readJevSites([override]);
    const site = jevSite(MEMORY_RECALL_SITE, table);
    if (site.params.mode !== 'shadow') return fail('legacy-row', { params: site.params });
    const mode = memoryRecallMode(site);
    if (mode !== 'jev') return fail('legacy-mode', { mode });
    const pick = (['m1', 'm2', 'm3'] as const)[Math.floor(ctx.random() * 3)]!; // not-policy: one of the world's three candidate keys
    const want = { m1: LANDING, m2: REPLY, m3: DEPLOY }[pick];
    let lunaCalls = 0;
    const jev = fakeJev(ctx, pick, table);
    const inj = await buildMemoryInjectionLLM(MESSAGE, {
      judge: async () => { lunaCalls += 1; return '[]'; },
      recallJev: { mode, audience: 'hq-seat', deps: jev.deps },
    }, memRoot);
    const files = walk(ctx.universeRoot).filter((f) => f.includes('memory-recall-shadow'));
    const recallModule = await import('../../../memory-triage/recall-jev.js');
    const shadowExports = Object.keys(recallModule).filter((k) => /shadow/i.test(k)).sort();
    ctx.recorder.event('recall-jev:legacy-shadow', { pick, mode, lunaCalls, retrieved: retrieved(inj), files, shadowExports });
    if (lunaCalls !== 0) return fail('luna-called', { lunaCalls });
    if (jev.seen.length !== 1) return fail('jev-not-asked', { asked: jev.seen.length });
    if (!eq(retrieved(inj), [want])) return fail('injected', { pick, retrieved: retrieved(inj) });
    if (!eq(files, [])) return fail('shadow-ledger-written', { files });
    if (!eq(shadowExports, [])) return fail('shadow-machinery', { shadowExports });
    return { ok: true };
  });
}

// ── RECALL-QUALITY-LIVE world: 4 topics · each newer card is a near-duplicate of the one before (one word changed) ──
const A1 = '0000a001-0000-4000-8000-000000000011';
const A2 = '0000a002-0000-4000-8000-000000000012';
const A3 = '0000a003-0000-4000-8000-000000000013';
const B1 = '0000b001-0000-4000-8000-000000000021';
const B2 = '0000b002-0000-4000-8000-000000000022';
const B3 = '0000b003-0000-4000-8000-000000000023';
const C1 = '0000c001-0000-4000-8000-000000000031';
const C2 = '0000c002-0000-4000-8000-000000000032';
const D1 = '0000d001-0000-4000-8000-000000000041';
const D2 = '0000d002-0000-4000-8000-000000000042';
const OLD = [A1, A2, B1, B2, C1, D1];
const LATEST = [A3, B3, C2];
const CORRECTION = D2;
const deployBody = (hour: string) => `Deploy window for the release train of the monorepo: deploys go out only in the evening slot after the gate receipt is green, at ${hour} sharp.`;
const replyBody = (lang: string) => `Reply language for every coordinator answer to the relay: write the whole reply in ${lang} and keep the summary on top in three short lines.`;
const landBody = (who: string) => `Landing procedure for every pull request in the monorepo: land through the queue with a fresh pregate receipt and never merge by hand from ${who} seat.`;
const reviewBody = (what: string) => `Review order for every pull request review on the coordinator seat: read the change for ${what} problems first, then naming and style last.`;
/** Write order = supersede order. kind: 사실 (old) · 약속 (latest instruction) · 교정 (correction) — the gate's own kinds. */
const QUALITY_CARDS: ReadonlyArray<{ id: string; name: string; type: 'feedback' | 'project' | 'user'; body: string; kind: '사실' | '약속' | '교정' }> = [
  { id: A1, name: 'Deploy window', type: 'project', body: deployBody('six'), kind: '사실' },
  { id: B1, name: 'Reply language', type: 'user', body: replyBody('English'), kind: '사실' },
  { id: C1, name: 'Landing procedure', type: 'feedback', body: landBody('a'), kind: '사실' },
  { id: D1, name: 'Review order', type: 'feedback', body: reviewBody('impact'), kind: '사실' },
  { id: A2, name: 'Deploy window', type: 'project', body: deployBody('seven'), kind: '사실' },
  { id: B2, name: 'Reply language', type: 'user', body: replyBody('Japanese'), kind: '사실' },
  { id: A3, name: 'Deploy window', type: 'project', body: deployBody('eight'), kind: '약속' },
  { id: B3, name: 'Reply language', type: 'user', body: replyBody('Korean'), kind: '약속' },
  { id: C2, name: 'Landing procedure', type: 'feedback', body: landBody('any'), kind: '약속' },
  { id: D2, name: 'Review order', type: 'feedback', body: reviewBody('security'), kind: '교정' },
];
/** Three questions, each naming the topic(s) the fake Jev finds useful. */
const QUESTIONS: ReadonlyArray<{ text: string; topics: readonly string[]; want: readonly string[] }> = [
  { text: 'what is the deploy window for tonight release', topics: ['Deploy window'], want: [A3] },
  { text: 'which reply language should the coordinator answer use', topics: ['Reply language'], want: [B3] },
  { text: 'landing procedure and review order for this pull request', topics: ['Landing procedure', 'Review order'], want: [C2, D2] },
];

/** A fake Jev transport that likes EVERY candidate of the asked topics (p 0.85 · old ones too) · the rest below the site threshold. */
function topicJev(ctx: SimWorldScenarioContext, table: JevSitesTable, topics: () => readonly string[]) {
  const seen: string[][] = [];
  const deps: JevDecideDeps = {
    table, logUsage: () => {}, log: () => {},
    transport: async (req): Promise<JevResponse> => {
      const rows = (req.state as { candidates: Array<{ key: string; name: string }> }).candidates;
      seen.push(rows.map((r) => r.name));
      const probabilities: Record<string, number> = { none: 0.1 }; // not-policy: fixture probability (none stays below the picks)
      for (const r of rows) probabilities[r.key] = topics().includes(r.name) ? 0.85 : ctx.random() * 0.1; // not-policy: fixture probabilities around the shipped 0.2 threshold
      return { model: 'jev-sim', answers: { useful: { type: 'choice', probabilities } } } as JevResponse;
    },
  };
  return { deps, seen };
}

/** Collect `memory.recall` debug rows of one event while `fn` runs (the logger still receives every event). */
async function recallRows<T>(event: string, fn: () => Promise<T>): Promise<{ value: T; rows: Array<Record<string, unknown>> }> {
  const rows: Array<Record<string, unknown>> = [];
  const original = debug.log.bind(debug);
  (debug as { log: typeof debug.log }).log = ((category: string, ev: string, data?: Record<string, unknown>, ...rest: unknown[]) => {
    if (category === 'memory.recall' && ev === event) rows.push({ ...(data ?? {}) });
    return (original as (...a: unknown[]) => unknown)(category, ev, data, ...rest);
  }) as typeof debug.log;
  try { return { value: await fn(), rows }; } finally { (debug as { log: typeof debug.log }).log = original; }
}

/** The usage ledger's turn rows under the memory root, in write order. */
function usageTurnRows(memRoot: string): MemoryUsageLine[] {
  const dir = memoryUsageDir(memRoot);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).sort().flatMap((f) => readFileSync(join(dir, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as MemoryUsageLine))
    .filter((r) => r.store === 'global' && r.via === 'turn');
}

const sorted = (ids: readonly string[]) => [...ids].sort();

async function quality(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const saved = process.env.ELANOUS_STATE_DIR;
  const stateRoot = join(ctx.universeRoot, 'state');
  const memRoot = join(ctx.universeRoot, 'memory');
  mkdirSync(stateRoot, { recursive: true });
  process.env.ELANOUS_STATE_DIR = stateRoot;
  try {
    // the REAL write gate, on: a newer near-duplicate with other words supersedes (and demotes) its predecessor.
    // Each card on its own UTC day so the gate's per-day count never refuses the world (it is not under test).
    QUALITY_CARDS.forEach((c, i) => {
      saveMemory({ id: c.id, name: c.name, description: c.name.toLowerCase(), body: c.body, type: c.type }, memRoot, {
        origin: 'sim.recall-quality-live', mode: 'on', now: new Date(Date.UTC(2026, 10, 1 + i)),
        meta: { kind: c.kind, scope: 'role', sourceEventId: `sim:recall-quality:${c.id.slice(0, 8)}`, reason: 'coordinator instruction' },
      });
    });
    const entries = listMemories({}, memRoot);
    const supersededIds = sorted(entries.filter((e) => e.triage?.supersededBy).map((e) => e.id));
    if (entries.length !== QUALITY_CARDS.length) return fail('world-size', { cards: entries.length });
    if (!eq(supersededIds, sorted(OLD))) return fail('world-supersede', { supersededIds });

    const table = shipped();
    const mode = memoryRecallMode(jevSite(MEMORY_RECALL_SITE, table));
    if (mode !== 'jev') return fail('shipped-mode', { mode });
    let topics: readonly string[] = [];
    const jev = topicJev(ctx, table, () => topics);
    let lunaCalls = 0;
    const injections: InjectionResult[] = [];
    const measured = await recallRows('quality', async () => {
      for (const q of QUESTIONS) {
        topics = q.topics;
        const inj = await buildMemoryInjectionLLM(q.text, {
          judge: async () => { lunaCalls += 1; return '[]'; },
          recallJev: { mode, audience: 'hq-seat', deps: jev.deps },
        }, memRoot);
        recordMemoryTurnUsage(q.text, inj, memRoot); // the chat.ts turn producer, same call
        injections.push(inj);
      }
      return null;
    });
    const got = injections.map((inj) => sorted(retrieved(inj)));
    const recalled = got.flat();
    const ledger = usageTurnRows(memRoot);
    ctx.recorder.event('recall-quality:live', { got, lunaCalls, asked: jev.seen.length, ledgerUsed: ledger.map((r) => r.used.length), quality: measured.rows });
    if (lunaCalls !== 0) return fail('luna-called', { lunaCalls });
    if (jev.seen.length !== QUESTIONS.length) return fail('jev-asked', { asked: jev.seen.length });
    if (jev.seen.some((names) => names.length !== LATEST.length + 1)) return fail('superseded-offered', { seen: jev.seen });
    if (!eq(got, QUESTIONS.map((q) => sorted(q.want)))) return fail('recalled', { got });
    if (!eq(sorted(recalled), sorted([...LATEST, CORRECTION]))) return fail('latest-and-correction', { recalled });
    const oldHits = recalled.filter((id) => OLD.includes(id)).length;
    if (oldHits !== 0) return fail('old-recalled', { oldHits });
    if (ledger.length !== QUESTIONS.length) return fail('ledger-rows', { rows: ledger.length });
    if (!eq(ledger.map((r) => r.used.length), injections.map((inj) => inj.injectedIds.length))) return fail('ledger-used-vs-injected', { used: ledger.map((r) => r.used), injected: injections.map((inj) => inj.injectedIds) });
    if (!eq(ledger.map((r) => sorted(r.used)), injections.map((inj) => sorted(inj.injectedIds.map(memoryUsageRef))))) return fail('ledger-used-ids', { used: ledger.map((r) => r.used) });
    const want = injections.map(inj => ({ store: 'global', via: 'turn', turns: 1, hitTurns: 1, hitRatio: 1, recalled: retrieved(inj).length, stale: 0, staleRatio: 0 }));
    if (!eq(measured.rows, want)) return fail('quality-rows', { rows: measured.rows, want });
    return { ok: true };
  } finally {
    if (saved === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = saved;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'MEM-RECALL-JEV-LIVE', title: 'shipped jev-sites.yaml memory-recall reads jev · fake Jev picks m2 → exactly that memory is injected · luna is not called', run: live },
  { id: 'MEM-RECALL-JEV-DOWN', title: 'Jev hangs past the site timeout (kit reason timeout, fallback observed) → luna decides · luna also down → the keyword fallback injects the landing memory', run: down },
  { id: 'MEM-RECALL-LEGACY-SHADOW', title: 'a legacy state override with mode shadow and the old flip gate reads as jev · Jev decides · no shadow ledger under the universe · no shadow exports', run: legacyShadow },
  { id: 'MEM-RECALL-QUALITY-LIVE', title: '10 cards (6 old · 3 latest · 1 correction) through the real write gate · 3 questions on the live Jev path → latest and correction recalled, superseded 0 · ledger used = injected · one memory.recall quality row per turn', run: quality },
];
