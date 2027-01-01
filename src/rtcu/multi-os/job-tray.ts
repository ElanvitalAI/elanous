/** A snapshot taken after a step, not while an application is writing. */
export type TrayComputer = 'mac' | 'windows';
export type TrayList = Readonly<Record<string, string>>;
export type TrayDecision =
  | { kind: 'carry'; name: string; from: TrayComputer; sha256: string }
  | { kind: 'conflict'; name: string; mac: string; windows: string }
  | { kind: 'unchanged'; name: string; sha256: string };

/**
 * Compare both observations against the last *verified on both sides* snapshot.
 * This is only a planner: it does not create trays, carry bytes, advance a
 * checkpoint, or resolve conflicts. Callers must not treat its output as a
 * successful synchronization. Deletions are deliberately not propagated: an
 * absent formerly verified file is ambiguous and requires a policy decision.
 */
export function compareTrayLists(base: TrayList, mac: TrayList, windows: TrayList): TrayDecision[] {
  const read = (list: TrayList, name: string): string | undefined =>
    Object.hasOwn(list, name) ? list[name] : undefined;
  for (const list of [base, mac, windows]) {
    for (const [name, digest] of Object.entries(list)) {
      if (!name || name === '.' || name === '..' || /[\\/\0]/.test(name)) {
        throw Error(`Expected a file name without path separators; observed ${JSON.stringify(name)}`);
      }
      if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) {
        throw Error(`Expected a lowercase SHA-256 digest for ${JSON.stringify(name)}; observed ${JSON.stringify(digest)}`);
      }
    }
  }
  const names = [...new Set([...Object.keys(base), ...Object.keys(mac), ...Object.keys(windows)])].sort();
  return names.map(name => {
    const before = read(base, name), m = read(mac, name), w = read(windows, name);
    if (before !== undefined && (m === undefined || w === undefined)) {
      throw Error(`Expected previously verified file ${JSON.stringify(name)} on both computers; observed ${m === undefined ? 'missing on Mac' : 'missing on Windows'}`);
    }
    if (m !== undefined && m === w) return { kind: 'unchanged', name, sha256: m };
    if (m !== undefined && w !== undefined && m !== before && w !== before) {
      return { kind: 'conflict', name, mac: m, windows: w };
    }
    if (m !== undefined && (w === undefined || w === before)) return { kind: 'carry', name, from: 'mac', sha256: m };
    if (w !== undefined && (m === undefined || m === before)) return { kind: 'carry', name, from: 'windows', sha256: w };
    throw Error(`Expected an interpretable tray state for ${JSON.stringify(name)}; observed inconsistent lists`);
  });
}

/** The adapter must implement atomic compare-and-replace/delete, and must never
 * publish a partial write. A null expected digest means the name must be absent.
 * Reads must fail if an open file cannot be read as a stable snapshot. */
export interface TraySide {
  list(): Promise<TrayList>;
  read(name: string): Promise<Buffer>;
  put(name: string, bytes: Buffer, expected: string | null, signal: AbortSignal): Promise<void>;
  remove(name: string, expected: string, signal: AbortSignal): Promise<void>;
}
export interface TrayTransfer { from: TrayComputer; to: TrayComputer; name: string; sha256: string; bytes: number }

/** Synchronize at a step boundary. Errors and cancellation leave the previous
 * baseline invalid; the caller must stop the job and retain both trays. */
export async function syncJobTray(base: TrayList, sides: Record<TrayComputer, TraySide>, signal: AbortSignal, onTransfer: (line: TrayTransfer) => void): Promise<TrayList> {
  const { createHash } = await import('node:crypto');
  const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
  const active = () => { if (signal.aborted) throw Error('Expected an active transfer; observed stop'); };
  const [mac, windows] = await Promise.all([sides.mac.list(), sides.windows.list()]);
  const decisions = compareTrayLists(base, mac, windows);
  const lists = { mac, windows };
  const copy = async (from: TrayComputer, to: TrayComputer, source: string, target: string, digest: string, expected: string | null) => {
    active();
    const bytes = await sides[from].read(source);
    const actual = hash(bytes);
    if (actual !== digest) throw Error(`Expected digest ${digest} for ${JSON.stringify(source)}; observed ${actual}`);
    active();
    await sides[to].put(target, bytes, expected, signal);
    active();
    const verified = hash(await sides[to].read(target));
    if (verified !== digest) throw Error(`Expected copied digest ${digest} for ${JSON.stringify(target)}; observed ${verified}`);
    onTransfer({ from, to, name: target, sha256: digest, bytes: bytes.length });
  };
  for (const item of decisions) {
    active();
    if (item.kind === 'unchanged') continue;
    if (item.kind === 'carry') {
      const to = item.from === 'mac' ? 'windows' : 'mac';
      await copy(item.from, to, item.name, item.name, item.sha256, Object.hasOwn(lists[to], item.name) ? lists[to][item.name]! : null);
      continue;
    }
    // Both original versions remain until all four copies are verified. Never
    // reuse an existing conflict name, even if its content happens to match.
    const macName = `${item.name} (Mac)`, winName = `${item.name} (Windows)`;
    for (const name of [macName, winName]) {
      if (Object.hasOwn(mac, name) || Object.hasOwn(windows, name)) throw Error(`Expected free conflict name ${JSON.stringify(name)}; observed existing file`);
    }
    await copy('mac', 'windows', item.name, macName, item.mac, null);
    await copy('mac', 'mac', item.name, macName, item.mac, null);
    await copy('windows', 'mac', item.name, winName, item.windows, null);
    await copy('windows', 'windows', item.name, winName, item.windows, null);
    active();
    await sides.mac.remove(item.name, item.mac, signal);
    active();
    await sides.windows.remove(item.name, item.windows, signal);
  }
  active();
  const [finalMac, finalWindows] = await Promise.all([sides.mac.list(), sides.windows.list()]);
  const final = compareTrayLists({}, finalMac, finalWindows);
  if (final.some(d => d.kind !== 'unchanged')) throw Error(`Expected identical final trays; observed ${JSON.stringify(final)}`);
  return finalMac;
}
