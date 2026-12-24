export interface KoreanDictationProps {
  disabled?: boolean;
  /** Snapshot context at the start of a recording, before any transcript arrives. */
  onStart?: () => void;
  label?: string;
  /** Language for on-device recognition; defaults to Korean for chat dictation. */
  language?: string;
  /** Receives recognized text for the editable draft. */
  onTranscript: (text: string) => void;
}
