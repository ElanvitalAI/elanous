import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { failureReason, HiggsfieldAuth, HiggsfieldFailure, limit, readLimited } from './auth.js';
import { orderKey, Orders, type Order } from './orders.js';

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

function hasWellFormedVideoBoxes(bytes: Buffer): boolean {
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


/** Validate a non-fragmented MP4 video track and its sample extents. */
function isValidMp4(bytes: Buffer): boolean {
  if (!hasWellFormedVideoBoxes(bytes)) return false;
  const first = readIsoBox(bytes, 0, bytes.length);
  if (!first || first.type !== 'ftyp' || first.end < 16) return false;
  const children = (start: number, end: number): IsoBox[] | null => {
    const boxes: IsoBox[] = [];
    return walkIsoBoxes(bytes, start, end, b => { boxes.push(b); }) ? boxes : null;
  };
  const root = children(0, bytes.length);
  if (!root) return false;
  const mdats = root.filter(b => b.type === 'mdat' && b.end > b.dataStart);
  const find = (boxes: IsoBox[] | null, type: string) => boxes?.find(b => b.type === type);
  const inside = (box: IsoBox | undefined) => box ? children(box.dataStart, box.end) : null;
  const u32 = (box: IsoBox, offset: number): number | null =>
    box.dataStart + offset + 4 <= box.end ? bytes.readUInt32BE(box.dataStart + offset) : null;
  const video = (trak: IsoBox): boolean => {
    const track = inside(trak), tkhd = find(track, 'tkhd'), mdia = find(track, 'mdia');
    const media = inside(mdia), mdhd = find(media, 'mdhd'), hdlr = find(media, 'hdlr');
    if (!tkhd || tkhd.end - tkhd.dataStart < 80 || !mdhd || mdhd.end - mdhd.dataStart < 24 ||
        !hdlr || hdlr.dataStart + 12 > hdlr.end || bytes.toString('ascii', hdlr.dataStart + 8, hdlr.dataStart + 12) !== 'vide') return false;
    const minf = inside(find(media, 'minf'));
    if (!find(minf, 'vmhd') || !find(minf, 'dinf')) return false;
    const stbl = inside(find(minf, 'stbl'));
    const stsd = find(stbl, 'stsd'), stts = find(stbl, 'stts'), stsc = find(stbl, 'stsc'), stsz = find(stbl, 'stsz');
    const offsets = find(stbl, 'stco') ?? find(stbl, 'co64');
    if (!stsd || !stts || !stsc || !stsz || !offsets) return false;
    const descriptions = u32(stsd, 4);
    const entry = readIsoBox(bytes, stsd.dataStart + 8, stsd.end);
    if (!descriptions || !entry || entry.end - entry.dataStart < 78 ||
        bytes.readUInt16BE(entry.dataStart + 24) === 0 || bytes.readUInt16BE(entry.dataStart + 26) === 0) return false;
    const samples = u32(stsz, 8), fixed = u32(stsz, 4), chunks = u32(offsets, 4), mappings = u32(stsc, 4), timings = u32(stts, 4);
    if (!samples || fixed === null || !chunks || !mappings || !timings ||
        (!fixed && stsz.dataStart + 12 + samples * 4 > stsz.end) ||
        offsets.dataStart + 8 + chunks * (offsets.type === 'co64' ? 8 : 4) > offsets.end ||
        stsc.dataStart + 8 + mappings * 12 > stsc.end || stts.dataStart + 8 + timings * 8 > stts.end) return false;
    let timed = 0;
    for (let i = 0; i < timings; i++) {
      const p = stts.dataStart + 8 + i * 8;
      const count = bytes.readUInt32BE(p), delta = bytes.readUInt32BE(p + 4);
      if (!count || !delta) return false;
      timed += count;
    }
    if (timed !== samples) return false;
    let sample = 0, map = 0, previous = 0;
    for (let i = 0; i < mappings; i++) {
      const p = stsc.dataStart + 8 + i * 12;
      const firstChunk = bytes.readUInt32BE(p), perChunk = bytes.readUInt32BE(p + 4), desc = bytes.readUInt32BE(p + 8);
      if (firstChunk <= previous || firstChunk > chunks || (!i && firstChunk !== 1) || !perChunk || !desc || desc > descriptions) return false;
      previous = firstChunk;
    }
    for (let chunk = 1; chunk <= chunks; chunk++) {
      while (map + 1 < mappings && bytes.readUInt32BE(stsc.dataStart + 8 + (map + 1) * 12) <= chunk) map++;
      const count = bytes.readUInt32BE(stsc.dataStart + 12 + map * 12);
      if (sample + count > samples) return false;
      const p = offsets.dataStart + 8 + (chunk - 1) * (offsets.type === 'co64' ? 8 : 4);
      const offset = offsets.type === 'co64' ? Number(bytes.readBigUInt64BE(p)) : bytes.readUInt32BE(p);
      if (!Number.isSafeInteger(offset)) return false;
      let length = 0;
      for (let j = 0; j < count; j++, sample++) {
        const size = fixed || bytes.readUInt32BE(stsz.dataStart + 12 + sample * 4);
        if (!size) return false;
        length += size;
      }
      if (!mdats.some(m => offset >= m.dataStart && offset + length <= m.end)) return false;
    }
    return sample === samples;
  };
  return root.some(box => box.type === 'moov' && (inside(box) ?? []).some(b => b.type === 'trak' && video(b)));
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

/** Orders on their way in this program: a second wish for the same picture at the same time is an order of its own. */
const underway = new Set<string>();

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

  /** Whether this very clip is already paid and only has to be fetched. */
  async waiting({ image, prompt, seconds }: { image: ImageInput; prompt: string; seconds?: number }): Promise<boolean> {
    const { video } = this.auth.policy;
    const body = { prompt, duration: seconds ?? video.defaultSeconds, resolution: video.resolution };
    return !!(await this.#orders().read(await this.#key('video', video.path, body, [image])))?.id;
  }

  #orders() { return new Orders(this.outputDir, this.auth.policy.orders.keep_hours * 3_600_000); }

  #key(operation: Operation, path: string | null, body: Record<string, unknown>, images: ImageInput[]) {
    return orderKey([this.auth.mode, operation, path, body], images);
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

    const orders = this.#orders(), wish = await this.#key(operation, path, body, images);
    const key = underway.has(join(this.outputDir, wish)) ? `${wish}-${randomUUID()}` : wish;
    underway.add(join(this.outputDir, key));
    let order: Order | undefined = await orders.read(key), sent = false;
    try {
      return await this.auth.session(async session => {
        if (order && !order.id) {
          const id = await session.find(body, order.asked);
          if (id === null && !order.told) throw new HiggsfieldFailure('maybe-paid');
          // Told and pressed again: the person wants a new one.
          if (id === null) await orders.giveUp(key, order, 'ordered-again');
          order = id ? { ...order, id } : undefined;
          if (order) await orders.write(key, order);
        }
        const urls: string[] = [];
        const cliRefs: ImageInput[] = [];
        for (const image of order ? [] : images) {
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

        let job: Record<string, unknown>;
        if (order) {
          job = { status: 'queued', request_id: order.id, status_url: order.statusUrl };
          this.#report(operation, 'resumed');
        } else {
          order = { asked: new Date().toISOString() };
          await orders.write(key, order);
          sent = true;
          job = record(await session.submit(operation, path ?? '', body, cliRefs));
          if (typeof job.request_id === 'string' && !session.containsSecret(job.request_id)) {
            order = { ...order, id: job.request_id, ...(typeof job.status_url === 'string' && !session.containsSecret(job.status_url) ? { statusUrl: job.status_url } : {}) };
            await orders.write(key, order);
          }
          this.#report(operation, 'submitted');
        }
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
              await orders.drop(key);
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
          if (poll >= limit(policy.maxPolls)) throw new HiggsfieldFailure('still-making');
          await new Promise(resolve => setTimeout(resolve, limit(policy.pollIntervalMs)));
          job = record(await session.status(id, statusUrl, operation));
          this.#report(operation, 'polled');
        }
      });
    } catch (error) {
      const said = failureReason(error);
      const reason = await this.#afterFailure(orders, key, order, said, sent);
      this.#report(operation, reason);
      return { ok: false, reason };
    } finally {
      underway.delete(join(this.outputDir, key));
    }
  }

  /** A paid order survives a wait that was too short or a line that broke; it ends when the supplier says so. */
  async #afterFailure(orders: Orders, key: string, order: Order | undefined, said: string, sent: boolean): Promise<string> {
    if (said === 'still-making') return said;
    const ended = ['job-failed', 'unsupported', 'unsupported-input', 'file-too-large', 'order-not-kept'].includes(said);
    const refused = ended || ['provider-rejected', 'invalid-credentials', 'rate-limited', 'not-connected', 'cli-install-required', 'invalid-result'].includes(said);
    // Sent, but no number came back: it may be paid. The person is told; only a further press orders anew.
    if (order && !order.id && (said === 'maybe-paid' || (sent && !refused))) {
      await orders.write(key, { ...order, told: true }).catch(() => {});
      return 'maybe-paid';
    }
    const tries = (order?.tries ?? 0) + 1;
    if (!order?.id || ended) {
      // An order that was only looked for and could not be, because of the connection, is kept.
      if (sent || ended) await orders.drop(key);
      return said;
    }
    if (tries >= this.auth.policy.orders.tries) {
      await orders.giveUp(key, order, 'not-fetched');
      return 'not-fetched';
    }
    await orders.write(key, { ...order, tries }).catch(() => {});
    return said === 'invalid-result' ? said : 'still-making';
  }
}
