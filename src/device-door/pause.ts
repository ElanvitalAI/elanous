// Host-controlled calm state for the house door. The state is private, atomic, and survives an Elanous restart.
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const DEFAULT_PAUSE_LINE = 'Please wait.';
const LINE_MOST = 200;
export interface DevicePauseState { readonly paused: boolean; readonly line: string }
export interface DevicePauseStore { readonly get: () => DevicePauseState; readonly set: (state: DevicePauseState) => DevicePauseState }

const lineOf = (value: unknown): string => {
  const line = typeof value === 'string' ? value.replace(/[\p{C}]+/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, LINE_MOST) : '';
  return line || DEFAULT_PAUSE_LINE;
};
const valid = (value: unknown): DevicePauseState => {
  if (!value || typeof value !== 'object' || typeof (value as { paused?: unknown }).paused !== 'boolean') throw new Error('the device pause state cannot be read');
  return { paused: (value as { paused: boolean }).paused, line: lineOf((value as { line?: unknown }).line) };
};

export function createDevicePauseStore(dir: string): DevicePauseStore {
  const file = join(dir, 'device-door-pause.json');
  const get = (): DevicePauseState => {
    try {
      const stat = lstatSync(file);
      if (!stat.isFile() || (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)) throw new Error('the device pause state must be a private file');
      return valid(JSON.parse(readFileSync(file, 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { paused: false, line: DEFAULT_PAUSE_LINE };
      throw error;
    }
  };
  const set = (state: DevicePauseState): DevicePauseState => {
    const next = { paused: !!state.paused, line: lineOf(state.line) };
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const half = `${file}.${process.pid}.tmp`;
    writeFileSync(half, JSON.stringify(next), { mode: 0o600 });
    renameSync(half, file);
    return next;
  };
  return { get, set };
}

import { readScreensPaused } from '../home/hue.js';
import type { MakeDoorRule } from './door-rules.js';

export const PAUSED_WORK_ITEM = {
  i: 'paused',
  name: '잠시 쉽니다',
  s: 'done' as const,
  front: true as const,
  result: { kind: 'line' as const, text: '잠시 쉽니다' },
};

/** When paused by a Hue button long press, all screens show only the pause notice and new spoken requests wait. */
export const pause: MakeDoorRule = (house) => {
  if (!house.root) return {};
  const root = house.root;
  return {
    sees: (list, device) => {
      if (!device.may.includes('see')) return [];
      return readScreensPaused(root) ? [PAUSED_WORK_ITEM] : list;
    },
    says: () => (readScreensPaused(root) ? { why: 'paused', text: '잠시 쉽니다' } : undefined),
  };
};
