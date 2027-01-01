// Observation: sequential per-member Parallels status + screen capture with per-member timeout.
// Boundary: only journaled office members are queried or captured; never base or foreign VMs.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OverlayOptions } from 'sharp';
import { loadSharp } from '../image/load-sharp.js';
import { prlTarget } from './win-scenario-prlctl-transport.js';
import { liveOfficeDeps, type OfficeDeps, type OfficeMember } from './win-office.js';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const TILE_W = 400;
const SCREEN_H = 225; // not-policy: fixed thumbnail height in the output image format.
const LABEL_H = 55; // not-policy: fixed label-bar height in the output image format.
const TILE_H = SCREEN_H + LABEL_H;
const GAP = 16;
const PAD = 16;

type JournalMember = OfficeMember & { part?: string };
type Journal = { carrier: string; base: string; members: JournalMember[] };

export type OfficeLookTile = {
  name: string;
  shortName: string;
  state: string;
  part: string;
  capturedAt: string;
  png: Buffer | null;
  reason?: string;
};

export type OfficeLookResult = {
  carrier: string;
  capturedAt: string;
  gridPng: Buffer;
  tiles: OfficeLookTile[];
};

export type LookDeps = {
  office: OfficeDeps;
  capture(target: string, timeoutMs: number): Promise<Buffer>;
  partOf?(name: string): string | undefined;
  now?(): Date;
  captureTimeoutMs?: number;
};

export function shortMemberName(name: string): string {
  return name.replace(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-/i, 'pc-');
}

function escXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      // Bound each capture so an unresponsive PC cannot block the sequential grid.
      timer = setTimeout(() => reject(Error('capture timed out')), ms);
    }),
  ]).finally(() => { if (timer) clearTimeout(timer); });
}

function readJournal(carrier: string, o: OfficeDeps): Journal {
  const path = join(o.root, carrier + '.json');
  if (!existsSync(path)) return { carrier, base: o.base, members: [] };
  let parsed: unknown;
  try { parsed = JSON.parse(readFileSync(path, 'utf8')); }
  catch { throw Error('Unreadable office data'); }
  const j = parsed as Journal;
  if (!j || j.carrier !== carrier || j.base !== o.base || !Array.isArray(j.members)) throw Error('Invalid office journal');
  for (const m of j.members) {
    prlTarget({ prlHost: carrier, prlVm: m.name, prlSnapshot: o.policy.snapshot });
    if (m.name === o.base || !['creating', 'booting', 'prepared', 'retired'].includes(m.phase) ||
        (m.uuid !== undefined && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(m.uuid))) {
      throw Error('Invalid office member');
    }
  }
  if (new Set(j.members.map(m => m.name)).size !== j.members.length) throw Error('Duplicate office member');
  return j;
}

function greyScreenSvg(reason: string): Buffer {
  return Buffer.from(
    `<svg width="${TILE_W}" height="${SCREEN_H}" xmlns="http://www.w3.org/2000/svg">` +
    `<rect width="${TILE_W}" height="${SCREEN_H}" fill="#4b5563"/>` +
    `<text x="${TILE_W / 2}" y="${SCREEN_H / 2}" text-anchor="middle" dominant-baseline="middle" ` +
    `fill="#f3f4f6" font-size="18" font-family="sans-serif">${escXml(reason.slice(0, 42))}</text></svg>`,
  );
}

function labelBarSvg(tile: OfficeLookTile): Buffer {
  const line1 = `${tile.shortName} · ${tile.state}`;
  const line2 = `${tile.part} · ${tile.capturedAt}`;
  return Buffer.from(
    `<svg width="${TILE_W}" height="${LABEL_H}" xmlns="http://www.w3.org/2000/svg">` +
    `<rect width="${TILE_W}" height="${LABEL_H}" fill="#1f2937"/>` +
    `<text x="12" y="22" fill="#f9fafb" font-size="14" font-weight="bold" font-family="sans-serif">${escXml(line1)}</text>` +
    `<text x="12" y="42" fill="#9ca3af" font-size="12" font-family="sans-serif">${escXml(line2)}</text></svg>`,
  );
}

export async function composeOfficeGrid(tiles: readonly OfficeLookTile[]): Promise<Buffer> {
  const sharp = await loadSharp();
  if (tiles.length === 0) {
    const width = PAD * 2 + TILE_W;
    const height = PAD * 2 + TILE_H;
    return sharp({ create: { width, height, channels: 4, background: '#0f172a' } })
      .composite([{ input: greyScreenSvg('no office members'), left: PAD, top: PAD }])
      .png().toBuffer();
  }
  const cols = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(tiles.length))));
  const rows = Math.ceil(tiles.length / cols);
  const width = PAD * 2 + cols * TILE_W + (cols - 1) * GAP;
  const height = PAD * 2 + rows * TILE_H + (rows - 1) * GAP;
  const overlays: OverlayOptions[] = [];
  for (let i = 0; i < tiles.length; i++) {
    const tile = tiles[i]!;
    const left = PAD + (i % cols) * (TILE_W + GAP);
    const top = PAD + Math.floor(i / cols) * (TILE_H + GAP);
    const screen = tile.png
      ? await sharp(tile.png).resize(TILE_W, SCREEN_H, { fit: 'contain', background: '#111827' }).png().toBuffer()
      : greyScreenSvg(tile.reason ?? 'no picture');
    overlays.push({ input: screen, left, top });
    overlays.push({ input: labelBarSvg(tile), left, top: top + SCREEN_H });
  }
  return sharp({ create: { width, height, channels: 4, background: '#0f172a' } })
    .composite(overlays).png().toBuffer();
}

export async function liveLookDeps(carrier: string): Promise<LookDeps> {
  const office = await liveOfficeDeps(carrier);
  return {
    office,
    async capture(target, timeoutMs) {
      const dir = mkdtempSync(join(tmpdir(), 'eln-office-look-'));
      const file = join(dir, 'screen.png');
      try {
        const r = office.run(['capture', target, '--file', file], timeoutMs);
        if (r.timedOut) throw Error('capture timed out');
        if (r.status !== 0 || !existsSync(file)) throw Error(r.stderr?.trim() || 'no picture');
        return readFileSync(file);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

/** Capture each journaled office member sequentially with a per-member timeout and compose one grid PNG. */
export async function lookOffice(carrier: string, d: LookDeps): Promise<OfficeLookResult> {
  const o = d.office;
  prlTarget({ prlHost: carrier, prlVm: o.base, prlSnapshot: o.policy.snapshot });
  const j = readJournal(carrier, o);
  const now = d.now ?? (() => new Date());
  const limitMs = Math.min(o.policy.timeout_ms, Math.max(1, d.captureTimeoutMs ?? o.policy.timeout_ms));
  const tiles: OfficeLookTile[] = [];
  for (const m of j.members) {
    const target = m.uuid ?? m.name;
    let state: string;
    if (m.phase === 'retired') {
      state = 'retired';
    } else {
      const r = o.run(['status', target], limitMs);
      const raw = r.stdout.trim().split(/\s+/).at(-1);
      state = r.status === 0 && !r.timedOut && ['running', 'stopped', 'suspended', 'paused'].includes(raw ?? '') ? raw! : 'unknown';
    }
    let png: Buffer | null = null;
    let reason: string | undefined;
    if (state !== 'running') {
      reason = state === 'unknown' ? 'no answer from PC' : state;
    } else {
      try {
        const buf = await withTimeout(d.capture(target, limitMs), limitMs);
        if (buf.subarray(0, 4).equals(PNG_MAGIC)) png = buf;
        else reason = 'invalid picture';
      } catch (e) {
        reason = e instanceof Error ? e.message : String(e);
      }
    }
    tiles.push({
      name: m.name,
      shortName: shortMemberName(m.name),
      state,
      part: d.partOf?.(m.name) ?? m.part ?? 'unassigned',
      capturedAt: now().toISOString(),
      png,
      ...(reason ? { reason } : {}),
    });
  }
  const gridPng = await composeOfficeGrid(tiles);
  return { carrier, capturedAt: now().toISOString(), gridPng, tiles };
}
