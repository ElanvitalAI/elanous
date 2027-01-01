/** The same width as app/phone-chat.css. */
export const PHONE_WIDTH_QUERY = '(max-width: 640px)';

/** Outside a drawn part: told to the AI with a message. */
export const phoneWidthNow = (): boolean =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(PHONE_WIDTH_QUERY).matches;
