// SKYDIVE-DRAWS-IN-AN-APP — is a sentence a wish for a drawing in the program the hand can draw in? Words only, so the chat page can ask it too.
const WISH_MOST = 4000; // not-policy: one request in the box (excalidraw-ask.ts)
export const DRAW_APP = 'Keynote';

/** «키노트에 로그인 흐름을 그려 줘» */
export function asksToDrawInApp(say: string): boolean {
  return say.length <= WISH_MOST && /키노트|\bkeynote\b/iu.test(say) && /그려|그리기|그림|스케치|\b(?:draw|sketch|diagram)\b/iu.test(say)
    && !/(?:그리지|그려\s*주지)\s*(?:마|말|않)|\b(?:don't|do not|never|without)\s+(?:draw|sketch)/iu.test(say);
}
