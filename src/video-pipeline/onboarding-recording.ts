import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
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
