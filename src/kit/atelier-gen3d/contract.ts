import type { LinePlace } from '../compute-grant/client.js';

export type Gen3dSource = 'own-key' | 'seat';
export type Gen3dStage = 'preview' | 'quality';
export type Gen3dAvailability =
  | { ok: true; source: Gen3dSource }
  | { ok: false; need: 'key' | 'code' | 'setup' | 'offline'; line: string };

export type Gen3dFailure = 'connect' | 'setup' | 'budget' | 'provider' | 'cancelled';
export type Gen3dAsset = {
  ok: true;
  glb: string;
  faces: number;
  source: Gen3dSource;
  costMicros: number;
  stage: Gen3dStage;
  cold?: boolean;
  /** the class seat's relay keeps the result until the person has it in the booth */
  taken?: () => Promise<void>;
};
export type Gen3dResult = Gen3dAsset | { ok: false; reason: Gen3dFailure; costMicros?: number; line?: string };

export interface Gen3dEngine<Context> {
  readonly id: string;
  readonly etaSeconds?: number;
  availability(ctx: Context): Gen3dAvailability | Promise<Gen3dAvailability>;
  generate(photo: Buffer, dimensions: { refHeightM: number }, options: {
    signal: AbortSignal;
    onStage?: (asset: Gen3dAsset) => void;
    onPreviewFailed?: () => void;
    /** a class seat's place in the relay's line · null = its turn has come */
    onWait?: (place: LinePlace | null) => void;
  }): Promise<Gen3dResult>;
}
