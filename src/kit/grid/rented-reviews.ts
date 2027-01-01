import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { join } from 'node:path';

/** Reviews finished in the last hour, and how many of them a rented server did. Read from the saved results themselves: each names its server.
 *  A result counts once for each head, and only when it holds a verdict. `unnamed` = the result names no server. */
export interface RentedReviews { readonly finished: number; readonly rented: number; readonly unnamed: number; readonly last: { readonly pr: number; readonly host: string; readonly verdict: string } | null }

export const REVIEW_LEDGER = 'stage-ledger/review.jsonl';
/** The end of the review ledger that is read. A day of it is about 5 MB. */
const TAIL = 4_000_000; // not-policy: how much of a file one look reads

/** The ledger goes on in a new file at 10 MB, and what was written before that still belongs to the hour. */
const lately = (path: string): string => (existsSync(path + '.1') ? tail(path + '.1') + '\n' : '') + tail(path);

function tail(path: string): string {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size, from = Math.max(0, size - TAIL), buf = Buffer.alloc(size - from);
    readSync(fd, buf, 0, buf.length, from);
    return buf.toString('utf8');
  } finally { closeSync(fd); }
}

export function rentedReviews(root: string, now: number, isRented: (host: string) => boolean): RentedReviews {
  const heads = new Set<string>();
  for (const line of lately(join(root, REVIEW_LEDGER)).split('\n')) {
    let row: { phase?: string; at?: string; meta?: { pr?: number; head?: string; reviewed?: boolean } };
    try { row = JSON.parse(line); } catch { continue; }
    const age = now - Date.parse(row.at ?? '');
    if (row.phase === 'result' && row.meta?.reviewed === true && row.meta.pr && row.meta.head && age >= 0 && age <= 3_600_000) heads.add(`pr-${row.meta.pr}-${row.meta.head.slice(0, 12)}`);
  }
  let finished = 0, rented = 0, unnamed = 0, last: RentedReviews['last'] = null;
  for (const name of heads) {
    let r: { pr?: string | number; reviewed?: boolean; verdict?: string; reviewHost?: string };
    try { r = JSON.parse(readFileSync(join(root, 'review-results', `${name}.json`), 'utf8')); } catch { continue; }
    if (r.reviewed !== true || !r.verdict) continue;
    finished++;
    if (!r.reviewHost) unnamed++;
    else if (isRented(r.reviewHost)) { rented++; last = { pr: Number(r.pr), host: r.reviewHost, verdict: r.verdict }; }
  }
  return { finished, rented, unnamed, last };
}

export function rentedReviewsLine(r: RentedReviews | null): string {
  if (!r) return '빌린 서버에서 끝난 리뷰: 모름 (리뷰 장부를 읽을 수 없음)';
  return `빌린 서버에서 끝난 리뷰: 지난 한 시간 ${r.rented} (모두 ${r.finished}${r.unnamed ? `, 서버 이름이 없는 것 ${r.unnamed}` : ''})${r.last ? ` · 마지막 #${r.last.pr} ${r.last.verdict} ${r.last.host}` : ''}`;
}
