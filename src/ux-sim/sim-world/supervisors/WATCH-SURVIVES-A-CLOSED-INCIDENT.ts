// WATCH-SURVIVES-A-CLOSED-INCIDENT (#51983, #52010): watchHeal's shut() treats an incident
// another subject already closed as done for that case only. The other open fault is still acted on.
// U1 is a synthetic incident shaped like today's ledger, not a live ledger read.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { watchHeal, type Finding } from '../../../kit/director-catch/heal.js';
import { loadIncidentPolicy, raise, resolve } from '../../../kit/incident/index.js';
import type { ActRunner } from '../../../kit/landing-audit/live.js';
import type { SurgeryPorts } from '../../../kit/director-catch/surgery.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const NOW = Date.parse('2026-12-23T01:54:00.000Z');

function seed(root: string) {
  mkdirSync(join(root, 'loop-agents/fed-auditor/catch'), { recursive: true });
  mkdirSync(join(root, 'loop-agents/heal'), { recursive: true });
  writeFileSync(join(root, 'loop-agents/heal/last-tick.json'), JSON.stringify({ at: new Date(NOW).toISOString() }));
  const { policy } = loadIncidentPolicy();
  if (!policy) throw new Error('Incident policy unavailable');
  const io = { stateRoot: root, policy };
  const opened = NOW - 60 * 60_000;
  const date = new Date(opened);
  raise(io, { key: 'watch:closed-by-other', owner: 'OP', by: 'WATCH', detail: 'already closed by another subject', clockMin: 30 }, date);
  resolve(io, 'watch:closed-by-other', { by: 'OTHER', why: 'closed before this watch' }, date);
  raise(io, { key: 'watch:still-open', owner: 'TRAIN-MANAGER', by: 'WATCH', detail: 'still a fault', clockMin: 30 }, date);
  const episode = (key: string, line: string, past: boolean, evidence: string) => ({
    line, ref: 'land', evidence, key: 'watch:' + key, owner: 'TRAIN-MANAGER',
    recipe: { owner: 'TRAIN-MANAGER', actions: ['wake:train-manager-agent', 'owner-repair'] },
    opened, deadline: past ? opened : NOW + 60_000, rung: 0, status: 'open' as const,
  });
  writeFileSync(join(root, 'loop-agents/fed-auditor/catch/heal.json'), JSON.stringify({
    episodes: {
      'closed-by-other': episode('closed-by-other', 'Batch requeue', true, 'synthetic closed incident'),
      'still-open': episode('still-open', 'Receipt regate spike', false, 'synthetic open fault'),
    },
    events: [],
  }));
  return { io, findings: new Map<string, Finding>() };
}

const door: ActRunner = () => ({ rc: 0, out: 'acted' });

function surgery(woke: string[]): SurgeryPorts {
  return {
    wake(graph) { woke.push(graph); return true; },
    value() { return true; },
    repair(cell) { return cell.id; },
  };
}

function wokeOf(root: string): string[] {
  const { readFileSync } = require('node:fs') as typeof import('node:fs');
  const raw = readFileSync(join(root, 'loop-agents/fed-auditor/catch/heal.json'), 'utf8');
  const state = JSON.parse(raw) as { episodes: Record<string, { receipt?: { out?: string }; status: string }> };
  return Object.entries(state.episodes).filter(([, e]) => e.receipt?.out?.startsWith('woke ')).map(([key]) => key);
}

/** C1: the already-closed incident is closed for that case; the other fault is still worked. */
function runCore(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, 'watch');
  const { findings } = seed(root);
  const woke: string[] = [];
  let threw: string | null = null;
  try { watchHeal(root, NOW, findings, () => true, door, 1000, surgery(woke)); }
  catch (error) { threw = error instanceof Error ? error.message : String(error); }
  const worked = wokeOf(root);
  const state = JSON.parse(require('node:fs').readFileSync(join(root, 'loop-agents/fed-auditor/catch/heal.json'), 'utf8'));
  const closedStatus = state.episodes['closed-by-other']?.status;
  ctx.recorder.event('watch.closed-incident', { threw, woke, worked, closedStatus });
  if (closedStatus !== 'closed') return Promise.resolve({ ok: false, diff: `expected closed-by-other status closed, observed ${closedStatus ?? 'missing'}`, reason: 'WATCH did not close the already-resolved case' });
  if (threw) return Promise.resolve({ ok: false, diff: threw, reason: 'a closed incident stopped WATCH' });
  if (!worked.includes('still-open')) return Promise.resolve({ ok: false, diff: `worked ${worked.join(',') || 'none'}`, reason: 'WATCH stopped after the closed incident' });
  if (!woke.includes('pregate-receipt-collect')) return Promise.resolve({ ok: false, diff: `woke ${woke.join(',') || 'none'}`, reason: 'WATCH recorded a wake without invoking the open fault action' });
  return Promise.resolve({ ok: true });
}

/** E1: with the repair door off (no surgery ports), the same scene does not wake the open fault. */
function runRepairOff(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, 'watch-off');
  const { findings } = seed(root);
  let threw: string | null = null;
  try { watchHeal(root, NOW, findings, () => true, door, 1000); }
  catch (error) { threw = error instanceof Error ? error.message : String(error); }
  const worked = (() => { try { return wokeOf(root); } catch { return []; } })();
  ctx.recorder.event('watch.repair-off', { threw, worked });
  if (worked.includes('still-open')) return Promise.resolve({ ok: false, diff: `repair off still woke ${worked.join(',')}`, reason: 'repair off was not red' });
  return Promise.resolve({ ok: true });
}

/** U1: in a synthetic ledger-shaped case, WATCH closes the resolved case and works the open fault. */
function runSynthetic(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, 'watch-ledger');
  const { io, findings } = seed(root);
  const { readIncidents } = require('../../../kit/incident/index.js') as typeof import('../../../kit/incident/index.js');
  const before = readIncidents(io).map(i => ({ key: i.key, state: i.state }));
  const woke: string[] = [];
  let threw: string | null = null;
  try { watchHeal(root, NOW, findings, () => true, door, 1000, surgery(woke)); }
  catch (error) { threw = error instanceof Error ? error.message : String(error); }
  const state = JSON.parse(require('node:fs').readFileSync(join(root, 'loop-agents/fed-auditor/catch/heal.json'), 'utf8'));
  const closedStatus = state.episodes['closed-by-other']?.status;
  ctx.recorder.event('watch.synthetic', { before, threw, woke, closedStatus });
  if (closedStatus !== 'closed') return Promise.resolve({ ok: false, diff: `expected synthetic closed-by-other status closed, observed ${closedStatus ?? 'missing'}`, reason: 'WATCH did not close the synthetic resolved case' });
  const closed = before.some(i => i.state === 'resolved');
  const open = before.some(i => i.state !== 'resolved');
  if (!closed || !open) return Promise.resolve({ ok: false, diff: JSON.stringify(before), reason: 'synthetic ledger was not one closed and one open' });
  if (threw) return Promise.resolve({ ok: false, diff: threw, reason: 'synthetic closed incident stopped WATCH' });
  if (!wokeOf(root).includes('still-open')) return Promise.resolve({ ok: false, diff: 'open synthetic fault was not worked', reason: 'WATCH did not continue' });
  return Promise.resolve({ ok: true });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'WATCH-SURVIVES-A-CLOSED-INCIDENT', title: 'A closed incident closes only that case; WATCH keeps working the rest', run: runCore },
  { id: 'WATCH-SURVIVES-REPAIR-OFF', title: 'With repair off the same scene is red', run: runRepairOff },
  { id: 'WATCH-SURVIVES-SYNTHETIC-LEDGER', title: 'Synthetic incident drawn like today ledger', run: runSynthetic },
];
