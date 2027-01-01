/** The words of an app card and its sheets. A list of its own, never joined with the others: «Live», «Draft», «Publish», «Restore» and «Copied» say
 *  something else about an app than elsewhere. Every other word comes from the joined list (useMyAppWords). */
export const MY_APPS_KO: Readonly<Record<string, string>> = {
  'No apps yet.': '아직 만든 앱이 없어요.',
  'Make me an app': '앱 하나 만들어 줘', 'Loading my apps…': '내 앱을 불러오는 중…',
  'Could not load my apps. Try again.': '내 앱을 불러오지 못했어요. 다시 시도해 주세요.',
  'Draft': '초안', 'Live': '공개 중', 'Asleep': '자는 중', 'Archived': '보관함', 'Problem': '문제 있음',
  'Site': '사이트', 'Service': '서비스', 'Worker': '작업자', 'Job': '작업',
  'Address unavailable': '주소 없음', 'Copied': '복사했어요', 'Could not copy the address.': '주소를 복사하지 못했어요.',
  'Publish': '올리기', 'Roll back': '되돌리기', 'Restore': '꺼내기', 'Run now': '지금 실행',
  'Remaining {remaining} · Failed {failed}': '남은 일 {remaining} · 실패 {failed}',
  'Version {version}': '{version}번째 판', 'Version unavailable': '판 정보 없음',
  'Could not complete the action. Try again later.': '작업을 마치지 못했어요. 나중에 다시 시도해 주세요.',
  'Publish version {version} over version {base}': '{base}번째 판 대신 {version}번째 판을 공개해요',
  'Register this phone in Settings → Phone on your computer, then scan the QR code.': '컴퓨터의 설정 → 휴대폰에서 QR 코드를 스캔해 이 휴대폰을 등록해 주세요.',
  'Publish this app?': '이 앱을 공개할까요?', 'Roll back this app?': '이 앱을 되돌릴까요?',
};
