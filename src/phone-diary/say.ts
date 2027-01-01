// PHONE-DIARY — a line of the diary in words a person reads: for the command at the computer and for the page «진단 기록» in the app. No imports of
// the service: the browser takes this file too. A word without a row here shows as it is.
export interface SayLine { readonly what: string; readonly values?: Readonly<Record<string, string | number | boolean>> }
type Words = Readonly<Record<string, string>>;
const WHAT: Words = {
  'app.start': '앱 화면이 켜짐', 'app.away': '뒤로 감', 'app.back': '돌아옴', 'app.cut': '갑자기 꺼짐', 'line.lost': '연결 끊김', 'line.back': '다시 연결됨', screen: '화면', press: '누름', error: '오류',
  'notice.got': '알림 도착', 'notice.opened': '알림을 엶', 'notice.answered': '알림에 답함', draw: '그리기', share: '공유', upload: '올리기', capture: '캡처', baro: '바로', permission: '권한', device: '기기', state: '지금 상태',
  order: '컴퓨터가 시킨 일', 'left-out': '오래된 기록을 덜어 냄', 'chat-question': '물음이 옴', 'chat-answer': '답이 끝남', 'chat-failed': '답을 끝내지 못함', 'service-start': '서비스가 켜짐',
  'phone-connected': '휴대폰을 연결함', 'phone-ended': '휴대폰 연결을 끊음', 'notice-no-phone': '알림을 받을 휴대폰이 없음', 'notice-failed': '알림을 보내지 못함', 'notice-refused': '애플이 알림을 받지 않음', sent: '휴대폰으로 보냄',
};
const VALUE: Words = {
  'no-network': '통신이 없음', 'no-answer': '컴퓨터가 답하지 않음', refused: '컴퓨터가 거절함', cut: '도중에 끊김', unknown: '모름', wifi: '와이파이', cell: '이동통신', wire: '유선', none: '없음',
  chat: '채팅', terminal: '터미널', apps: '앱', saved: '갈무리', rooms: '룸', work: '작업', design: '디자인', automations: '자동 실행', settings: '설정', vault: '금고', home: '홈', 'voice-notes': '음성 메모', scraps: '스크랩', share: '공유', bots: '봇', agents: '에이전트', diary: '진단 기록', other: '그 밖',
  draw: '그리기', upload: '올리기', capture: '캡처', baro: '바로', 'live-talk': '실시간 대화', begin: '시작', done: '됨', failed: '안 됨', stopped: '그만둠',
  send: '보내기', stop: '멈추기', attach: '첨부', 'chat-list': '대화 목록', 'new-chat': '새 대화', 'share-send': '공유 보내기', 'shared-open': '받은 것 열기', 'shared-save': '받은 것 저장', 'approve-more': '허락 자세히 보기', 'diary-clear': '기록 지우기', 'diary-on': '기록 보내기 켬', 'diary-off': '기록 보내기 끔',
  question: '물음', news: '소식', notices: '알림', camera: '카메라', microphone: '마이크', photos: '사진', place: '위치', network: '내 네트워크', motion: '움직임',
  NetworkError: '통신이 안 됨', Crash: '앱이 멈춰 꺼짐', Hang: '앱이 한동안 멈춤', Memory: '기기 메모리가 모자람', PageEnded: '아이폰이 화면을 닫아 다시 엶',
  page: '화면 쪽', load: '파일을 못 받음', promise: '화면 쪽', app: '앱 쪽', phone: '휴대폰', server: '밖의 신호', inside: '컴퓨터 안의 일', time: '시각', typing: '쓰던 글이 있어 하지 않음',
};
/** What a computer asks: `send` and `state` mean something else there than on a button. */
const ORDER: Words = { state: '지금 상태 보내기', send: '기록 보내기', reload: '화면 다시 열기', reconnect: '다시 연결', off: '기능 끄기', on: '기능 켜기', update: '업데이트 권하기' };
const NAME: Words = { why: '까닭', net: '통신', during: '하던 일', where: '자리', code: '번호', build: '앱', page: '화면 판', tries: '시도', bytes: '크기', count: '개수', battery: '배터리', saving: '절전', free: '남은 공간', line: '연결', front: '앞에 있었음', typed: '쓰던 글 있음', off: '꺼 둔 기능', by: '방식', screen: '화면' };
/** What a length of time means there. */
const LONG: Words = { 'app.away': '열어 둔 시간 ', 'app.back': '뒤에 있던 시간 ', 'app.cut': '마지막 기록에서 ', 'line.back': '끊긴 시간 ' };
const BARE = new Set(['to', 'on', 'step', 'act', 'end', 'of', 'kind']);
const AS_IT_IS = new Set(['build', 'page', 'where']);

const MB = 1_000_000, KB = 1_000, MINUTE = 60_000, HOUR = 3_600_000; // not-policy: units
const size = (bytes: number): string => { const mb = bytes / MB; return mb < 1 ? `${Math.max(1, Math.round(bytes / KB))}KB` : `${mb.toFixed(1)}MB`; };
export function howLong(ms: number): string {
  const seconds = Math.round(ms / 1_000), minutes = Math.round(ms / MINUTE);
  if (seconds < 1) return '1초 안';
  if (ms < MINUTE) return `${seconds}초`;
  return ms < HOUR ? `${minutes}분` : `${Math.floor(minutes / 60)}시간 ${minutes % 60}분`;
}
function sayValue(what: string, name: string, value: string | number | boolean): string {
  const label = NAME[name] ?? name;
  if (what === 'app.cut' && name === 'front') return value ? '쓰던 중에 꺼짐' : '뒤에 있다가 꺼짐';
  if (typeof value === 'boolean') { const said = BARE.has(name) ? ['켜짐', '꺼짐'] : [`${label} 예`, `${label} 아니요`]; return said[value ? 0 : 1]!; }
  if (name === 'ms') return `${LONG[what] ?? ''}${howLong(Number(value))}`;
  if (name === 'net') return value === 'none' ? '통신 없음' : sayWord(String(value));
  if (name === 'bytes' || name === 'free') return `${label} ${size(Number(value))}`;
  if (name === 'battery') return `${label} ${value}%`;
  const said = typeof value === 'number' || AS_IT_IS.has(name) ? String(value) : (what === 'order' && name === 'act' ? ORDER : VALUE)[value] ?? value;
  return BARE.has(name) ? said : `${label} ${said}`;
}
export const sayLine = ({ what, values }: SayLine): string => [WHAT[what] ?? what, ...Object.entries(values ?? {}).filter(([name, value]) => name !== 'id' && !(name === 'net' && value === 'none' && values?.why === 'no-network')).map(([name, value]) => sayValue(what, name, value))].join(' · ');
export const sayWord = (word: string): string => VALUE[word] ?? word;
export const sayOrder = (act: string, of?: string): string => [ORDER[act] ?? act, ...(of ? [sayWord(of)] : [])].join(' · ');
