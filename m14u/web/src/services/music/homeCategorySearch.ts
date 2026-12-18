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

function relevant(item: HomeCategoryItem, terms: readonly string[], languages: string[]) {
  const entity = item.entity;
  const title = normalize(entity.name);
  const context = normalize(entity.kind === 'song' ? entity.album?.name ?? '' : entity.description ?? '');
  if (nonMusic.test(`${title} ${context}`) ||
      !terms.some(term => contains(title, term) || contains(context, term))) return false;
  if (!languages.length) return true;

  const language = normalizeMusicLanguage(entity.language) || normalize(entity.language ?? '');
  if (language && language !== 'unknown') return languages.includes(language);
  const namedLanguages = knownLanguages.filter(label => contains(title, label));
  return namedLanguages.some(label => languages.includes(label));
}

type Search = ReturnType<typeof createMusicCollections>['search'];

export async function searchHomeCategories(
  search: Search, lanes: Lane[], preferences: string[], signal: AbortSignal,
): Promise<Record<Lane, Result<HomeCategory[]>>> {
  const languages = [...new Set(preferences.map(value => normalizeMusicLanguage(value) || normalize(value)).filter(Boolean))];
  const groups = [0, 1].flatMap(index => lanes.map(lane => ({ lane, category: categories[lane][index] })));
  const jobs = kinds.flatMap(kind => groups.map(group => ({ ...group, kind })));
  type Job = typeof jobs[number];
  const results = new Map<Job, Result<HomeCategoryItem[]>>();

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
          if (!requestSignal.aborted) {
            results.set(job, page.ok
              ? ok(page.data.items.filter(item => relevant(item, category.terms, languages)).slice(0, 4), page.warnings)
              : page);
          }
        }
      }
      await Promise.all([worker(), worker()]);
    }

    await run(jobs, languages[0]);
    if (languages[1] && !requestSignal.aborted) {
      const hitCategories = new Set(jobs.flatMap(job => {
        const result = results.get(job);
        return result?.ok && result.data.length ? [job.category.id] : [];
      }));
      await run(jobs.filter(job => !hitCategories.has(job.category.id)), languages[1]);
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
        const result = results.get(job);
        if (!result) {
          if (!deadline.ok) errors.push(deadline.error);
          return [];
        }
        if (!result.ok) {
          errors.push(result.error);
          return [];
        }
        return result.data.filter(item => {
          const key = refKey(item.entity.ref);
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
      });
      return items.length ? [{ id: category.id, name: category.name, items }] : [];
    });
    const error = errors.find(failure => failure.code !== 'unsupported') ?? errors[0];
    return found.length || !error ? ok(found) : { ok: false, error };
  }

  return { moods: laneResult('moods'), genres: laneResult('genres') };
}
