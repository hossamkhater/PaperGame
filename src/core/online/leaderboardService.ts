import { computeProfileStats } from '../game/scoring';
import {
  AVATAR_SHAPE_IDS,
  type AvatarShapeId,
} from '../render/avatarShapes';
import { COLOR_IDS, type PlayerColorId } from '../render/palette';
import {
  getCairoDateString,
  type PendingDeleteEntry,
  type PlayerProfile,
} from '../storage/profileStore';
import type { ProgressState } from '../storage/progressStore';

export interface LeaderboardServiceEnv {
  url?: string;
  anonKey?: string;
}

export interface LeaderboardServiceOptions {
  env?: LeaderboardServiceEnv;
  fetchFn?: typeof fetch;
  isOnline?: () => boolean;
}

export interface SyncProfileResult {
  ok: boolean;
  skipped: boolean;
  data?: {
    ok: boolean;
    total_score: number;
    daily_score: number;
    day_date: string;
  };
  error?: string;
}

export interface FlushDeletesResult {
  skipped: boolean;
  removedProfileIds: string[];
  retainedDeletes: PendingDeleteEntry[];
}

export interface GlobalLeaderboardRow {
  profile_id: string;
  public_nickname: string;
  color_id: PlayerColorId;
  avatar_shape: AvatarShapeId;
  total_score: number;
  completed_govs: number;
  conquered_centers: number;
  total_stars: number;
  full_egypt_completed: boolean;
  full_egypt_capitals: number;
  total_attempts: number;
  updated_at: string;
}

export interface DailyLeaderboardRow {
  day_date: string;
  profile_id: string;
  daily_score: number;
  daily_govs: number;
  daily_centers: number;
  daily_stars: number;
  daily_attempts: number;
  public_nickname: string;
  color_id: PlayerColorId;
  avatar_shape: AvatarShapeId;
}

export interface FetchLeaderboardResult<T> {
  ok: boolean;
  skipped: boolean;
  rows: T[];
  error?: string;
}

interface RawDailyJoinRow {
  day_date: string;
  profile_id: string;
  daily_score: number;
  daily_govs: number;
  daily_centers: number;
  daily_stars: number;
  daily_attempts: number;
  leaderboard_players:
    | {
        public_nickname: string;
        color_id: string;
        avatar_shape: string;
      }
    | Array<{
        public_nickname: string;
        color_id: string;
        avatar_shape: string;
      }>
    | null;
}

const VALID_COLORS = new Set<string>(COLOR_IDS);
const VALID_SHAPES = new Set<string>(AVATAR_SHAPE_IDS);

function safeColorId(raw: unknown): PlayerColorId {
  return typeof raw === 'string' && VALID_COLORS.has(raw)
    ? (raw as PlayerColorId)
    : 'blue';
}

function safeAvatarShape(raw: unknown): AvatarShapeId {
  return typeof raw === 'string' && VALID_SHAPES.has(raw)
    ? (raw as AvatarShapeId)
    : 'rounded_square';
}

function readDefaultEnv(): { url: string; anonKey: string } {
  const metaEnv =
    typeof import.meta !== 'undefined' && import.meta.env
      ? (import.meta.env as { VITE_SUPABASE_URL?: string; VITE_SUPABASE_ANON_KEY?: string })
      : {};
  return {
    url: typeof metaEnv.VITE_SUPABASE_URL === 'string' ? metaEnv.VITE_SUPABASE_URL.trim().replace(/\/+$/, '') : '',
    anonKey: typeof metaEnv.VITE_SUPABASE_ANON_KEY === 'string' ? metaEnv.VITE_SUPABASE_ANON_KEY.trim() : '',
  };
}

function resolveEnv(override?: LeaderboardServiceEnv): { url: string; anonKey: string } {
  if (override) {
    return {
      url: typeof override.url === 'string' ? override.url.trim().replace(/\/+$/, '') : '',
      anonKey: typeof override.anonKey === 'string' ? override.anonKey.trim() : '',
    };
  }
  return readDefaultEnv();
}

export function isOnlineLeaderboardConfigured(overrideEnv?: LeaderboardServiceEnv): boolean {
  const { url, anonKey } = resolveEnv(overrideEnv);
  return url.length > 0 && anonKey.length > 0;
}

export function isNavigatorOnline(): boolean {
  if (typeof navigator === 'undefined') return false;
  return Boolean(navigator.onLine);
}

function buildSupabaseHeaders(anonKey: string, withJsonContentType = false): Record<string, string> {
  const headers: Record<string, string> = {
    apikey: anonKey,
    Authorization: `Bearer ${anonKey}`,
  };
  if (withJsonContentType) {
    headers['Content-Type'] = 'application/json';
  }
  return headers;
}

async function parseErrorMessage(res: Response): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return `HTTP ${res.status}`;
    try {
      const json = JSON.parse(text) as Record<string, unknown>;
      if (typeof json.message === 'string' && json.message) return json.message;
      if (typeof json.error === 'string' && json.error) return json.error;
    } catch {
      // Plain text error body
    }
    return text.slice(0, 180);
  } catch {
    return `HTTP ${res.status}`;
  }
}

/**
 * Syncs a single online-enabled profile to Supabase via hardened RPC.
 * Child's local `profile.name` is NEVER included in the payload.
 * Guarantees ZERO `fetch` calls when unconfigured, offline, or `onlineEnabled === false`.
 */
export async function syncProfileToLeaderboard(
  profile: PlayerProfile,
  progress: ProgressState,
  options: LeaderboardServiceOptions = {}
): Promise<SyncProfileResult> {
  const { url, anonKey } = resolveEnv(options.env);
  const checkOnline = options.isOnline ?? isNavigatorOnline;
  if (!url || !anonKey || !profile.onlineEnabled || !checkOnline()) {
    return { ok: false, skipped: true };
  }

  const doFetch = options.fetchFn ?? globalThis.fetch;
  if (typeof doFetch !== 'function') {
    return { ok: false, skipped: true };
  }

  const stats = computeProfileStats(progress);
  const todayCairo = getCairoDateString();
  const dailySameDay = profile.dailyStats.date === todayCairo;

  // Defensively clamp daily counters so stale/offline increments never exceed cumulative invariants
  const dailyGovs = dailySameDay
    ? Math.max(0, Math.min(stats.completedGovs, Math.floor(profile.dailyStats.govsCompleted)))
    : 0;
  const dailyCenters = dailySameDay
    ? Math.max(0, Math.min(stats.conqueredCenters, Math.floor(profile.dailyStats.centersConquered)))
    : 0;
  const dailyStars = dailySameDay
    ? Math.max(
        0,
        Math.min(stats.totalStars, dailyGovs * 3 + 3, Math.floor(profile.dailyStats.starsEarned))
      )
    : 0;
  const dailyAttempts = dailySameDay
    ? Math.max(0, Math.min(stats.totalAttempts, Math.floor(profile.dailyStats.attempts)))
    : 0;

  const payload = {
    p_profile_id: profile.id,
    p_write_token: profile.writeToken,
    p_public_nickname: profile.publicNickname,
    p_color_id: profile.colorId,
    p_avatar_shape: profile.avatarShape,
    p_completed_govs: stats.completedGovs,
    p_conquered_centers: stats.conqueredCenters,
    p_total_stars: stats.totalStars,
    p_full_egypt_completed: stats.fullEgyptCompleted,
    p_full_egypt_capitals: stats.fullEgyptCapitals,
    p_total_attempts: stats.totalAttempts,
    p_daily_govs: dailyGovs,
    p_daily_centers: dailyCenters,
    p_daily_stars: dailyStars,
    p_daily_attempts: dailyAttempts,
  };

  try {
    const res = await doFetch(`${url}/rest/v1/rpc/submit_leaderboard_score`, {
      method: 'POST',
      headers: buildSupabaseHeaders(anonKey, true),
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      return {
        ok: false,
        skipped: false,
        error: await parseErrorMessage(res),
      };
    }

    const data = (await res.json()) as SyncProfileResult['data'];
    return { ok: true, skipped: false, data };
  } catch (err) {
    return {
      ok: false,
      skipped: false,
      error: err instanceof Error ? err.message : 'network_error',
    };
  }
}

/**
 * Drains queued local profile deletions (or online-sync opt-outs) cleanly via RPC.
 * Removes items confirmed deleted (or `not_found`), keeping transient network failures queued.
 */
export async function flushPendingLeaderboardDeletes(
  pendingDeletes: readonly PendingDeleteEntry[],
  options: LeaderboardServiceOptions = {}
): Promise<FlushDeletesResult> {
  const { url, anonKey } = resolveEnv(options.env);
  const checkOnline = options.isOnline ?? isNavigatorOnline;
  if (pendingDeletes.length === 0 || !url || !anonKey || !checkOnline()) {
    return {
      skipped: true,
      removedProfileIds: [],
      retainedDeletes: pendingDeletes.map((item) => ({ ...item })),
    };
  }

  const doFetch = options.fetchFn ?? globalThis.fetch;
  if (typeof doFetch !== 'function') {
    return {
      skipped: true,
      removedProfileIds: [],
      retainedDeletes: pendingDeletes.map((item) => ({ ...item })),
    };
  }

  const removedProfileIds: string[] = [];
  const retainedDeletes: PendingDeleteEntry[] = [];

  for (const entry of pendingDeletes) {
    try {
      const res = await doFetch(`${url}/rest/v1/rpc/delete_leaderboard_profile`, {
        method: 'POST',
        headers: buildSupabaseHeaders(anonKey, true),
        body: JSON.stringify({
          p_profile_id: entry.profileId,
          p_write_token: entry.writeToken,
        }),
      });

      if (!res.ok) {
        retainedDeletes.push({ ...entry });
        continue;
      }

      const body = (await res.json()) as { ok?: boolean } | null;
      if (body?.ok === true) {
        removedProfileIds.push(entry.profileId);
      } else {
        retainedDeletes.push({ ...entry });
      }
    } catch {
      retainedDeletes.push({ ...entry });
    }
  }

  return {
    skipped: false,
    removedProfileIds,
    retainedDeletes,
  };
}

/**
 * Fetches global leaderboard rankings ordered identically to `compareLeaderboardEntries`.
 */
export async function fetchGlobalLeaderboard(
  limit = 50,
  options: LeaderboardServiceOptions = {}
): Promise<FetchLeaderboardResult<GlobalLeaderboardRow>> {
  const { url, anonKey } = resolveEnv(options.env);
  const checkOnline = options.isOnline ?? isNavigatorOnline;
  if (!url || !anonKey || !checkOnline()) {
    return { ok: false, skipped: true, rows: [] };
  }

  const doFetch = options.fetchFn ?? globalThis.fetch;
  if (typeof doFetch !== 'function') {
    return { ok: false, skipped: true, rows: [] };
  }

  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const endpoint = `${url}/rest/v1/leaderboard_players?select=profile_id,public_nickname,color_id,avatar_shape,total_score,completed_govs,conquered_centers,total_stars,full_egypt_completed,full_egypt_capitals,total_attempts,updated_at&order=total_score.desc,completed_govs.desc,conquered_centers.desc,total_attempts.asc&limit=${safeLimit}`;

  try {
    const res = await doFetch(endpoint, {
      method: 'GET',
      headers: buildSupabaseHeaders(anonKey, false),
    });

    if (!res.ok) {
      return {
        ok: false,
        skipped: false,
        rows: [],
        error: await parseErrorMessage(res),
      };
    }

    const raw = (await res.json()) as Array<Record<string, unknown>>;
    const rows: GlobalLeaderboardRow[] = Array.isArray(raw)
      ? raw.map((item) => ({
          profile_id: String(item.profile_id ?? ''),
          public_nickname: String(item.public_nickname ?? ''),
          color_id: safeColorId(item.color_id),
          avatar_shape: safeAvatarShape(item.avatar_shape),
          total_score: Number(item.total_score ?? 0),
          completed_govs: Number(item.completed_govs ?? 0),
          conquered_centers: Number(item.conquered_centers ?? 0),
          total_stars: Number(item.total_stars ?? 0),
          full_egypt_completed: Boolean(item.full_egypt_completed),
          full_egypt_capitals: Number(item.full_egypt_capitals ?? 0),
          total_attempts: Number(item.total_attempts ?? 0),
          updated_at: String(item.updated_at ?? ''),
        }))
      : [];

    return { ok: true, skipped: false, rows };
  } catch (err) {
    return {
      ok: false,
      skipped: false,
      rows: [],
      error: err instanceof Error ? err.message : 'network_error',
    };
  }
}

/**
 * Fetches Cairo daily leaderboard rankings ordered identically to `compareLeaderboardEntries`.
 */
export async function fetchDailyLeaderboard(
  cairoDate: string = getCairoDateString(),
  limit = 50,
  options: LeaderboardServiceOptions = {}
): Promise<FetchLeaderboardResult<DailyLeaderboardRow>> {
  const { url, anonKey } = resolveEnv(options.env);
  const checkOnline = options.isOnline ?? isNavigatorOnline;
  if (!url || !anonKey || !checkOnline()) {
    return { ok: false, skipped: true, rows: [] };
  }

  const doFetch = options.fetchFn ?? globalThis.fetch;
  if (typeof doFetch !== 'function') {
    return { ok: false, skipped: true, rows: [] };
  }

  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const endpoint = `${url}/rest/v1/leaderboard_daily?select=day_date,profile_id,daily_score,daily_govs,daily_centers,daily_stars,daily_attempts,leaderboard_players!inner(public_nickname,color_id,avatar_shape)&day_date=eq.${encodeURIComponent(cairoDate)}&order=daily_score.desc,daily_govs.desc,daily_centers.desc,daily_attempts.asc&limit=${safeLimit}`;

  try {
    const res = await doFetch(endpoint, {
      method: 'GET',
      headers: buildSupabaseHeaders(anonKey, false),
    });

    if (!res.ok) {
      return {
        ok: false,
        skipped: false,
        rows: [],
        error: await parseErrorMessage(res),
      };
    }

    const raw = (await res.json()) as RawDailyJoinRow[];
    const rows: DailyLeaderboardRow[] = Array.isArray(raw)
      ? raw.map((item) => {
          const joined = Array.isArray(item.leaderboard_players)
            ? item.leaderboard_players[0]
            : item.leaderboard_players;
          return {
            day_date: String(item.day_date ?? cairoDate),
            profile_id: String(item.profile_id ?? ''),
            daily_score: Number(item.daily_score ?? 0),
            daily_govs: Number(item.daily_govs ?? 0),
            daily_centers: Number(item.daily_centers ?? 0),
            daily_stars: Number(item.daily_stars ?? 0),
            daily_attempts: Number(item.daily_attempts ?? 0),
            public_nickname: String(joined?.public_nickname ?? ''),
            color_id: safeColorId(joined?.color_id),
            avatar_shape: safeAvatarShape(joined?.avatar_shape),
          };
        })
      : [];

    return { ok: true, skipped: false, rows };
  } catch (err) {
    return {
      ok: false,
      skipped: false,
      rows: [],
      error: err instanceof Error ? err.message : 'network_error',
    };
  }
}
