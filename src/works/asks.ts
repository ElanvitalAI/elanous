// WORK-PART-CHAT — which words ask for a page that takes something from its visitors. Words only: no files, no model.

/** «예약도 받게 해 줘» · «모임 신청 받는 페이지» · "let people book a table": the page is to take something from its visitors.
 *  «호텔 예약해 줘» (book it for me) and «신청 받은 명단 정리해 줘» (a list that is already there) are not.
 *  An order («주문 앱») is not either: a part takes no goods, amounts or money, so the person gets the app they ask for. */
export function asksToTake(line: string): boolean {
  const text = line.trim().toLowerCase();
  if (!text || text.length > 2_000) return false;
  const what = '(?:예약|신청|문의|상담|접수|참가|참석|의견)';
  const korean = new RegExp(`${what}[^.!?\\n]{0,14}?(?:받게|받는|받을|받아\\s*(?:줘|주|야)|받도록|받고\\s*싶|받기|할\\s*수\\s*있(?:게|는|도록)|남길\\s*수\\s*있)`, 'u').test(text)
    || new RegExp(`${what}\\s*(?:용\\s*)?(?:페이지|홈페이지|폼|양식|칸|창|버튼|기능|사이트|화면|앱)`, 'u').test(text);
  if (korean) return true;
  const kind = '(?:bookings?|appointments?|reservations?|sign-?ups?|registrations?|inquir(?:y|ies)|enquir(?:y|ies)|rsvps?)';
  return new RegExp(`\\b(?:take|takes|taking|accept|accepts|accepting|collect|collects|collecting)\\b[^.!?\\n]{0,24}\\b${kind}\\b`, 'u').test(text)
    || new RegExp(`\\b(?:booking|appointment|reservation|sign-?up|registration|inquiry|enquiry|rsvp|contact)s?\\s+(?:page|form|section|site|website|app|button)\\b`, 'u').test(text)
    || /\b(?:let|so)\b[^.!?\n]{0,40}\b(?:people|customers|visitors|clients|guests|members|they)\b[^.!?\n]{0,16}\b(?:book|reserve|sign up|register|rsvp)\b/u.test(text);
}
