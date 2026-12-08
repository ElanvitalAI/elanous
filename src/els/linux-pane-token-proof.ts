/**
 * ELS-LINUX-PANE-TOKEN-PROOF — Linux `SO_PEERCRED` + `/proc/<pid>` start-time proof contract
 * for pane-scoped `els` writes.
 *
 * Reuses the kernel peer-credential and `/proc` readers in `./linux-peer-cred.js` so Darwin/Linux
 * callers share one fail-closed generation stamp (`bootTag:starttimeTicks`) and ancestry discipline.
 */
import type { Socket } from 'node:net';
import {
  readLinuxPeerPidfdPid,
  readLinuxProcessIdentity,
  readLinuxProcessStartStamp,
  readLinuxRuntimeProcessIdentity,
  readLinuxSoPeerCred,
  type LinuxProcReadOptions,
  type LinuxRuntimeProcessResult,
  type LinuxSockOptReader,
} from './linux-peer-cred.js';
import type { ElsPeerCredDeps } from './server.js';

export const LINUX_PANE_TOKEN_PROOF_SCHEMA = 'linux-pane-token-proof@1';
const LINUX_START_STAMP_RE = /^\d+:\d+$/;

export interface LinuxPaneTokenHolder {
  readonly pane: string;
  readonly pid: number;
  readonly start: string;
  readonly generation: string;
  readonly uid?: number;
}

export interface LinuxPaneTokenWriteInput {
  readonly pane: string;
  readonly peerPid: number | undefined;
  readonly peerUid?: number;
  readonly generation?: string;
  readonly holder: () => LinuxPaneTokenHolder | undefined;
  readonly proc?: LinuxProcReadOptions;
  readonly readProcess?: (pid: number) => LinuxRuntimeProcessResult | undefined;
}

export type LinuxPaneTokenProofRefusalReason =
  | 'missing-peer-cred'
  | 'missing-holder'
  | 'pane-mismatch'
  | 'generation-mismatch'
  | 'uid-mismatch'
  | 'proc-unreadable'
  | 'start-mismatch'
  | 'ancestry-broken';

export type LinuxPaneTokenProofVerdict =
  | {
      readonly schema: typeof LINUX_PANE_TOKEN_PROOF_SCHEMA;
      readonly proven: true;
      readonly pane: string;
      readonly peerPid: number;
      readonly holderPid: number;
      readonly holderStart: string;
      readonly generation: string;
      readonly chain: readonly number[];
    }
  | {
      readonly schema: typeof LINUX_PANE_TOKEN_PROOF_SCHEMA;
      readonly proven: false;
      readonly reason: LinuxPaneTokenProofRefusalReason;
      readonly detail: string;
    };

function fail(
  reason: LinuxPaneTokenProofRefusalReason,
  detail: string,
): LinuxPaneTokenProofVerdict {
  return { schema: LINUX_PANE_TOKEN_PROOF_SCHEMA, proven: false, reason, detail };
}

function validHolder(holder: LinuxPaneTokenHolder | undefined): holder is LinuxPaneTokenHolder {
  return !!holder
    && holder.pane.length > 0
    && Number.isSafeInteger(holder.pid)
    && holder.pid > 0
    && LINUX_START_STAMP_RE.test(holder.start)
    && holder.generation.length > 0;
}

/**
 * Capture a Linux pane token holder binding from `/proc/<pid>` without requiring a controlling TTY.
 * Returns `undefined` when `/proc` is unreadable or the process is zombie/dead.
 */
export function captureLinuxPaneTokenHolder(input: {
  readonly pane: string;
  readonly pid: number;
  readonly generation: string;
  readonly uid?: number;
  readonly proc?: LinuxProcReadOptions;
}): LinuxPaneTokenHolder | undefined {
  if (!input.pane || !Number.isSafeInteger(input.pid) || input.pid <= 0 || !input.generation) {
    return undefined;
  }
  const procIdentity = readLinuxRuntimeProcessIdentity(input.pid, input.proc);
  if (!procIdentity || !LINUX_START_STAMP_RE.test(procIdentity.start)) {
    return undefined;
  }
  return {
    pane: input.pane,
    pid: procIdentity.pid,
    start: procIdentity.start,
    generation: input.generation,
    uid: input.uid ?? procIdentity.uid,
  };
}

/**
 * Prove a Linux pane write by verifying `SO_PEERCRED` peer PID and `/proc` start-time ancestry
 * against the recorded pane token holder. Re-reads both the holder and every process in the
 * ancestry chain before accepting to close PID-reuse races.
 */
export function proveLinuxPaneTokenWrite(
  input: LinuxPaneTokenWriteInput,
): LinuxPaneTokenProofVerdict {
  if (!input.pane) {
    return fail('pane-mismatch', 'target pane must be non-empty');
  }
  if (!Number.isSafeInteger(input.peerPid) || !input.peerPid || input.peerPid <= 0) {
    return fail('missing-peer-cred', 'socket peer PID is missing or invalid');
  }
  const initialHolder = input.holder();
  if (!validHolder(initialHolder)) {
    return fail('missing-holder', `no live Linux token holder recorded for ${input.pane}`);
  }
  if (initialHolder.pane !== input.pane) {
    return fail('pane-mismatch', `holder belongs to ${initialHolder.pane}, not ${input.pane}`);
  }
  if (input.generation !== undefined && input.generation !== initialHolder.generation) {
    return fail('generation-mismatch', 'pane token holder generation changed');
  }

  const readProc =
    input.readProcess ??
    ((pid: number): LinuxRuntimeProcessResult | undefined =>
      readLinuxRuntimeProcessIdentity(pid, input.proc));

  const chain: LinuxRuntimeProcessResult[] = [];
  const seen = new Set<number>();
  let currentPid = input.peerPid;

  while (currentPid > 1) {
    if (seen.has(currentPid)) {
      return fail('ancestry-broken', `cycle detected in Linux process ancestry at pid ${currentPid}`);
    }
    seen.add(currentPid);

    const node = readProc(currentPid);
    if (!node || node.pid !== currentPid || !LINUX_START_STAMP_RE.test(node.start)) {
      return fail('proc-unreadable', `unreadable or invalid /proc identity for pid ${currentPid}`);
    }
    if (input.peerUid !== undefined && node.uid !== input.peerUid) {
      return fail('uid-mismatch', `pid ${currentPid} uid ${node.uid} != peer uid ${input.peerUid}`);
    }
    if (initialHolder.uid !== undefined && node.uid !== initialHolder.uid) {
      return fail('uid-mismatch', `pid ${currentPid} uid ${node.uid} != holder uid ${initialHolder.uid}`);
    }
    if (chain.length > 0 && node.uid !== chain[0]!.uid) {
      return fail('uid-mismatch', `ancestry uid changed at pid ${currentPid}`);
    }

    chain.push(node);

    if (currentPid === initialHolder.pid) {
      if (node.start !== initialHolder.start) {
        return fail(
          'start-mismatch',
          `holder pid ${initialHolder.pid} start ${node.start} != recorded ${initialHolder.start}`,
        );
      }

      const liveHolder = input.holder();
      if (
        !validHolder(liveHolder)
        || liveHolder.pane !== initialHolder.pane
        || liveHolder.pid !== initialHolder.pid
        || liveHolder.start !== initialHolder.start
        || liveHolder.generation !== initialHolder.generation
      ) {
        return fail('generation-mismatch', 'pane token holder drifted during verification');
      }

      for (const prior of chain) {
        const rechecked = readProc(prior.pid);
        if (!rechecked || rechecked.pid !== prior.pid || rechecked.ppid !== prior.ppid || rechecked.uid !== prior.uid) {
          return fail('ancestry-broken', `process ${prior.pid} changed or exited during verification`);
        }
        if (rechecked.start !== prior.start) {
          return fail(
            'start-mismatch',
            `process ${prior.pid} start ${rechecked.start} shifted from ${prior.start}`,
          );
        }
      }

      return {
        schema: LINUX_PANE_TOKEN_PROOF_SCHEMA,
        proven: true,
        pane: input.pane,
        peerPid: input.peerPid,
        holderPid: initialHolder.pid,
        holderStart: initialHolder.start,
        generation: initialHolder.generation,
        chain: chain.map((item) => item.pid),
      };
    }

    if (node.ppid <= 1) {
      break;
    }
    currentPid = node.ppid;
  }

  return fail(
    'ancestry-broken',
    `peer pid ${input.peerPid} does not descend from pane holder pid ${initialHolder.pid}`,
  );
}

/**
 * Build `ElsPeerCredDeps` backed by Linux `SO_PEERCRED`, optional `SO_PEERPIDFD`, and `/proc` readers.
 */
export function createLinuxSocketPeerCredDeps(options: {
  readonly socketReader?: LinuxSockOptReader;
  readonly pidfdReader?: LinuxSockOptReader;
  readonly proc?: LinuxProcReadOptions;
} = {}): ElsPeerCredDeps {
  return {
    peerPid: (socket: Socket) => readLinuxSoPeerCred(socket, options.socketReader)?.pid,
    ...(options.pidfdReader
      ? {
          peerPidfdPid: (socket: Socket) =>
            readLinuxPeerPidfdPid(socket, {
              reader: options.pidfdReader,
              procRoot: options.proc?.procRoot,
              readText: options.proc?.readText,
              policy: options.proc?.policy,
            }),
        }
      : {}),
    processIdentity: (pid: number | undefined) => readLinuxProcessIdentity(pid, options.proc),
    processStartStamp: (pid: number | undefined) => readLinuxProcessStartStamp(pid, options.proc),
  };
}
