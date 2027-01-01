'use client';

import { useKorean } from '@/lib/screen-words';
import { closedMemberFunctionWords, type MemberFunctionAvailability } from '../../../../../src/members/closed-member-functions';

/** The address of a function the member server closed: one plain line in the person's language and the way back. */
export function ClosedMemberFunctionPage({ item, korean }: { item: MemberFunctionAvailability; korean?: boolean }) {
  const here = useKorean();
  const words = closedMemberFunctionWords(item, korean ?? here);
  return <div data-closed-member-function={item.id} className="mx-auto max-w-xl px-6 py-16"><p>{words.line}</p><p><a href="/home" className="underline">{words.back}</a></p></div>;
}
