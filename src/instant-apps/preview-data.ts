export function createPreviewData(storage: Pick<Storage, 'getItem'>) {
  const overlay = new Map<string, string>();
  return {
    keep(name: string, value: unknown): true {
      overlay.set(name, JSON.stringify(value ?? null).slice(0, 100_000));
      return true;
    },
    kept(name: string): unknown {
      return JSON.parse(overlay.get(name) ?? storage.getItem(name) ?? 'null') as unknown;
    },
  };
}
