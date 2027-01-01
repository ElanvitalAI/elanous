/** Human-facing summary of the recorded hands, without claiming skipped work was done. */
export function crossOsPlainSentence(card: unknown, korean: boolean, words: (text: string) => string = text => text): string | null {
  if (!card || typeof card !== 'object') return null;
  const legs = (card as { legs?: unknown }).legs;
  if (!Array.isArray(legs) || legs.length !== 2) return null;
  const win = legs.find(l => l?.os === 'windows');
  const mac = legs.find(l => l?.os === 'macos');
  const statuses = ['done', 'failed', 'needs-human', 'skipped', 'stopped', 'unsure'];
  if (!win || !mac || ![win, mac].every(l => typeof l.app === 'string' && l.app.trim() && typeof l.reason === 'string' && l.reason.trim() && statuses.includes(l.status))) return null;
  const part = (leg: typeof win, name: string) => {
    const ko: Record<string, string> = { done: '완료', failed: '실패', 'needs-human': '사람의 도움 필요', skipped: '실행하지 않음', stopped: '중단', unsure: '확인되지 않음' };
    const en: Record<string, string> = { done: 'completed', failed: 'failed', 'needs-human': 'needs help', skipped: 'did not run', stopped: 'stopped', unsure: 'not confirmed' };
    const state = (korean ? ko : en)[leg.status];
    return korean ? `${name}의 ${leg.app}: ${words(leg.reason)} (${state})` : `${name} (${leg.app}): ${words(leg.reason)} (${state})`;
  };
  return korean ? `${part(win, 'Windows')} 그리고 ${part(mac, 'Mac')}.` : `${part(win, 'Windows')}; ${part(mac, 'Mac')}.`;
}

/** One safe link to open the produced result file, or null when the job left no usable result file. */
export function crossOsResultLink(card: unknown, korean: boolean): { readonly href: string; readonly label: string } | null {
  if (!crossOsPlainSentence(card, korean)) return null;
  const rec = card as { status?: unknown; artifactRef?: unknown };
  if (rec.status !== 'done') return null;
  const ref = rec.artifactRef as { where?: unknown; what?: unknown } | undefined;
  if (!ref || typeof ref !== 'object' || typeof ref.where !== 'string') return null;
  const where = ref.where.trim();
  if (!where || /^(?:javascript|data|vbscript):/iu.test(where)) return null;
  let href: string | null = null;
  if (where.startsWith('/v1/') || /^(?:https?:|file:|elanous:\/\/)/iu.test(where)) href = where;
  else if (where.startsWith('/')) href = `file://${encodeURI(where)}`;
  if (!href) return null;
  const what = typeof ref.what === 'string' && ref.what.trim() ? ref.what.trim() : '';
  const label = korean ? (what ? `결과 열기: ${what}` : '결과 열기') : (what ? `Open result: ${what}` : 'Open result');
  return { href, label };
}
