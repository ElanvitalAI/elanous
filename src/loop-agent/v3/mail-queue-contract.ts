// Only the environment fields read by the queue; deliberately independent of application types.
export interface MailQueueEnv {
  readonly stateRoot: string;
  readonly card: { readonly id: string; readonly address: string };
}
