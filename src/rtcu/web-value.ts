export interface WebValue { value: string; quote: string; url: string; readAt: string }

/** Compare only equivalent URL spellings, never a redirected destination. */
export function sameWebAddress(a: string, b: string): boolean {
  try { return new URL(a).href === new URL(b).href; } catch { return false; }
}

/** Return exactly one address explicitly present in the request. */
export function askedAddress(say: string): string | null {
  const addresses = say.match(/https?:\/\/[^\s<>"']+/gi) ?? [];
  if (addresses.length !== 1) return null;
  const address = addresses[0].replace(/[.,!?;:]+$/, '');
  try {
    const parsed = new URL(address);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password ? address : null;
  } catch { return null; }
}

export async function readWebValue(
  input: { say: string; url: string },
  ports: { pageText(url: string): Promise<{ url: string; text: string } | { error: string }>; pick(say: string, text: string): Promise<string> },
  now: () => Date,
): Promise<{ ok: true; web: WebValue } | { ok: false; why: string }> {
  if (askedAddress(input.say) !== input.url) return { ok: false, why: 'The request must contain exactly one web address.' };
  try {
    const page = await ports.pageText(input.url);
    if ('error' in page) return { ok: false, why: page.error || 'The page could not be read.' };
    if (!sameWebAddress(page.url, input.url)) return { ok: false, why: 'The page address changed.' };
    if (!page.text.trim()) return { ok: false, why: 'The page has no readable text.' };
    const quote = (await ports.pick(input.say, page.text)).trim();
    if (!quote || /^(?:unknown|not found|unavailable|n\/a)$/i.test(quote) || !page.text.includes(quote)) return { ok: false, why: 'The requested value was not found on the page.' };
    // Page text cannot introduce a spreadsheet formula or command.
    if (/^[=+@]/.test(quote) || (/^-/.test(quote) && !/^-\d[\d,]*(?:\.\d+)?$/.test(quote))) return { ok: false, why: 'The value cannot be safely put in a table.' };
    const numeric = quote.replace(/,/g, '');
    // Normalize without floating-point rounding (a long decimal must not change its value).
    const value = /^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(quote) && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(numeric)
      ? numeric.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') : quote;
    return { ok: true, web: { value, quote, url: page.url, readAt: now().toISOString() } };
  } catch { return { ok: false, why: 'The page could not be read.' }; }
}
