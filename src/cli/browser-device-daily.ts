import type { Command } from 'commander';
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { debug } from '../debug/log.js';
import { deviceReceiptFailure, validateDeviceReceipt } from './browser-device-lane.js';

function root() {
  const dir = join(getElanousConfigDir(), 'browser-device-lane');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}
export function deviceAttemptPath() { return join(root(), 'attempts.jsonl'); }

// Seal yesterday's UTC evidence once. Repeated scheduler invocations and restarts
// return the same report; missing hardware evidence is never converted to a pass.
export function dailyDeviceReport(files: string[], day: string) {
  const start = Date.parse(day + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(start)
    || new Date(start).toISOString().slice(0, 10) !== day
    || start >= Date.parse(new Date().toISOString().slice(0, 10))) throw new Error('Use a completed UTC day');
  const output = join(root(), day + '.json');
  try { return JSON.parse(readFileSync(output, 'utf8')); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  const rows: Record<string, unknown>[] = [];
  let invalid = false;
  for (const file of files) {
    try {
      for (const line of readFileSync(file, 'utf8').split(/\r?\n/).filter(s => s.trim())) {
        const r = JSON.parse(line);
        validateDeviceReceipt(r);
        if (Number(r.at) >= start && Number(r.at) < start + 86_400_000) rows.push(r);
      }
    } catch { invalid = true; }
  }
  const matrix = ['A', 'B', 'C', 'D'].map(scene => {
    const lanes = ['darwin', 'win32'].map(platform => {
      const attempts = rows.filter(r => r.scene === scene && r.platform === platform).sort((a, b) => Number(a.at) - Number(b.at));
      const last = attempts.at(-1);
      const mixed = new Set(attempts.map(r => r.device)).size > 1 || new Set(attempts.map(r => r.version)).size > 1;
      const reason = invalid ? 'Unreadable or invalid receipts' : mixed ? 'Mixed device or version evidence'
        : last ? deviceReceiptFailure(last) : 'Missing real-device attempt';
      return { platform, reason, attempts: attempts.length };
    });
    const ok = lanes.every(l => l.reason === null);
    return { scene, ok, lanes, failureCell: ok ? null : {
      id: `BROWSER-REAL-DEVICE-${day}-${scene}`, status: 'open',
      reason: lanes.filter(l => l.reason).map(l => `${l.platform}: ${l.reason}`).join('; '),
      next: `Repair scene ${scene}, rerun on the affected device, and use SimKit replay until verified.`,
    } };
  });
  const result = { ok: matrix.every(r => r.ok), day, matrix };
  const temp = output + '.' + crypto.randomUUID() + '.tmp';
  try {
    writeFileSync(temp, JSON.stringify(result) + '\n', { mode: 0o600, flag: 'wx' });
    try { linkSync(temp, output); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
  } finally { unlinkSync(temp); }
  const saved = JSON.parse(readFileSync(output, 'utf8'));
  debug.log('browser.device-lane', 'daily.sealed', { day, failures: saved.matrix.filter((r: { ok: boolean }) => !r.ok).length });
  return saved;
}

export function registerDeviceDaily(lane: Command, report: (r: { ok: boolean; reason?: string }) => void) {
  lane.command('daily [ledgers...]').description('Seal four daily regression rows and open failure cells from observed receipts')
    .option('--day <date>', 'Completed UTC day (YYYY-MM-DD); defaults to yesterday')
    .action((files: string[], opts: { day?: string }) => {
      try {
        const result = dailyDeviceReport(files.length ? files : [deviceAttemptPath()],
          opts.day ?? new Date(Date.now() - 86_400_000).toISOString().slice(0, 10));
        writeFileSync(join(root(), 'daily-sealed.json'), JSON.stringify(result), { mode: 0o600 });
        report(result);
      } catch {
        report({ ok: false, reason: 'Daily report unavailable. Check the completed UTC day, receipts and storage.' });
      }
    });
}
