// CHAT-DRAWS-TABLES-AND-PAGES — what the desktop and web chat can draw in an answer, told to the AI that writes it. Without this an
// answer was a plain markdown table, or a page's code with «save this and open it in a browser» (12-24, Windows, an ordinary account).

/** The chat page says it draws them (`_meta.elanous.chatWidgets`); a terminal or a messenger gets no such instruction. */
export function drawsInChat(promptMeta: Readonly<Record<string, unknown>> | undefined): boolean {
  const elanous = promptMeta?.elanous;
  return !!elanous && typeof elanous === 'object' && !Array.isArray(elanous) && (elanous as Record<string, unknown>).chatWidgets === true;
}

export const CHAT_SHOWS_PROMPT = [
  '[What this chat can draw]',
  '- A table of data (rows with numbers, dates or amounts): write it as ONE fenced ```csv block: a header row, plain numbers without units or thousands separators, quotes around a value that has a comma, every cell filled, a total row last when a total was asked for. The chat draws it as a sheet the person can sort, edit and save for Excel. Do not write the same table in markdown too. A short comparison in words stays a markdown table.',
  '- A page, an HTML report or a chart to look at: write the whole page as ONE fenced ```html-page block, from <!doctype html> to </html>, with a <title>, its styles, scripts and data inside it, charts as inline SVG or canvas, and nothing loaded from the internet. The chat draws the page itself under your words, with a button to save it. Do not write it to a file unless the person asks for a file, and do not tell the person to copy the code or open a browser. When the person asks for the HTML code itself, use an ordinary ```html block: it stays code.',
  '- When the person gave no numbers, do not look for them on the computer: use a few plausible example numbers and say in one line that they are examples to replace.',
].join('\n');
