import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { winStore } from '../../../land-graph/win-real-machine.js';
import { runScenario } from '../../../land-graph/win-scenario-runner.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const head = 'a'.repeat(40);
const sha = createHash('sha256').update('frame').digest('hex');
const ids = ['install', 'first-window', 'no-wsl', 'doctor', 'atelier'];
const host = (tags: string[]) => ({ host: 'carrier', tags, roles: [], hq: false, paid: false, paidApproved: false,
  health: 'healthy' as const, registryHealth: 'ready' as const });

async function updateFailure() {
  const html = readFileSync(new URL('../../../../apps/desktop/src/setup.html', import.meta.url), 'utf8');
  const sent: string[] = [];
  const dom = new JSDOM(html, { url: 'file:///setup.html?updateSeconds=60', runScripts: 'dangerously', beforeParse(w) {
    Object.defineProperty(w.navigator, 'language', { value: 'en' });
    w.open = (url) => { sent.push(String(url)); return null; };
  } });
  try {
    const render = (dom.window as unknown as { renderSetup(v: object): void }).renderSetup;
    const steps = [{ id: 'install', status: 'running', etaSec: 90 }, { id: 'health', status: 'pending', etaSec: 45 }];
    render({ steps, state: 'running', waiting: false, finished: false });
    render({ steps: [{ ...steps[0], status: 'failed', detail: 'Update stopped' }, steps[1]], state: 'running', waiting: false, finished: false });
    const doc = dom.window.document;
    const eta = doc.querySelector('[data-step="health"] .eta')?.textContent;
    const fix = doc.querySelector<HTMLElement>('#fix');
    doc.querySelector<HTMLButtonElement>('#fix-btn')?.click();
    const retry = sent.some(s => { const u = new URL(s); return u.hostname === 'retry' && u.searchParams.get('step') === 'install'; });
    if (eta !== '' || !fix || fix.hidden || !retry) throw Error('expected empty ETA and retry; got ' + JSON.stringify({ eta, visible: !fix?.hidden, retry }));
  } finally { dom.window.close(); }
}

async function autoHost(ctx: SimWorldScenarioContext) {
  const ledger = join(ctx.universeRoot, 'world.jsonl');
  recordWorldEvents([{ event: 'world-actor', at: new Date().toISOString(), by: 'loop:guardian', actor: {
    id: 'host:carrier', kind: 'host', mode: 'owner', registered: true, host: 'carrier', owner: 'RES',
    meta: { health: 'healthy', registryHealth: 'ready', tags: ['os:windows', 'role:win-test', 'arch:arm64'] },
  } }], ledger);
  const previous = process.env.RESOURCE_FACTS_LEDGER;
  process.env.RESOURCE_FACTS_LEDGER = ledger;
  let ceiling: number | undefined;
  let selected: string | undefined;
  try {
    const out = await runScenario({ root: ctx.universeRoot, store: winStore(ctx.universeRoot, () => 'b'.repeat(40)),
      pr: 48538, head, scenario: 'first-run-no-wsl', transport(alias, dir) {
        selected = alias;
        return { async deploy(steps) { ceiling = steps.find(s => s.id === 'install')?.timeout_sec; },
          async *run() { for (const id of ids) yield JSON.stringify({ id, result: 'pass', sha256: sha,
            ms: id === 'install' ? 137000 : 31, ...(id === 'install' ? { install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 137000 } } : {}),
            ...(id === 'doctor' ? { rc: 0 } : {}) }); },
          async fetch(files) { for (const file of files) writeFileSync(join(dir, file), 'frame'); },
          async stop() { return true; } };
      } });
    if (selected !== 'carrier' || ceiling !== 206 || out.result !== 'pass')
      throw Error('expected selected carrier, ceiling 206, pass; got ' + JSON.stringify({ selected, ceiling, result: out.result, reason: out.reason }));
  } finally { if (previous === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = previous; }
}

async function prlTarget(ctx: SimWorldScenarioContext) {
  const cases = [
    { hosts: [host(['prl-vm:other', 'arch:arm64'])], expected: 120 },
    { hosts: [host(['prl-vm:guest', 'prl-vm:other', 'arch:arm64'])], expected: 120 },
    { hosts: [host(['prl-vm:guest', 'arch:arm64']), host(['prl-vm:guest', 'arch:arm64'])], expected: 120 },
    { hosts: [host(['prl-vm:guest', 'arch:arm64'])], expected: 206 },
  ];
  for (const c of cases) {
    const out = await runScenario({ root: ctx.universeRoot, store: winStore(ctx.universeRoot, () => 'b'.repeat(40)),
      pr: 48538, head, scenario: 'first-run-no-wsl', dryRun: true, target: 'prl:guest@carrier', hosts: c.hosts });
    const actual = out.steps?.find(s => s.id === 'install')?.timeout_sec;
    if (actual !== c.expected) throw Error('expected ceiling ' + c.expected + ', got ' + actual + '; tags ' + JSON.stringify(c.hosts.map(h => h.tags)));
  }
}

const cases = [
  { id: 'UPDATE-FAILURE-NO-INSTALL-ETA', run: updateFailure },
  { id: 'arm64-auto-host-ledger', run: autoHost },
  { id: 'prl-target-architecture', run: prlTarget },
];
async function runCase(c: typeof cases[number], ctx: SimWorldScenarioContext) {
  try { await c.run(ctx); return { ok: true as const }; }
  catch (e) { return { ok: false as const, reason: c.id, diff: String(e) }; }
}
export const simWorldScenarios: readonly SimWorldScenario[] = [
  ...cases.map(c => ({ id: c.id, title: c.id, run: (ctx: SimWorldScenarioContext) => runCase(c, ctx) })),
  { id: 'S58-008-SCENES', title: 'Repaired review findings', async run(ctx) {
    for (const c of cases) { const result = await runCase(c, ctx); if (!result.ok) return result; }
    return { ok: true };
  } },
];
