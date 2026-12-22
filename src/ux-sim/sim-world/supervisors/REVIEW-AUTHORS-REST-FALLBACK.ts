import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { livePlacementDeps } from '../../../agent-substrate/review-placement.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { liveReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { acquireLease, cellWriterLeasePath, fileLeaseStore } from '../../../nexus/cell-writer-lease.js';
import type { SimWorldScenario } from '../types.js';

/** A real `gh` process on PATH: `pr view` answers with GitHub's rate-limit error while `graphql-spent` exists, REST while `rest-down` does not. */
const FAKE_GH = `#!/bin/sh
echo "$*" >> "$SIM_GH/calls"
case "$1 $2" in
  "pr view")
    if [ -f "$SIM_GH/graphql-spent" ]; then echo "GraphQL: API rate limit already exceeded for user ID 1" >&2; exit 1; fi
    echo '{"headRefName":"feature/x","headRefOid":"${'a'.repeat(40)}","title":"T","body":"칸: OPS-'"$3"'","commits":[]}' ;;
  "api "*)
    if [ -f "$SIM_GH/rest-down" ]; then echo "HTTP 502" >&2; exit 1; fi
    case "$2" in
      */commits*) echo '[{"commit":{"message":"one"}}]' ;;
      */pulls/*) echo '{"title":"T","body":"칸: OPS-'"\${2##*/}"'","head":{"ref":"feature/x","sha":"${'a'.repeat(40)}"}}' ;;
      *) echo '{}' ;;
    esac ;;
  *) echo '{}' ;;
esac
`;

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'REVIEW-AUTHORS-REST-FALLBACK', title: 'Reviews start while the GraphQL quota is spent',
  async run(ctx) {
    const root = ctx.universeRoot; const bin = join(root, 'bin'); const flags = join(root, 'gh');
    mkdirSync(bin, { recursive: true }); mkdirSync(flags, { recursive: true });
    writeFileSync(join(bin, 'gh'), FAKE_GH); chmodSync(join(bin, 'gh'), 0o755);
    const store = fileLeaseStore(cellWriterLeasePath(root));
    const prs = [81, 82, 83, 84];
    for (const pr of prs) acquireLease(store, { cell: `OPS-${pr}`, version: 'fixture', seat: 'fixture', worktree: '', head: 'unknown', nowMs: 0,
      assignment: { worker: 'fixture', brain: 'codex', door: 'fleet-spawn', host: null } });
    // The gh governor's cooldown file belongs to this universe, not to the runner's.
    const configDir = getElanousConfigDirOverride(); const configSource = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root);
    const env = { PATH: process.env.PATH, SIM_GH: process.env.SIM_GH, GH_REPO: process.env.GH_REPO };
    Object.assign(process.env, { PATH: `${bin}${delimiter}${env.PATH ?? ''}`, SIM_GH: flags, GH_REPO: 'sim/repo' });
    try {
      const mix = loadReviewMixPolicy();
      const place = (pr: number) => livePlacementDeps(root).sticky!.authors(pr, mix);
      const loop = (pr: number) => liveReviewLoopDeps({ stateRoot: root, card: loadCard('review-loop') },
        { resolveRepo: () => ({ root: null, slug: 'sim/repo' }) }).authorFamilies!(pr, 'a'.repeat(40));
      const seen: Record<string, unknown> = { healthy: place(81) };
      const calls = (): string => existsSync(join(flags, 'calls')) ? readFileSync(join(flags, 'calls'), 'utf8') : '';
      seen.healthyRest = calls().split('\n').filter(l => l.startsWith('api repos/')).length;
      writeFileSync(join(flags, 'graphql-spent'), '');
      Object.assign(seen, { placement: place(82), loop: loop(83) });
      writeFileSync(join(flags, 'rest-down'), '');
      Object.assign(seen, { bothDownPlacement: place(84), bothDownLoop: loop(84) });
      ctx.recorder.event('review.authors', seen);
      const want = { healthy: ['codex'], healthyRest: 0, placement: ['codex'], loop: ['codex'], bothDownPlacement: null, bothDownLoop: null };
      return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: `${JSON.stringify(seen)} instead of ${JSON.stringify(want)}` };
    } finally {
      if (configDir === undefined) resetElanousConfigDir(); else setElanousConfigDir(configDir, configSource);
      for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  },
}];
