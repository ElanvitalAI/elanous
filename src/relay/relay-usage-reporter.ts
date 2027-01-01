// The public relay does not report usage to our service.
export function startRelayUsageReporter(_options: {
  readonly nexusUrl: string;
  readonly credential: string;
  readonly ledger: unknown;
  readonly fetcher?: typeof fetch;
  readonly canNotifyNear?: (memberId: string) => boolean;
  readonly onNearClaimed?: (memberId: string, month: string) => void;
}): { flush(): Promise<void>; stop(): void } {
  console.error('Relay usage reporting is not in the public copy: nothing is reported.');
  return { flush: async () => {}, stop: () => {} };
}
