import type { liveUnionImplementation } from './union-impl-live.js';
import type { runUnionVerification } from './union-live.js';

type Result = Awaited<ReturnType<typeof runUnionVerification | typeof liveUnionImplementation>>;

export function unionCard(result: Result): string {
  if ('slices' in result) {
    return ['Union plan · Dry run', `${result.slices.length} units · ${result.hosts.length} available hosts`,
      'No work was dispatched.'].join('\n');
  }
  if ('cell' in result) {
    const cell = result.cell.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ');
    const lines = [`Union implementation · ${result.status} · ${cell}`];
    if ('members' in result) {
      lines.push(`Run ${result.runId}`, `${result.members.length} completed units · ${result.hosts} hosts`);
      if (result.pr) lines.push(`PR #${result.pr}`);
    }
    if (result.status === 'QUEUED') lines.push('Waiting for worker capacity.');
    else if (!result.ok) lines.push('Review the union receipt before retrying.');
    return lines.join('\n');
  }
  const lines = [`Union verification · ${result.ok ? 'PASS' : 'FAIL'}`, `Run ${result.runId}`,
    `Workers ${result.members} · Hosts ${result.hosts} · Missing checks ${result.missing.length} · Open leases ${result.leasesLeft}`];
  if (result.missing.length) lines.push(...result.missing.map(check => `Missing · ${check}`));
  if (!result.ok) {
    const next = 'next' in result ? result.next : undefined;
    lines.push(next === 'needs-human' ? 'Repeated failure. Ask an operator to review this run.'
      : next ? `Next · ${next}` : 'Review the run before retrying.');
  }
  return lines.join('\n');
}
