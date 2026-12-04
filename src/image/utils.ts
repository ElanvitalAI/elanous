// ── Image pipeline (M2) ──
//
// Load an image from disk, detect its format via magic bytes, and resize /
// recompress it so the resulting base64 fits a multimodal LLM call.
//
// Outputs are cached by `sourcePath + mtime` so a re-submit with the same
// file doesn't re-encode. Cache lives for the lifetime of the process.

import { readFile, stat } from 'fs/promises';
// IMPORT-DIET-LAZY-SDK (2026-11-05): sharp(네이티브)는 이미지를 실제로 줄일 때만 싣는다.
let sharpModule: Promise<typeof import('sharp')> | null = null;
function loadSharp(): Promise<typeof import('sharp')> {
  sharpModule ??= import('sharp').then((m) => m.default);
  return sharpModule;
}

export const IMAGE_MAX_WIDTH = 1568;
export const IMAGE_MAX_HEIGHT = 1568;
/** Target raw-byte cap after resize/compression (3 MB — well under most API limits). */
export const TARGET_RAW_BYTES = 3 * 1024 * 1024;

export type ImageMediaType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

export interface ResizeResult {
  buf: Buffer;
  mediaType: ImageMediaType;
  width: number;
  height: number;
  /** True if the output buffer differs from input (resized or recompressed). */
  transformed: boolean;
}

export interface LoadedImage {
  base64: string;
  mediaType: ImageMediaType;
  dimensions: { w: number; h: number };
  sizeBytes: number;  // length of the raw (pre-base64) buffer
}

/**
 * Identify the image format from the leading bytes of `buf`. Falls back to
 * `image/png` when no magic matches — callers that care should validate via
 * sharp's metadata() instead of trusting this return value blindly.
 */
export function detectMediaType(buf: Buffer): ImageMediaType {
  if (buf.length < 4) return 'image/png';

  // PNG: 89 50 4E 47
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // GIF: 47 49 46 ('GIF')
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) {
    return 'image/gif';
  }
  // WebP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    return 'image/webp';
  }

  return 'image/png';
}

function mediaTypeFromFormat(fmt: string | undefined, fallback: ImageMediaType): ImageMediaType {
  switch (fmt) {
    case 'png':  return 'image/png';
    case 'jpeg':
    case 'jpg':  return 'image/jpeg';
    case 'gif':  return 'image/gif';
    case 'webp': return 'image/webp';
    default:     return fallback;
  }
}

type SharpFactory = typeof import('sharp');
type SharpImage = ReturnType<SharpFactory>;
type OutputFormat = 'png' | 'jpeg' | 'webp' | 'gif';

interface Encoded { buf: Buffer; width: number; height: number; format: OutputFormat }

function formatOf(mediaType: ImageMediaType): OutputFormat {
  return mediaType.slice('image/'.length) as OutputFormat;
}

/**
 * Shrink and/or re-encode an image so it fits both the pixel box
 * (IMAGE_MAX_WIDTH × IMAGE_MAX_HEIGHT) and the raw-byte budget (TARGET_RAW_BYTES).
 *
 * - Already inside both limits with readable dimensions → the input buffer comes
 *   back untouched (`transformed: false`).
 * - Otherwise the result is re-encoded (`transformed: true`) and width/height
 *   describe the returned buffer. Aspect ratio is kept and images are never enlarged.
 * - Attempts, cheapest loss first: same format at the fitted size → (alpha PNG only)
 *   palette-quantised PNG, which keeps transparency → JPEG at falling quality →
 *   JPEG at the lowest quality with a narrower width, never below a floor width.
 *   If nothing fits the budget the smallest attempt is returned rather than failing.
 * - Unreadable input throws; callers turn that into an «attachment unreadable» warning.
 */
export async function resizeImage(
  buf: Buffer,
  hintedMediaType?: ImageMediaType,
): Promise<ResizeResult> {
  const sharp = await loadSharp();
  const meta = await sharp(buf).metadata();
  const mediaType = mediaTypeFromFormat(meta.format, hintedMediaType ?? detectMediaType(buf));
  const srcWidth = meta.width ?? 0;
  const srcHeight = meta.height ?? 0;
  const sizeKnown = srcWidth > 0 && srcHeight > 0;

  if (sizeKnown && srcWidth <= IMAGE_MAX_WIDTH && srcHeight <= IMAGE_MAX_HEIGHT && buf.length <= TARGET_RAW_BYTES) {
    return { buf, mediaType, width: srcWidth, height: srcHeight, transformed: false };
  }

  // Width cap for one attempt; height is always held to IMAGE_MAX_HEIGHT and the
  // aspect ratio decides the rest. `withoutEnlargement` blocks any upscaling.
  const shrink = (maxWidth: number): SharpImage =>
    sharp(buf).rotate().resize({
      width: maxWidth,
      height: IMAGE_MAX_HEIGHT,
      fit: 'inside',
      withoutEnlargement: true,
    });

  const finish = async (img: SharpImage, format: OutputFormat): Promise<Encoded> => {
    const { data, info } = await img.toBuffer({ resolveWithObject: true });
    return { buf: data, width: info.width, height: info.height, format };
  };

  const asJpeg = (maxWidth: number, quality: number): Promise<Encoded> =>
    finish(
      shrink(maxWidth).flatten({ background: { r: 255, g: 255, b: 255 } }).jpeg({ quality, mozjpeg: true }),
      'jpeg',
    );

  const fits = (e: Encoded): boolean => e.buf.length <= TARGET_RAW_BYTES;
  let smallest: Encoded | undefined;
  const consider = (e: Encoded): boolean => {
    if (!smallest || e.buf.length < smallest.buf.length) smallest = e;
    return fits(e);
  };
  const done = (e: Encoded): ResizeResult => ({
    buf: e.buf,
    mediaType: `image/${e.format}` as ImageMediaType,
    width: e.width,
    height: e.height,
    transformed: true,
  });

  // 1. Same format, only brought inside the pixel box.
  const original = formatOf(mediaType);
  try {
    const img = shrink(IMAGE_MAX_WIDTH);
    const sameFormat =
      original === 'png' ? img.png({ compressionLevel: 9 })
      : original === 'jpeg' ? img.jpeg({ quality: 90, mozjpeg: true })
      : original === 'webp' ? img.webp({ quality: 90 })
      : img.gif();
    const e = await finish(sameFormat, original);
    if (consider(e)) return done(e);
  } catch {
    // Some builds cannot write every input format (e.g. GIF) — fall through to JPEG.
  }

  // 2. Transparent PNG: try a quantised palette PNG before giving up the alpha channel.
  if (original === 'png' && meta.hasAlpha) {
    const e = await finish(shrink(IMAGE_MAX_WIDTH).png({ palette: true, compressionLevel: 9, effort: 10 }), 'png');
    if (consider(e)) return done(e);
  }

  // 3. JPEG, stepping quality down from high to low at the fitted size.
  const qualitySteps = [85, 72, 60, 45];
  for (const q of qualitySteps) {
    const e = await asJpeg(IMAGE_MAX_WIDTH, q);
    if (consider(e)) return done(e);
  }

  // 4. Lowest quality, narrower each round, stopping at the floor width.
  const lowest = qualitySteps[qualitySteps.length - 1]!;
  const fittedWidth = smallest?.width ?? Math.min(srcWidth || IMAGE_MAX_WIDTH, IMAGE_MAX_WIDTH);
  const floorWidth = Math.min(sizeKnown ? srcWidth : fittedWidth, 1000);
  let width = fittedWidth;
  while (width > floorWidth) {
    width = Math.max(floorWidth, Math.floor(width * 0.8));
    const e = await asJpeg(width, lowest);
    if (consider(e)) return done(e);
  }

  return done(smallest!);
}

// ── Resize cache ──────────────────────────────────────────
//
// Memoize by (sourcePath, mtime). Keeps repeated submits cheap without
// caching across file edits — mtime bumps when the user re-generates the
// screenshot / re-saves the figure.

interface CacheKey { path: string; mtime: number }
const cache = new Map<string, LoadedImage>();

function keyFor(k: CacheKey): string {
  return `${k.path}\u0000${k.mtime}`;
}

/** Test helper — clears the resize cache. */
export function clearImageCache(): void {
  cache.clear();
}

/**
 * Read an image file from disk, resize/compress it as needed, and return
 * the LLM-ready payload (base64 + mediaType + final dimensions).
 *
 * Results are cached by `path + mtime`; call `clearImageCache()` in tests
 * if you need to force a re-encode.
 */
export async function loadImageAsAttachment(path: string): Promise<LoadedImage> {
  const st = await stat(path);
  const mtime = Math.floor(st.mtimeMs);
  const k = keyFor({ path, mtime });

  const hit = cache.get(k);
  if (hit) return hit;

  const raw = await readFile(path);
  const resized = await resizeImage(raw, detectMediaType(raw));
  const result: LoadedImage = {
    base64: resized.buf.toString('base64'),
    mediaType: resized.mediaType,
    dimensions: { w: resized.width, h: resized.height },
    sizeBytes: resized.buf.length,
  };

  cache.set(k, result);
  return result;
}
