import { expect, test } from 'bun:test';
import { isPublicAddress, resolvePublicAddress } from './kr-docs-download.js';

test('only public IP addresses may be used by the download network boundary', () => {
  for (const address of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '192.168.1.1', '::1', 'fd00::1', '::ffff:127.0.0.1', 'not-an-ip']) {
    expect(isPublicAddress(address)).toBe(false);
  }
  for (const address of ['1.1.1.1', '2606:4700:4700::1111']) {
    expect(isPublicAddress(address)).toBe(true);
  }
});

test('resolving a public name rejects a later private answer and mixed DNS answers', async () => {
  const signal = new AbortController().signal;
  const publicAnswer = async () => [{ address: '1.1.1.1', family: 4 }];
  const privateAnswer = async () => [{ address: '127.0.0.1', family: 4 }];
  const mixedAnswer = async () => [...await publicAnswer(), ...await privateAnswer()];
  expect(await resolvePublicAddress('example.com', signal, publicAnswer)).toBe('1.1.1.1');
  await expect(resolvePublicAddress('example.com', signal, privateAnswer)).rejects.toThrow('public network address');
  await expect(resolvePublicAddress('example.com', signal, mixedAnswer)).rejects.toThrow('public network address');
  await expect(resolvePublicAddress('169.254.169.254', signal, publicAnswer)).rejects.toThrow('public network address');
});
