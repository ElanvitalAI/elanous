// CHAT-TABLE-FOR-PEOPLE — cells picked with the mouse are copied as they were written, without the separators that were added for reading.

/** The picked cells, tabs between them and a line for each row. A cell that shows another text than was written carries what was written in
 *  `data-written` on the part that shows it. null = nothing of the kind is picked, so the browser copies as always. */
export function pickedAsWritten(range: Range, table: Element): string | null {
  let changed = false;
  const lines: string[] = [];
  for (const row of table.querySelectorAll('tr')) {
    const cells: string[] = [];
    for (const cell of row.querySelectorAll('td, th')) {
      if (!range.intersectsNode(cell)) continue;
      const all = cell.ownerDocument.createRange();
      all.selectNodeContents(cell);
      const part = all.cloneRange();
      if (part.comparePoint(range.startContainer, range.startOffset) >= 0) part.setStart(range.startContainer, range.startOffset);
      if (part.comparePoint(range.endContainer, range.endOffset) <= 0) part.setEnd(range.endContainer, range.endOffset);
      let text = part.toString();
      const whole = all.toString(), shown = cell.querySelector('[data-written]'), written = shown?.getAttribute('data-written');
      // The pick only touches its edge. A cell that shows nothing for its 0 is in the pick when the place of the 0 is.
      if (!text && (whole || (shown && !range.isPointInRange(shown, 0)))) continue;
      // A piece of a number stays the piece the person sees.
      if (written != null && text === whole) { text = written; changed = true; }
      cells.push(text);
    }
    if (cells.length) lines.push(cells.join('\t'));
  }
  return changed ? lines.join('\n') : null;
}
