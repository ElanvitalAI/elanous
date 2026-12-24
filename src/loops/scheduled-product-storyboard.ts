import { createHash } from 'node:crypto';
import { Database } from 'bun:sqlite';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parse } from 'yaml';
import { readGraphFile } from '../graph-v2/graph-document.js';
import { initial, templateDirector } from '../../apps/desktop/src/atelier-storyboard/storyboard-model.js';
import { policy, shots, type Shotlist } from '../kit/atelier-storyboard/shotlist.js';
import { getGraphTriggerDispatchBinding } from './graph-trigger-dispatch-lease.js';
import { scheduledLocalDay } from './scheduled-product-daily-ledger.js';
import { connection, refresh } from '../../apps/desktop/src/atelier-storyboard/storyboard-engines.js';
import { scheduledStoryboard } from '../../apps/desktop/src/atelier-storyboard/scheduled-storyboard.js';
import type { ShotRunner } from '../../apps/desktop/src/atelier-storyboard/storyboard-run.js';
import { sendPrivateDraft, sendPrivateMessage } from '../video-pipeline/telegram-video-sender.js';
import type { HyperframesProject, RenderResult } from '../video-pipeline/recipes/hyperframes.js';
import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration, type GraphCapabilityContract } from '../graph-runner/capabilities.js';
import { dispatchProductPhotos, productPhotoFolder } from './product-photo-trigger.js';
import { scheduledProductLimit } from './scheduled-product-limit.js';
import { openScheduledDailyLedger, scheduledDailyCostLedger } from './scheduled-product-daily-ledger.js';

const contract: GraphCapabilityContract = {
  id: 'atelier.storyboard-scheduled-photo@1',
  input: { type: 'object', required: ['photo', 'contentHash'], properties: { photo: { type: 'string' }, contentHash: { type: 'string' } } },
  output: { type: 'object', properties: { delivered: { type: 'boolean' } }, required: ['delivered'] },
};

export type ProductStoryboardDevices = {
  runner?: ShotRunner;
  /** Offline fixture: retain the runner and ledger while replacing provider devices. */
  connection?: typeof connection;
  prepareBoard?: (board: Shotlist) => void;
  render?: (project: HyperframesProject) => Promise<RenderResult>;
  message?: (text: string) => Promise<void>;
  draft?: (file: string, caption: string) => Promise<void>;
  /** Offline fixture only: production uses the existing Telegram owner configuration. */
  ownerId?: string;
  now?: () => Date;
};

/** One worker per state folder. SQLite releases the lock even when its process dies. */
export async function runProductStoryboardWorker(root: string, stateRoot: string, devices: ProductStoryboardDevices = {}) {
  mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
  const db = new Database(join(stateRoot, 'scheduled-product-worker.sqlite'), { create: true });
  try {
    db.exec('PRAGMA busy_timeout = 0');
    try { db.exec('BEGIN IMMEDIATE'); }
    catch (error) {
      if ((error as { code?: string }).code === 'SQLITE_BUSY') return false;
      throw error;
    }
    try { await tickProductStoryboards(root, stateRoot, devices); db.exec('COMMIT'); }
    catch (error) { db.exec('ROLLBACK'); throw error; }
    return true;
  } finally { db.close(); }
}

/** A full trigger tick calls this with its pinned checkout and isolated state root. */
export async function tickProductStoryboards(root: string, stateRoot: string, devices: ProductStoryboardDevices = {}) {
  const policyPath = join(root, 'graphs/policies/atelier-storyboard.yaml');
  const folder = productPhotoFolder(policyPath);
  if (!folder) return [];
  const policy = parse(readFileSync(policyPath, 'utf8')) as { scheduled_budget_usd?: unknown; scheduled_daily_budget_usd?: unknown; regen_max?: number };
  let registry = registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), contract);
  registry = registerGraphCapabilityProviderDeclaration(registry, {
    id: 'scheduled-product-storyboard', provides: [contract.id], tier: 'free',
    invoke: async context => {
      const input = context.input as { photo: string; contentHash: string };
      if (!/^[a-f0-9]{64}$/.test(input.contentHash)) throw new Error('Invalid photo identity');
      const bytes = readFileSync(input.photo);
      if (createHash('sha256').update(bytes).digest('hex') !== input.contentHash) throw new Error('Photo changed before processing');
      const dir = join(stateRoot, 'storyboards', input.contentHash);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const photo = join(dir, basename(input.photo));
      writeFileSync(photo, bytes, { mode: 0o600 });
      const state = initial('en');
      Object.assign(state.brief, { goal: 'Product film', photo: basename(photo) });
      const signal = context.signal ?? new AbortController().signal;
      state.board = await templateDirector(state.brief, signal);
      devices.prepareBoard?.(state.board);
      const approved = () => {
        const film = scheduledProductLimit(stateRoot, policy.scheduled_budget_usd, devices.ownerId);
        const day = scheduledProductLimit(stateRoot, policy.scheduled_daily_budget_usd, devices.ownerId, 'day');
        return { film, day };
      };
      const decisions = approved();
      const limit = decisions.day === undefined ? undefined : decisions.film;
      const denialReason = decisions.film === undefined ? 'per-film limit not confirmed' : decisions.day === undefined ? 'daily limit not confirmed' : undefined;
      const engine = (devices.connection ?? connection)();
      if (!devices.runner && limit !== undefined)
        refresh(state, await engine.detect('en', join(stateRoot, 'seats.json')), true);
      const runner = devices.runner ?? engine.runner(dir, state.brief, undefined, undefined, policy.regen_max,
        ledger => scheduledDailyCostLedger(ledger, stateRoot, devices.now ?? (() => new Date()), () => {
          const current = approved();
          return current.film === undefined ? undefined : current.day;
        }));
      const result = await scheduledStoryboard({
        board: state.board, folder: dir, photo, image: new Blob([bytes]), limit, denialReason,
        dailyAvailable: estimate => {
          try {
            const current = approved();
            if (current.film === undefined || current.day === undefined) return false;
            const daily = openScheduledDailyLedger(stateRoot, devices.now ?? (() => new Date()));
            try { return daily.spent() + estimate <= current.day + Number.EPSILON * Math.max(1, current.day) * 4; }
            finally { daily.close(); }
          } catch { return false; }
        },
        runner, signal, notify: devices.message ?? sendPrivateMessage, render: devices.render,
      });
      if (result.result.outcome !== 'ok') throw new Error('Draft render failed');
      const budget = result.budget;
      const money = budget ? `$${budget.spent.toFixed(2)} of $${budget.limit.toFixed(2)}${result.estimated > 0 ? ` (estimated: $${result.estimated.toFixed(2)})` : ''}` : '$0.00 of no limit set';
      await (devices.draft ?? sendPrivateDraft)(result.result.master, `Product film · ${state.brief.seconds}s · ${money}${result.fallback.length ? ` · Still image: ${result.fallback.join(', ')}` : ''}`);
      return { ok: true, outcome: 'done', result: { delivered: true } };
    },
  });
  const graphPath = join(root, 'graphs/atelier-storyboard/scheduled-photo.yaml');
  const graph = readGraphFile(graphPath) as { graph_id?: unknown };
  if (typeof graph?.graph_id !== 'string' || !graph.graph_id.trim()) throw new Error('Invalid scheduled storyboard graph identity');
  mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
  const waiting = new Database(join(stateRoot, 'scheduled-product-waiting.sqlite'), { create: true });
  try {
    waiting.exec(`PRAGMA synchronous = FULL; CREATE TABLE IF NOT EXISTS waiting (
      hash TEXT PRIMARY KEY, photo TEXT NOT NULL, queued INTEGER NOT NULL, day TEXT NOT NULL
    ) STRICT; CREATE TABLE IF NOT EXISTS events (message TEXT NOT NULL, day TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS notices (day TEXT PRIMARY KEY) STRICT`);
    const now = devices.now ?? (() => new Date());
    const day = scheduledLocalDay(now());
    const probe = initial('en');
    Object.assign(probe.brief, { goal: 'Product film', photo: 'photo' });
    const board = await templateDirector(probe.brief, new AbortController().signal);
    probe.board = board;
    devices.prepareBoard?.(board);
    if (!devices.runner && scheduledProductLimit(stateRoot, policy.scheduled_budget_usd, devices.ownerId) !== undefined
      && scheduledProductLimit(stateRoot, policy.scheduled_daily_budget_usd, devices.ownerId, 'day') !== undefined) {
      const engine = (devices.connection ?? connection)();
      refresh(probe, await engine.detect('en', join(stateRoot, 'seats.json')), true);
    }
    const firstPick = shots(board)[0]?.pick;
    const firstEstimate = firstPick?.source === 'subscription' ? 0 : firstPick?.est_usd;
    const results = await dispatchProductPhotos({ folder, graphId: graph.graph_id,
      graphPath, registryRoot: stateRoot, stateRoot,
      graphRunOptions: { quiet: true, deps: { capabilityProviders: registry } },
      prepare: async inputs => {
        const unique = new Map(inputs.map(input => [input.dedupeKey, input]));
        const rows = waiting.query('SELECT hash, photo, queued FROM waiting ORDER BY queued, rowid').all() as { hash: string; photo: string; queued: number }[];
        for (const row of rows) if (!unique.has(row.hash)) {
          waiting.query('DELETE FROM waiting WHERE hash = ?').run(row.hash);
          waiting.query('INSERT INTO events VALUES (?, ?)').run(`Dropped missing photo: ${row.photo}`, day);
        }
        const order = new Map(rows.map((row, index) => [row.hash, index]));
        return [...unique.values()].sort((a, b) => (order.get(a.dedupeKey) ?? rows.length) - (order.get(b.dedupeKey) ?? rows.length));
      },
      beforeDispatch: async input => {
        if (getGraphTriggerDispatchBinding(input, { registryRoot: stateRoot })) {
          waiting.query('DELETE FROM waiting WHERE hash = ?').run(input.dedupeKey);
          return true;
        }
        const film = scheduledProductLimit(stateRoot, policy.scheduled_budget_usd, devices.ownerId);
        const dailyLimit = scheduledProductLimit(stateRoot, policy.scheduled_daily_budget_usd, devices.ownerId, 'day');
        let defer = false;
        if (film !== undefined && dailyLimit !== undefined) {
          try {
            const daily = openScheduledDailyLedger(stateRoot, now);
            try {
              const spent = daily.spent();
              defer = spent >= dailyLimit || (typeof firstEstimate === 'number' && Number.isFinite(firstEstimate) && firstEstimate > 0 && spent + firstEstimate > dailyLimit + Number.EPSILON * Math.max(1, dailyLimit) * 4);
            } finally { daily.close(); }
          } catch { /* damaged spending record makes the film still-only */ }
        }
        if (defer) {
          const photo = (input.payload as { photo: string }).photo;
          waiting.query('INSERT INTO waiting (hash, photo, queued, day) VALUES (?, ?, ?, ?) ON CONFLICT(hash) DO UPDATE SET photo = excluded.photo').run(input.dedupeKey, photo, now().getTime(), day);
          return false;
        }
        waiting.query('DELETE FROM waiting WHERE hash = ?').run(input.dedupeKey);
        return true;
      },
    });
    const count = (waiting.query('SELECT COUNT(*) AS n FROM waiting').get() as { n: number }).n;
    if (count && !waiting.query('SELECT day FROM notices WHERE day = ?').get(day)) {
      await (devices.message ?? sendPrivateMessage)(`${count} photo${count === 1 ? '' : 's'} waiting until tomorrow.`);
      waiting.query('INSERT OR IGNORE INTO notices VALUES (?)').run(day);
    }
    return results;
  } finally { waiting.close(); }
}
