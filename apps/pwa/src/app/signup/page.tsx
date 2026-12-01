'use client';

import { useContext, useEffect, useState } from 'react';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import {
  memberSignupBody,
  memberSignupIntentFromSearch,
  ORG_ADMIN_VISIBILITY_NOTICE,
  type MemberSignupLinkIntent,
  type MemberSignupOrgOption,
  type NewsletterChoice,
  type SignupUsageChoice,
} from '@/lib/member-signup-intent';

const KCB_EVENT_CODE = 'KCB1114';
const KCB_START_KEY = 'kcb-qr-journey-started-at';

export default function MemberSignupPage() {
  const daemon = useContext(DaemonContext);
  const [intent, setIntent] = useState<MemberSignupLinkIntent | null>(null);
  const [consented, setConsented] = useState(false);
  const [newsletterChoice, setNewsletterChoice] = useState<NewsletterChoice | null>(null);
  const [usageChoice, setUsageChoice] = useState<SignupUsageChoice>('personal');
  const [orgCodeInput, setOrgCodeInput] = useState('');
  const [orgVisibilityConsented, setOrgVisibilityConsented] = useState(false);
  const [companyName, setCompanyName] = useState('');
  const [contactNote, setContactNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    try {
      const next = memberSignupIntentFromSearch(window.location.search);
      setIntent(next);
      if (next.eventCode === KCB_EVENT_CODE && typeof sessionStorage !== 'undefined') {
        const prior = Number(sessionStorage.getItem(KCB_START_KEY));
        const now = Date.now();
        if (!Number.isFinite(prior) || prior <= 0 || prior > now) sessionStorage.setItem(KCB_START_KEY, String(now));
      }
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : '가입 링크가 올바르지 않습니다.'); }
  }, []);

  const hasLinkCode = Boolean(intent?.eventCode || intent?.orgCode);
  const showOrgBanner = Boolean(intent?.orgName || intent?.orgCode);
  const showUsageQuestion = Boolean(intent) && !hasLinkCode;

  const orgOption: MemberSignupOrgOption | undefined = !showUsageQuestion
    ? undefined
    : usageChoice === 'org-code'
      ? { usage: 'org-code', orgCode: orgCodeInput }
      : usageChoice === 'org-request'
        ? { usage: 'org-request', companyName, contactNote }
        : { usage: 'personal' };

  const orgMissing = showUsageQuestion && usageChoice === 'org-code'
    ? [
      ...(orgCodeInput.trim() ? [] : ['기업 코드 입력']),
      ...(orgVisibilityConsented ? [] : ['기업 관리자 열람 동의']),
    ]
    : showUsageQuestion && usageChoice === 'org-request'
      ? (companyName.trim() ? [] : ['회사명 입력'])
      : [];

  async function start() {
    if (!intent || !consented || !newsletterChoice || orgMissing.length > 0 || busy) return;
    setBusy(true); setError('');
    try {
      const endpoint = daemon?.config.baseUrl ? new URL('/v1/members', daemon.config.baseUrl).toString() : '/v1/members';
      const response = await fetch(endpoint, { method: 'POST', credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(memberSignupBody(intent, newsletterChoice, orgOption)) });
      if (!response.ok) throw new Error(response.status === 400 ? '초대 링크를 확인해 주세요.'
        : response.status === 429 ? '접속이 많습니다. 잠시 뒤 다시 시도해 주세요.' : '가입을 시작하지 못했습니다. 다시 시도해 주세요.');
      const body = await response.json() as { authorizationUrl?: unknown };
      if (typeof body.authorizationUrl !== 'string' || new URL(body.authorizationUrl).protocol !== 'https:')
        throw new Error('로그인 주소가 올바르지 않습니다. 다시 시도해 주세요.');
      window.location.assign(body.authorizationUrl);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '가입을 시작하지 못했습니다. 다시 시도해 주세요.');
      setBusy(false);
    }
  }
  // MEMBER-SIGNUP-UX-AUDIT: a disabled button must say what is still missing (QR journey has ~2 minutes).
  const missing = [
    ...(consented ? [] : ['약관 동의']),
    ...(newsletterChoice ? [] : ['뉴스레터 수신 여부 선택']),
    ...orgMissing,
  ];
  const showMissing = Boolean(intent) && !busy && missing.length > 0;
  return <main className="mx-auto flex w-full max-w-lg flex-col gap-5 px-5 py-12">
    {intent?.eventCode === KCB_EVENT_CODE && <p className="text-sm text-muted-foreground">KCB 행사 체험</p>}
    <h1 className="text-3xl font-semibold">{intent?.eventCode === KCB_EVENT_CODE ? 'QR로 시작해 바로 해 보기' : 'Elanous 회원 가입'}</h1>
    <p>Google 계정으로 가입합니다. 초대 링크로 오셨다면 추천 관계가 가입 시 기록됩니다.</p>
    {intent?.ref && <p className="rounded border border-border bg-card p-3 text-sm">회원 ID {intent.ref}의 추천 링크가 적용됩니다.</p>}
    {intent?.referralCode && <p className="rounded border border-border bg-card p-3 text-sm">기존 초대 링크가 적용됩니다.</p>}
    {intent?.eventCode && !showOrgBanner && <p className="rounded border border-border bg-card p-3 text-sm">초대 코드 적용됨</p>}
    {showOrgBanner && <div className="space-y-1 rounded border border-border bg-card p-3 text-sm" data-org-signup-banner>
      <p className="font-medium">{intent?.orgName ? `${intent.orgName} 소속으로 가입합니다` : '기업 소속으로 가입합니다'}</p>
      <p className="text-muted-foreground">{ORG_ADMIN_VISIBILITY_NOTICE}</p>
    </div>}
    <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={consented} onChange={event => setConsented(event.target.checked)} />
      <span>개인정보 처리와 이용약관에 동의합니다.</span></label>
    <fieldset className="space-y-2 rounded-md border border-border p-4">
      <legend className="px-1 font-medium">뉴스레터 수신 여부</legend>
      <p className="text-sm text-muted-foreground">수신을 거부해도 가입할 수 있습니다. 선택은 로그인 후 다시 확인하고 변경할 수 있습니다.</p>
      <label className="flex items-center gap-2 text-sm"><input type="radio" name="newsletterPreference" value="opted_in"
        checked={newsletterChoice === 'opted_in'} onChange={() => setNewsletterChoice('opted_in')} />뉴스레터를 받겠습니다</label>
      <label className="flex items-center gap-2 text-sm"><input type="radio" name="newsletterPreference" value="declined"
        checked={newsletterChoice === 'declined'} onChange={() => setNewsletterChoice('declined')} />뉴스레터를 받지 않겠습니다</label>
    </fieldset>
    {showUsageQuestion && <fieldset className="space-y-2 rounded-md border border-border p-4" data-org-usage-step>
      <legend className="px-1 font-medium">어떻게 쓰시나요?</legend>
      <label className="flex items-center gap-2 text-sm"><input type="radio" name="usageType" value="personal"
        checked={usageChoice === 'personal'} onChange={() => setUsageChoice('personal')} />개인</label>
      <label className="flex items-center gap-2 text-sm"><input type="radio" name="usageType" value="org-code"
        checked={usageChoice === 'org-code'} onChange={() => setUsageChoice('org-code')} />회사 (기업 코드 있음)</label>
      <label className="flex items-center gap-2 text-sm"><input type="radio" name="usageType" value="org-request"
        checked={usageChoice === 'org-request'} onChange={() => setUsageChoice('org-request')} />회사 (코드 없음 · 기업 공간 신청)</label>
      {usageChoice === 'org-code' && <div className="space-y-2 pt-2">
        <input type="text" name="orgCode" aria-label="기업 코드 입력" placeholder="기업 코드 입력"
          value={orgCodeInput} onChange={event => setOrgCodeInput(event.target.value)}
          className="w-full rounded border border-border bg-background px-3 py-2 text-sm" />
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="orgVisibilityConsent" checked={orgVisibilityConsented}
            onChange={event => setOrgVisibilityConsented(event.target.checked)} />
          <span>{ORG_ADMIN_VISIBILITY_NOTICE}</span>
        </label>
      </div>}
      {usageChoice === 'org-request' && <div className="space-y-2 pt-2">
        <p className="text-sm text-muted-foreground">개인 계정으로 가입을 마친 뒤 기업 공간 개설 요청이 접수됩니다.</p>
        <input type="text" name="companyName" aria-label="회사명" placeholder="회사명"
          value={companyName} onChange={event => setCompanyName(event.target.value)}
          className="w-full rounded border border-border bg-background px-3 py-2 text-sm" />
        <input type="text" name="contactNote" aria-label="연락처 또는 메모" placeholder="연락처 또는 메모 (선택)"
          value={contactNote} onChange={event => setContactNote(event.target.value)}
          className="w-full rounded border border-border bg-background px-3 py-2 text-sm" />
      </div>}
    </fieldset>}
    <button type="button" disabled={!consented || !newsletterChoice || orgMissing.length > 0 || !intent || busy} onClick={() => void start()}
      aria-describedby={showMissing ? 'signup-missing' : undefined}
      className="rounded-md bg-primary px-4 py-3 text-primary-foreground disabled:opacity-50">
      {busy ? 'Google 로그인으로 이동 중…' : 'Google로 가입하고 시작'}
    </button>
    {showMissing && <p id="signup-missing" role="status" className="text-sm text-muted-foreground">
      시작 전에 남은 항목: {missing.join(' · ')}</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </main>;
}
