// Browser-safe state shared by simulated boundary callers. A world owns its
// failure counters, so separate Plays never consume each other's assumptions.
export function createFakeWorld<T = never, Event = never>(options: {
  readonly stubs?: Readonly<Record<string, T>>;
  readonly failFirst?: Readonly<Record<string, number>>;
  readonly journal?: () => Event[];
}) {
  const failures = new Map<string, number>();
  const events: Event[] = [];
  return {
    record(event: Event): void {
      (options.journal?.() ?? events).push(event);
    },
    stubFor(nodeId: string, contract?: string): T | undefined {
      return options.stubs?.[nodeId] ?? (contract ? options.stubs?.[contract] : undefined);
    },
    failFirst(nodeId: string, contract?: string): boolean {
      for (const key of [nodeId, contract]) {
        if (key === undefined || options.failFirst?.[key] === undefined) continue;
        const used = failures.get(key) ?? 0;
        failures.set(key, used + 1);
        return used < options.failFirst[key]!;
      }
      return false;
    },
  };
}
