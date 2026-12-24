// FORM-FILL-ONE-TOUCH — «이 양식 채워 줘» in the desktop chat, with the form open beside it, became a goal card (first line) or a tool
// search that never reached the fill tool (Windows, 12-25). The line is the person's own request to fill the page they look at, so it
// goes to the chat, skips research, and the turn holds desktop_browser_fill_form from its first call. The tool only opens the preview:
// the person still presses Fill.
//
// Narrow on purpose: a fill order AND a form noun. A form that is a file, a form to be made, and an address to go to are other work.

const FILL = /(채워|채우|\bfill(?:\s+(?:in|out))?\b)/iu;
const FORM = /(양식|신청서|입력\s*칸|입력\s*폼|빈\s*칸|(?:^|\s)폼(?:을|에|이|$|\s)|\bforms?\b|\bfields\b)/iu;
const OTHER_WORK = /(파일|문서|엑셀|워드|한글\s*파일|시트|만들|작성|코드|구현|고쳐|버그|어떻게|방법|매일|매주|매월|아침마다|https?:\/\/|\.(?:pdf|docx?|xlsx?|hwpx?|tsx?|html)\b|\b(?:files?|documents?|excel|word|pdf|spreadsheet|create|make|build|write|code|fix|bug|component|how|every|daily|weekly)\b)/iu;

/** True when the person asks to fill the form on the page they are looking at. */
export function isFormFillRequest(text: string | undefined): boolean {
  const line = text?.trim() ?? '';
  return FILL.test(line) && FORM.test(line) && !OTHER_WORK.test(line);
}
