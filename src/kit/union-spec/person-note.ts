import { redactSecretText } from '../../debug/secret-redaction.js';

/** Person input only. Member outputs must never be added to this run-local list. */
export interface PersonNotes {
  notes(): readonly string[];
  add(text: string): void;
}

/** A note is passive: adding one does not launch a member or grant capabilities. */
export function createPersonNotes(): PersonNotes {
  const entries: string[] = [];
  return {
    notes: () => entries.slice(),
    add(text) {
      const note = text.trim();
      if (note) entries.push(note);
    },
  };
}

/** Snapshot at a launch boundary, rather than holding a mutable list from a port. */
export function readPersonNotes(notes?: () => readonly string[]): string[] {
  return (notes?.() ?? []).map(note => redactSecretText(note).slice(0, 1200));
}
