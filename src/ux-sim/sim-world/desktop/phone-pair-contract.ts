/** PHONE-PAIR-E2E-RELAY adoption spike. A synthetic scan carries the QR payload verbatim. */
export interface PhonePairQr {
  readonly version: 1;
  readonly daemonPublicKey: string;
}

export interface PhonePairObservation {
  readonly mode: 'protected';
  readonly desktopReceived: string;
  readonly phoneReceived: string;
  readonly relaySawPlaintext: boolean;
  readonly wrongDesktopKeyRejected: boolean;
}

export type ExercisePhonePair = (input: {
  readonly phoneMessage: string;
  readonly desktopMessage: string;
}) => Promise<PhonePairObservation>;
