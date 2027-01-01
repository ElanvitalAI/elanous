/** What the microphone is doing, and the same press its button makes. */
export interface DictationWatch { readonly active: boolean; readonly busy: boolean; readonly failed: boolean; readonly press: () => void }

export interface KoreanDictationProps {
  /** Told at every change, for a place that starts and ends dictation with a press of its own. */
  watch?: (state: DictationWatch) => void;
  disabled?: boolean;
  /** Snapshot context at the start of a recording, before any transcript arrives. */
  onStart?: () => void;
  label?: string;
  /** Language for on-device recognition; defaults to Korean for chat dictation. */
  language?: string;
  /** Receives recognized text for the editable draft. */
  onTranscript: (text: string) => void;
}
