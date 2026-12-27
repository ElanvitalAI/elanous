import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cooldownPath, ghGovernorPolicyPath, governGhRun, parseGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GH-BYPASS-GAP-WATCH',
  title: 'Unknown paginated consumption must not produce a precise bypass gap; 30m bypass gap watch raises one incident with caller parents or 이름 모름',
  async run(ctx) {
    const baseNow = Date.UTC(2026, 11, 22, 19, 50);
    const minute = 60_000;
    const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
    const incPolicy = loadIncidentPolicy().policy!;

    // 1. Existing check: unknown paginated consumption must not produce a precise bypass gap
    const root = join(ctx.universeRoot, 'gap');
    const deps = { stateRoot: root, seat: 'HQ', now: () => baseNow,
      policy,
      rateWindow: () => ({ at: baseNow, core: { limit: 5000, remaining: 3731, reset: baseNow / 1000 + 1800 }, graphql: null }) };
    governGhRun(deps, ['api', '--paginate', 'repos/o/r/pulls?state=open&per_page=100'], () =>
      ({ status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('HTTP 502') }));
    governGhRun(deps, ['api', 'repos/o/r'], () =>
      ({ status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('You have exceeded a secondary rate limit.') }));
    const reason = JSON.parse(readFileSync(cooldownPath(root), 'utf8')).reason as string;
    if (!reason.includes('possible raw-gh bypass gap unavailable')) return simWorldFailure(reason, 'unknown page count produced a precise gap');

    // 2. Policy-exceeding bypass gap (1269) with caller-parent attribution: 1 incident, 1 mail, 30m cadence, resolves when gap clears
    let t = baseNow;
    let remaining = 3731;
    const attrRoot = join(ctx.universeRoot, 'attributed');
    const attrDeps = {
      stateRoot: attrRoot, seat: 'HQ', now: () => t, policy,
      rateWindow: () => ({ at: t, core: { limit: 5000, remaining, reset: baseNow / 1000 + 3600 }, graphql: null }),
      directGhCallers: () => [{ parent: 'open-pr-files-cache', count: 980 }, { parent: 'manual-script.sh', count: 12 }],
    };
    const okRun = () => ({ status: 0, stdout: Buffer.from('{}'), stderr: Buffer.alloc(0) });
    governGhRun(attrDeps, ['api', 'rate_limit'], okRun);
    governGhRun(attrDeps, ['api', 'repos/o/r'], okRun);
    const incidents1 = readIncidents({ stateRoot: attrRoot, policy: incPolicy }).filter(r => r.key.startsWith('gh-bypass-gap:'));
    if (incidents1.length !== 1 || incidents1[0]!.key !== 'gh-bypass-gap:rest:open-pr-files-cache'
      || !incidents1[0]!.meta.detail.includes('open-pr-files-cache ×980')
      || !incidents1[0]!.meta.detail.includes('manual-script.sh ×12')
      || !incidents1[0]!.meta.detail.includes('1269')) {
      return simWorldFailure(JSON.stringify(incidents1), 'expected one bypass-gap incident naming caller parents and counts');
    }
    // Same cause within 30m and again at +30m -> still 1 incident, 1 mail
    t = baseNow + 10 * minute;
    governGhRun(attrDeps, ['api', 'repos/o/r'], okRun);
    t = baseNow + 30 * minute;
    governGhRun(attrDeps, ['api', 'repos/o/r'], okRun);
    const mail = openMsgStore(join(attrRoot, 'msg', 'messages.db'));
    const mails = mail.list(incidents1[0]!.owner, 0, 50).filter(m => m.body.includes('gh-bypass-gap:rest:open-pr-files-cache'));
    mail.close();
    const incidents2 = readIncidents({ stateRoot: attrRoot, policy: incPolicy }).filter(r => r.key.startsWith('gh-bypass-gap:'));
    if (incidents2.length !== 1 || mails.length !== 1) {
      return simWorldFailure(JSON.stringify({ incidents2, mails }), 'same unresolved cause must notify exactly once');
    }
    // Gap drops below threshold at +60m -> resolves
    t = baseNow + 60 * minute;
    remaining = 4950;
    const resolveDeps = { ...attrDeps, rateWindow: () => ({ at: t, core: { limit: 5000, remaining, reset: t / 1000 + 1800 }, graphql: null }) };
    governGhRun(resolveDeps, ['api', 'repos/o/r'], okRun);
    const resolved = readIncidents({ stateRoot: attrRoot, policy: incPolicy }).filter(r => r.key.startsWith('gh-bypass-gap:'));
    if (resolved[0]?.state !== 'resolved') {
      return simWorldFailure(JSON.stringify(resolved), 'bypass-gap incident should resolve once gap clears');
    }

    // A gap that appears between checks must wait for, and be found at, the next
    // scheduled boundary. Inspect the persisted check time as well as incidents
    // so eager polling cannot masquerade as the promised cadence.
    let cadenceTime = baseNow;
    let cadenceRemaining = 5000;
    const cadenceRoot = join(ctx.universeRoot, 'cadence');
    const cadenceDeps = {
      stateRoot: cadenceRoot, seat: 'HQ', now: () => cadenceTime, policy,
      rateWindow: () => ({ at: cadenceTime, core: { limit: 5000, remaining: cadenceRemaining, reset: baseNow / 1000 + 3600 }, graphql: null }),
      directGhCallers: () => [{ parent: 'scheduled-job', count: 980 }],
    };
    const cadenceIncidents = () => readIncidents({ stateRoot: cadenceRoot, policy: incPolicy }).filter(r => r.key.startsWith('gh-bypass-gap:'));
    const checkedAt = () => { const path = join(cadenceRoot, 'gh-governor', 'bypass-gap-watch.json'); return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).lastCheckedAt : null; };
    governGhRun(cadenceDeps, ['api', 'repos/o/r'], okRun);
    const firstCheck = checkedAt();
    cadenceRemaining = 3731;
    cadenceTime = baseNow + 30 * minute - 1;
    governGhRun(cadenceDeps, ['api', 'repos/o/r'], okRun);
    const early = { checkedAt: checkedAt(), incidents: cadenceIncidents().length };
    if (firstCheck !== baseNow || early.checkedAt !== baseNow || early.incidents !== 0) return simWorldFailure(`expected check at start and no new check or incident before 30m; observed ${JSON.stringify({ firstCheck, ...early })}`, 'bypass cadence');
    cadenceTime = baseNow + 30 * minute;
    governGhRun(cadenceDeps, ['api', 'repos/o/r'], okRun);
    const due = cadenceIncidents();
    if (checkedAt() !== cadenceTime || due.length !== 1 || !due[0]!.meta.detail.includes('scheduled-job ×980')) return simWorldFailure(`expected check and one scheduled-job incident at 30m; observed ${JSON.stringify({ checkedAt: checkedAt(), due })}`, 'bypass cadence');

    // 3. Unknown-name fallback when attribution is unavailable
    const unkRoot = join(ctx.universeRoot, 'unknown');
    const unkDeps = {
      stateRoot: unkRoot, seat: 'HQ', now: () => baseNow, policy,
      rateWindow: () => ({ at: baseNow, core: { limit: 5000, remaining: 3731, reset: baseNow / 1000 + 1800 }, graphql: null }),
      directGhCallers: () => [],
    };
    governGhRun(unkDeps, ['api', 'repos/o/r'], okRun);
    const unkIncidents = readIncidents({ stateRoot: unkRoot, policy: incPolicy }).filter(r => r.key.startsWith('gh-bypass-gap:'));
    if (unkIncidents.length !== 1 || unkIncidents[0]!.key !== 'gh-bypass-gap:rest:unknown'
      || !unkIncidents[0]!.meta.detail.includes('이름 모름') || !unkIncidents[0]!.meta.detail.includes('1269')) {
      return simWorldFailure(JSON.stringify(unkIncidents), 'expected 이름 모름 fallback containing the gap');
    }
    return { ok: true };
  },
}];
