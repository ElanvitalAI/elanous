// The intake of finished work from our own servers is not in this copy; the brain relay only names its answer.
export type RelayStationResult =
  | { ok: true; storedName: string; already: boolean; bytes: number }
  | { ok: false; code: string; status: number; detail?: string };
