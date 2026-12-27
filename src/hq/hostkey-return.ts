// HQ-MOVE-GOES-ON-PAST-A-SERVER-THAT-IS-OFF — the live side of `sendLeftHostKeys`, called by the health tick on the new HQ.
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { resourceFacts } from '../kit/resource-facts/facts.js';
import { sendLeftHostKeys, sshToMany, type SendOutcome } from './hostkey-reach.js';
import { distributeStandbyHostKeyOverRunner, ensureHqHostKeySigner } from './hostkey-trust.js';
import { defaultSshRunner } from './lease.js';

export function sendLeftHostKeysLive(stateRoot: string, now: Date): string[] {
  return sendLeftHostKeys({
    stateRoot,
    now,
    facts: () => resourceFacts({ fresh: true }).hosts,
    send: (row, servers) => {
      const sent = distributeStandbyHostKeyOverRunner({
        standbyHost: row.host, hostAliases: row.hostAliases, generation: row.generation, publicKey: row.publicKey,
        servers, run: defaultSshRunner, sendToMany: sshToMany, signer: ensureHqHostKeySigner(getElanousConfigDir()),
      });
      return new Map<string, SendOutcome>([
        ...sent.installed.map((s): [string, SendOutcome] => [s, { ok: true }]),
        ...sent.left.map((l): [string, SendOutcome] => [l.server, { ok: false, detail: l.why }]),
      ]);
    },
  });
}
