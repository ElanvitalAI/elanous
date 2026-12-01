// PERSON-UTTERANCE-FOLD (대표 12-01 09:5x «긴 발화 접기 = 최소 5줄 보이고 나머지 생략»): a person's long utterance — a typed
// turn, a paste, a line that joined a running turn, a line waiting in the queue — shows its first lines as written and
// one «… +N줄» line for the rest. Display only: the model, the ledger row and the queue keep the whole text.
//
// 세 얼굴: 관측 = the «… +N줄» line itself (the hidden count is on screen) · 인지 = logical lines (newlines), never
// wrapped rows · 수복 = the full text stays in the row (log view: open the row · queue: ↑ panel → v).

/** How many of a person's lines stay visible before the rest folds. */
export const PERSON_FOLD_KEEP_LINES = 5;

/** The visible lines of a person's utterance and the line that stands for the rest (null when nothing folds). */
export function foldPersonLines(text: string, keep: number = PERSON_FOLD_KEEP_LINES): { lines: string[]; more: string | null } {
  const parts = text.split('\n');
  // A single hidden line folds nothing worth a marker — show it.
  if (parts.length <= keep + 1) return { lines: parts, more: null };
  return { lines: parts.slice(0, keep), more: `… +${parts.length - keep}줄` };
}
