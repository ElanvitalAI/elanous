// WIN-POWERSHELL-ONE-QUOTE — a path or name of the person's computer inside PowerShell source.
// PowerShell ends a text in single quotes at five signs, not at one: ' ‘ ’ ‚ ‛. A folder called «Kim’s PC» ended it in the middle, and what stood after it
// was read as PowerShell, in two places behind the administrator's yes.

/** The text as one PowerShell word. A control sign or a line break belongs in no name: it is refused, not written. */
export function psQuote(text: string): string {
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(text)) throw new Error('A name with a control sign or a line break is not put into PowerShell.');
  return `'${text.replace(/['‘’‚‛]/gu, '$&$&')}'`;
}

/** The same in signs that every code page has: a profile that 5.1 reads in the code page of the PC. */
export const psQuoteAscii = (text: string): string =>
  psQuote(text).replace(/([‘’‚‛])\1|[^\x00-\x7f]/g, (sign) => `' + [char]${sign.charCodeAt(0)} + '`);
