import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HiggsfieldAuth, loadHiggsfieldPolicy } from '../../../kit/higgsfield/auth.js';
import { HiggsfieldClient } from '../../../kit/higgsfield/client.js';
import type { SimWorldScenario } from '../types.js';

const playableMp4 = await readFile(new URL('../desktop/fixtures/higgsfield.mp4', import.meta.url));
const ftypOnly24 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');

function box(type: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + payload.length, 0);
  header.write(type, 4, 4, 'ascii');
  return Buffer.concat([header, payload]);
}

function makeSyntheticMp4(handlerType: string, mdatPayload: Buffer): Buffer {
  const ftyp = box('ftyp', Buffer.from('69736f6d0000020069736f6d6d703431', 'hex'));
  const hdlrPayload = Buffer.alloc(24);
  hdlrPayload.write(handlerType, 8, 4, 'ascii');
  const mdia = box('mdia', box('hdlr', hdlrPayload));
  const trak = box('trak', mdia);
  const moov = box('moov', trak);
  const mdat = box('mdat', mdatPayload);
  return Buffer.concat([ftyp, moov, mdat]);
}

async function runCase(seed: number, mediaBytes: Buffer) {
  const output = await mkdtemp(join(tmpdir(), `corefix-46375-2-${seed}-`));
  try {
    const key = `fixture-key-${seed}`;
    const api = 'https://api.test.invalid';
    const media = 'https://media.test.invalid';
    const policy = { ...loadHiggsfieldPolicy(), apiBase: api, pollIntervalMs: 1, maxResultBytes: 4096 };
    const auth = new HiggsfieldAuth({
      policy,
      keyStore: { get: async () => key, set: async () => {} },
      fetch: async (url, init) => {
        if (url.origin === media) return new Response(new Uint8Array(mediaBytes));
        if (url.origin !== api || new Headers(init.headers).get('authorization') !== `Key ${key}`) {
          return new Response(null, { status: 401 });
        }
        if (init.method === 'POST' && url.pathname === policy.video.path) {
          return Response.json({ request_id: 'v1', status: 'queued', status_url: `${api}/requests/v1/status` });
        }
        if (init.method === 'GET' && url.pathname === `${policy.statusPrefix}v1${policy.statusSuffix}`) {
          return Response.json({ status: 'completed', video: { url: `${media}/video.mp4` } });
        }
        return new Response(null, { status: 400 });
      },
    });
    const client = new HiggsfieldClient(auth, output);
    const result = await client.imageToVideo({ image: `${media}/input.png`, prompt: 'verify mp4 container' });
    const files = await readdir(output);
    const saved = result.ok ? await readFile(result.file) : null;
    return { result, files, savedEqual: saved ? saved.equals(mediaBytes) : false };
  } finally {
    await rm(output, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-46375-2',
  title: 'Higgsfield video client validates real MP4 video container and rejects fake/truncated MP4s',
  async run(ctx) {
    const diffs: string[] = [];

    const valid = await runCase(ctx.seed, playableMp4);
    if (!valid.result.ok || valid.result.format !== 'mp4' || !valid.savedEqual || valid.files.length !== 1) {
      diffs.push(`playable MP4 should save: ${JSON.stringify(valid.result)}`);
    }

    const fake24 = await runCase(ctx.seed, ftypOnly24);
    if (fake24.result.ok || fake24.result.reason !== 'invalid-result' || fake24.files.length !== 0) {
      diffs.push(`24-byte ftyp-only MP4 must fail closed: ${JSON.stringify(fake24)}`);
    }

    const truncated = await runCase(ctx.seed, playableMp4.subarray(0, Math.floor(playableMp4.length * 0.75)));
    if (truncated.result.ok || truncated.result.reason !== 'invalid-result' || truncated.files.length !== 0) {
      diffs.push(`truncated MP4 must fail closed: ${JSON.stringify(truncated)}`);
    }

    const audioOnly = await runCase(ctx.seed, makeSyntheticMp4('soun', Buffer.from([1, 2, 3, 4])));
    if (audioOnly.result.ok || audioOnly.result.reason !== 'invalid-result' || audioOnly.files.length !== 0) {
      diffs.push(`MP4 without video track must fail closed: ${JSON.stringify(audioOnly)}`);
    }

    const emptyMdat = await runCase(ctx.seed, makeSyntheticMp4('vide', Buffer.alloc(0)));
    if (emptyMdat.result.ok || emptyMdat.result.reason !== 'invalid-result' || emptyMdat.files.length !== 0) {
      diffs.push(`MP4 with empty mdat must fail closed: ${JSON.stringify(emptyMdat)}`);
    }

    return diffs.length ? { ok: false, diff: diffs.join('\n') } : { ok: true };
  },
}];
