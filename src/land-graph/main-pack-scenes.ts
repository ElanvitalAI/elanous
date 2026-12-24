/** Shared by immutable receipt reads and the serialized Bun main-trip workload. No closure dependencies. */
export function mainPackScenes(text: string, before?: string): string[] {
  const rows = (source: string): Map<string, string> => {
    const value: unknown = Bun.YAML.parse(source);
    if (!value || typeof value !== 'object') throw new Error('invalid main receipt scene pack');
    const pack = value as { schema?: unknown; world?: unknown; scenarios?: unknown };
    if (pack.schema !== 1 || typeof pack.world !== 'string' || !/^[a-z0-9-]+$/u.test(pack.world) || !Array.isArray(pack.scenarios)) throw new Error('invalid main receipt scene pack');
    const out = new Map<string, string>();
    for (const value of pack.scenarios as unknown[]) {
      if (!value || typeof value !== 'object') throw new Error('invalid main receipt scene row');
      const row = value as { id?: unknown };
      if (typeof row.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(row.id)) throw new Error('invalid main receipt scene id');
      const id = `${pack.world}/${row.id}`;
      if (out.has(id)) throw new Error('duplicate main receipt scene id');
      out.set(id, JSON.stringify(value));
    }
    return out;
  };
  const current = rows(text), previous = before === undefined ? new Map<string, string>() : rows(before);
  return [...current].filter(([id, row]) => previous.get(id) !== row).map(([id]) => id).sort();
}
