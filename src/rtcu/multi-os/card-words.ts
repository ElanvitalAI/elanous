import type { OutputCard } from '../output-card-types.js';

type Leg = { os: 'windows' | 'macos'; app: string; status: 'done' | 'failed' | 'needs-human' | 'skipped'; reason?: string };

/** Presentation only: never infer a file, its contents, or an action from a request. */
export function crossOsCardWords(card: OutputCard, korean: boolean): { result: string; places: string[] } | null {
  const legs = (card as OutputCard & { legs?: unknown }).legs;
  if (!Array.isArray(legs) || legs.length !== 2 || !legs.every((leg: unknown) => {
    if (!leg || typeof leg !== 'object') return false;
    const row = leg as Partial<Leg>;
    return (row.os === 'windows' || row.os === 'macos') && typeof row.app === 'string'
      && ['done', 'failed', 'needs-human', 'skipped'].includes(row.status ?? '');
  })) return null;
  const labels = korean
    ? { done: '완료', failed: '실패', 'needs-human': '도움 필요', skipped: '진행하지 않음' }
    : { done: 'Finished', failed: 'Failed', 'needs-human': 'Needs help', skipped: 'Not started' };
  const unfinished = (legs as Leg[]).find(leg => leg.status === 'failed' || leg.status === 'needs-human');
  const computer = unfinished?.os === 'windows' ? 'Windows' : unfinished?.os === 'macos' ? 'Mac' : undefined;
  const action = card.blocked?.humanAction;
  const missingRecord = card.status !== 'done' && (action === 'Review the applied action and its missing record; do not repeat this run.'
    || (legs as Leg[]).some(leg => leg.status === 'failed' && leg.reason === 'Applied but not recorded'));
  const nextStep = action === 'Review the Mac failure in replay, then retry'
    ? (korean ? '과정을 확인한 뒤 다시 시도해 주세요.' : 'Review what happened, then try again.')
    : action === 'Return to the original window and report this run as a defect'
      ? (korean ? '원래 창으로 돌아가 문제를 알려 주세요.' : 'Return to the original window and report the problem.')
      : action === 'Review the computer lines before retrying'
        ? (korean ? '컴퓨터별 상태를 확인한 뒤 다시 시도해 주세요.' : 'Check each computer before trying again.')
        : (korean ? '자세히를 확인해 주세요.' : 'Check Details.');
  const result = card.status === 'done'
    ? korean ? '작업이 끝났습니다.' : 'The work finished.'
    : missingRecord
      ? korean ? '작업은 적용됐지만 기록이 없습니다. 다시 실행하지 말고 작업 내용을 확인해 주세요.' : 'The work was applied but its record is missing. Check what happened; do not run it again.'
      : computer
        ? korean ? `${computer} 작업을 마치지 못했습니다. ${nextStep}` : `The ${computer} work did not finish. ${nextStep}`
        : korean ? `작업을 마치지 못했습니다. ${nextStep}` : `The work did not finish. ${nextStep}`;
  return { result, places: (legs as Leg[]).map(leg => `${leg.os === 'windows' ? 'Windows' : 'Mac'} · ${leg.app} — ${labels[leg.status]}`) };
}
