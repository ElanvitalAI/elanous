export interface KoreanDictationProps {
  disabled?: boolean;
  /** Receives recognized text for the editable draft. */
  onTranscript: (text: string) => void;
}
