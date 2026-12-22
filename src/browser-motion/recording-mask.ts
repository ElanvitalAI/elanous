

/** Coordinates are half-open physical frame pixels, not CSS pixels. No field values or labels. */
export interface RecordingMask {
  readonly rect: readonly [number, number, number, number];
  readonly reason: 'secret' | 'personal-information';
}
export interface BrowserRecordingFrame {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
  readonly delayMs: number;
  /** Required even when empty: missing classification must not publish a frame. */
  readonly masks: readonly RecordingMask[];
  readonly injection: boolean;
}
export interface RecordingMaskRow {
  readonly frame: number;
  readonly rect: readonly [number, number, number, number];
  readonly reason: RecordingMask['reason'] | 'injection';
}

/** Mask before encoding; never write source pixels or retain caller-owned buffers. */
export async function encodeMaskedRecording(frames: readonly BrowserRecordingFrame[]) {
  if (!frames.length) throw new Error('Recording has no frames');
  const { width, height } = frames[0]!;
  const rows: RecordingMaskRow[] = [];
  const safe = frames.map((frame, index) => {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
        width > 65535 || height > 65535 || frame.width !== width || frame.height !== height ||
        frame.rgba.length !== width * height * 4 || !Array.isArray(frame.masks) ||
        typeof frame.injection !== 'boolean' || !Number.isFinite(frame.delayMs) || frame.delayMs <= 0) {
      throw new Error('Invalid recording frame or missing privacy classification');
    }
    const regions: RecordingMaskRow[] = frame.masks.map(mask => {
      if (!Array.isArray(mask.rect) || mask.rect.length !== 4 || !mask.rect.every(Number.isFinite) ||
          !['secret', 'personal-information'].includes(mask.reason)) throw new Error('Invalid recording mask');
      const [x0, y0, x1, y1] = mask.rect;
      if (x0 < 0 || y0 < 0 || x1 > width || y1 > height || x1 <= x0 || y1 <= y0) {
        throw new Error('Recording mask is outside the frame');
      }
      return { frame: index, reason: mask.reason,
        rect: [Math.floor(x0), Math.floor(y0), Math.ceil(x1), Math.ceil(y1)] };
    });
    if (frame.injection) regions.push({ frame: index, reason: 'injection', rect: [0, 0, width, height] });
    const rgba = Uint8Array.from(frame.rgba);
    for (const row of regions) {
      const [x0, y0, x1, y1] = row.rect;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const at = (y * width + x) * 4;
        rgba[at] = rgba[at + 1] = rgba[at + 2] = 0;
        rgba[at + 3] = 255;
      }
      rows.push(row);
    }
    return { rgba, delayMs: frame.delayMs };
  });
  const { default: sharp } = await import('sharp');
  const bytes = await sharp(Buffer.concat(safe.map(frame => Buffer.from(frame.rgba))), {
    raw: { width, height: height * safe.length, channels: 4, pageHeight: height },
  }).gif({ keepDuplicateFrames: true, delay: safe.map(frame => frame.delayMs), loop: 0 }).toBuffer();
  return { bytes, rows };
}
