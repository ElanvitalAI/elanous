// WORLD-GUIDE-VIA-NEXUS — the GUARDIAN tick of the world guide (graphs/triggers/world-guide-refresh.yaml · recipe world-guide-refresh-tick).
// LLM 0 · reads this environment's sources through its adapter (ELANOUS_WORLD_GUIDE_ADAPTER · default federation) · writes a new
// version only when the sources' hash changed · renews freshness · reposts held Elan signals · ticks the signal board's ladder ·
// prints one outcome line. Snapshot <stateRoot>/loop-agents/guardian/world-guide.json = guardian KPI world_guide_age_min.
import { elanousStateRoot } from '../../../autopilot/state-paths.js';
import { refreshWorldGuide, type GuideAdapter } from './live.js';

if (import.meta.main) {
  const env = process.env.ELANOUS_WORLD_GUIDE_ADAPTER?.trim();
  const adapter: GuideAdapter = env === 'single-pc' ? 'single-pc' : 'federation';
  try {
    const r = refreshWorldGuide(elanousStateRoot(), { adapter });
    console.log(JSON.stringify({ outcome: r.ok ? 'ok' : 'fail', version: r.version, changed: r.changed, gaps: r.gaps, reposted: r.reposted.length, line: r.line }));
    if (!r.ok) process.exitCode = 1;
  } catch (e) { console.log(JSON.stringify({ outcome: 'error', error: e instanceof Error ? e.message : String(e) })); process.exitCode = 1; }
}
