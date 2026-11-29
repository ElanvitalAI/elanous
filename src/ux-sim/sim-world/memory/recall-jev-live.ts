// SIM-WORLD memory · JEV-MEMORY-RECALL live (CEO 11-29 21:0x «no shadow mode — pass the sim world, then straight live»).
// The REAL buildMemoryInjectionLLM over a temp memory root inside the universe, the REAL shipped jev-sites.yaml and the REAL
// jev-decide kit (timeout · egress · breaker); only the outside is faked: Jev's transport (no HTTP) and luna (opts.judge).
//   MEM-RECALL-JEV-LIVE       the shipped site reads jev · fake Jev picks m2 → exactly that memory is injected · luna not called
//   MEM-RECALL-JEV-DOWN       Jev hangs past the site timeout (kit reason timeout) → luna decides · luna also down → keyword fallback
//   MEM-RECALL-LEGACY-SHADOW  a legacy state override with `mode: shadow` (and the old flip gate) reads as jev · no shadow ledger
//                             is written under the universe · the recall module exports no shadow machinery
// Literal expectations (OPS-RULES 11) · LLM 0 · no network · ctx.random only (never Math.random).
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JevResponse } from '../../../decide/jev.js';
import { debug } from '../../../debug/log.js';
import { BUILTIN_JEV_SITES_FILE, jevSite, jevSitesOverrideFile, readJevSites, type JevDecideDeps, type JevSitesTable } from '../../../kit/jev-decide/index.js';
import { buildMemoryInjectionLLM, listMemories, saveMemory, type InjectionResult } from '../../../memory.js';
import { memoryRecallMode, MEMORY_RECALL_SITE } from '../../../memory-triage/recall-jev.js';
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
    // the legacy state override = a full copy of the shipped table with the old shadow switch and promotion gate
    const text = readFileSync(BUILTIN_JEV_SITES_FILE, 'utf8');
    const legacyRow = '      mode: shadow\n      maxSelect: 5\n      flipAgreement: 0.9\n      flipMinTurns: 500\n';
    const legacyText = text.replace('      mode: jev\n      maxSelect: 5\n', legacyRow);
    if (legacyText === text) return fail('legacy-fixture', 'the shipped memory-recall params block changed shape');
    const override = jevSitesOverrideFile(join(stateRoot, 'jev'));
    mkdirSync(join(stateRoot, 'jev'), { recursive: true });
    writeFileSync(override, legacyText);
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

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'MEM-RECALL-JEV-LIVE', title: 'shipped jev-sites.yaml memory-recall reads jev · fake Jev picks m2 → exactly that memory is injected · luna is not called', run: live },
  { id: 'MEM-RECALL-JEV-DOWN', title: 'Jev hangs past the site timeout (kit reason timeout, fallback observed) → luna decides · luna also down → the keyword fallback injects the landing memory', run: down },
  { id: 'MEM-RECALL-LEGACY-SHADOW', title: 'a legacy state override with mode shadow and the old flip gate reads as jev · Jev decides · no shadow ledger under the universe · no shadow exports', run: legacyShadow },
];
