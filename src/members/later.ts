/** A value that is here now, or comes from a database that has to be asked. */
export type Later<T> = T | Promise<T>;
