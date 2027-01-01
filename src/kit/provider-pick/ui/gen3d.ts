export type MediaProvider = 'meshy' | 'runpod' | 'higgsfield' | 'elevenlabs' | 'epidemic' | 'heygen';
export type Masks = Readonly<Partial<Record<MediaProvider, string>>>;

export interface MediaRow {
  provider: MediaProvider;
  status: 'stored' | 'connected' | 'seat' | 'disconnected' | 'soon';
  mask?: string;
  editable: boolean;
}

export function keyRow(provider: MediaProvider, mask: string | undefined, editable: boolean, seat = false): MediaRow {
  return { provider, status: mask ? 'stored' : seat ? 'seat' : 'disconnected', mask, editable };
}

export function gen3dRows(masks: Masks, seat: boolean, runpodByok: boolean): MediaRow[] {
  return [keyRow('meshy', masks.meshy, true), keyRow('runpod', masks.runpod, runpodByok, seat)];
}
