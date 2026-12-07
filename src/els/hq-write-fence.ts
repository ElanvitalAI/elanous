import { readHqLease } from '../hq/hq.js';

type LeaseView = ReturnType<typeof readHqLease>;

/** Checks a synchronous authoritative lease immediately before mutation; asynchronous lookups fail closed. The write is not atomic with lease transfer. */
export function createHqWriteFence(options: {
  holder: string;
  generation: number;
  readLease?: () => LeaseView | Promise<LeaseView>;
}) {
  return async <T>(mutation: () => T | Promise<T>): Promise<T> => {
    let view: LeaseView;
    try {
      const result = (options.readLease ?? readHqLease)();
      if (result && typeof (result as Promise<LeaseView>).then === 'function') {
        void Promise.resolve(result).catch(() => {});
        throw new Error('Asynchronous lease lookups cannot establish ownership at mutation entry');
      }
      view = result as LeaseView;
    } catch {
      throw new Error('HQ lease ownership could not be verified');
    }
    const record = view?.record;
    if (!options.holder || !Number.isSafeInteger(options.generation) || options.generation < 1
      || !record || record.holder !== options.holder || record.generation !== options.generation
      || !Number.isFinite(record.renewedAt) || record.renewedAt <= 0
      || !Number.isFinite(record.ttlSeconds) || record.ttlSeconds <= 0 || view.expired !== false) {
      throw new Error('HQ lease ownership could not be verified');
    }
    return mutation();
  };
}
