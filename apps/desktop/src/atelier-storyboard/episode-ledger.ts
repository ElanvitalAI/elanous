import { randomUUID } from 'node:crypto';
import { closeSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import policy from '../../../../graphs/policies/atelier-storyboard.yaml';
import { join } from 'node:path';
import type { CostLedger, CostReceipt } from '../../../../src/kit/provider-pick/resolve.js';

// One budget row belongs to one board directory. Absence or malformed input never grants spending.
export const BUDGET_FILE = 'episode-budget.json';
export const COST_FILE = 'cost-ledger.jsonl';

/** Set the policy limit once; a resumed episode keeps its original approval. */
export function openScheduledEpisodeLedger(dir: string, board: string, shot: string, limit: unknown) {
  const session = openEpisodeLedger(dir, board, shot);
  try {
    if (!session.budget && validCost(limit)) return { ...session, ...session.setBudget(limit) };
    return session;
  } catch (error) { session.release(); throw error; }
}
type Stored = Omit<CostReceipt, 'ledger'> & { outcome: 'pending' | 'ok' | 'failed' | 'over-budget'; board: string; shot: string; est_usd: number | null; usd: number | null; artifact: string | null; reason?: string };
const validCost = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** Lock spans budget read, approval, reservation and settlement. */
export function openEpisodeLedger(dir: string, board: string, shot: string) {
  const lock = join(dir, '.episode-cost.lock');
  let fd: number;
  try { fd = openSync(lock, 'wx', 0o600); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const contents = readFileSync(lock, 'utf8');
    if (contents === '') {
      if (Date.now() - statSync(lock).mtimeMs <= policy.empty_lock_stale_ms) throw error;
    } else {
      const owner = Number(contents);
      if (!Number.isSafeInteger(owner) || owner <= 0) throw error;
      try { process.kill(owner, 0); throw error; }
      catch (probe) { if ((probe as NodeJS.ErrnoException).code !== 'ESRCH') throw probe; }
    }
    unlinkSync(lock);
    fd = openSync(lock, 'wx', 0o600);
  }
  writeFileSync(fd, String(process.pid));
  let released = false;
  const release = () => { if (!released) { released = true; closeSync(fd); unlinkSync(lock); } };
  try {
    let budget: { limit: number; spent: number } | null = null;
    let version = '';
    try {
      const row = JSON.parse(readFileSync(join(dir, BUDGET_FILE), 'utf8'));
      if (row && validCost(row.limit_usd) && typeof row.version === 'string' && /^[\w.-]{1,80}$/.test(row.version)) {
        budget = { limit: row.limit_usd, spent: 0 }; version = row.version;
      }
    } catch { /* missing and malformed budget both fail closed */ }
    const path = join(dir, COST_FILE);
    let lines: Stored[] = [];
    try {
      const text = readFileSync(path, 'utf8');
      lines = text.split('\n').filter(Boolean).map(line => JSON.parse(line));
      for (const row of lines) {
        if ((row.est_usd != null && !validCost(row.est_usd)) || (row.usd != null && !validCost(row.usd))) throw Error('Invalid ledger');
        if (budget && row.outcome !== 'over-budget') budget.spent += row.usd ?? row.est_usd ?? 0;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const save = () => {
      const tmp = join(dir, '.episode-cost-' + randomUUID());
      try { writeFileSync(tmp, lines.map(row => JSON.stringify(row)).join('\n') + (lines.length ? '\n' : ''), { mode: 0o600, flag: 'wx' }); renameSync(tmp, path); }
      catch (error) { try { unlinkSync(tmp); } catch {} throw error; }
    };
    const ledger: CostLedger = {
      async reserve(row) {
        if (lines.some(line => line.callId === row.callId)) throw Error('Duplicate call');
        const { ledger: _ledger, ...safe } = row;
        lines.push({ ...safe, board, shot, est_usd: row.estimate, usd: null, artifact: null, outcome: 'pending' });
        save();
      },
      async finish(callId, actual, artifactId) {
        const row = lines.find(line => line.callId === callId);
        if (!row || row.outcome !== 'pending') throw Error('Missing reservation');
        row.actual = actual; row.usd = actual; row.artifactId = artifactId;
        row.artifact = artifactId || null; row.outcome = artifactId ? 'ok' : 'failed';
        save();
      },
    };
    /** One line for a call that was refused and never made: $0, the reason, and outside every total. */
    const refuse = (row: Omit<CostReceipt, 'ledger' | 'actual' | 'artifactId'>) => {
      lines.push({ ...row, actual: 0, artifactId: '', board, shot, est_usd: row.estimate, usd: 0, artifact: null, outcome: 'over-budget', reason: 'over-approved-price' });
      save();
    };
    const setBudget = (limit: number) => {
      if (budget || !validCost(limit)) throw Error('Invalid budget');
      const nextVersion = board;
      if (!/^[\w.-]{1,80}$/.test(nextVersion)) throw Error('Invalid board');
      writeFileSync(join(dir, BUDGET_FILE), JSON.stringify({ version: nextVersion, limit_usd: limit }) + '\n', { mode: 0o600, flag: 'wx' });
      const spent = lines.filter(row => row.outcome !== 'over-budget').reduce((sum, row) => sum + (row.usd ?? row.est_usd ?? 0), 0);
      budget = { limit, spent }; version = nextVersion;
      return { budget, version };
    };
    /** Part of `spent` that no provider has confirmed: an estimate, and to be shown as one. */
    const estimated = lines.filter(row => row.outcome !== 'over-budget' && row.usd == null).reduce((sum, row) => sum + (row.est_usd ?? 0), 0);
    const shotLines = lines.filter(row => row.shot === shot && row.outcome !== 'over-budget');
    const attempts = shotLines.length;
    // An interrupted call may already have been billed; do not buy the same shot again.
    const interrupted = shotLines.some(row => row.outcome === 'pending');
    const completed = shotLines.filter(row => row.outcome === 'ok').at(-1);
    return { budget, version, ledger, release, setBudget, refuse, attempts, estimated, interrupted, artifact: completed?.artifact ?? null };
  } catch (error) { release(); throw error; }
}
