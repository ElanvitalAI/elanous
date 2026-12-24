// Its own file: the trigger tick only needs the name, and must not load the model catalog for it.
/** A launcher's word for one body: `0` = it was given a subscription, so it never starts spending, whatever the switch says. It can only
 *  close the door; a body given a paid model is not marked and pays as chosen. */
export const PAID_FALLBACK_ENV = 'ELANOUS_PAID_FALLBACK';
