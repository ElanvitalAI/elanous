import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { failureReason, HiggsfieldAuth, HiggsfieldFailure, limit, readLimited } from './auth.js';

interface IsoBox {
  type: string;
  dataStart: number;
  end: number;
}

function readIsoBox(bytes: Buffer, offset: number, limitOffset: number): IsoBox | null {
  if (offset + 8 > limitOffset) return null;
  let size = bytes.readUInt32BE(offset);
  const type = bytes.toString('ascii', offset + 4, offset + 8);
  let headerSize = 8;
  if (size === 1) {
    if (offset + 16 > limitOffset) return null;
    const bigSize = bytes.readBigUInt64BE(offset + 8);
    if (bigSize < 16n || bigSize > BigInt(limitOffset - offset)) return null;
    size = Number(bigSize);
    headerSize = 16;
  } else if (size === 0) {
    size = limitOffset - offset;
  } else if (size < 8 || offset + size > limitOffset) {
    return null;
  }
  return { type, dataStart: offset + headerSize, end: offset + size };
}

function walkIsoBoxes(bytes: Buffer, start: number, end: number, onBox: (box: IsoBox) => boolean | void): boolean {
  let offset = start;
  while (offset < end) {
    const box = readIsoBox(bytes, offset, end);
    if (!box) return false;
    if (onBox(box) === false) return false;
    offset = box.end;
  }
  return offset === end;
}

/** Validate an ISOBMFF MP4 container: well-formed boxes, a video track (`vide`), and non-empty `mdat`. */
function isValidMp4(bytes: Buffer): boolean {
  if (bytes.length < 16) return false;
  const first = readIsoBox(bytes, 0, bytes.length);
  if (!first || first.type !== 'ftyp' || first.end < 16) return false;

  let hasVideoTrack = false;
  let hasMediaData = false;
  const ok = walkIsoBoxes(bytes, 0, bytes.length, box => {
    if (box.type === 'mdat' && box.end > box.dataStart) {
      hasMediaData = true;
      return;
    }
    if (box.type === 'moov') {
      return walkIsoBoxes(bytes, box.dataStart, box.end, moovChild => {
        if (moovChild.type !== 'trak') return;
        return walkIsoBoxes(bytes, moovChild.dataStart, moovChild.end, trakChild => {
          if (trakChild.type !== 'mdia') return;
          return walkIsoBoxes(bytes, trakChild.dataStart, trakChild.end, mdiaChild => {
            if (mdiaChild.type === 'hdlr' && mdiaChild.dataStart + 12 <= mdiaChild.end) {
              if (bytes.toString('ascii', mdiaChild.dataStart + 8, mdiaChild.dataStart + 12) === 'vide') {
                hasVideoTrack = true;
              }
            }
          });
        });
      });
    }
  });
  return ok && hasVideoTrack && hasMediaData;
}

export type ImageInput = string | Blob;
type Operation = 'image' | 'video' | 'glb';
type MediaResult =
  | { ok: true; file: string; format: string; bytes: number }
  | { ok: false; reason: string };

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
}

function formatOf(bytes: Buffer): string | undefined {
  // Offsets and signatures are part of the media container formats.
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png';
  if (bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'jpg';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (isValidMp4(bytes)) return 'mp4';
  if (bytes.length >= 20 && bytes.toString('ascii', 0, 4) === 'glTF' &&
      bytes.readUInt32LE(4) === 2 && bytes.readUInt32LE(8) === bytes.length) return 'glb';
}

export class HiggsfieldClient {
  constructor(
    private readonly auth: HiggsfieldAuth,
    private readonly outputDir: string,
    private readonly observe?: (event: { operation: Operation; stage: string }) => void,
  ) {}

  generateImage({ prompt, refImages = [], size }: { prompt: string; refImages?: ImageInput[]; size?: string }): Promise<MediaResult> {
    const { image, maxReferences } = this.auth.policy;
    const resolution = size ?? image.defaultSize;
    if (!image.sizes.includes(resolution) || refImages.length > limit(maxReferences)) {
      return Promise.resolve({ ok: false, reason: 'unsupported-input' });
    }
    return this.#run('image', image.path, refImages, { prompt, resolution, quality: image.quality });
  }

  editImage({ image, instruction }: { image: ImageInput; instruction: string }): Promise<MediaResult> {
    return this.generateImage({ prompt: instruction, refImages: [image] });
  }

  imageToVideo({ image, prompt, seconds }: { image: ImageInput; prompt: string; seconds?: number }): Promise<MediaResult> {
    const { video } = this.auth.policy;
    const duration = seconds ?? video.defaultSeconds;
    if (!video.durations.includes(duration)) return Promise.resolve({ ok: false, reason: 'unsupported-input' });
    return this.#run('video', video.path, [image], { prompt, duration, resolution: video.resolution });
  }

  imageTo3d({ image }: { image: ImageInput }): Promise<MediaResult> {
    return this.#run('glb', this.auth.policy.glbPath, [image], {});
  }

  #report(operation: Operation, stage: string): void {
    try {
      this.observe?.({ operation, stage });
    } catch {
      // An observer failure cannot retry or change an already submitted job.
    }
  }

  async #run(operation: Operation, path: string | null, images: ImageInput[], body: Record<string, unknown>): Promise<MediaResult> {
    const { policy } = this.auth;
    if (!path && this.auth.mode === 'api-key') return { ok: false, reason: 'unsupported' };

    try {
      return await this.auth.session(async session => {
        const urls: string[] = [];
        const cliRefs: ImageInput[] = [];
        for (const image of images) {
          if (this.auth.mode === 'subscription' && typeof image !== 'string') {
            cliRefs.push(image);
            continue;
          }
          const url = new URL(typeof image === 'string' ? image : await session.upload(image));
          if (url.protocol !== 'https:' || url.username || url.password || session.containsSecret(url.href)) {
            throw new HiggsfieldFailure('unsupported-input');
          }
          if (this.auth.mode === 'subscription') cliRefs.push(url.href);
          else urls.push(url.href);
        }
        if (urls.length) Object.assign(body, operation === 'image' ? { image_urls: urls } : { image_url: urls[0] });

        let job = record(await session.submit(operation, path ?? '', body, cliRefs));
        this.#report(operation, 'submitted');
        const { request_id: id, status_url: statusUrl } = job;
        for (let poll = 0; ; poll++) {
          switch (job.status) {
            case 'unsupported': throw new HiggsfieldFailure('unsupported');
            case 'failed':
            case 'nsfw':
            case 'canceled': throw new HiggsfieldFailure('job-failed');
            case 'completed': {
              const url = operation === 'image' && Array.isArray(job.images)
                ? record(job.images[0]).url
                : record(job[operation === 'glb' ? 'model' : 'video']).url;
              if (typeof url !== 'string') throw new HiggsfieldFailure('invalid-response');
              const bytes = await readLimited(await session.download(url), limit(policy.maxResultBytes));
              const format = formatOf(bytes);
              const matches = operation === 'image' ? format !== 'mp4' && format !== 'glb' : format === (operation === 'video' ? 'mp4' : 'glb');
              if (!format || !matches || !policy.extensions.includes(format) || session.containsSecret(bytes)) {
                throw new HiggsfieldFailure('invalid-result');
              }
              const basename = randomUUID();
              const file = join(this.outputDir, `${basename}.${format}`);
              const temporary = join(this.outputDir, `${basename}.partial`);
              try {
                await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
                await rename(temporary, file);
              } finally {
                await rm(temporary, { force: true });
              }
              this.#report(operation, 'saved');
              return { ok: true, file, format, bytes: bytes.length };
            }
            case undefined:
              if (poll !== 0) throw new HiggsfieldFailure('invalid-response');
              break;
            case 'queued':
            case 'in_progress':
              break;
            default:
              throw new HiggsfieldFailure('invalid-response');
          }
          if (typeof id !== 'string' || !id || session.containsSecret(id)) throw new HiggsfieldFailure('invalid-response');
          if (poll >= limit(policy.maxPolls)) throw new HiggsfieldFailure('poll-timeout');
          await new Promise(resolve => setTimeout(resolve, limit(policy.pollIntervalMs)));
          job = record(await session.status(id, statusUrl));
          this.#report(operation, 'polled');
        }
      });
    } catch (error) {
      const reason = failureReason(error);
      this.#report(operation, reason);
      return { ok: false, reason };
    }
  }
}
