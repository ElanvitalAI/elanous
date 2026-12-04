// Done when: the guide lists the remote host as an SSH execution capsule.
// Done when: the remote host advertises the child-harness and hand organ types.
// Done when: the guide exposes the remote host's github-token lease scope without exposing a token value.
// Done when: the guide supplies the pregate tool, gate host role and light mode to the Elan workdir.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildFederationModel, readFederationSources } from '../../../nexus/world/guide/adapters/federation.js';
import { minimalWorld, overlayGuideWorkdir } from '../../../loop-agent/v5/world.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-WORLD-ON-HOSTS',
  title: 'Remote host Elan world guidance identifies execution, token scope and pregate',
  async run(ctx) {
    mkdirSync(ctx.universeRoot, { recursive: true });
    // Synthetic host inventory only: the scope is a name, not a credential.
    writeFileSync(join(ctx.universeRoot, 'federation.yaml'), `version: 1\nhosts:\n  remote-a:\n    ssh: remote-a\n    organs: [child-harness, hand]\n    secret_scopes: [github-token]\n`);
    const { model, errors } = buildFederationModel(readFederationSources(ctx.universeRoot));
    if (!model) return { ok: false, reason: 'world model unavailable', diff: `world model unavailable: ${errors.join(', ')}` };
    const world = overlayGuideWorkdir(minimalWorld({ stateRoot: ctx.universeRoot, cwd: ctx.universeRoot, localOrgan: 'child-harness', universe: 'sim', envKeep: [] }),
      { version: 1, adapter: 'federation', workdir: model.workdir });
    const remote = model.capsules.find(c => c.id === 'ssh:remote-a');
    const organs = (remote as (typeof remote & { organs?: readonly string[] }))?.organs ?? [];
    const gate = world.workdir?.gate?.value;
    const checks = [
      { reason: 'remote SSH capsule missing', ok: remote?.host === 'remote-a' && remote.runtime === 'ssh', actual: remote ?? null },
      { reason: 'remote organ types missing from world guide', ok: organs.includes('child-harness') && organs.includes('hand'), actual: organs },
      { reason: 'remote github-token lease scope missing from world guide', ok: model.secretScopes.some(s => s.scope === 'github-token'), actual: model.secretScopes.map(s => s.scope) },
      { reason: 'pregate role or mode missing from Elan workdir', ok: gate?.tool === 'pregate' && gate.hostRole === 'gate' && gate.mode === 'light' && gate.hosts.length === 0, actual: gate ?? null },
    ];
    for (const check of checks) ctx.recorder.event('world-guide.check', check);
    const failed = checks.find(check => !check.ok);
    return failed ? { ok: false, reason: failed.reason, diff: `${failed.reason}: ${JSON.stringify(failed.actual)}` } : { ok: true };
  },
}];
