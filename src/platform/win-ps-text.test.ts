import { describe, expect, test } from 'bun:test';
import { decodePowerShell, wrapForPowerShell } from './win-ps-text.js';

describe('PowerShell text', () => {
  test('decodes mixed lines independently and preserves later lines after invalid bytes', () => {
    const cp949 = Buffer.from([0xb0, 0xdf, 0xc0, 0xfb, 0xbc, 0xad]);
    const bytes = Buffer.concat([Buffer.from('견적서\n'), cp949, Buffer.from('\n'), Buffer.from([0xff, 0x0a]), Buffer.from('견적서')]);
    expect(decodePowerShell(bytes)).toBe('견적서\n견적서\n�\n견적서');
  });
  test('configures streams and 5.1 defaults', () => {
    for (const version of ['5.1', '7.4']) {
      const wrapped = wrapForPowerShell("'견적서'", version);
      expect(wrapped).toContain('[Console]::InputEncoding = $utf8');
      expect(wrapped).toContain('[Console]::OutputEncoding = $utf8');
      expect(wrapped).toContain('$OutputEncoding = $utf8');
      expect(wrapped).toContain("'견적서'");
      expect(wrapped.includes("$PSDefaultParameterValues['*:Encoding']")).toBe(version === '5.1');
    }
  });
});
