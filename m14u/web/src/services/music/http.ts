import { fail, ok, type Kind, type Entities, type Page, type ErrorCode, type Provider, type Result, type Total, type Warning } from './domain';
import { withDeadline } from './deadline';
import { count, normalizeEntity, row, text } from './normalize';
import type { MusicOrigin, MusicTransport, Query } from './ports';

const MAX_TOKEN = 15_000;

export interface HttpProviderOptions {
  origins: readonly [MusicOrigin, ...MusicOrigin[]];
  transport: MusicTransport;
  attemptTimeoutMs?: number;
}

interface SourcePage {
  items: unknown[];
  total: Total | null;
  completeness: Page<unknown>['completeness'];
  token: string | null;
  rowsOmitted?: boolean;
}

interface Cursor {
  raw: string;
  origin: string;
}

function readCursor(value: string): Cursor | null {
  if (value.length > 20_000) return null;
  try {
    const cursor = row(JSON.parse(value));
    if (cursor.v === 1 && typeof cursor.origin === 'string' && typeof cursor.raw === 'string' &&
        cursor.raw.length > 0 && cursor.raw.length <= MAX_TOKEN) {
      return { raw: cursor.raw, origin: cursor.origin };
    }
  } catch {
    return null;
  }
  return null;
}

function statusError(status: number): ErrorCode {
  if (status === 429) return 'rate-limited';
  if (status === 404) return 'not-found';
  if (status === 400 || status === 422) return 'invalid-input';
  if (status === 408 || status === 504) return 'timeout';
  return 'unavailable';
}

export function createHttpProvider({ origins, transport, attemptTimeoutMs = 3_500 }: HttpProviderOptions) {
  return async function get<T>(
    path: string,
    query: Query,
    signal: AbortSignal,
    parse: (payload: unknown, scope: string, token?: string) => Result<T>,
    cursor?: string,
    cursorQuery?: (raw: string) => Query | null,
  ): Promise<Result<T>> {
    const continuation = cursor === undefined ? null : readCursor(cursor);
    if (cursor !== undefined && !continuation) return fail('invalid-input', 'Invalid music cursor');
    for (const [index, origin] of origins.entries()) {
      signal.throwIfAborted();
      const scope = origin(path, query);
      if (continuation && continuation.origin !== scope) continue;
      const nextQuery = continuation ? cursorQuery?.(continuation.raw) : query;
      if (!nextQuery) return fail('invalid-input', 'Invalid continuation parameters');
      const result = await withDeadline(signal, attemptTimeoutMs, async attemptSignal => {
        const response = await transport(origin(path, nextQuery), attemptSignal);
        attemptSignal.throwIfAborted();
        if (response.status < 200 || response.status >= 300) {
          const missingRoute = response.status === 404 && /^not found$/i.test(
            String(row(response.body).message ?? row(response.body).error ?? ''),
          );
          return fail<T>(missingRoute ? 'unsupported' : statusError(response.status), 'Music origin rejected the request', {
            status: response.status,
            ...(response.retryAfter ? { retryAfter: response.retryAfter } : {}),
          });
        }
        return parse(response.body, scope, continuation?.raw);
      });
      signal.throwIfAborted();
      if (result.ok) {
        return index > 0 && !continuation ? ok(result.data, ['origin-fallback', ...result.warnings]) : result;
      }
      const status = result.error.status;
      const retry = status === 403 || status === 408 || status === 429 || (status !== undefined && status >= 500) ||
        (status === 404 && result.error.code === 'unsupported') ||
        ['invalid-response', 'unavailable', 'timeout'].includes(result.error.code);
      if (continuation || index === origins.length - 1 || !retry) return result;
    }
    return fail('invalid-input', 'Cursor does not match this music request or origin');
  };
}

export function providerTotal(value: unknown): Total | null {
  const total = row(value);
  const amount = count(total.value);
  return amount !== null && (total.accuracy === 'exact' || total.accuracy === 'estimated') && total.scope === 'provider'
    ? { value: amount, accuracy: total.accuracy, scope: total.scope } : null;
}

export function youtubePage(payload: unknown): SourcePage | null {
  const data = row(payload);
  if (!Array.isArray(data.items) || (data.nextCursor !== null && typeof data.nextCursor !== 'string') ||
      (data.completeness !== 'complete' && data.completeness !== 'partial' && data.completeness !== 'unknown')) return null;
  return { items: data.items, total: providerTotal(data.total), token: data.nextCursor, completeness: data.completeness,
    rowsOmitted: data.rowsOmitted === true };
}

export function normalizePage<K extends Kind>(
  provider: Provider, kind: K, source: SourcePage, scope: string, previous?: string,
  { decode = false, preserveOccurrences = false }: { decode?: boolean; preserveOccurrences?: boolean } = {},
): Result<Page<Entities[K]>> {
  const seen = new Set<string>();
  const warnings: Warning[] = [];
  const items = source.items.flatMap(raw => {
    const item = normalizeEntity(provider, kind, raw, decode);
    if (!item || (!preserveOccurrences && seen.has(item.ref.id))) return [];
    seen.add(item.ref.id);
    return [item];
  });
  if (source.items.length > 0 && items.length === 0) {
    return fail('invalid-response', 'Music page contains no valid entities');
  }
  if (source.rowsOmitted || source.items.length !== items.length) warnings.push('rows-omitted');
  const stalled = source.token !== null && (!source.token || source.token.length > MAX_TOKEN || source.token === previous);
  if (stalled) warnings.push('pagination-stalled');
  const nextCursor = source.token && !stalled ? JSON.stringify({ v: 1, origin: scope, raw: source.token }) : null;
  return ok({
    items,
    pageCount: items.length,
    nextCursor,
    total: source.total,
    completeness: nextCursor ? 'partial' : stalled ? 'unknown' : source.completeness,
  }, warnings);
}

export function unpaged(items: unknown[]): SourcePage {
  return { items, total: null, completeness: 'unknown', token: null };
}

export function parseSuggestions(payload: unknown): Result<string[]> {
  if (!Array.isArray(payload)) return fail('invalid-response', 'Invalid music suggestions response');
  const items = payload.flatMap(item => text(item) ?? []);
  return payload.length && !items.length ? fail('invalid-response', 'Music suggestions contain no valid rows') : ok(items);
}
