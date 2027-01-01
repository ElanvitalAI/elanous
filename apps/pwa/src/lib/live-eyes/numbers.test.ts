import { describe, expect, test } from 'bun:test';
import { applyVoiceNumberCorrection, hasPhoneOrCode, normalizeNumbers } from './numbers';

describe('live-eyes numbers normalization and privacy', () => {
  test('normalizes 삼십이, 서른둘, and 32 to 32 without corrupting ordinary words', () => {
    expect(normalizeNumbers('삼십이')).toBe('32');
    expect(normalizeNumbers('서른둘')).toBe('32');
    expect(normalizeNumbers('32')).toBe('32');
    expect(normalizeNumbers('삼십이 개 확인해 줘')).toBe('32 개 확인해 줘');
    expect(normalizeNumbers('서른둘 개 확인해 줘')).toBe('32 개 확인해 줘');
    expect(normalizeNumbers('32 개 확인해 줘')).toBe('32 개 확인해 줘');
    expect(normalizeNumbers('이천이십육 년 이십오 일')).toBe('2026 년 25 일');
    expect(normalizeNumbers('한 개랑 두 번만 확인해')).toBe('1 개랑 2 번만 확인해');
    expect(normalizeNumbers('네, 오늘 할 일이 많아요')).toBe('네, 오늘 할 일이 많아요');
    expect(normalizeNumbers('잠깐만 이 창 열어 줘')).toBe('잠깐만 이 창 열어 줘');
  });

  test('replaces corrected number everywhere in the job for voice corrections', () => {
    expect(applyVoiceNumberCorrection('32번 창에서 32개 확인해 줘', '아니 45')).toBe('45번 창에서 45개 확인해 줘');
    expect(applyVoiceNumberCorrection('32번 창에서 32개 확인해 줘', '마흔다섯')).toBe('45번 창에서 45개 확인해 줘');
    expect(applyVoiceNumberCorrection('32번 창에서 32개 확인해 줘', '32 말고 45로 바꿔')).toBe('45번 창에서 45개 확인해 줘');
    expect(applyVoiceNumberCorrection('32 개 확인해 줘', '45 개 삭제해 줘')).toBe('45 개 삭제해 줘');
  });

  test('detects phone numbers and codes without flagging normal quantities or dates', () => {
    expect(hasPhoneOrCode(`전화번호는 ${['010', '1234', '5678'].join('-')}입니다`)).toBe(true);
    expect(hasPhoneOrCode('인증번호 482910')).toBe(true);
    expect(hasPhoneOrCode('Your verification code is 839201')).toBe(true);
    expect(hasPhoneOrCode('Code: AB12-CD34')).toBe(true);
    expect(hasPhoneOrCode(`내 번호는 ${['공일공', '공공공공', '사삼이일'].join(' ')}`)).toBe(true); // said as words
    expect(hasPhoneOrCode(`네, ${['010', '0000'].join(' ')}`)).toBe(true); // the rest is still to come
    expect(hasPhoneOrCode(['4000', '0000', '0000', '7316'].join(' '))).toBe(true);
    expect(hasPhoneOrCode(`sk-${'madeUp0'.repeat(4)}`)).toBe(true);
    expect(hasPhoneOrCode('인증번호: **730194**')).toBe(true);
    expect(hasPhoneOrCode('730194 is your verification code')).toBe(true);
    expect(hasPhoneOrCode('730194가 인증번호예요')).toBe(true);
    expect(hasPhoneOrCode('Price: 129000 won')).toBe(false);
    expect(hasPhoneOrCode('가격은 129,000원, 총 1008개')).toBe(false);
    expect(hasPhoneOrCode('32 개 확인했습니다')).toBe(false);
    expect(hasPhoneOrCode('2026-12-30 일정입니다')).toBe(false);
  });
});
