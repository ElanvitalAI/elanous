import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const testFile = 'src/video-pipeline/recipes/ffmpeg.test.ts';
const testName = '소리가 «아예 없는» 파일을';
const VIDEO_FALLBACK_ENCODERS = ['mpeg4', 'libxvid', 'mpeg2video', 'mpeg1video', 'msmpeg4v2'] as const;

function availableVideoFallback(encoders: string): string | undefined {
  return VIDEO_FALLBACK_ENCODERS.find((encoder) => new RegExp(`\\b${encoder}\\b`).test(encoders));
}

export function compatibleVideoArgs(args: readonly string[], encoders: string): string[] {
  const fallback = availableVideoFallback(encoders);
  if (/\blibx264\b/.test(encoders) || !fallback || !args.includes('libx264')) return [...args];
  const compatible: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '-preset') {
      i += 1;
      continue;
    }
    compatible.push(arg === 'libx264' ? fallback : arg);
  }
  return compatible;
}

export function mpeg4FallbackVideoArgs(args: readonly string[], encoders: string): string[] {
  if (!availableVideoFallback(encoders)) return [...args];
  return compatibleVideoArgs(args, encoders.replace(/\blibx264\b/g, ''));
}

function focusedTestEnv(): { env: NodeJS.ProcessEnv; cleanup: () => void } {
  const lookup = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', ['ffmpeg'], { encoding: 'utf8' });
  const ffmpegPath = lookup.status === 0 ? lookup.stdout.trim().split(/\r?\n/)[0] : '';
  if (!ffmpegPath) return { env: process.env, cleanup: () => {} };
  const encoderProbe = spawnSync(ffmpegPath, ['-hide_banner', '-encoders'], { encoding: 'utf8' });
  const encoderOutput = `${encoderProbe.stdout ?? ''}\n${encoderProbe.stderr ?? ''}`;
  if (!availableVideoFallback(encoderOutput)) return { env: process.env, cleanup: () => {} };

  const dir = mkdtempSync(join(tmpdir(), 'ffmpeg-compat-'));
  const script = join(dir, 'ffmpeg-shim.cjs');
  writeFileSync(script, `const { spawnSync } = require('node:child_process');
const real = ${JSON.stringify(ffmpegPath)};
const VIDEO_FALLBACK_ENCODERS = ${JSON.stringify(VIDEO_FALLBACK_ENCODERS)};
const availableVideoFallback = ${availableVideoFallback.toString()};
const compatibleVideoArgs = ${compatibleVideoArgs.toString()};
const convert = compatibleVideoArgs;
const fallback = ${mpeg4FallbackVideoArgs.toString()};
const original = process.argv.slice(2);
const encoderOutput = ${JSON.stringify(encoderOutput)};
const args = convert(original, encoderOutput);
let result = spawnSync(real, args, { encoding: 'utf8' });
if ((result.status ?? 1) !== 0) {
  const retryArgs = fallback(original, encoderOutput);
  if (retryArgs.join('\\0') !== args.join('\\0')) result = spawnSync(real, retryArgs, { encoding: 'utf8' });
}
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
if (result.error) { process.stderr.write(String(result.error)); process.exit(1); }
process.exit(result.status ?? 1);
`);
  const command = join(dir, process.platform === 'win32' ? 'ffmpeg.cmd' : 'ffmpeg');
  if (process.platform === 'win32') {
    writeFileSync(command, `@"${process.execPath}" "${script}" %*\r\n`);
  } else {
    writeFileSync(command, `#!${process.execPath}\nrequire(${JSON.stringify(script)});\n`);
    chmodSync(command, 0o755);
  }
  return {
    env: { ...process.env, PATH: `${dir}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH ?? ''}` },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-0F3345D2BCD24DE6881B-PROOF',
  title: 'The real ffmpeg regression test passes and rejects the missing audio guard',
  async run(ctx) {
    const testEnv = focusedTestEnv();
    try {
      const good = spawnSync(process.execPath, ['test', testFile], { cwd: root, encoding: 'utf8', timeout: 120_000, env: testEnv.env });
      const goodOutput = `${good.stdout ?? ''}\n${good.stderr ?? ''}`;
      const passCount = Number(goodOutput.match(/\b(\d+) pass\b/)?.[1]);
      if (good.status !== 0 || !Number.isInteger(passCount) || passCount < 1 || !/\b0 fail\b/.test(goodOutput)) {
        return { ok: false, diff: `C1/U1: focused file did not pass: ${good.error?.message ?? ''}\n${goodOutput}` };
      }
      const dir = mkdtempSync(join(tmpdir(), 'ffmpeg-proof-'));
      try {
      const source = readFileSync(join(root, 'src/video-pipeline/recipes/ffmpeg.ts'), 'utf8');
      const guard = /  if \(hasAudio\.out\.trim\(\)\.length === 0\) \{\n    return \{ dur, soundEnd: null, tailSilence: null, why: '[^']+' \};\n  \}\n/;
      const mutated = source.replace(guard, '');
      if (source === mutated) return { ok: false, diff: 'E1: audio guard was not found for mutation' };
      writeFileSync(join(dir, 'ffmpeg.ts'), mutated);
      copyFileSync(join(root, testFile), join(dir, 'ffmpeg.test.ts'));
      const bad = spawnSync(process.execPath, ['test', join(dir, 'ffmpeg.test.ts'), '-t', testName], { cwd: root, encoding: 'utf8', timeout: 120_000, env: testEnv.env });
      const badOutput = `${bad.stdout ?? ''}\n${bad.stderr ?? ''}`;
      if (bad.status !== 1 || !/\b1 fail\b/.test(badOutput) || !badOutput.includes('소리가 «아예 없는» 파일을') || !badOutput.includes('expect(r.soundEnd).toBeNull()') || !badOutput.includes('Received: 2')) {
        return { ok: false, diff: `E1: mutation did not cause the expected assertion failure: ${bad.error?.message ?? ''}\n${badOutput}` };
      }
      ctx.recorder.event('ffmpeg.regression-proof', { pass: passCount, fail: 0, mutationFail: 1 });
        return { ok: true };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    } finally {
      testEnv.cleanup();
    }
  },
}];
