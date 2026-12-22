/** The env this test process started with, taken before the preload changes anything (Bun's own default for a child without `env`). */
export const BIRTH_ENV: Readonly<Record<string, string | undefined>> = { ...process.env };
