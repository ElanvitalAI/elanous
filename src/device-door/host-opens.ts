export type HostSetupDecision = 'yes' | 'no';
export type HostSetupState =
  | { kind: 'idle' }
  | { kind: 'waiting'; until: number }
  | { kind: 'approved' }
  | { kind: 'resting'; until: number };

export class HostSetupGate {
  private state: HostSetupState = { kind: 'idle' };

  get snapshot(): HostSetupState { return this.state; }

  static holdSeconds(connected: boolean): 3 | 10 {
    return connected ? 3 : 10;
  }

  request(now: number): boolean {
    this.expire(now);
    if (this.state.kind !== 'idle') return false;
    // not-policy: 20 seconds is the contract's approval window.
    this.state = { kind: 'waiting', until: now + 20_000 };
    return true;
  }

  decide(decision: HostSetupDecision, now: number): boolean {
    this.expire(now);
    if (this.state.kind !== 'waiting' || now > this.state.until) return false;
    if (decision === 'yes') {
      this.state = { kind: 'approved' };
      return true;
    }
    // not-policy: one minute is the contract's denial rest.
    this.state = { kind: 'resting', until: now + 60_000 };
    return false;
  }

  expire(now: number): void {
    if ((this.state.kind === 'waiting' || this.state.kind === 'resting') && now >= this.state.until) {
      this.state = { kind: 'idle' };
    }
  }

  consumeApproval(): boolean {
    if (this.state.kind !== 'approved') return false;
    this.state = { kind: 'idle' };
    return true;
  }

  canOpenImmediately(connected: boolean): boolean {
    return !connected || this.state.kind === 'approved';
  }
}
