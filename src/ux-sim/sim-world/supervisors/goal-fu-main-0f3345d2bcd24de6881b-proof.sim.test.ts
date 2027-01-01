import { expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { compatibleVideoArgs, mpeg4FallbackVideoArgs, simWorldScenarios } from './goal-fu-main-0f3345d2bcd24de6881b-proof.js';

test('ffmpeg regression proof runs real test and detects guard removal', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const id = 'GOAL-FU-MAIN-0F3345D2BCD24DE6881B-PROOF';
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/goal-fu-main-0f3345d2bcd24de6881b-proof.yaml'), 'utf8');
  const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/goal-fu-main-0f3345d2bcd24de6881b-proof.json'), 'utf8'));
  expect(pack).toContain(`id: ${id}`);
  expect(expected.entries[`supervisors/${id}`].expect).toBe('green');
  const events: unknown[] = [];
  const ctx = { recorder: { event: (...args: unknown[]) => events.push(args) } } as unknown as SimWorldScenarioContext;
  expect(simWorldScenarios[0]!.id).toBe(id);
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toHaveLength(1);
}, 180_000);

test('codec compatibility only replaces libx264 when mpeg4 is available', () => {
  expect(compatibleVideoArgs(['-c:v', 'libx264', '-pix_fmt', 'yuv420p'], ' V..... mpeg4 ')).toEqual(['-c:v', 'mpeg4', '-pix_fmt', 'yuv420p']);
  expect(compatibleVideoArgs(['-c:v', 'libx264'], ' V..... libx264 mpeg4 ')).toEqual(['-c:v', 'libx264']);
  expect(compatibleVideoArgs(['-c:v', 'libx264'], ' V..... libx264 ')).toEqual(['-c:v', 'libx264']);
});

test.skipIf(process.platform === 'win32')('mpeg4-only host executes the real proof without an incompatible preset', async () => {
  const real = Bun.which('ffmpeg');
  if (!real) throw new Error('ffmpeg is required for the regression proof');
  const dir = mkdtempSync(join(tmpdir(), 'ffmpeg-mpeg4-only-'));
  const command = join(dir, 'ffmpeg');
  const oldPath = process.env.PATH;
  try {
    writeFileSync(command, `#!${process.execPath}\nconst { spawnSync } = require('node:child_process');\nconst args = process.argv.slice(2);\nif (args.includes('-encoders')) { console.log(' V..... mpeg4 '); process.exit(0); }\nif (args.includes('-preset')) { console.error('unsupported preset'); process.exit(1); }\nconst r = spawnSync(${JSON.stringify(real)}, args, { stdio: 'inherit' });\nprocess.exit(r.status ?? 1);\n`);
    chmodSync(command, 0o755);
    process.env.PATH = `${dir}:${oldPath ?? ''}`;
    const events: unknown[] = [];
    const ctx = { recorder: { event: (...args: unknown[]) => events.push(args) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(1);
  } finally {
    if (oldPath === undefined) delete process.env.PATH;
    else process.env.PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  }
}, 180_000);

test.skipIf(process.platform === 'win32')('mpeg2-only host executes the real proof without an incompatible preset', async () => {
  const real = Bun.which('ffmpeg');
  if (!real) throw new Error('ffmpeg is required for the regression proof');
  const dir = mkdtempSync(join(tmpdir(), 'ffmpeg-mpeg2-only-'));
  const command = join(dir, 'ffmpeg');
  const oldPath = process.env.PATH;
  try {
    writeFileSync(command, `#!${process.execPath}\nconst { spawnSync } = require('node:child_process');\nconst args = process.argv.slice(2);\nif (args.includes('-encoders')) { console.log(' V..... mpeg2video '); process.exit(0); }\nif (args.includes('libx264') || args.includes('-preset')) { console.error('unsupported libx264 preset'); process.exit(1); }\nconst r = spawnSync(${JSON.stringify(real)}, args, { stdio: 'inherit' });\nprocess.exit(r.status ?? 1);\n`);
    chmodSync(command, 0o755);
    process.env.PATH = `${dir}:${oldPath ?? ''}`;
    const events: unknown[] = [];
    const ctx = { recorder: { event: (...args: unknown[]) => events.push(args) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(1);
  } finally {
    if (oldPath === undefined) delete process.env.PATH;
    else process.env.PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  }
}, 180_000);

test.skipIf(process.platform === 'win32')('advertised libx264 falls back when the encoder fails at runtime', async () => {
  const real = Bun.which('ffmpeg');
  if (!real) throw new Error('ffmpeg is required for the regression proof');
  const dir = mkdtempSync(join(tmpdir(), 'ffmpeg-advertised-x264-'));
  const command = join(dir, 'ffmpeg');
  const oldPath = process.env.PATH;
  try {
    writeFileSync(command, `#!${process.execPath}\nconst { spawnSync } = require('node:child_process');\nconst args = process.argv.slice(2);\nif (args.includes('-encoders')) { console.log(' V..... libx264 mpeg4 '); process.exit(0); }\nif (args.includes('libx264')) { console.error("Unknown encoder 'libx264'"); process.exit(1); }\nconst r = spawnSync(${JSON.stringify(real)}, args, { stdio: 'inherit' });\nprocess.exit(r.status ?? 1);\n`);
    chmodSync(command, 0o755);
    process.env.PATH = `${dir}:${oldPath ?? ''}`;
    const events: unknown[] = [];
    const ctx = { recorder: { event: (...args: unknown[]) => events.push(args) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(1);
  } finally {
    if (oldPath === undefined) delete process.env.PATH;
    else process.env.PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  }
}, 180_000);

test('mpeg4 fallback removes the libx264-only preset pair', () => {
  expect(compatibleVideoArgs([
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
  ], ' V..... mpeg4 ')).toEqual(['-c:v', 'mpeg4', '-pix_fmt', 'yuv420p']);
});

test('video fallback uses another available encoder when mpeg4 is absent', () => {
  expect(compatibleVideoArgs([
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
  ], ' V..... mpeg2video ')).toEqual(['-c:v', 'mpeg2video', '-pix_fmt', 'yuv420p']);
});

test('mpeg4 retry is available when libx264 is advertised but fails at runtime', () => {
  expect(mpeg4FallbackVideoArgs([
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
  ], ' V..... libx264 mpeg4 ')).toEqual(['-c:v', 'mpeg4', '-pix_fmt', 'yuv420p']);
  expect(mpeg4FallbackVideoArgs([
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
  ], ' V..... libx264 ')).toEqual(['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p']);
});
