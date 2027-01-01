import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { dropNotYet, parseNotYet } from './not-yet-claims.js';

const shipped = parseNotYet((parse(readFileSync('graphs/policies/release-proof.yaml', 'utf8')) as { notes: { not_yet: unknown } }).notes.not_yet);

test('an app that is in no store is not told, and what stands beside it stays', () => {
  const chat = '- **Chat:** An answer goes on when the line drops.';
  const devices = '- **More screens:** Initial Apple Vision Pro support brings chat views, while iPad and Apple TV discover your computer.';
  const mixed = '- Upload several pictures, iPhone photos too. Elan also stands on a television.';
  const out = dropNotYet([chat, devices, mixed].join('\n'), shipped);
  expect(out.dropped).toHaveLength(2);
  expect(out.body).toContain('An answer goes on when the line drops.');
  expect(out.body).toContain('Upload several pictures, iPhone photos too.');
  expect(out.body).not.toMatch(/vision pro|ipad|apple tv|television|more screens/i);
});

test('the phone app and promises that nobody can keep are not told; what is true beside them stays', () => {
  const gone = [
    'Trigger computer scripts from customizable buttons and widgets on your phone.', 'Your phone rings once with a notification.', 'Use the new iPhone app.',
    'Share a place from your phone as a map card.', 'Enhanced checks prevent secrets from appearing in chats or logs.', 'Passwords never appear in a log.',
    'Answers stop immediately when you cancel.',
  ];
  const stay = [
    'Add several images to a design board, including photos taken on a phone.', 'Send text copied on your phone to your computer with one tap.',
    'Protect an app with a password.', 'Stopping a chat also prevents waiting messages from sending automatically.', 'Open the map beside the chat, or over it on a phone.',
    'Get remote help only after giving permission.', 'See immediate results in the browser toolbar and its buttons.',
  ];
  const out = dropNotYet([...gone, ...stay].map(line => '- ' + line).join('\n'), shipped);
  expect(out.dropped).toEqual(gone);
  expect(out.body.split('\n')).toEqual(stay.map(line => '- ' + line));
});
