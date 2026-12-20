import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ffmpeg } from '../../src/video-pipeline/recipes/ffmpeg.js';
import sharp from 'sharp';
import { parse } from 'yaml';
import { runGraph } from '../../src/graph-runner/runner.js';
import type { InProcessHandlerRegistry } from '../../src/graph-runner/in-process-registry.js';
import { sendShowcaseLink } from '../../src/video-pipeline/telegram-video-sender.js';
import { finishNode, readGraphContext, type GraphContext } from './node-verdict.js';
import { isStableVersion } from './release-version.js';

const graphs = join(import.meta.dir, '../../graphs');
interface Ports {
  root?: string;
  maxSeconds?: number;
  encode?: typeof encode;
  store?: typeof store;
  send?: (link: string) => Promise<void>;
}

function encode(dir: string, seconds: number, duration: number, audio: string) {
  const render = ffmpeg(['-framerate', '1/' + seconds, '-i', join(dir, '%d.png'),
    '-f', 'lavfi', '-i', audio, '-t', String(duration), '-r', '24', '-pix_fmt', 'yuv420p',
    '-c:v', 'libx264', '-c:a', 'aac', '-movflags', '+faststart', join(dir, 'master.mp4')]);
  if (!render.ok) throw new Error('Render failed');
  return readFileSync(join(dir, 'master.mp4'));
}

async function store(master: Buffer, expiresIn: number) {
  const bucket = process.env.SHOWCASE_PRIVATE_BUCKET;
  if (!bucket) throw new Error('Missing private bucket');
  const file = new Bun.S3Client({ bucket }).file(`showcase/${crypto.randomUUID()}.mp4`);
  await file.write(master, { acl: 'private', type: 'video/mp4' });
  return file.presign({ expiresIn, method: 'GET' });
}

export async function releaseShowcase(context: GraphContext, ports: Ports = {}) {
  const { version } = context.input;
  const published = context.outputs.publish;
  let link: string | undefined;
  let features: string[] = [];
  const receipt = (summary: string, videos = 0, path: string[] = []) =>
    ({ outcome: 'ok', verdict: 'pass', summary: 'Showcase: ' + summary, videos, path, link, features } as const);
  const approval = context.outputs['approve-continue'];
  const recovered = published?.outcome === 'partial' && approval?.outcome === 'approved'
    && !!context.runId && approval.runId === context.runId
    && (published.partialPublish as { published?: boolean } | undefined)?.published === true;
  if (!isStableVersion(version) || published?.tag !== 'v' + version || (published.outcome !== 'ok' && !recovered))
    return receipt('no verified stable publication');
  const dir = mkdtempSync(join(tmpdir(), 'release-showcase-'));
  let reason = 'recipe unavailable';
  try {
    const policy = parse(readFileSync(join(graphs, 'policies/release-showcase.yaml'), 'utf8'));
    function limit(value: unknown, max: number) {
      if (!Number.isSafeInteger(value)) throw new Error('Invalid policy');
      return Math.max(0, Math.min(max, Number(value)));
    }
    const count = limit(policy.max_features, 5);
    const seconds = limit(policy.seconds_per_feature, 10);
    const budget = limit(ports.maxSeconds ?? policy.max_seconds, 60);
    const ttl = limit(policy.link_seconds, 86400);
    let script: string[] = [], scenes: string[] = [], cards: string[] = [];
    let audio = '', duration = 0, delivered = false;
    let master: Buffer;
    const ok = { ok: true, outcome: 'ok', costUsd: 0 };
    const skip = (why: string) => {
      reason = why;
      return { ...ok, outcome: 'skip', result: { reason } };
    };
    const inProcessHandlers: InProcessHandlerRegistry = {
      'showcase-features': () => {
        const items = published.showcaseFeatures;
        features = Array.isArray(items) ? items.filter((item): item is string =>
          typeof item === 'string' && !!item.trim() && Array.from(item).length <= 80 && !/[<>]/.test(item)).slice(0, count) : [];
        return features.length ? { ...ok, result: { features } } : skip('no screen features');
      },
      'showcase-script': () => {
        script = features.map(text => text.replaceAll('&', '&amp;'));
        return { ...ok, result: { script } };
      },
      'showcase-scenes': () => {
        duration = seconds * script.length;
        scenes = script.map((text, i) => `<text x="92" y="360" fill="white" font-size="${Math.min(46, Math.floor(1096 / Array.from(features[i]!).length))}">${text}</text>
          <rect x="92" y="530" width="${1096 * (i + 1) / script.length}" height="6" fill="#64ebcc"/>`);
        return { ...ok, result: { duration } };
      },
      'showcase-cards': () => {
        cards = scenes.map(scene => `<rect width="1280" height="720" fill="#102337"/>
          <text x="92" y="210" font-size="30" fill="#64ebcc">ELANOUS   /   WHAT’S NEW</text>${scene}`);
        return ok;
      },
      'showcase-terminal': () => {
        cards = cards.map(card => card + `<text x="92" y="630" font-family="monospace" font-size="24" fill="#bbcbd9">$ eln --version   ${version}</text>`);
        return ok;
      },
      'showcase-callouts': async () => {
        reason = 'render failed';
        for (const [i, card] of cards.entries()) {
          const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" font-family="sans-serif">
            ${card}<text x="1100" y="210" fill="white" font-size="30">${i + 1} / ${cards.length}</text></svg>`;
          await sharp(Buffer.from(svg)).png().toFile(join(dir, i + '.png'));
        }
        return ok;
      },
      'showcase-budget': () => duration > budget || !duration ? skip('duration budget exceeded') : ok,
      'showcase-audio': () => {
        audio = `sine=frequency=440:duration=0.45,afade=t=out:d=0.45,volume=0.3,apad,atrim=duration=${duration}`;
        return ok;
      },
      'showcase-render': () => {
        try { master = (ports.encode ?? encode)(dir, seconds, duration, audio); }
        catch { return skip('render failed'); }
        if (master.toString('ascii', 4, 8) !== 'ftyp' || !master.includes('mdat')) return skip('render failed');
        return { ...ok, result: { bytes: master.length, source: features, version } };
      },
      'showcase-private-link': async () => {
        reason = 'private delivery unavailable';
        if (!ttl) return skip(reason);
        // Transport errors can contain a bot token or a presigned URL. Keep them out of graph history.
        try {
          const signed = await (ports.store ?? store)(master, ttl);
          const url = new URL(signed);
          await (ports.send ?? sendShowcaseLink)(signed);
          // The private object requires authorization. Only OP gets the presigned query.
          link = url.origin + url.pathname;
        } catch { return skip(reason); }
        delivered = true;
        return ok;
      },
    };
    const run = await runGraph(join(graphs, 'release-showcase/graph.yaml'), {
      input: { version }, quiet: true, deps: { root: ports.root, inProcessHandlers },
    });
    return receipt(delivered ? 'private link sent to OP' : reason, Number(delivered), run.path);
  } catch {
    return receipt(reason);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const context = readGraphContext();
  process.exitCode = finishNode('release-showcase', context.input.version, await releaseShowcase(context));
}
