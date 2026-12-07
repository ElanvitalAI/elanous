import { defaultSshRunner, localShellRunner, type SshRunner } from './lease.js';
import type { HqTransferEvent, HqTransferEvents } from './transfer-events.contract.js';

/** Writers and the control screen use the same arbiter directory as lease.json. */
export function arbiterTransferEvents(
  arbiter: string,
  run: SshRunner = arbiter === 'local' ? localShellRunner : defaultSshRunner,
): HqTransferEvents {
  const dir = '"$HOME/.elanous-hq"';
  const call = (script: string, input?: string) => {
    const result = run(arbiter, script, input);
    if (result.status !== 0) throw new Error(`Cannot access HQ transfer events on ${arbiter}`);
    return result.stdout;
  };
  return {
    append(event) {
      call(`set -e; umask 077; mkdir -p ${dir}
IFS= read -r event
printf '%s\\n' "$event" >> ${dir}/events.jsonl`, `${JSON.stringify(event)}\n`);
    },
    recent() {
      return call(`f=${dir}/events.jsonl; if [ -e "$f" ]; then tail -n 20 "$f"; fi`)
        .split('\n').filter(Boolean).map(line => JSON.parse(line) as HqTransferEvent);
    },
  };
}
