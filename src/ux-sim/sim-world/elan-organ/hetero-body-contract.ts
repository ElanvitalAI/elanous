// HETERO-CONTRACT (graphs/contracts/hetero-body.yaml) — the scene every M1·M2 slice builds on.
// L1 base: a document goal picks its completion work graph · codex makes a file · the verifier body receives it through handoff@1.
// L2 edges (event injection): the file changes after the handoff → refused · the maker times out → a partial handoff survives and the
//    verifier answers the contract's partial outcome · a supervisor stop → no handoff · an unknown body → refused before any run.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { doorFor, handoffPaths, loadHeteroBodyContract, salvageWritesHandoff, verifyHandoffManifest, workGraphFor, writeHandoffManifest } from '../../../kit/hetero-body/contract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HETERO-BODY-CONTRACT',
  title: 'A maker body hands its files to a verifier body through one checked handoff, and a timeout keeps what was made',
  async run(ctx) {
    const c = loadHeteroBodyContract();
    const root = join(ctx.universeRoot, 'hetero-body');
    const maker = join(root, 'maker-workdir');
    const artifacts = join(root, 'run-artifacts');
    mkdirSync(join(maker, 'out'), { recursive: true });
    // L1 — selection
    const pick = workGraphFor(c, { deliverable: 'document' });
    if (pick.kind !== 'work-graph' || pick.path !== 'graphs/work/content.yaml') return { ok: false, diff: `selection: ${JSON.stringify(pick)}` };
    const code = workGraphFor(c, { deliverable: 'code' });
    if (code.kind !== 'code') return { ok: false, diff: `code selection: ${JSON.stringify(code)}` };
    // L1 — maker (codex body) writes · verifier (child-harness body) receives
    writeFileSync(join(maker, 'out', 'brief.md'), '# brief\nfacts\n');
    writeFileSync(join(maker, 'docs.brief.artifact.json'), JSON.stringify({
      apiVersion: 'elanous/elan-artifact@1', id: 'docs.brief', kind: 'doc', title: 'Brief', path: 'out/brief.md',
      producedBy: { elan: 'docs', template: 'brief', role: 'maker' }, version: 1, facts: {},
    }));
    const handed = writeHandoffManifest(c, { artifactsDir: artifacts, node: 'make', body: 'codex', sourceDir: maker, files: ['out/brief.md'] });
    if (!handed.ok) return { ok: false, diff: `handoff refused: ${handed.refusals.join('; ')}` };
    const got = verifyHandoffManifest(c, artifacts, handed.manifestPath, handed.manifestSha256);
    ctx.recorder.event('hetero.handoff', { manifest: handed.manifestPath, from: handed.manifest.from, verdict: got.ok ? got.outcome : got.refusals });
    if (!got.ok || got.outcome !== 'ready') return { ok: false, diff: `verifier: ${JSON.stringify(got)}` };
    // L2 — injected change after handoff
    writeFileSync(join(handoffPaths(c, artifacts, 'make').files, 'out', 'brief.md'), '# brief\nedited by someone else\n');
    const tampered = verifyHandoffManifest(c, artifacts, handed.manifestPath, handed.manifestSha256);
    if (tampered.ok) return { ok: false, diff: 'a changed handoff file was accepted' };
    // L2 — injected timeout on the maker: salvage writes a partial handoff; the verifier answers the partial outcome
    const stop = 'goal timeout: injected';
    if (!salvageWritesHandoff(c, stop)) return { ok: false, diff: 'timeout did not salvage' };
    const salvaged = writeHandoffManifest(c, { artifactsDir: artifacts, node: 'make-retry', body: 'child-harness', sourceDir: maker, files: ['out/brief.md'], partial: true, reason: stop });
    const partial = salvaged.ok ? verifyHandoffManifest(c, artifacts, salvaged.manifestPath, salvaged.manifestSha256) : null;
    if (!partial?.ok || partial.outcome !== 'partial' || c.salvage.partialOutcome !== 'rework') return { ok: false, diff: `salvage: ${JSON.stringify(partial)}` };
    // L2 — supervisor stop never salvages · unknown body refused before a run
    if (salvageWritesHandoff(c, 'supervisor stop: injected')) return { ok: false, diff: 'supervisor stop salvaged' };
    const unknown = doorFor(c, 'mystery-body');
    if (!('refused' in unknown)) return { ok: false, diff: 'unknown body got a door' };
    ctx.recorder.event('hetero.edges', { tampered: tampered.refusals, partial: partial.outcome, unknown: unknown.refused });
    return { ok: true };
  },
}];
