import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { addAnswer, emptyHour, percentile, visitorForDay, type HourNumbers } from '../../app-run/numbers.js';

type Day = { salt: string; hours: HourNumbers[] };
const DAY = 86400000;
/** Private per-app, per-day aggregates. Caller supplies a trusted transport peer, never a header. */
export function createAppNumbers(appDir: string, now: () => number = Date.now, retentionDays = 7) {
  const dir = join(appDir, '.numbers');
  const filename = (day: string) => join(dir, `${day}.json`);
  const read = (day: string): Day | undefined => {
    try { return JSON.parse(readFileSync(filename(day), 'utf8')) as Day; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
  };
  const write = (day: string, value: Day) => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temporary = join(dir, `.pending-${randomUUID()}`);
    try { writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' }); renameSync(temporary, filename(day)); }
    finally { try { unlinkSync(temporary); } catch {} }
  };
  const prune = (clock: number) => {
    if (!existsSync(dir)) return;
    const cutoff = new Date(clock - (retentionDays - 1) * DAY).toISOString().slice(0, 10);
    for (const file of readdirSync(dir)) if (/^\d{4}-\d{2}-\d{2}\.json$/.test(file) && file.slice(0, 10) < cutoff) unlinkSync(join(dir, file));
  };
  return {
    begin(address?: string) {
      const start = now();
      const date = new Date(start);
      const day = date.toISOString().slice(0, 10);
      const hour = emptyHour(date).hour;
      prune(start);
      const data = read(day) ?? { salt: randomBytes(32).toString('hex'), hours: [] };
      const visitor = address ? visitorForDay(address, Buffer.from(data.salt, 'hex')) : null;
      const index = data.hours.findIndex(row => row.hour === hour);
      const row = index < 0 ? emptyHour(date) : data.hours[index]!;
      const next = { ...row, requests: row.requests + 1, visitors: visitor && !row.visitors.includes(visitor) ? [...row.visitors, visitor] : row.visitors };
      if (index < 0) data.hours.push(next); else data.hours[index] = next;
      write(day, data);
      let ended = false;
      return (status: number, bytes: number) => {
        if (ended) return;
        ended = true;
        const saved = read(day);
        if (!saved) return;
        const position = saved.hours.findIndex(item => item.hour === hour);
        if (position < 0) return;
        const current = saved.hours[position]!;
        const updated = addAnswer(current, null, status, Math.max(0, now() - start), bytes);
        saved.hours[position] = { ...updated, requests: current.requests };
        write(day, saved);
      };
    },
    read() {
      prune(now());
      const days = existsSync(dir) ? readdirSync(dir).filter(file => /^\d{4}-\d{2}-\d{2}\.json$/.test(file)).sort().map(file => {
        const data = read(file.slice(0, 10))!;
        return { day: file.slice(0, 10), visitors: [...new Set(data.hours.flatMap(row => row.visitors))], hours: data.hours };
      }) : [];
      const rows = days.flatMap(day => day.hours);
      const requests = rows.reduce((sum, row) => sum + row.requests, 0);
      const errors = rows.reduce((sum, row) => sum + row.answers['4xx'] + row.answers['5xx'], 0);
      const aggregate = { ...emptyHour(new Date(now())), durationsMs: rows.flatMap(row => row.durationsMs) };
      return { requests, errorShare: requests ? errors / requests : 0, medianMs: percentile(aggregate, 0.5), days };
    },
  };
}
