import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeInquiry } from '../../../kit/inquiry/normalize.js';
import type { SimWorldScenario } from '../types.js';

const contact = { name: 'Fictional Visitor', email: 'visitor@gmail.com', phone: '+1 (202) 555-0142' };
export const submission = { ...contact, company: 'Synthetic Works', interest: 'AX', task: 'Plan a document workflow',
  message: `Call ${contact.name} at ${contact.email} or 202-555-0142.`, source: 'homepage' };
export const noContact = (text: string): boolean => [...Object.values(contact), '202-555-0142'].every(value => !text.includes(value));

export function inquiryNormalizePrivacy() {
  const root = mkdtempSync(join(tmpdir(), 'inquiry-privacy-'));
  try {
    const run = normalizeInquiry(submission, root);
    const mission = readFileSync(join(root, 'mission.txt'), 'utf8');
    const isPrivate = (statSync(join(root, 'contact.private.json')).mode & 0o777) === 0o600;
    const privateMatches = JSON.stringify(JSON.parse(readFileSync(join(root, 'contact.private.json'), 'utf8'))) === JSON.stringify(contact);
    const safe = noContact(mission + readFileSync(join(root, 'inquiry.public.json'), 'utf8'));
    const schedule = '2026-12-07 미팅 희망, 2026.12.07, 2026/12/07, 12월 07일, 123-45-67890';
    const mobile = ['010', '1234', '5678'].join('-');
    const signedMessage = normalizeInquiry({ ...submission, task: 'Prepare for fIcTiOnAl', source: 'Visitor', interest: 'Fictional',
      message: `${schedule}; ${mobile} — Visitor` }, root).inquiry.message;
    const publicOutputs = readFileSync(join(root, 'inquiry.public.json'), 'utf8') + readFileSync(join(root, 'mission.txt'), 'utf8');
    const signedContactOccurrences = [...publicOutputs.matchAll(new RegExp(`fictional|visitor|${mobile}`, 'giu'))].length;
    const signedExpected = `${schedule}; [contact removed] — [contact removed]`;
    const signedSafe = signedContactOccurrences === 0 && signedMessage === signedExpected;
    const korean = normalizeInquiry({ ...submission, name: '이 가상인', task: '이 일정 검토 요청', message: '— 가상인' }, root);
    const koreanSafe = korean.inquiry.message === '— [contact removed]' && korean.inquiry.task === '이 일정 검토 요청';
    // a dotted spelling of the private number (Terra #43929) is masked in both public outputs
    const parts = ['010', '1234', '5678'];
    const dotted = normalizeInquiry({ ...submission, phone: parts.join('-'), message: `연락처 ${parts.join('.')}` }, root);
    const dottedPublic = readFileSync(join(root, 'inquiry.public.json'), 'utf8') + readFileSync(join(root, 'mission.txt'), 'utf8');
    const dottedSafe = dotted.inquiry.message === '연락처 [contact removed]' && !/1234/u.test(dottedPublic);
    const declined = normalizeInquiry({ ...submission, company: '' }, root);
    return { domain: run.inquiry.domain, message: run.inquiry.message, safe, signedSafe, dottedSafe, signedContactOccurrences, koreanSafe, isPrivate, privateMatches,
      oneLine: mission.trim().split('\n').length === 1, declined: declined.decision, declinedMission: readFileSync(join(root, 'mission.txt'), 'utf8') };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'INQUIRY-NORMALIZE-PRIVACY', title: 'Mask inquiry contact details and decline an unidentified company',
    async run(ctx) {
      const r = inquiryNormalizePrivacy();
      ctx.recorder.event('inquiry-normalize.end', r);
      return r.safe && r.signedSafe && r.dottedSafe && r.koreanSafe && r.isPrivate && r.privateMatches && r.oneLine && r.domain === '' && r.declined === 'decline-candidate' && !r.declinedMission
        ? { ok: true } : { ok: false, reason: 'Inquiry normalization privacy contract failed', diff: JSON.stringify(r) };
    } },
];
