import { createHash } from 'node:crypto';
import type { ScreenFrame } from '../../apps/desktop/src/computer-use-ledger.js';
import { desktopOnly } from '../platform/desktop-only.js';
import type { RecipeStore, ScreenView } from '../graph-runner/capability-providers/computer-use-recipe.js';
import type { RecipeRepairRow } from '../rtcu/recipe-weave.js';
import type { OnboardingTopic } from '../kit/atelier-storyboard/shotlist.js';
import type { winStore } from '../land-graph/win-real-machine.js';
import { ffmpeg, probeDuration, run } from './recipes/ffmpeg.js';
import motion from '../../graphs/policies/onboarding-motion.yaml';
import delivery from '../../graphs/policies/release-showcase.yaml';

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync, lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { VmLease } from '../res-graphs/vm-lease.js';

export interface RecordingPolicy {
  provider: string;
  os: string;
  width: number;
  height: number;
  fps: number;
  approval_actions: number;
  seat_state_root: string;
  evidence_root: string;
  evidence_dir: string;
  video_file: string;
  event_file: string;
  capture_input: string;
  tools: { lease: string; video: string; probe: string; captions: string };
  caption: { fonts: string[]; size: number; padding: number; bottom: number };
  steps: { id: string; caption: string }[];
}

export function loadRecordingPolicy(): RecordingPolicy {
  return parse(readFileSync(new URL('../../graphs/video/recipes.yaml', import.meta.url), 'utf8'))['onboarding-video-w11'].recording;
}

const integer = (value: unknown): value is number => Number.isSafeInteger(value);

export function guardianLease(policy: RecordingPolicy, id: string): VmLease {
  const output = execFileSync(policy.tools.lease, ['res', 'lease', 'list', '--all', '--json'], { encoding: 'utf8' });
  const { vms } = JSON.parse(output) as { vms: VmLease[] };
  const lease = vms.find(row => row.id === id && row.provider === policy.provider && row.os === policy.os &&
    row.state === 'stopped' && !row.adopted && row.evictions === 0);
  if (!lease) throw new Error(`Expected a fresh Guardian ${policy.os} lease in state stopped.`);
  return lease;
}

interface Observation {
  leaseId: string;
  startedAt: string;
  cleanMachine: boolean;
  testKeysOnly: boolean;
  masks: { x: number; y: number; width: number; height: number }[];
  steps: { id: string; atMs: number; actions: number }[];
}

export function recordingTimeline(policy: RecordingPolicy, observation: Observation, lease: VmLease, durationMs: number) {
  const started = Date.parse(observation.startedAt);
  if (lease.id !== observation.leaseId || lease.provider !== policy.provider || lease.os !== policy.os ||
      lease.state !== 'stopped' || lease.adopted || lease.evictions !== 0 ||
      !(Date.parse(lease.startedAt ?? '') <= started && started + durationMs <= Date.parse(lease.stoppedAt ?? ''))) {
    throw new Error('Recording must fit inside a fresh Guardian VM lease that has been released.');
  }
  if (observation.cleanMachine !== true || observation.testKeysOnly !== true) {
    throw new Error('Confirm a clean machine and exclusive use of test keys.');
  }
  const masks = observation.masks;
  if (!Array.isArray(masks) || masks.length === 0 || masks.some(({ x, y, width, height }) =>
    ![x, y, width, height].every(integer) || x < 0 || y < 0 || width <= 0 || height <= 0 ||
    x + width > policy.width || y + height > policy.height)) {
    throw new Error('Provide opaque masks within the captured frame for all areas that can display keys.');
  }
  if (!Array.isArray(observation.steps) || observation.steps.length !== policy.steps.length) {
    throw new Error('The observation must contain every onboarding step.');
  }
  let count = 0;
  let previous = -1;
  const steps = policy.steps.map(({ id, caption }, index) => {
    const step = observation.steps[index];
    if (step?.id !== id || !integer(step.atMs) || (index === 0 && step.atMs !== 0) ||
        step.atMs <= previous || step.atMs >= durationMs || !integer(step.actions) || step.actions < 0 ||
        (id === 'approval' && step.actions !== policy.approval_actions)) {
      throw new Error(`Invalid timing or action count for ${id}.`);
    }
    previous = step.atMs;
    count += step.actions;
    if (!integer(count)) throw new Error('Person action count exceeds safe integer range.');
    return { id, caption, atMs: step.atMs, actions: step.actions, personActions: count };
  });
  return { startedAt: new Date(started).toISOString(), masks: masks.map(({ x, y, width, height }) => ({ x, y, width, height })), steps };
}

export function captureOnboarding(policy: RecordingPolicy, raw: string, desktop = {
  platform: process.platform,
  session: process.env.SESSIONNAME,
  now: () => new Date(),
  record: (command: string, args: string[]) => { execFileSync(command, args, { stdio: 'inherit' }); },
}): string {
  if (desktop.platform !== 'win32' || !/^(Console|RDP-)/i.test(desktop.session ?? '')) {
    throw new Error('Start capture inside the leased Windows interactive desktop session.');
  }
  const captureStartedAt = desktop.now().toISOString();
  console.error(JSON.stringify({ captureStartedAt }));
  desktop.record(policy.tools.video, [
    '-n', '-f', policy.capture_input, '-framerate', String(policy.fps),
    '-video_size', `${policy.width}x${policy.height}`, '-i', 'desktop', '-an', '-c:v', 'libx264', resolve(raw),
  ]);
  return captureStartedAt;
}

function probeVideo(policy: RecordingPolicy, path: string): number {
  const output = execFileSync(policy.tools.probe, [
    '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,duration', '-of', 'json', path,
  ], { encoding: 'utf8' });
  const [stream] = JSON.parse(output).streams;
  const duration = Number(stream?.duration);
  if (stream?.width !== policy.width || stream.height !== policy.height || !Number.isFinite(duration) || duration <= 0) {
    throw new Error(`Expected a ${policy.width}x${policy.height} video with a positive duration.`);
  }
  return duration * 1000;
}

export function assembleOnboarding(
  policy: RecordingPolicy, raw: string, observationFile: string,
  seatState = process.env.ELANOUS_SEAT_STATE ?? join(homedir(), policy.seat_state_root),
): string {
  const observation: Observation = JSON.parse(readFileSync(observationFile, 'utf8'));
  const lease = guardianLease(policy, observation.leaseId);
  const input = resolve(raw);
  const durationMs = probeVideo(policy, input);
  const timeline = recordingTimeline(policy, observation, lease, durationMs);
  const font = policy.caption.fonts.find(existsSync);
  if (!font) throw new Error('Install a caption font listed in the recording policy.');
  const day = timeline.startedAt.slice(0, 10).replaceAll('-', '');
  const out = resolve(seatState, policy.evidence_root, day, policy.evidence_dir);
  if (existsSync(out)) throw new Error('Evidence already exists for this date.');
  mkdirSync(dirname(out), { recursive: true });
  const staging = mkdtempSync(join(dirname(out), '.recording-'));
  try {
    const args = ['-nostdin', '-v', 'error', '-i', input];
    const boxes = timeline.masks.map(({ x, y, width, height }) =>
      `drawbox=x=${x}:y=${y}:w=${width}:h=${height}:color=black:t=fill`);
    const filters = [`[0:v]setpts=PTS-STARTPTS,${boxes.join(',')}[masked]`];
    let previous = 'masked';
    for (const [index, step] of timeline.steps.entries()) {
      const label = join(staging, `${step.id}.png`);
      execFileSync(policy.tools.captions, [
        '-background', 'black', '-fill', 'white', '-font', font,
        '-pointsize', String(policy.caption.size), `label:${step.caption} | Person actions: ${step.personActions}`,
        '-bordercolor', 'black', '-border', String(policy.caption.padding), label,
      ]);
      args.push('-i', label);
      const next = timeline.steps[index + 1];
      const enable = next
        ? `gte(t,${step.atMs / 1000})*lt(t,${next.atMs / 1000})`
        : `gte(t,${step.atMs / 1000})`;
      const output = `caption${index}`;
      filters.push(`[${previous}][${index + 1}:v]overlay=(W-w)/2:H-h-${policy.caption.bottom}:enable='${enable}'[${output}]`);
      previous = output;
    }
    const video = join(staging, policy.video_file);
    execFileSync(policy.tools.video, [
      ...args, '-filter_complex', filters.join(';'), '-map', `[${previous}]`, '-an',
      '-map_metadata', '-1', '-map_chapters', '-1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', video,
    ], { stdio: ['ignore', 'ignore', 'inherit'] });
    probeVideo(policy, video);
    for (const step of timeline.steps) rmSync(join(staging, `${step.id}.png`));
    const events = [
      { event: 'capture', leaseId: lease.id, provider: lease.provider, os: lease.os, startedAt: timeline.startedAt,
        width: policy.width, height: policy.height, cleanMachine: true, testKeysOnly: true, masks: timeline.masks },
      ...timeline.steps.map(step => ({ event: 'onboarding-step', ...step })),
      { event: 'lease-released', leaseId: lease.id, stoppedAt: lease.stoppedAt },
    ];
    writeFileSync(join(staging, policy.event_file), events.map(event => JSON.stringify(event)).join('\n') + '\n');
    renameSync(staging, out);
    return out;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

type ObservationFrame = { view: ScreenView; frame: ScreenFrame } | { secureDesktop: true };
export type OnboardingTake = { topic: OnboardingTopic; frames: ObservationFrame[] };
type RecordingSet = {
  runId: string; dir: string; storeDir: string; store: RecipeStore; app: string;
  machine: { receipts: ReturnType<typeof winStore>; pr: number; head: string; host: string };
  takes: OnboardingTake[];
};
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

export function inspectOnboarding(path: string, seconds: number) {
  const { frames, fps } = probeDuration(path);
  // Exclude the caption strip so a title cannot hide a black screen.
  const scan = run(process.env.ELANOUS_FFMPEG_BIN || 'ffmpeg', ['-hide_banner', '-xerror', '-i', path,
    '-vf', 'crop=iw:ih*4/5:0:0,blackframe=amount=98', '-af', 'volumedetect', '-f', 'null', '-']);
  const mean = Number(/mean_volume: ([-.\d]+) dB/.exec(scan.err)?.[1]);
  const peak = Number(/max_volume: ([-.\d]+) dB/.exec(scan.err)?.[1]);
  const blackFrames = (scan.err.match(/pblack:/g) ?? []).length;
  if (!scan.ok || !frames || !fps || frames !== seconds * fps || blackFrames ||
      !(mean >= clamp(motion.min_mean_db, -80, 0) && peak <= clamp(motion.max_peak_db, -80, 0)))
    throw Error('Onboarding QC failed: check duration, black frames and audio levels');
  return { frames, seconds, blackFrames, mean, peak };
}

async function privateFile(bytes: Buffer, options: { acl: 'private'; type: string }, expiresIn: number) {
  const bucket = process.env.SHOWCASE_PRIVATE_BUCKET;
  if (!bucket) throw Error('Missing private bucket');
  const file = new Bun.S3Client({ bucket }).file('onboarding/' + crypto.randomUUID() + '.mp4');
  await file.write(bytes, options);
  return file.presign({ method: 'GET', expiresIn });
}

// Recorded UIA observations only. No native input, raw screen recording or model fallback.
export async function recordOnboardingSet(input: RecordingSet, upload = privateFile) {
  // Loaded here, not at module top: scripts/video-pipeline.ts imports this module for probe and plan on hosts
  // without sharp's native runtime or the libc the recipe store's lease module opens.
  const { default: sharp } = await import('sharp');
  const { redactScreenFrame, screenLedgerPolicy } = await desktopOnly(() => import('../../apps/desktop/src/computer-use-ledger.js'));
  const { recipeKey, runWithRecipe } = await import('../graph-runner/capability-providers/computer-use-recipe.js');
  const { RECIPE_REPAIRS_FILE } = await import('../rtcu/recipe-weave.js');
  const { onboardingShots } = await import('../kit/atelier-storyboard/shotlist.js');
  const { runId, dir, storeDir, app, store, machine } = input;
  if (typeof runId !== 'string' || !/^[\w-]+$/.test(runId) || !app.trim()) throw Error('Invalid recording identity');
  const root = join(dir, runId);
  mkdirSync(dir, { recursive: true });
  mkdirSync(root, { mode: 0o700 });
  const masters = new Map<OnboardingTopic, Buffer>();
  for (const [index, take] of input.takes.entries()) {
    const { topic } = take;
    if (!Object.hasOwn(motion.recipes, topic) || masters.has(topic)) throw Error('Unexpected onboarding take');
    const request = { goal: topic, target_app: app };
    const recipe = store.load(recipeKey(topic, app));
    if (!recipe) throw Error('A signed onboarding recipe is required');
    const views = take.frames.filter((f): f is Exclude<ObservationFrame, { secureDesktop: true }> => !('secureDesktop' in f));
    const secure = take.frames.findIndex(f => 'secureDesktop' in f);
    if (take.frames.length - views.length > 1) throw Error('Repeated secure desktop');
    const shots = onboardingShots(topic, secure < 0 ? undefined : secure);
    let cursor = 0;
    const result = await runWithRecipe(request, { store, scenario: runId, now: Date.now,
      planner: async () => ({ ok: false, reason: 'Repair the stored recipe' }),
      driver: { mode: 'dry-run', async observe() { return views[cursor]!.view; }, async perform() { cursor++; } },
    });
    const masked = async (at: number, evidence = false) => {
      const { frame } = views[at]!;
      const safe = redactScreenFrame(frame, { policy: screenLedgerPolicy, allowedApps: [app] });
      if ((!evidence && safe.blocked) || frame.app !== views[at]!.view.app) throw Error('Unexpected foreground app');
      const { width, height } = frame;
      return sharp(safe.frame.pixels, { raw: { width, height, channels: 4 } }).flatten().png().toBuffer();
    };
    if (result.mismatch) {
      const at = result.mismatch.at;
      const playId = runId + '-' + index;
      const png = await masked(at, true);
      const log = join(root, playId + '.json');
      const row: RecipeRepairRow = { recipeId: recipe.id, revision: recipe.revision, key: recipe.key,
        runId, playId, scenario: topic, step: at < recipe.steps.length ? at + 1 : null,
        axis: 'node-fail', suggestion: 'Check the masked frame and re-record the failed step.' };
      writeFileSync(log + '.png', png);
      writeFileSync(log, JSON.stringify({ ...row, sha256: digest(png), reason: result.mismatch.why }));
      const { pr, head, host, receipts } = machine;
      receipts.write({ pr, head, host, result: 'fail', summary: at + ' pass · 1 fail', log });
      appendFileSync(join(storeDir, RECIPE_REPAIRS_FILE), JSON.stringify(row) + '\n', { mode: 0o600 });
      continue;
    }
    if (result.outcome !== 'done' || result.recipe?.id !== recipe.id || cursor + 1 !== views.length ||
        shots.length !== take.frames.length) throw Error('Incomplete onboarding replay');
    const work = join(root, topic);
    mkdirSync(work);
    const { fps, caption, width: maxWidth, height: maxHeight } = loadRecordingPolicy();
    const width = clamp(views[0]!.frame.width, motion.min_width, maxWidth) & ~1;
    const height = Math.round(width * maxHeight / maxWidth / 2) * 2;
    let at = 0;
    for (const [i, shot] of shots.entries()) {
      const human = shot.status === 'needs-human';
      const canvas = human ? sharp({ create: { width, height, channels: 3, background: '#23344c' } })
        : sharp(await masked(at++)).resize(width, height, { fit: 'contain' });
      const strip = Buffer.from(`<svg width="${width}" height="${Math.floor(height / 5)}">
        <rect width="100%" height="100%" fill="#121a28"/>
        <text x="50%" y="55%" text-anchor="middle" font-size="${caption.size}" fill="white">${shot.caption}</text></svg>`);
      await canvas.composite([{ input: strip, gravity: human ? 'center' : 'south' }]).png().toFile(join(work, i + '.png'));
    }
    const seconds = shots.reduce((n, s) => n + s.seconds, 0);
    const path = join(work, topic + '.mp4');
    const audio = 'sine=frequency=' + clamp(motion.cue_hz, 100, 2000) + ':duration=0.45,afade=t=out:d=0.45,apad';
    const rendered = ffmpeg(['-framerate', '1/' + shots[0]!.seconds, '-i', join(work, '%d.png'),
      '-f', 'lavfi', '-i', audio, '-t', String(seconds), '-r', String(fps), '-pix_fmt', 'yuv420p',
      '-c:v', 'libx264', '-preset', 'veryfast', '-c:a', 'aac', '-movflags', '+faststart', path]);
    if (!rendered.ok) throw Error('Onboarding render failed: ' + rendered.err);
    const qc = inspectOnboarding(path, seconds);
    const bytes = readFileSync(path);
    writeFileSync(join(work, 'provenance.json'), JSON.stringify({ runId, recipeId: recipe.id,
      revision: recipe.revision, shots, qc, sha256: digest(bytes) }));
    masters.set(topic, bytes);
  }
  if (masters.size !== Object.keys(motion.recipes).length) throw Error('Incomplete onboarding set');
  const links = new Map<OnboardingTopic, string>();
  for (const [topic, bytes] of masters) {
    const link = await upload(bytes, { acl: 'private', type: 'video/mp4' }, clamp(delivery.link_seconds, 1, 86400));
    if (!link || [...links.values()].includes(link)) throw Error('Missing private link');
    links.set(topic, link);
  }
  return links;
}

export interface MotionStep {
  /** Hash of the stored masked RGBA bytes; dimensions define the compared region. */
  frameSha256?: string;
  start_ms: number;
  end_ms: number;
  frame: string;
  width: number;
  height: number;
  reason: string;
  sourceSeq: number;
  input?: { x: number; y: number };
}

export function writeMotionTracks(dir: string, runId: string, shotId: string, steps: MotionStep[], complete: boolean) {
  const time = (ms: number) => new Date(ms).toISOString().slice(11, 23);
  const cues = steps.map(step => {
    const text = step.reason.replace(/\s+/g, ' ').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    return `${time(step.start_ms)} --> ${time(step.end_ms)}\n${text}\n\n`;
  });
  const subtitles = 'reasons.vtt';
  writeFileSync(join(dir, subtitles), 'WEBVTT\n\n' + cues.join(''), { flag: 'wx' });
  writeFileSync(join(dir, 'timeline.json'), JSON.stringify({ runId, shotId, complete, subtitles, steps }), { flag: 'wx' });
}

// Only the reviewed edits may leave as generic tutorials. A new capture (including
// changes to pixels, audio or container metadata) needs a fresh privacy review.
export function exportGenericOnboarding(out: string, source = new URL('../../docs/samples/onboarding/', import.meta.url)) {
  const masters = new Map<string, Buffer>();
  for (const topic of ['install', 'signup', 'chat'] as const) {
    const file = topic + '.mp4';
    const bytes = readFileSync(new URL(file, source));
    if (digest(bytes) !== motion.reviewed_sha256[topic]) throw Error('Unreviewed onboarding video: ' + topic);
    masters.set(file, bytes);
  }
  // Validate the entire set before creating a fresh directory. Write the exact
  // bytes checked above, even if a source file changes during export.
  mkdirSync(out, { mode: 0o700 });
  for (const [file, bytes] of masters) writeFileSync(join(out, file), bytes, { mode: 0o600, flag: 'wx' });
}

/** Read a completed recipe-shoot's masked frames, never its raw screen data. */
export function readMotionCapture(dir: string): { ok: true; steps: MotionStep[] } | { ok: false; reason: string } {
  try {
    const timeline: unknown = JSON.parse(readFileSync(join(dir, 'timeline.json'), 'utf8'));
    if (!timeline || typeof timeline !== 'object') throw Error('Invalid timeline');
    const record = timeline as { complete?: unknown; steps?: unknown };
    if (record.complete !== true || !Array.isArray(record.steps) || !record.steps.length)
      throw Error('Incomplete timeline');
    let end = 0;
    const steps: MotionStep[] = [];
    for (const value of record.steps) {
      const s = value as MotionStep;
      if (!s || !Number.isSafeInteger(s.start_ms) || s.start_ms !== end ||
          !Number.isSafeInteger(s.end_ms) || s.end_ms <= s.start_ms ||
          !Number.isSafeInteger(s.width) || s.width <= 0 || !Number.isSafeInteger(s.height) || s.height <= 0 ||
           !Number.isSafeInteger(s.sourceSeq) || s.sourceSeq <= 0 || typeof s.reason !== 'string' || !s.reason.trim() ||
           typeof s.frame !== 'string' || !/^frames\/\d{6}\.rgba$/.test(s.frame) ||
           typeof s.frameSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(s.frameSha256) ||
           (s.input !== undefined && (!s.input || !Number.isFinite(s.input.x) || !Number.isFinite(s.input.y)))
        ) throw Error('Invalid capture step');

      const path = join(dir, s.frame);
      if (!lstatSync(join(dir, 'frames')).isDirectory() || !lstatSync(path).isFile()) throw Error('Invalid masked frame');
      const bytes = readFileSync(path);
      if (bytes.length !== s.width * s.height * 4 || createHash('sha256').update(bytes).digest('hex') !== s.frameSha256)
        throw Error('Masked frame verification failed');
      steps.push({ start_ms: s.start_ms, end_ms: s.end_ms, frame: s.frame, width: s.width, height: s.height,
        sourceSeq: s.sourceSeq, reason: s.reason, frameSha256: s.frameSha256, input: s.input });
      end = s.end_ms;
    }
    return { ok: true, steps };
  } catch {
    return { ok: false, reason: 'Capture timeline or masked frame is missing or invalid.' };
  }
}
