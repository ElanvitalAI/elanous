import pack from '../../../graphs/policies/booth-studio.yaml';

export type Point = readonly [number, number];
export type ImageLayer = { name: string; kind: 'image'; path: string; center?: Point };
export type TextLayer = {
  name: string;
  kind: 'text';
  text: string;
  font: string;
  pt: number;
  color: string;
  baseline: Point;
  alignment?: 'left' | 'center' | 'right';
  weight?: string;
  raster: { path: string; center: Point };
};
export type PsdLayer = ImageLayer | TextLayer;
/** Topmost first. The bottom layer is a full-size background image. */
export type PsdSnapshot = { width: number; height: number; dpi?: number; layers: readonly PsdLayer[] };
export type PsdError = 'engine-missing' | 'engine-unavailable' | 'engine-integrity' | 'input' | 'cli' | 'verify' | 'save' | 'cancelled';
export type PsdResult =
  | { ok: true; path: string; layers: { name: string; kind: 'Type' | 'Pixel' }[]; seconds: number; detail?: string }
  | { ok: false; code: PsdError; detail: string };

export interface ImageEdit {
  kind: 'image-edit';
  exportLayeredPsd(snapshot: PsdSnapshot, dest: string, signal: AbortSignal): Promise<PsdResult>;
}

export class PsdFailure extends Error {
  constructor(readonly code: PsdError, detail: string) {
    super(detail);
  }
}

export interface PhotoCraftAsset {
  zip: string;
  zip_sha256: string;
  executable: string;
  executable_sha256: string | null;
}

export const photoCraftPolicy = pack.photocraft as {
  version: string;
  fallback_face_platforms: string[];
  release_base: string;
  timeout_ms: number;
  download_timeout_ms: number;
  max_archive_bytes: number;
  max_receipt_bytes: number;
  max_image_bytes: number;
  max_edge_px: number;
  max_pixels: number;
  max_layers: number;
  max_text_characters: number;
  notices: string[];
  assets: Record<string, PhotoCraftAsset | undefined>;
};
