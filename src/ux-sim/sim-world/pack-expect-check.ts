// JUDGE-UP-SCENE-RED-0-4-22 — the upstream fix for the judge's repeated `scene-red` on JUDGE-SIGN-ORDER-REASON-CODE.
// S: #48481 registered mail/JUDGE-SIGN-ORDER-REASON-CODE in its pack but shipped no expect entry → judgeSimWorldScenario grades a
//    scene with no expectation `unlisted` (a RED verdict) whatever it does → the judge refused the cell every round (75 more pack
//    scenes on main carry the same gap; they are not this PR's to rewrite).
// A: pure — every scene id a CHANGED pack file registers must have an expect entry `<world>/<id>` somewhere under the expect root;
//    scripts/ratchets/sim-pack-scene-has-expect.test.ts runs it over the PR's changed packs (light pregate · RES · train).
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

/** Every `<world>/<id>` with an entry in any expect shard under `expectRoot`. Unreadable shards are skipped (their own ratchet). */
export function expectedSceneKeys(expectRoot: string): Set<string> {
  const keys = new Set<string>();
  for (const f of new Bun.Glob('**/*.json').scanSync({ cwd: expectRoot, absolute: true })) {
    try {
      const doc = JSON.parse(readFileSync(f, 'utf8')) as { entries?: Record<string, unknown> };
      for (const k of Object.keys(doc.entries ?? {})) keys.add(k);
    } catch { /* malformed shard — reported by the expect loader, not here */ }
  }
  return keys;
}

/** Pure over files: the `<world>/<id>` a changed pack registers with no expect entry · the line the ratchet prints for each. */
export function packScenesWithoutExpect(packFiles: readonly string[], expected: ReadonlySet<string>): string[] {
  const missing: string[] = [];
  for (const file of packFiles) {
    if (!/\.ya?ml$/u.test(file)) continue;
    let doc: { world?: unknown; scenarios?: Array<{ id?: unknown }> } | null;
    try { doc = parse(readFileSync(file, 'utf8')) as typeof doc; } catch { continue; }
    if (!doc || typeof doc.world !== 'string') continue;
    for (const s of doc.scenarios ?? []) {
      if (typeof s?.id !== 'string') continue;
      const key = `${doc.world}/${s.id}`;
      if (!expected.has(key)) missing.push(`${key} (${file}): no expect entry — the sim run grades it «unlisted» (RED) whatever it does; add src/ux-sim/worlds/expect/${doc.world}/${s.id}.json`);
    }
  }
  return missing;
}
