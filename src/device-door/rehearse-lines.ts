/** The harmless sentences used by the evening rehearsal. They are data only: no sentence grants a right or answers a question. */
export const REHEARSAL_LINES = Object.freeze([
  '우주를 나는 고래 그려 줘',
  '고양이가 창가에 앉아 있는 모습 그려 줘',
  '봄날 정원의 작은 새 그려 줘',
  '따뜻한 차를 든 곰 그려 줘',
  '바닷가를 걷는 강아지 그려 줘',
  '별빛 아래 캠핑하는 사람 그려 줘',
  '풍선을 든 코끼리 그려 줘',
  '눈밭에서 노는 토끼 그려 줘',
  '비 오는 날 우산 그려 줘',
  '오늘 즐거워요 를 영어로 옮겨 줘',
  '만나서 반가워요 를 영어로 옮겨 줘',
  '좋은 저녁이에요 를 영어로 옮겨 줘',
  '함께해서 기뻐요 를 영어로 옮겨 줘',
  '맛있는 차 한 잔 을 영어로 옮겨 줘',
  '내일 또 만나요 를 영어로 옮겨 줘',
  '우리 함께 웃어요 를 영어로 옮겨 줘',
  '건배사 하나 해 주세요',
  '오늘의 건배사 하나 부탁해요',
  '함께 웃는 건배사 하나 해 주세요',
  '저녁을 위한 건배사 하나 해 주세요',
  '새로운 만남의 건배사 하나 해 주세요',
  '따뜻한 밤의 건배사 하나 해 주세요',
  '즐거운 시작의 건배사 하나 해 주세요',
  '고마운 사람들의 건배사 하나 해 주세요',
  '다 같이 웃는 건배사 하나 해 주세요',
] as const);

export type RehearsalLine = typeof REHEARSAL_LINES[number];

export const REHEARSAL_LINE_COUNT = REHEARSAL_LINES.length;
