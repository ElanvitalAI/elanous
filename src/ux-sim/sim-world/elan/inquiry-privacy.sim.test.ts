import { expect, test } from 'bun:test';
import { inquiryNormalizePrivacy } from './inquiry-privacy.js';

test('INQUIRY-NORMALIZE-PRIVACY masks contact, protects the private file, and writes no mission for a decline', () => {
  expect(inquiryNormalizePrivacy()).toEqual({ domain: '', message: 'Call [contact removed] at [contact removed] or [contact removed].',
    safe: true, signedSafe: true, dottedSafe: true, signedContactOccurrences: 0, koreanSafe: true, isPrivate: true, privateMatches: true, oneLine: true, declined: 'decline-candidate', declinedMission: '' });
});
