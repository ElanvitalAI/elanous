import { join } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { releaseSteps } from '../../../release-loop/release-graph-exec.js';
import type { SimWorldScenario } from '../types.js';

const id = 'RAIL-AFTER-PUBLISH-KNOWS-THIS-COMPUTER';

/**
 * The night of 12-29: the registry named the headquarters, but its row had no tag `role:hq`. The release asked for «local», the rail made that the
 * name of the operating system, no such row existed, and nothing was installed after the publication.
 */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'The install after a publication reaches the registered headquarters under any of its own names',
  async run({ universeRoot, recorder, seed }) {
    const hq = `sim-headquarters-${seed}`, machine = `Sim-Owners-Computer-${seed}`, worker = `sim-worker-${seed}`;
    const at = '2026-12-29T21:03:13.557Z', sha = 'd'.repeat(40);
    const actor = (host: string, meta: object) => ({ id: `host:${host}`, host, kind: 'host', declaredState: 'live', state: 'live', reason: null, meta: { health: 'healthy', ...meta } });
    const facts = (state: string) => resolveFacts({ policy: null, hqHost: hq, actors: [
      actor(hq, { registryState: state, tags: ['arch:arm64', 'shell:keys'] }), actor(worker, { registryState: 'active', tags: ['role:hand'] }),
    ] });
    const asked = (state: string) => releaseSteps('0.4.32', { rehearsalAt: at, cutAt: at, publishAt: at }, { notesFile: 'notes.md', prepDir: universeRoot },
      { pregateHosts: [], railFacts: facts(state) }).find(step => step.id === 'rail')?.cmd?.match(/hosts=(\S+) --json$/u)?.[1];
    const rail = async (name: string, hosts: string, ownNames: string[]) => {
      const installed: string[] = [], errors: string[] = [];
      const rc = await railLedgerRun([], {
        stateRoot: join(universeRoot, name), host: machine, ownNames, env: { ELANOUS_ACTOR: 'REL' }, out: () => {}, err: line => errors.push(line),
        railAllowed: () => true, readWorldFacts: () => facts('active'),
        async installHost(call) { installed.push(call.host); return { ok: true, installedSha: call.sha }; },
      }, { worldHosts: true, railDir: join(universeRoot, name, 'rail'), pin: sha, hosts });
      return { rc, installed: installed.join(), errors: errors.join(' | ') };
    };
    const seen = {
      release: asked('active'), releaseRetired: asked('retired'),
      registered: await rail('registered', hq, [hq]), local: await rail('local', 'local', [hq]), machine: await rail('machine', machine, [hq]),
      // Another computer, on no list: it is refused, and headquarters is not installed in its place.
      stranger: await rail('stranger', 'local', ['sim-computer-on-no-list']),
      // A name that is not one of this computer's own is no alias.
      other: await rail('other', 'sim-computer-on-no-list', [hq]),
    };
    recorder.event('rail.after-publish', seen);
    const wrong = (what: string) => ({ ok: false as const, reason: what, diff: `${what}: ${JSON.stringify(seen)}` });
    if (seen.release !== hq) return wrong('the release did not name the registered headquarters');
    if (seen.releaseRetired !== 'local') return wrong('the release named a headquarters that left the registry');
    for (const own of [seen.registered, seen.local, seen.machine]) if (own.rc !== 0 || own.installed !== hq) return wrong('a name of this computer did not reach its registered row alone');
    for (const no of [seen.stranger, seen.other]) if (no.rc !== 2 || no.installed || !no.errors.includes('is not an eligible world-facts rail target')) return wrong('a computer that is not registered was not refused');
    return { ok: true };
  },
}];
