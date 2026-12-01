// SIM-WORLD supervisors · GRAPH-PACK-VERSION-PIN:
// Verifies exact knowhow pack version + SHA-256 pinning and fail-closed rejection of unpinned/floating/tampered refs.
import {
  computePackContentSha256,
  resolvePinnedKnowhowPacks,
  type KnowhowPackCatalogEntry,
} from '../../../graph-runner/pack-version-pin.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const body = `knowhow-pack seed=${ctx.seed} v2`;
  const digest = computePackContentSha256(body);
  const catalog: KnowhowPackCatalogEntry[] = [
    { slug: 'ops-knowhow', version: '2.1.0', content: body },
    { slug: 'ops-knowhow', version: '2.2.0', content: `${body} newer` },
  ];

  const rOk = resolvePinnedKnowhowPacks([`pack:ops-knowhow@2.1.0#sha256:${digest}`], catalog);
  const rBare = resolvePinnedKnowhowPacks(['ops-knowhow'], catalog);
  const rFloat = resolvePinnedKnowhowPacks(['pack:ops-knowhow@latest'], catalog);
  const rTampered = resolvePinnedKnowhowPacks(
    [`pack:ops-knowhow@2.1.0#sha256:${'0'.repeat(64)}`],
    catalog,
  );

  const obs = {
    okResolvedVersion: rOk.ok ? rOk.pinned[0]?.version : null,
    okDigestVerified: rOk.pinned[0]?.digestVerified ?? false,
    bareError: rBare.errors[0]?.code ?? null,
    floatError: rFloat.errors[0]?.code ?? null,
    tamperedError: rTampered.errors[0]?.code ?? null,
  };
  ctx.recorder.event('sup:graph-pack-version-pin', obs);

  const want = {
    okResolvedVersion: '2.1.0',
    okDigestVerified: true,
    bareError: 'unpinned_pack_ref',
    floatError: 'floating_version_forbidden',
    tamperedError: 'digest_mismatch',
  };
  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return {
      ok: false,
      reason: 'graph-pack-version-pin-mismatch',
      diff: JSON.stringify({ obs, want }),
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-GRAPH-PACK-VERSION-PIN',
    title:
      'Knowhow pack version pinning binds exact version + SHA-256 and refuses unpinned, floating, and tampered pack references fail-closed',
    run: runScene,
  },
];
