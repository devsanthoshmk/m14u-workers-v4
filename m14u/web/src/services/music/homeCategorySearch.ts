import { normalizeMusicLanguage } from '@/lib/utils/musicLanguage';
import { LOCALE_OPTIONS } from '@/utils/constants';
import { fail, ok, refKey, type MusicError, type Result } from './domain';
import { withDeadline } from './deadline';
import type { PresentedEntity } from './collections';
import type { createMusicCollections } from './collections';

export type HomeCategoryItem = PresentedEntity<'playlist' | 'album' | 'song'>;
export interface HomeCategory {
  id: string;
  name: string;
  items: HomeCategoryItem[];
}

const categories = {
  moods: [
    { id: 'romance', name: 'Romance', query: 'romantic', terms: ['romance', 'romantic', 'love song', 'love songs'] },
    { id: 'workout', name: 'Workout', query: 'workout', terms: ['workout', 'workouts', 'gym'] },
  ],
  genres: [
    { id: 'pop', name: 'Pop', query: 'pop music', terms: ['pop'] },
    { id: 'hip-hop', name: 'Hip-hop', query: 'hip hop', terms: ['hip hop', 'rap'] },
  ],
} as const;

type Lane = keyof typeof categories;
const kinds = ['playlist', 'album', 'song'] as const;
const knownLanguages = LOCALE_OPTIONS.map(option => option.value);
const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const contains = (value: string, term: string) => ` ${value} `.includes(` ${term} `);
const nonMusic = /\b(?:podcasts?|interviews?|tutorials?|audiobooks?|lectures?|reactions?|sound effects?)\b/;

function relevant(item: HomeCategoryItem, terms: readonly string[], languages: string[], queryLanguage?: string) {
  const entity = item.entity;
  const title = normalize(entity.name);
  const context = normalize(entity.kind === 'song' ? entity.album?.name ?? '' : entity.description ?? '');
  if (nonMusic.test(`${title} ${context}`) ||
      !terms.some(term => contains(title, term) || contains(context, term))) return false;
  if (!languages.length) return true;

  const language = normalizeMusicLanguage(entity.language) || normalize(entity.language ?? '');
  if (language && language !== 'unknown') return languages.includes(language);
  const namedLanguages = knownLanguages.filter(label => contains(title, label));
  if (namedLanguages.length) return namedLanguages.some(label => languages.includes(label));
  return entity.ref.provider === 'youtube' && Boolean(queryLanguage);
}

type Search = ReturnType<typeof createMusicCollections>['search'];

export async function searchHomeCategories(
  search: Search, lanes: Lane[], preferences: string[], signal: AbortSignal,
): Promise<Record<Lane, Result<HomeCategory[]>>> {
  const languages = [...new Set(preferences.map(value => normalizeMusicLanguage(value) || normalize(value)).filter(Boolean))];
  const groups = [0, 1].flatMap(index => lanes.map(lane => ({ lane, category: categories[lane][index] })));
  const jobs = kinds.flatMap(kind => groups.map(group => ({ ...group, kind })));
  type Job = typeof jobs[number];
  const results = new Map<Job, HomeCategoryItem[]>();
  const failures = new Map<Job, MusicError[]>();
  const pending = new Set(jobs);

  // The second preferred language gets a search pass for categories without
  // a match. Both passes share the same deadline and concurrency limit.
  const deadline = await withDeadline(signal, 12_000, async requestSignal => {
    async function run(batch: Job[], language?: string) {
      let next = 0;
      async function worker() {
        while (!requestSignal.aborted && next < batch.length) {
          const job = batch[next++];
          const { category, kind } = job;
          const query = [language, category.query].filter(Boolean).join(' ');
          const page = await withDeadline(requestSignal, 3_000, scopedSignal =>
            search({ kind, query, limit: 12 }, { signal: scopedSignal }));
          if (requestSignal.aborted) return;
          pending.delete(job);
          if (page.ok) {
            results.set(job, page.data.items.filter(item => relevant(item, category.terms, languages, language)).slice(0, 4));
          } else {
            failures.set(job, [...(failures.get(job) ?? []), page.error]);
          }
        }
      }
      await Promise.all([worker(), worker()]);
    }

    await run(jobs, languages[0]);
    if (languages[1] && !requestSignal.aborted) {
      const hitCategories = new Set(jobs.flatMap(job => {
        const result = results.get(job);
        return result?.length ? [job.category.id] : [];
      }));
      const retryJobs = jobs.filter(job => !hitCategories.has(job.category.id));
      retryJobs.forEach(job => pending.add(job));
      await run(retryJobs, languages[1]);
    }
    return ok(undefined);
  });

  function laneResult(lane: Lane): Result<HomeCategory[]> {
    if (signal.aborted) return fail('cancelled', 'Home categories cancelled');
    const errors: MusicError[] = [];
    const found = groups.filter(group => group.lane === lane).flatMap(({ category }) => {
      const seen = new Set<string>();
      const items = jobs.flatMap(job => {
        if (job.lane !== lane || job.category.id !== category.id) return [];
        errors.push(...(failures.get(job) ?? []));
        return (results.get(job) ?? []).filter(item => {
          const key = refKey(item.entity.ref);
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
      });
      return items.length ? [{ id: category.id, name: category.name, items }] : [];
    });
    if (!deadline.ok && [...pending].some(job => job.lane === lane)) errors.push(deadline.error);
    const error = errors.find(failure => failure.code !== 'unsupported') ?? errors[0];
    return found.length || !error ? ok(found) : { ok: false, error };
  }

  return { moods: laneResult('moods'), genres: laneResult('genres') };
}
