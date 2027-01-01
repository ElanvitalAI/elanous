// `elanous phone logs | status | do` — one look at a connected phone, and the few harmless things this computer may ask of it.
import limits from '../../graphs/policies/phone-diary.yaml';
import { listPhones } from '../auth/phone-keys.js';
import { howLong, sayLine, sayOrder, sayWord } from '../phone-diary/say.js';
import { giveOrder, OrderRefused, type KeptOrder } from '../phone-diary/store.js';
import { phonesNow, phoneTimeline, type PhoneNow, type TimeLine, type TimelineDeps } from '../phone-diary/timeline.js';
import { formatClock } from '../time/clock.js';
import { parseSince } from './logs-cli.js';

type Told = { code: number; text: string };
const FROM = { phone: '휴대폰', service: '서비스', chat: '채팅', notice: '알림', order: '시킴' } as const;
const GROUPS: Readonly<Record<string, (line: TimeLine) => boolean>> = {
  app: (line) => line.what.startsWith('app.') || line.what === 'device' || line.what === 'permission',
  line: (line) => line.what.startsWith('line.') || line.what === 'service-start',
  screen: (line) => line.what === 'screen' || line.what === 'press',
  error: (line) => ['error', 'app.cut', 'chat-failed', 'notice-failed', 'notice-refused'].includes(line.what) || line.values?.step === 'failed' || line.arrived === 'no',
  notice: (line) => line.from === 'notice' || line.what.startsWith('notice'),
  work: (line) => ['draw', 'share', 'upload', 'capture', 'baro'].includes(line.what),
  chat: (line) => line.from === 'chat',
  service: (line) => line.from === 'service',
  order: (line) => line.from === 'order' || line.what === 'order',
};
const KOREAN: Readonly<Record<string, string>> = { 앱: 'app', 연결: 'line', 화면: 'screen', 오류: 'error', 알림: 'notice', 일: 'work', 채팅: 'chat', 서비스: 'service', 시킨일: 'order' };
const ARRIVED = { yes: '휴대폰에 도착함', no: '휴대폰에는 온 기록이 없음', 'not-known': '도착했는지는 아직 모름' } as const;

export function lineText(line: TimeLine): string {
  const said = line.from === 'order' ? `${sayOrder(line.what, line.values?.of as string | undefined)} · 시킨 이 ${line.values?.by}` : sayLine(line);
  const late = line.came && line.came - line.at > limits.here_ms ? ` (${howLong(line.came - line.at)} 뒤에 받음)` : '';
  return `${formatClock(new Date(line.at))}  ${FROM[line.from]}  ${said}${line.arrived ? ` · ${ARRIVED[line.arrived]}` : ''}${late}`;
}

/** Which phone: the only one, or the one named by the start of its number. */
function onePhone(wanted: string | undefined, deps: TimelineDeps): { id: string } | Told {
  const phones = (deps.phones ?? listPhones)(), found = wanted ? phones.filter((phone) => phone.id.startsWith(wanted)) : phones;
  if (found.length === 1) return { id: found[0]!.id };
  if (!phones.length) return { code: 1, text: '연결된 휴대폰이 없어요. `elanous phone link` 로 연결하세요.' };
  return { code: 1, text: `어느 휴대폰인가요? --phone 으로 골라 주세요.\n${phones.map((phone) => `${phone.id}  ${phone.name}`).join('\n')}` };
}

const NOTHING = '이 시간에 휴대폰이 보낸 기록은 없어요. 앱이 꺼져 있었거나, 보내기가 꺼져 있거나, 아직 연결되지 않았어요. `elanous phone status` 로 확인하세요.';
export function phoneLogs(opts: { since?: string; what?: string; phone?: string; json?: boolean }, deps: TimelineDeps = {}): Told {
  const since = opts.since ? parseSince(opts.since) : Date.now() - limits.since_default_ms;
  if (since === null) return { code: 1, text: '--since 는 30m, 2h, 3d 처럼 적어 주세요.' };
  const wanted = opts.what?.split(',').map((word) => KOREAN[word.trim()] ?? word.trim());
  if (wanted?.some((word) => !Object.hasOwn(GROUPS, word))) return { code: 1, text: `--what 은 ${Object.keys(KOREAN).join(', ')} 가운데 골라 주세요.` };
  let id: string | undefined;
  if (opts.phone) { const one = onePhone(opts.phone, deps); if ('code' in one) return one; id = one.id; }
  const all = phoneTimeline({ since, ...(id ? { phone: id } : {}) }, deps);
  const chosen = all.filter((line) => !wanted || wanted.some((word) => GROUPS[word]!(line))), lines = chosen.slice(-limits.lines_max), left = chosen.length - lines.length;
  if (opts.json) return { code: 0, text: JSON.stringify({ since, lines, left_out: left }) };
  return { code: 0, text: [
    ...(left ? [`앞의 ${left}줄은 뺐어요. --since 를 줄이거나 --what 으로 골라 보세요.`] : []),
    ...lines.map(lineText),
    ...(!all.some((line) => line.from === 'phone') ? [NOTHING] : lines.length ? [] : ['고른 것은 이 시간에 없어요.']),
  ].join('\n') };
}

const END: Readonly<Record<string, string>> = { done: '했음', typing: '쓰던 글이 있어 하지 않음', unknown: '이 앱은 모르는 일', failed: '하지 못함' };
function orderText(order: KeptOrder, now: number): string {
  const how = order.end ? END[order.end] ?? order.end : now - order.at >= limits.order_ms ? '휴대폰이 받지 않아 끝냄' : order.given ? '휴대폰이 받음' : '휴대폰을 기다림';
  return `    ${howLong(now - order.at)} 전  ${sayOrder(order.act, order.of)}: ${how}`;
}
function statusText(one: PhoneNow, now: number): string {
  const name = `${one.phone.name} (${one.phone.id})`, orders = one.orders.length ? ['  시킨 일', ...one.orders.map((order) => orderText(order, now))] : [];
  if (!one.seen) return [name, '  아직 진단 기록을 보낸 적이 없어요. 앱을 한 번 열어 주세요. 앱의 «진단 기록» 에서 보내기가 켜져 있어야 해요.', ...orders].join('\n');
  const problem = ({ at, what, book: _book, n: _n, came: _came, ...values }: PhoneNow['errors'][number]): string => `    ${howLong(now - at)} 전  ${sayLine({ what, values: values as Record<string, string | number | boolean> })}`;
  return [
    name,
    `  ${[one.here ? '지금 앞에 떠 있음' : `마지막 소식: ${howLong(now - one.seen)} 전`, ...(one.build ? [`앱 ${one.build}`] : []), ...(one.page ? [`화면 판 ${one.page}`] : [])].join(' · ')}`,
    `  ${[`화면 ${one.screen ? sayWord(one.screen) : '모름'}`, `연결 ${one.line === undefined ? '모름' : one.line ? '됨' : '끊김'}`, ...(one.net ? [sayWord(one.net)] : []), ...(one.off && one.off !== 'none' ? [`꺼 둔 기능 ${sayWord(one.off)}`] : [])].join(' · ')}`,
    one.errors.length ? '  최근 문제' : '  최근 문제 없음', ...one.errors.map(problem), ...orders,
  ].join('\n');
}
export function phoneStatus(opts: { json?: boolean } = {}, deps: TimelineDeps & { now?: number } = {}): Told {
  const now = deps.now ?? Date.now(), phones = phonesNow(deps);
  if (opts.json) return { code: 0, text: JSON.stringify({ phones }) };
  return { code: 0, text: phones.length ? phones.map((one) => statusText(one, now)).join('\n\n') : '연결된 휴대폰이 없어요. `elanous phone link` 로 연결하세요.' };
}

const REFUSED: Readonly<Record<string, string>> = {
  'unknown-order': '할 수 있는 일은 이것뿐이에요: state(지금 상태 보내기), send(기록 보내기), reload(화면 다시 열기), reconnect(다시 연결), off·on <기능>(끄기·켜기), update(업데이트 권하기).',
  'unknown-function': '끄고 켤 수 있는 기능: draw(그리기). 예: `elanous phone do off draw`',
  'too-many': '휴대폰이 아직 하지 않은 일이 많아요. 먼저 `elanous phone status` 를 보세요.',
};
export function phoneDo(act: string, of: string | undefined, opts: { phone?: string }, deps: TimelineDeps & { by?: string } = {}): Told {
  const one = onePhone(opts.phone, deps);
  if ('code' in one) return one;
  try {
    const order = giveOrder(one.id, act, of, deps.by ?? (process.env.ELANOUS_TRACK?.trim().slice(0, 24) || 'this-computer'), { dir: deps.dir }); // not-policy: a seat's short name
    return { code: 0, text: `맡겼어요: ${sayOrder(order.act, order.of)}. 앱이 앞에 떠 있으면 1분 안에 해요. 10분 안에 받지 못하면 없던 일이 돼요. 결과는 \`elanous phone status\` 로 보세요.` };
  } catch (error) {
    if (!(error instanceof OrderRefused)) throw error;
    return { code: 1, text: REFUSED[error.message] ?? error.message };
  }
}
