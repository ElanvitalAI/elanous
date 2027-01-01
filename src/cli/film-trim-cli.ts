/**
 * `eln film-trim <file>` (MOTION-TRIMS-TALK-BY-WORDS) — the same road as in the chat, from a terminal. Without --yes it only shows the table
 * of the places it would cut; with --yes it makes the new film. Nothing is asked here and the listening model is fetched only when told.
 */
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Command } from 'commander';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { downloadSize, listenTo, makeFilm, openFilm, subtitleWay, TrimProblem, type TrimDeps } from '../video-pipeline/recipes/talk-trim.js';
import { chosenRows, planTrim, problemText, sayTrim, tableText, talkTrimPolicy, type Lang } from '../video-pipeline/recipes/talk-trim-plan.js';

export interface FilmTrimCliOptions { readonly yes?: boolean; readonly leaveOut?: string; readonly also?: string; readonly subtitles?: boolean; readonly cut?: boolean; readonly language?: string; readonly fetchModel?: boolean; readonly json?: boolean }
const list = (text = ''): number[] => (text.match(/\d+/gu) ?? []).map(Number);

export async function filmTrimCommand(file: string, options: FilmTrimCliOptions, out: (line: string) => void = (line) => process.stdout.write(`${line}\n`), more: Partial<TrimDeps> = {}): Promise<number> {
  const lang: Lang = /^ko/iu.test(process.env.LC_ALL || process.env.LANG || Intl.DateTimeFormat().resolvedOptions().locale) ? 'ko' : 'en';
  const path = /^~[\\/]/u.test(file) ? join(homedir(), file.slice(2)) : resolve(file);
  const deps: TrimDeps = { shelf: join(effectiveInstanceRoot(), 'film-words'), ...more };
  try {
    const film = await openFilm(path, deps);
    const heard = await listenTo(film, deps, { ...(options.language ? { language: options.language } : {}), ...(options.fetchModel ? { fetchModel: true } : {}) });
    const full = planTrim(heard.words, heard.quiet, film.clock, heard.language), plan = options.cut === false ? { ...full, rows: [], stuck: 0, more: 0 } : full;
    const subtitles = options.subtitles === false ? 'none' : await subtitleWay(deps), chosen = chosenRows(plan, list(options.leaveOut), list(options.also));
    const table = tableText(plan, film.clock, film.name, lang, subtitles, chosen);
    if (!options.yes) { out(options.json ? JSON.stringify({ state: 'table', rows: plan.rows, chosen: chosen.map((row) => row.n), heardBefore: heard.kept }) : `${table}\n\n--yes  --leave-out 2,5  --also 7`); return 0; }
    const made = await makeFilm(film, plan, chosen, { subtitles, mark: sayTrim(lang, 'file_mark') }, deps);
    out(options.json ? JSON.stringify({ state: 'made', file: made.path, seconds: made.seconds, was: film.clock.seconds, pieces: made.pieces, cues: made.cues, subtitles }) : `${table}\n\n${sayTrim(lang, 'done', { path: made.path })}`);
    return 0;
  } catch (error) {
    if (!(error instanceof TrimProblem)) throw error;
    const tool = error.problem === 'no-ffmpeg' ? 'ffmpeg' : 'whisper', install = talkTrimPolicy.install[tool][process.platform] ?? talkTrimPolicy.install[tool].linux!;
    const text = problemText(lang, error.problem, { path, install, size: downloadSize() });
    out(options.json ? JSON.stringify({ state: 'nothing-made', problem: error.problem, say: text, detail: error.detail }) : `${text}${error.problem === 'no-model' ? '  (--fetch-model)' : ''}`);
    return 1;
  }
}

export function registerFilmTrimCommands(program: Command): void {
  program.command('film-trim <file>')
    .description('Shorten a film in which somebody talks: shows the fillers, long silences and repeated starts it would cut; --yes makes a new film with subtitles')
    .option('--yes', 'make the new film with the ticked places cut')
    .option('--leave-out <numbers>', 'rows of the table that stay, for example 2,5')
    .option('--also <numbers>', 'offered rows that are cut as well')
    .option('--no-subtitles', 'no subtitles')
    .option('--no-cut', 'only subtitles')
    .option('--language <code>', 'the language spoken in the film (ko, en)')
    .option('--fetch-model', 'fetch the free listening model once when none is on this computer')
    .option('--json', 'machine-readable answer')
    .action(async (file: string, options: FilmTrimCliOptions) => { process.exitCode = await filmTrimCommand(file, options); });
}
