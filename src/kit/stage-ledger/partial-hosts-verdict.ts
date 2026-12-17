// PARTIAL-HOSTS-VERDICT (RAIL-INSTALL-FAIL-NO-REASON 12-17 · shared with RAIL-UPDATE-ALL-PARTIAL-HOSTS): one rule for «some hosts
// failed» across the rail's fan-outs (the world-host install · els update-all). A failing minority of remote hosts is a host
// problem: isolate those hosts and go on. The local host failing, or most remotes failing, is a build problem: fail the stage.
// Pure — callers say which hosts were asked and which failed; they own the isolation, the incident and the ledger row.

export interface PartialHostsVerdict {
  /** true = the stage fails: the local host failed, or a strict majority of the remote hosts failed (or no remote is left). */
  readonly systemic: boolean;
  /** the remote hosts left behind this stage only — empty when systemic. */
  readonly isolated: readonly string[];
  /** why, in a few words ('' when nothing failed). */
  readonly why: string;
}

export function partialHostsVerdict(o: { readonly remoteHosts: readonly string[]; readonly failedRemote: readonly string[]; readonly localFailed: boolean }): PartialHostsVerdict {
  const remotes = new Set(o.remoteHosts);
  const failed = [...new Set(o.failedRemote)].filter(h => remotes.has(h));
  if (!o.localFailed && !failed.length) return { systemic: false, isolated: [], why: '' };
  if (o.localFailed) return { systemic: true, isolated: [], why: 'local host failed' };
  const systemic = failed.length * 2 > remotes.size;
  return systemic
    ? { systemic, isolated: [], why: `${failed.length}/${remotes.size} remote hosts failed` }
    : { systemic, isolated: failed, why: `${failed.length}/${remotes.size} remote hosts isolated` };
}
