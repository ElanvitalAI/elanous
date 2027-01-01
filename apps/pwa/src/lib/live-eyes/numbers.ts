// LIVE-EYES-NUMBERS-SHOWN — normalize spoken/written numbers to digits before a job starts,
// apply voice number corrections across the whole job, and detect phone numbers / codes
// so they are shown on the card but never spoken aloud.

import { maskSecrets } from '../local-note-attach';

const SINO_DIGITS: Record<string, number> = {
  영: 0, 공: 0, 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 륙: 6, 칠: 7, 팔: 8, 구: 9,
};
const SINO_SMALL_UNITS: Record<string, number> = { 십: 10, 백: 100, 천: 1000 };
const SINO_BIG_UNITS: Record<string, number> = { 만: 10_000, 억: 100_000_000 };

const NATIVE_TENS: Record<string, number> = {
  열: 10, 스물: 20, 스무: 20, 서른: 30, 마흔: 40, 쉰: 50, 예순: 60, 일흔: 70, 여든: 80, 아흔: 90,
};
const NATIVE_UNITS: Record<string, number> = {
  하나: 1, 한: 1, 둘: 2, 두: 2, 셋: 3, 세: 3, 넷: 4, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9,
};

const BOUNDARY_AFTER = String.raw`(?=$|[\s.,!?'"”」)\]:;~]|(?:개|번|명|원|층|시|분|초|일|월|년|호|쪽|페이지|줄|칸|달러|퍼센트|프로|살|권|장|잔|병|마리|대|채|곳|군데|가지|회|차|위|등|배|로|으로|에서|부터|까지|에|을|를|이|가|은|는|만|도|씩|이나|나|하고|와|과)(?=$|[\s.,!?'"”」)\]:;~]))`;

const COUNTERS_ONLY = String.raw`(?:개|번|명|원|층|분|초|일|월|년|호|쪽|페이지|줄|칸|달러|퍼센트|프로|살|권|장|잔|병|마리|대|채|곳|군데|가지|회|차|위|등|배)`;
const AFTER_COUNTER = String.raw`(?=(?:랑|이랑|만|도|씩|이나|나|로|으로|에|을|를|이|가|은|는|에서|부터|까지)?(?=$|[\s.,!?'"”」)\]:;~]))`;

function parseSinoCompound(token: string): string | null {
  if (!/[십백천만억]/.test(token)) return null;
  let total = 0;
  let section = 0;
  let current = 0;
  let hasDigit = false;
  for (const ch of token) {
    if (ch in SINO_DIGITS) {
      if (hasDigit) return null; // e.g. 일이십 is invalid as a single compound
      current = SINO_DIGITS[ch]!;
      hasDigit = true;
    } else if (ch in SINO_SMALL_UNITS) {
      const unit = SINO_SMALL_UNITS[ch]!;
      section += (hasDigit ? current : 1) * unit;
      current = 0;
      hasDigit = false;
    } else if (ch in SINO_BIG_UNITS) {
      const unit = SINO_BIG_UNITS[ch]!;
      section += current;
      if (section === 0) section = 1;
      total += section * unit;
      section = 0;
      current = 0;
      hasDigit = false;
    } else {
      return null;
    }
  }
  const value = total + section + current;
  return Number.isSafeInteger(value) ? String(value) : null;
}

const SINO_COMPOUND_RE = new RegExp(
  `(^|[\\s(\\[{"'「])([영공일이삼사오육륙칠팔구십백천만억]+)${BOUNDARY_AFTER}`,
  'g',
);

// Digit-by-digit Sino-Korean sequences such as "공일공 일이삼사 오육칠팔" or "공일공-일이삼사-오육칠팔"
const SINO_DIGIT_SEQ_RE = /(^|[\s(\[{"'「-])((?:[영공][영공일이삼사오육륙칠팔구]{1,})|(?:[영공일이삼사오육륙칠팔구]{3,}))(?=$|[\s.,!?'"”」)\]:;~-])/g;

const NATIVE_COMPOUND_RE = new RegExp(
  `(^|[\\s(\\[{"'「])(열|스물|스무|서른|마흔|쉰|예순|일흔|여든|아흔)(하나|한|둘|두|셋|세|넷|네|다섯|여섯|일곱|여덟|아홉)${BOUNDARY_AFTER}`,
  'g',
);

const NATIVE_TENS_STANDALONE_RE = new RegExp(
  `(^|[\\s(\\[{"'「])(스물|서른|마흔|쉰|예순|일흔|여든|아흔)${BOUNDARY_AFTER}`,
  'g',
);

const NATIVE_TENS_WITH_COUNTER_RE = new RegExp(
  `(^|[\\s(\\[{"'「])(열|스무)(\\s*${COUNTERS_ONLY})${AFTER_COUNTER}`,
  'g',
);

const NATIVE_UNIT_STANDALONE_RE = new RegExp(
  `(^|[\\s(\\[{"'「])(하나|둘|셋|넷|다섯|여섯|일곱|여덟|아홉)${BOUNDARY_AFTER}`,
  'g',
);

const NATIVE_MODIFIER_WITH_COUNTER_RE = new RegExp(
  `(^|[\\s(\\[{"'「])(한|두|세|네)(\\s*${COUNTERS_ONLY})${AFTER_COUNTER}`,
  'g',
);

/** Normalize Korean spoken/written number words to Arabic digits so card and job carry identical digits. */
export function normalizeNumbers(text: string): string {
  if (!text) return text;
  let out = text;

  // 1. Compound native Korean numbers (e.g. 서른둘 -> 32, 스물하나 -> 21)
  out = out.replace(NATIVE_COMPOUND_RE, (_m, pre: string, ten: string, unit: string) => {
    const val = (NATIVE_TENS[ten] ?? 0) + (NATIVE_UNITS[unit] ?? 0);
    return `${pre}${val}`;
  });

  // 2. Standalone native tens (e.g. 서른 -> 30) and counter-bound 열/스무
  out = out.replace(NATIVE_TENS_STANDALONE_RE, (_m, pre: string, ten: string) => `${pre}${NATIVE_TENS[ten]}`);
  out = out.replace(NATIVE_TENS_WITH_COUNTER_RE, (_m, pre: string, ten: string, after: string) => `${pre}${NATIVE_TENS[ten]}${after}`);

  // 3. Standalone native units (하나..아홉) and counter-bound modifier units (한 개 -> 1 개)
  out = out.replace(NATIVE_UNIT_STANDALONE_RE, (_m, pre: string, unit: string) => `${pre}${NATIVE_UNITS[unit]}`);
  out = out.replace(NATIVE_MODIFIER_WITH_COUNTER_RE, (_m, pre: string, unit: string, after: string) => `${pre}${NATIVE_UNITS[unit]}${after}`);

  // 4. Compound Sino-Korean numbers (e.g. 삼십이 -> 32, 이백오 -> 205)
  out = out.replace(SINO_COMPOUND_RE, (full, pre: string, token: string) => {
    const parsed = parseSinoCompound(token);
    return parsed !== null ? `${pre}${parsed}` : full;
  });

  // 5. Digit-by-digit Sino-Korean sequences (e.g. 공일공 일이삼사 -> 010 1234)
  out = out.replace(SINO_DIGIT_SEQ_RE, (_m, pre: string, seq: string) => {
    const digits = [...seq].map((ch) => String(SINO_DIGITS[ch])).join('');
    return `${pre}${digits}`;
  });

  return out;
}

const NUMBER_TOKEN_RE = /\d+(?:[.,]\d+)*/g;

function replaceAllNumber(source: string, oldNum: string, newNum: string): string {
  const escaped = oldNum.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return source.replace(new RegExp(`(?<!\\d)${escaped}(?!\\d)`, 'g'), newNum);
}

/**
 * Apply a voice correction to an existing job sentence.
 * If the spoken utterance is a number correction (e.g. "아니 45", "32 말고 45", "45로 바꿔"),
 * replace the old number everywhere in `previousJob`. Otherwise return `normalizedSpoken`.
 */
export function applyVoiceNumberCorrection(previousJob: string, spoken: string): string {
  const normalizedSpoken = normalizeNumbers(spoken).trim();
  if (!normalizedSpoken) return previousJob;

  // Explicit old -> new correction: "32 말고 45", "32를 45로", "32 대신 45", "change 32 to 45"
  const explicitMatch = normalizedSpoken.match(
    /(\d+(?:[.,]\d+)?)\s*(?:말고|대신|아니라|[을를]?\s*(?:에서)?\s*(?:으로|로)?|to)\s*(\d+(?:[.,]\d+)?)/i,
  );
  if (explicitMatch) {
    const oldNum = explicitMatch[1]!;
    const newNum = explicitMatch[2]!;
    if (new RegExp(`(?<!\\d)${oldNum.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\d)`).test(previousJob)) {
      return replaceAllNumber(previousJob, oldNum, newNum);
    }
  }

  // Short / number-only correction: "45", "아니 45", "45로", "45로 바꿔 줘", "make it 45"
  const spokenNumbers = normalizedSpoken.match(NUMBER_TOKEN_RE) ?? [];
  if (spokenNumbers.length === 1) {
    const newNum = spokenNumbers[0]!;
    const remainder = normalizedSpoken
      .replace(newNum, '')
      .replace(/(?:아니(?:야)?|그게\s*아니라|말고|대신|으로|로|바꿔(?:\s*줘|\s*주세요)?|해(?:\s*줘|\s*주세요)?|고쳐(?:\s*줘|\s*주세요)?|번|개|명|원|층|시|분|초|no|not\s*that|make\s*it|change\s*(?:it\s*)?to|instead)/gi, '')
      .replace(/[\s.,!?'"”」)\]:;~]/g, '');
    if (remainder === '') {
      const oldNumbers = previousJob.match(NUMBER_TOKEN_RE) ?? [];
      if (oldNumbers.length > 0) {
        const targetOld = oldNumbers[oldNumbers.length - 1]!;
        return replaceAllNumber(previousJob, targetOld, newNum);
      }
    }
  }

  return normalizedSpoken;
}

const PHONE_BEGINS_RE = /(?<!\d)01[016789][\s.-]?\d{3,4}(?!\d)/; // a mobile number whose last digits are still to come
const PHONE_RE = /(?:(?:\+\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?\d{3,4}[\s.-]?\d{4})|\b01[016789]\d{7,8}\b|\b1[568]\d{2}-\d{4}\b)/;
const ISO_DATE_RE = /\b\d{4}-\d{2}-\d{2}\b/g;
const CODE_KEYWORD_RE = /(?:인증\s*번호|인증\s*코드|보안\s*코드|비밀\s*번호|확인\s*코드|일회용\s*코드|암호|계좌\s*번호|카드\s*번호|코드|otp|pin|cvc|cvv|pass(?:word|code)|verification\s*code|security\s*code|auth\s*code|access\s*code|promo\s*code|code)[\s*_`"']*(?:는|은|이|가|:|=|is)?[\s*_`"']*[A-Z0-9-]{3,}/i;
const CODE_BEFORE_KEYWORD_RE = /(?<!\d)\d{4,8}[*_`"']*\s*(?:은|는|이|가|is)?\s*(?:your\s+|the\s+)?(?:인증|보안\s*코드|비밀\s*번호|확인\s*코드|일회용|otp|pin\b|cvc|cvv|passcode|(?:\w+\s+)?code\b)/i;
const STRUCTURED_CODE_RE = /\b[A-Z]{1,4}-\d{4,}\b|\b[A-Z0-9]{4,}(?:-[A-Z0-9]{4,})+\b/;

/** True when `text` holds a phone number, a card or account number, a verification or access code, or a key: it may stand on the card, but is
 *  never spoken aloud and never kept. The one place that decides it; numbers said as words count too. */
export function hasPhoneOrCode(text: string): boolean {
  if (!text) return false;
  if (maskSecrets(text) !== text) return true;
  return [text, normalizeNumbers(text)].some((form) => {
    const withoutDates = form.replace(ISO_DATE_RE, '');
    return [PHONE_RE, PHONE_BEGINS_RE, CODE_KEYWORD_RE, CODE_BEFORE_KEYWORD_RE, STRUCTURED_CODE_RE].some((shape) => shape.test(withoutDates));
  });
}
