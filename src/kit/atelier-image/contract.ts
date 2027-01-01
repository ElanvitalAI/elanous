export type ImageEngineId = 'codex' | 'higgsfield' | 'code';

export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

export interface Image {
  readonly bytes: Uint8Array;
  readonly mime: string;
}

export type ImageResult =
  | { status: 'ready'; image: Image }
  | { status: 'unavailable'; need: 'login' | 'connect' }
  | { status: 'not-open' }
  | { status: 'failed' };

export interface ImageEngine {
  generateImage(prompt: string, size: ImageSize, signal?: AbortSignal): Promise<ImageResult>;
  editImage(image: Image, instruction: string, signal?: AbortSignal): Promise<ImageResult>;
}

export interface ProviderPick {
  /** Effective order, including any user selection and eligibility filtering. */
  resolve(kind: 'image'): readonly ImageEngineId[] | Promise<readonly ImageEngineId[]>;
}

export type ImageReply =
  | { status: 'ready'; engine: ImageEngineId; image: Image }
  | { status: 'connect' }
  | { status: 'not-open' }
  | { status: 'failed'; engine?: ImageEngineId };

export interface PanelImageBridge {
  generate(prompt: string): Promise<ImageReply>;
}

/** The renderer supplies its normal picture import and panel assignment path. */
export async function generatePanelImage(
  request: () => Promise<ImageReply>,
  replace: (image: Image) => Promise<boolean>,
): Promise<{ key: string; engine?: ImageEngineId }> {
  try {
    const reply = await request();
    if (reply.status === 'connect') return { key: 'status.panelImageConnect' };
    if (reply.status === 'not-open') return { key: 'status.panelImageNotOpen' };
    if (reply.status === 'ready' && await replace(reply.image)) {
      return { key: 'status.panelImageReady', engine: reply.engine };
    }
  } catch {
    // Never display provider error text.
  }
  return { key: 'error.panelImageFailed' };
}
