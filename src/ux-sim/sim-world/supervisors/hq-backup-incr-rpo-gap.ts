// cell: HQ-BACKUP-INCR-SCHEDULE-RPO-GAP — 백업 증분 일정이 RPO 기준(incr_min 300) 안에 들어온다.
// 관측: graphs/policies/hq-backup-chain.yaml 의 crons(정책 하나 소스) · 판정: 세 구간의 최대 간격 < incr_min.
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { SimWorldScenario } from '../types.js';

const repo = join(import.meta.dir, '../../../..');

export const cronMin = (cron: string): number[] => {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5 || fields.slice(2).some((field) => field !== '*') || !/^\d+$/.test(fields[0]) || !/^\d+(,\d+)*$/.test(fields[1])) throw new Error(`Unsupported daily cron: ${cron}`);
  const minute = Number(fields[0]);
  const hours = fields[1].split(',').map(Number);
  if (minute > 59 || hours.some((hour) => hour > 23) || new Set(hours).size !== hours.length) throw new Error(`Invalid daily cron: ${cron}`);
  return hours.map((hour) => hour * 60 + minute).sort((a, b) => a - b);
};

export const backupRpoScenario = (root: string): SimWorldScenario => ({
  id: 'HQ-BACKUP-INCR-SCHEDULE-RPO-GAP',
  title: 'Every backup incr gap — full→first incr · incr-to-incr · last incr→next full — stays under incr_min',
  async run(ctx) {
    const policy = parse(readFileSync(join(root, 'graphs/policies/hq-backup-chain.yaml'), 'utf8')) as any;
    const trigger = readGraphFile(join(root, 'graphs/triggers/hq-backup-chain-incr.yaml')) as any;
    const fullTrigger = readGraphFile(join(root, 'graphs/triggers/hq-backup-chain-full.yaml')) as any;

    const fullCron: string = policy.schedule.full_cron;
    const incrCron: string = policy.schedule.incr_cron;
    const incrMin: number = policy.rpo.incr_min;

    // one source: the triggers carry the policy crons
    const oneSource = trigger.loop.trigger.cron === incrCron && fullTrigger.loop.trigger.cron === fullCron;

    const full = cronMin(fullCron)[0];
    const incr = cronMin(incrCron);
    const day = 24 * 60;
    const wrap = (a: number, b: number) => (b > a ? b - a : b + day - a);
    const gaps = [wrap(full, incr[0])];
    for (let i = 1; i < incr.length; i++) gaps.push(incr[i] - incr[i - 1]);
    gaps.push(wrap(incr[incr.length - 1], full)); // last incr → next day's full
    const maxGap = Math.max(...gaps);
    const ok = oneSource && maxGap < incrMin;
    ctx.recorder.event('backup-incr-rpo', { incrCron, fullCron, incrMin, gaps, maxGap, oneSource });
    return ok
      ? { ok: true }
      : { ok: false, diff: `max gap ${maxGap}min ≥ incr_min ${incrMin}min (gaps=${JSON.stringify(gaps)}${oneSource ? '' : ' · trigger/policy cron mismatch'})` };
  },
});

export const simWorldScenarios: readonly SimWorldScenario[] = [backupRpoScenario(repo)];
