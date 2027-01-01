// LIVE-EYES-MEMBER-CREDITS — atomic per-minute reservation and settlement for authenticated member credit accounts.
// Stores balances in integer micro-USD (1e-6 USD) to avoid floating-point drift across reservations and refunds.

const MICRO = 1_000_000;
const toMicro = (usd: number): number => (Number.isFinite(usd) && usd > 0 ? Math.round(usd * MICRO) : 0);
const fromMicro = (micro: number): number => Number((micro / MICRO).toFixed(6));

export interface MemberCreditReserveResult {
  readonly ok: boolean;
  readonly reservedUsd: number;
  readonly remainingUsd: number;
}

export interface MemberCreditSettleResult {
  readonly chargedUsd: number;
  readonly returnedUsd: number;
  readonly remainingUsd: number;
}

export interface MemberCreditAccount {
  balanceOf(memberId: string): number;
  heldOf(memberId: string): number;
  reserveMinute(memberId: string, talkId: string, minuteIndex: number, amountUsd: number): MemberCreditReserveResult;
  settleTalk(memberId: string, talkId: string, actualUsedUsd: number): MemberCreditSettleResult;
}

interface MemberWallet {
  availableMicro: number;
  holdsByTalk: Map<string, { reservedMicro: number; minutes: Set<number> }>;
}

/**
 * In-memory atomic member credit ledger.
 * Each reservation checks and deducts from `availableMicro` synchronously without an await gap,
 * preventing two concurrent talks from spending the last remaining credits.
 */
export function createMemberCreditLedger(initialBalancesUsd: Readonly<Record<string, number>> = {}): MemberCreditAccount {
  const wallets = new Map<string, MemberWallet>();

  const walletFor = (memberId: string): MemberWallet => {
    let wallet = wallets.get(memberId);
    if (!wallet) {
      wallet = {
        availableMicro: toMicro(initialBalancesUsd[memberId] ?? 0),
        holdsByTalk: new Map(),
      };
      wallets.set(memberId, wallet);
    }
    return wallet;
  };

  return {
    balanceOf(memberId: string): number {
      return fromMicro(walletFor(memberId).availableMicro);
    },
    heldOf(memberId: string): number {
      const wallet = walletFor(memberId);
      let held = 0;
      for (const hold of wallet.holdsByTalk.values()) held += hold.reservedMicro;
      return fromMicro(held);
    },
    reserveMinute(memberId: string, talkId: string, minuteIndex: number, amountUsd: number): MemberCreditReserveResult {
      const id = memberId.trim();
      const amountMicro = toMicro(amountUsd);
      if (!id || !talkId || amountMicro <= 0) {
        return { ok: false, reservedUsd: 0, remainingUsd: id ? this.balanceOf(id) : 0 };
      }
      const wallet = walletFor(id);
      let hold = wallet.holdsByTalk.get(talkId);
      if (hold?.minutes.has(minuteIndex)) {
        return { ok: true, reservedUsd: fromMicro(hold.reservedMicro), remainingUsd: fromMicro(wallet.availableMicro) };
      }
      if (wallet.availableMicro < amountMicro) {
        return { ok: false, reservedUsd: hold ? fromMicro(hold.reservedMicro) : 0, remainingUsd: fromMicro(wallet.availableMicro) };
      }
      wallet.availableMicro -= amountMicro;
      if (!hold) {
        hold = { reservedMicro: 0, minutes: new Set() };
        wallet.holdsByTalk.set(talkId, hold);
      }
      hold.reservedMicro += amountMicro;
      hold.minutes.add(minuteIndex);
      return { ok: true, reservedUsd: fromMicro(hold.reservedMicro), remainingUsd: fromMicro(wallet.availableMicro) };
    },
    settleTalk(memberId: string, talkId: string, actualUsedUsd: number): MemberCreditSettleResult {
      const id = memberId.trim();
      const wallet = walletFor(id);
      const hold = wallet.holdsByTalk.get(talkId);
      if (!hold) {
        return { chargedUsd: 0, returnedUsd: 0, remainingUsd: fromMicro(wallet.availableMicro) };
      }
      wallet.holdsByTalk.delete(talkId);
      const usedMicro = Math.min(hold.reservedMicro, Math.max(0, toMicro(actualUsedUsd)));
      const returnedMicro = hold.reservedMicro - usedMicro;
      wallet.availableMicro += returnedMicro;
      return {
        chargedUsd: fromMicro(usedMicro),
        returnedUsd: fromMicro(returnedMicro),
        remainingUsd: fromMicro(wallet.availableMicro),
      };
    },
  };
}
