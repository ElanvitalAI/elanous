export interface HqReturnExpected {
  readonly holder: string;
  readonly previous: string;
  readonly peers: readonly string[];
  readonly handSpace: string;
}

export interface HqReturnReads {
  readAuthority(): string;
  readOwner(): string;
  readRegistry(): readonly string[];
  readRemoteParent(): string;
  readHandTabs(): readonly { host: string; space: string; address: string }[];
}

export interface HqReturnReceipt {
  readonly ok: boolean;
  readonly lines: readonly string[];
}

export function verifyHqReturn(expected: HqReturnExpected, reads: HqReturnReads): HqReturnReceipt {
  const lines: string[] = [];
  let ok = expected.holder !== expected.previous && expected.peers.length > 0
    && !expected.peers.includes(expected.previous) && !expected.peers.includes(expected.holder);
  const observe = (label: string, read: () => { observed: string; matches: boolean }) => {
    try {
      const { observed, matches } = read();
      lines.push(`${label}=${JSON.stringify(observed)}${matches ? '' : ' (mismatch)'}`);
      ok = ok && matches;
    } catch {
      lines.push(`${label}=unavailable`);
      ok = false;
    }
  };
  const pointer = (observed: string) => ({ observed, matches: observed === expected.holder });
  observe('hq.authorityLocation', () => pointer(reads.readAuthority()));
  observe('llm.codexTokenOwnerHost', () => pointer(reads.readOwner()));
  observe('els/hosts.json', () => {
    const hosts = reads.readRegistry();
    return { observed: hosts.join(','), matches: expected.peers.every(host => hosts.includes(host)) && !hosts.includes(expected.previous) };
  });
  observe('taskAgent.parentHost[0]', () => pointer(reads.readRemoteParent()));
  observe(expected.handSpace, () => {
    const tabs = reads.readHandTabs().filter(tab => tab.space === expected.handSpace && expected.peers.includes(tab.host));
    return { observed: tabs.map(tab => tab.address).join(','), matches: tabs.length > 0 };
  });
  return { ok, lines };
}

/** Verify the observed state even when an apply step reports an error after a partial write. */
export async function applyHqReturn(
  expected: HqReturnExpected, read: () => Promise<HqReturnReads>, apply: () => Promise<void>,
): Promise<HqReturnReceipt> {
  try {
    await apply();
  } catch {
    const receipt = verifyHqReturn(expected, await read());
    return { ok: false, lines: ['Pointer write failed. Re-read observations follow.', ...receipt.lines] };
  }
  return verifyHqReturn(expected, await read());
}
