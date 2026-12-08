import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { supplyTick } from './index.js';

export const supplyHome = (root: string) => join(root, 'loop-agents', 'dsp', 'supply-watermark');

export function formatSupplyWatermark(row: ReturnType<typeof supplyTick>): string {
  const o = row.observation;
  return `supply watermark · ${row.status} · 큐 ${o.queue} · pregate ${o.pregate ?? '?'} · 배치 ${o.batches ?? '?'} · 실행 중 손 ${o.hands ?? '?'} · 칸 ${row.count}${row.host ? ` · ${row.host}` : ''} · ${row.reason}`;
}

export function savedSupplyWatermark(stateRoot: string): string {
  try {
    const row = JSON.parse(readFileSync(join(supplyHome(stateRoot), 'latest.json'), 'utf8')) as ReturnType<typeof supplyTick> & { at: string };
    return `${formatSupplyWatermark(row)} · ${row.at}`;
  } catch {
    return 'supply watermark · 관측 없음';
  }
}
