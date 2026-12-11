import {
  AVATAR_SHAPE_IDS,
  isValidAvatarShape,
  type AvatarShapeId,
} from '../render/avatarShapes';
import { COLOR_IDS, PLAYER_COLORS, resolvePlayerColor, type PlayerColorId } from '../render/palette';
import {
  createProgressStore,
  getProfileProgressStorageKey,
  LEGACY_PROGRESS_V2_STORAGE_KEY,
  PROGRESS_STORAGE_KEY,
  resolveSafeStorage,
  type ProgressState,
  type StorageLike,
} from './progressStore';
import {
  generatePublicNickname,
  normalizePublicNickname,
} from './publicNicknames';

export const PROFILES_SCHEMA_VERSION = 1 as const;
export const PROFILES_STORAGE_KEY = 'paper-land-egypt:profiles:v1';
export const DEFAULT_FIRST_PROFILE_NAME = 'بطل 1';
export const MAX_PROFILE_NAME_LENGTH = 20;

export interface DailyProfileStats {
  date: string;
  govsCompleted: number;
  centersConquered: number;
  starsEarned: number;
  attempts: number;
}

export interface PlayerProfile {
  id: string;
  writeToken: string;
  name: string;
  publicNickname: string;
  onlineEnabled: boolean;
  colorId: PlayerColorId;
  avatarShape: AvatarShapeId;
  createdAt: string;
  updatedAt: string;
  dailyStats: DailyProfileStats;
  pendingSync: boolean;
  lastSyncedAt: string | null;
}

export interface PendingDeleteEntry {
  profileId: string;
  writeToken: string;
  deletedAt: string;
}

export interface ProfilesState {
  version: typeof PROFILES_SCHEMA_VERSION;
  activeProfileId: string;
  profiles: PlayerProfile[];
  pendingDeletes: PendingDeleteEntry[];
}

export interface CreateProfileInput {
  name: string;
  colorId?: PlayerColorId;
  avatarShape?: AvatarShapeId;
  publicNickname?: string;
}

export interface UpdateProfilePatch {
  name?: string;
  colorId?: PlayerColorId;
  avatarShape?: AvatarShapeId;
  publicNickname?: string;
  onlineEnabled?: boolean;
}

export interface DailyDeltaInput {
  govsDelta?: number;
  centersDelta?: number;
  starsDelta?: number;
  attemptsDelta?: number;
}

export interface DeleteProfileResult {
  deleted: boolean;
  reason?: 'last_profile' | 'not_found';
  state: ProfilesState;
}

export interface ProfileStore {
  load: (now?: Date) => ProfilesState;
  save: () => ProfilesState;
  getState: () => ProfilesState;
  getActiveProfile: () => PlayerProfile;
  createProfile: (input: CreateProfileInput, now?: Date) => PlayerProfile;
  switchProfile: (profileId: string, now?: Date) => ProfilesState;
  updateProfile: (
    profileId: string,
    patch: UpdateProfilePatch,
    now?: Date
  ) => PlayerProfile | null;
  deleteProfile: (profileId: string, now?: Date) => DeleteProfileResult;
  recordDailyDelta: (
    profileId: string,
    delta: DailyDeltaInput,
    now?: Date
  ) => PlayerProfile | null;
  markProfileSynced: (profileId: string, syncedAt?: string) => PlayerProfile | null;
  removePendingDeletes: (profileIds: readonly string[]) => ProfilesState;
  readProfileProgress: (profileId: string) => ProgressState;
}

function createUuid(rng: () => number): string {
  try {
    if (typeof globalThis.crypto?.randomUUID === 'function') {
      return globalThis.crypto.randomUUID();
    }
  } catch {
    // Fall back to deterministic-safe local generator
  }
  const hex = (len: number) => {
    let out = '';
    for (let i = 0; i < len; i += 1) {
      out += Math.floor(Math.max(0, Math.min(0.999999999, rng())) * 16).toString(16);
    }
    return out;
  };
  return `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`;
}

function createWriteToken(rng: () => number): string {
  try {
    if (typeof globalThis.crypto?.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      globalThis.crypto.getRandomValues(bytes);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    // Fall back below
  }
  let out = '';
  for (let i = 0; i < 32; i += 1) {
    out += Math.floor(Math.max(0, Math.min(0.999999999, rng())) * 16).toString(16);
  }
  return out;
}

/**
 * Returns the current date string (`YYYY-MM-DD`) in `Africa/Cairo`.
 */
export function getCairoDateString(date: Date = new Date()): string {
  try {
    const formatted = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
    if (/^\d{4}-\d{2}-\d{2}$/.test(formatted)) {
      return formatted;
    }
  } catch {
    // Fall back to UTC+2 approximation if Intl timezone data is unavailable
  }
  const cairoMs = date.getTime() + 2 * 60 * 60 * 1000;
  return new Date(cairoMs).toISOString().slice(0, 10);
}

export function sanitizeProfileName(
  candidate: unknown,
  fallback: string = DEFAULT_FIRST_PROFILE_NAME
): string {
  if (typeof candidate !== 'string') return fallback;
  const trimmed = candidate.trim().replace(/\s+/g, ' ');
  if (!trimmed) return fallback;
  return trimmed.slice(0, MAX_PROFILE_NAME_LENGTH);
}

function createEmptyDailyStats(dateStr: string): DailyProfileStats {
  return {
    date: dateStr,
    govsCompleted: 0,
    centersConquered: 0,
    starsEarned: 0,
    attempts: 0,
  };
}

function normalizeDailyStats(raw: unknown, todayCairo: string): DailyProfileStats {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return createEmptyDailyStats(todayCairo);
  }
  const rec = raw as Record<string, unknown>;
  if (typeof rec.date !== 'string' || rec.date !== todayCairo) {
    return createEmptyDailyStats(todayCairo);
  }
  const safeCount = (val: unknown) =>
    typeof val === 'number' && Number.isFinite(val) && val > 0 ? Math.floor(val) : 0;
  return {
    date: todayCairo,
    govsCompleted: safeCount(rec.govsCompleted),
    centersConquered: safeCount(rec.centersConquered),
    starsEarned: safeCount(rec.starsEarned),
    attempts: safeCount(rec.attempts),
  };
}

function normalizeProfileAvatarShape(
  candidate: unknown,
  fallback: AvatarShapeId
): AvatarShapeId {
  return isValidAvatarShape(candidate) ? candidate : fallback;
}

function normalizeProfileColorId(
  candidate: unknown,
  fallback: PlayerColorId
): PlayerColorId {
  if (typeof candidate !== 'string' || !candidate.trim()) {
    return fallback;
  }
  const key = candidate.trim();
  if (key in PLAYER_COLORS) {
    return key as PlayerColorId;
  }
  const resolved = resolvePlayerColor(key);
  return resolved.id !== 'blue' || key === 'blue' ? resolved.id : fallback;
}

function normalizeProfile(
  raw: unknown,
  todayCairo: string,
  rng: () => number,
  fallbackIndex: number
): PlayerProfile | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : createUuid(rng);
  const writeToken =
    typeof rec.writeToken === 'string' && /^[a-f0-9]{32}$/i.test(rec.writeToken)
      ? rec.writeToken.toLowerCase()
      : createWriteToken(rng);
  const defaultColor = COLOR_IDS[fallbackIndex % COLOR_IDS.length] ?? 'red';
  const defaultShape = AVATAR_SHAPE_IDS[fallbackIndex % AVATAR_SHAPE_IDS.length] ?? 'rounded_square';
  const nowIso = new Date().toISOString();

  return {
    id,
    writeToken,
    name: sanitizeProfileName(rec.name, fallbackIndex === 0 ? DEFAULT_FIRST_PROFILE_NAME : `بطل ${fallbackIndex + 1}`),
    publicNickname: normalizePublicNickname(rec.publicNickname, rng),
    onlineEnabled: typeof rec.onlineEnabled === 'boolean' ? rec.onlineEnabled : false,
    colorId: normalizeProfileColorId(rec.colorId, defaultColor),
    avatarShape: normalizeProfileAvatarShape(rec.avatarShape, defaultShape),
    createdAt: typeof rec.createdAt === 'string' && rec.createdAt ? rec.createdAt : nowIso,
    updatedAt: typeof rec.updatedAt === 'string' && rec.updatedAt ? rec.updatedAt : nowIso,
    dailyStats: normalizeDailyStats(rec.dailyStats, todayCairo),
    pendingSync: typeof rec.pendingSync === 'boolean' ? rec.pendingSync : false,
    lastSyncedAt: typeof rec.lastSyncedAt === 'string' && rec.lastSyncedAt ? rec.lastSyncedAt : null,
  };
}

function normalizePendingDeletes(raw: unknown): PendingDeleteEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: PendingDeleteEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (
      typeof rec.profileId === 'string' &&
      rec.profileId.trim() &&
      typeof rec.writeToken === 'string' &&
      rec.writeToken.trim() &&
      !seen.has(rec.profileId.trim())
    ) {
      seen.add(rec.profileId.trim());
      out.push({
        profileId: rec.profileId.trim(),
        writeToken: rec.writeToken.trim(),
        deletedAt:
          typeof rec.deletedAt === 'string' && rec.deletedAt
            ? rec.deletedAt
            : new Date().toISOString(),
      });
    }
  }
  return out;
}

function cloneProfile(profile: PlayerProfile): PlayerProfile {
  return {
    ...profile,
    dailyStats: { ...profile.dailyStats },
  };
}

function cloneProfilesState(state: ProfilesState): ProfilesState {
  return {
    version: PROFILES_SCHEMA_VERSION,
    activeProfileId: state.activeProfileId,
    profiles: state.profiles.map(cloneProfile),
    pendingDeletes: state.pendingDeletes.map((item) => ({ ...item })),
  };
}

function extractLegacyColorId(rawJson: string | null): PlayerColorId {
  if (!rawJson) return 'red';
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown> | null;
    const prefs = parsed?.preferences as Record<string, unknown> | undefined;
    if (typeof prefs?.player1Color === 'string') {
      return normalizeProfileColorId(prefs.player1Color, 'red');
    }
  } catch {
    // Ignore malformed legacy JSON; progressStore handles recovery on load
  }
  return 'red';
}

export function createProfileStore(
  storage?: StorageLike,
  rng: () => number = Math.random
): ProfileStore {
  const safeStorage = resolveSafeStorage(storage);

  function buildDefaultFirstLaunchState(now: Date): ProfilesState {
    const todayCairo = getCairoDateString(now);
    const nowIso = now.toISOString();
    const legacyRaw =
      safeStorage.getItem(LEGACY_PROGRESS_V2_STORAGE_KEY) ??
      safeStorage.getItem(PROGRESS_STORAGE_KEY);

    const firstProfile: PlayerProfile = {
      id: createUuid(rng),
      writeToken: createWriteToken(rng),
      name: DEFAULT_FIRST_PROFILE_NAME,
      publicNickname: generatePublicNickname(rng),
      onlineEnabled: false,
      colorId: extractLegacyColorId(legacyRaw),
      avatarShape: 'rounded_square',
      createdAt: nowIso,
      updatedAt: nowIso,
      dailyStats: createEmptyDailyStats(todayCairo),
      pendingSync: false,
      lastSyncedAt: null,
    };

    const profileProgressKey = getProfileProgressStorageKey(firstProfile.id);
    if (legacyRaw !== null) {
      // Lossless copy into the new profile's dedicated key; legacy keys remain completely untouched.
      if (safeStorage.getItem(profileProgressKey) === null) {
        safeStorage.setItem(profileProgressKey, legacyRaw);
      }
    } else {
      const store = createProgressStore(safeStorage, profileProgressKey);
      store.load();
    }

    return {
      version: PROFILES_SCHEMA_VERSION,
      activeProfileId: firstProfile.id,
      profiles: [firstProfile],
      pendingDeletes: [],
    };
  }

  let state: ProfilesState = createDefaultPlaceholderState();

  function createDefaultPlaceholderState(): ProfilesState {
    const now = new Date();
    const todayCairo = getCairoDateString(now);
    const nowIso = now.toISOString();
    const fallbackProfile: PlayerProfile = {
      id: 'default-profile',
      writeToken: '0'.repeat(32),
      name: DEFAULT_FIRST_PROFILE_NAME,
      publicNickname: generatePublicNickname(rng),
      onlineEnabled: false,
      colorId: 'red',
      avatarShape: 'rounded_square',
      createdAt: nowIso,
      updatedAt: nowIso,
      dailyStats: createEmptyDailyStats(todayCairo),
      pendingSync: false,
      lastSyncedAt: null,
    };
    return {
      version: PROFILES_SCHEMA_VERSION,
      activeProfileId: fallbackProfile.id,
      profiles: [fallbackProfile],
      pendingDeletes: [],
    };
  }

  function persist(): ProfilesState {
    safeStorage.setItem(PROFILES_STORAGE_KEY, JSON.stringify(state));
    return cloneProfilesState(state);
  }

  function refreshDailyDates(now: Date): boolean {
    const todayCairo = getCairoDateString(now);
    let changed = false;
    for (const profile of state.profiles) {
      if (profile.dailyStats.date !== todayCairo) {
        profile.dailyStats = createEmptyDailyStats(todayCairo);
        changed = true;
      }
    }
    return changed;
  }

  function load(now: Date = new Date()): ProfilesState {
    const rawText = safeStorage.getItem(PROFILES_STORAGE_KEY);
    if (!rawText) {
      state = buildDefaultFirstLaunchState(now);
      return persist();
    }

    const todayCairo = getCairoDateString(now);
    try {
      const parsed = JSON.parse(rawText) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        state = buildDefaultFirstLaunchState(now);
        return persist();
      }
      const rec = parsed as Record<string, unknown>;
      const rawProfiles = Array.isArray(rec.profiles) ? rec.profiles : [];
      const seenIds = new Set<string>();
      const normalizedProfiles: PlayerProfile[] = [];
      rawProfiles.forEach((item, index) => {
        const profile = normalizeProfile(item, todayCairo, rng, index);
        if (profile && !seenIds.has(profile.id)) {
          seenIds.add(profile.id);
          normalizedProfiles.push(profile);
        }
      });

      if (normalizedProfiles.length === 0) {
        state = buildDefaultFirstLaunchState(now);
        return persist();
      }

      const activeId =
        typeof rec.activeProfileId === 'string' && seenIds.has(rec.activeProfileId)
          ? rec.activeProfileId
          : normalizedProfiles[0].id;

      state = {
        version: PROFILES_SCHEMA_VERSION,
        activeProfileId: activeId,
        profiles: normalizedProfiles,
        pendingDeletes: normalizePendingDeletes(rec.pendingDeletes),
      };
      return persist();
    } catch {
      state = buildDefaultFirstLaunchState(now);
      return persist();
    }
  }

  function getState(): ProfilesState {
    return cloneProfilesState(state);
  }

  function getActiveProfile(): PlayerProfile {
    const found =
      state.profiles.find((p) => p.id === state.activeProfileId) ?? state.profiles[0];
    return cloneProfile(found);
  }

  function createProfile(input: CreateProfileInput, now: Date = new Date()): PlayerProfile {
    refreshDailyDates(now);
    const todayCairo = getCairoDateString(now);
    const nowIso = now.toISOString();
    const index = state.profiles.length;
    const defaultColor = COLOR_IDS[index % COLOR_IDS.length] ?? 'blue';
    const defaultShape = AVATAR_SHAPE_IDS[index % AVATAR_SHAPE_IDS.length] ?? 'rounded_square';

    const nextProfile: PlayerProfile = {
      id: createUuid(rng),
      writeToken: createWriteToken(rng),
      name: sanitizeProfileName(input.name, `بطل ${index + 1}`),
      publicNickname: normalizePublicNickname(input.publicNickname, rng),
      onlineEnabled: false,
      colorId: normalizeProfileColorId(input.colorId, defaultColor),
      avatarShape: normalizeProfileAvatarShape(input.avatarShape, defaultShape),
      createdAt: nowIso,
      updatedAt: nowIso,
      dailyStats: createEmptyDailyStats(todayCairo),
      pendingSync: false,
      lastSyncedAt: null,
    };

    state.profiles.push(nextProfile);
    state.activeProfileId = nextProfile.id;

    // Initialize isolated progress store seeded with the chosen local name & color
    const progressStore = createProgressStore(
      safeStorage,
      getProfileProgressStorageKey(nextProfile.id)
    );
    progressStore.load();
    progressStore.updatePreferences({
      player1Name: nextProfile.name,
      player1Color: nextProfile.colorId,
    });

    persist();
    return cloneProfile(nextProfile);
  }

  function switchProfile(profileId: string, now: Date = new Date()): ProfilesState {
    refreshDailyDates(now);
    const target = state.profiles.find((p) => p.id === profileId);
    if (!target) {
      return getState();
    }
    state.activeProfileId = target.id;
    return persist();
  }

  function updateProfile(
    profileId: string,
    patch: UpdateProfilePatch,
    now: Date = new Date()
  ): PlayerProfile | null {
    refreshDailyDates(now);
    const target = state.profiles.find((p) => p.id === profileId);
    if (!target) return null;

    let publicFieldChanged = false;

    if (patch.name !== undefined) {
      target.name = sanitizeProfileName(patch.name, target.name);
    }
    if (patch.colorId !== undefined) {
      const nextColor = normalizeProfileColorId(patch.colorId, target.colorId);
      if (nextColor !== target.colorId) publicFieldChanged = true;
      target.colorId = nextColor;
    }
    if (patch.avatarShape !== undefined) {
      const nextShape = normalizeProfileAvatarShape(patch.avatarShape, target.avatarShape);
      if (nextShape !== target.avatarShape) publicFieldChanged = true;
      target.avatarShape = nextShape;
    }
    if (patch.publicNickname !== undefined) {
      const nextNickname = normalizePublicNickname(patch.publicNickname, rng);
      if (nextNickname !== target.publicNickname) publicFieldChanged = true;
      target.publicNickname = nextNickname;
    }

    const nowIso = now.toISOString();

    if (typeof patch.onlineEnabled === 'boolean') {
      if (patch.onlineEnabled) {
        target.onlineEnabled = true;
        target.pendingSync = true;
        state.pendingDeletes = state.pendingDeletes.filter(
          (entry) => entry.profileId !== target.id
        );
      } else {
        const wasOnlineOrSynced = target.onlineEnabled || target.lastSyncedAt !== null;
        target.onlineEnabled = false;
        target.pendingSync = false;
        if (wasOnlineOrSynced) {
          target.lastSyncedAt = null;
          const alreadyQueued = state.pendingDeletes.some(
            (entry) => entry.profileId === target.id
          );
          if (!alreadyQueued) {
            state.pendingDeletes.push({
              profileId: target.id,
              writeToken: target.writeToken,
              deletedAt: nowIso,
            });
          }
        }
      }
    } else if (target.onlineEnabled && publicFieldChanged) {
      target.pendingSync = true;
    }

    target.updatedAt = nowIso;

    persist();
    return cloneProfile(target);
  }

  function deleteProfile(profileId: string, now: Date = new Date()): DeleteProfileResult {
    refreshDailyDates(now);
    if (state.profiles.length <= 1) {
      return {
        deleted: false,
        reason: 'last_profile',
        state: getState(),
      };
    }

    const idx = state.profiles.findIndex((p) => p.id === profileId);
    if (idx < 0) {
      return {
        deleted: false,
        reason: 'not_found',
        state: getState(),
      };
    }

    const [removed] = state.profiles.splice(idx, 1);
    safeStorage.removeItem(getProfileProgressStorageKey(removed.id));

    if (removed.onlineEnabled || removed.lastSyncedAt !== null) {
      const alreadyQueued = state.pendingDeletes.some(
        (entry) => entry.profileId === removed.id
      );
      if (!alreadyQueued) {
        state.pendingDeletes.push({
          profileId: removed.id,
          writeToken: removed.writeToken,
          deletedAt: now.toISOString(),
        });
      }
    }

    if (state.activeProfileId === removed.id) {
      state.activeProfileId = state.profiles[0].id;
    }

    return {
      deleted: true,
      state: persist(),
    };
  }

  function recordDailyDelta(
    profileId: string,
    delta: DailyDeltaInput,
    now: Date = new Date()
  ): PlayerProfile | null {
    refreshDailyDates(now);
    const target = state.profiles.find((p) => p.id === profileId);
    if (!target) return null;

    const addSafe = (current: number, inc?: number) =>
      inc && Number.isFinite(inc) && inc > 0 ? current + Math.floor(inc) : current;

    target.dailyStats.govsCompleted = addSafe(
      target.dailyStats.govsCompleted,
      delta.govsDelta
    );
    target.dailyStats.centersConquered = addSafe(
      target.dailyStats.centersConquered,
      delta.centersDelta
    );
    target.dailyStats.starsEarned = addSafe(target.dailyStats.starsEarned, delta.starsDelta);
    target.dailyStats.attempts = addSafe(target.dailyStats.attempts, delta.attemptsDelta);
    target.updatedAt = now.toISOString();

    if (target.onlineEnabled) {
      target.pendingSync = true;
    }

    persist();
    return cloneProfile(target);
  }

  function markProfileSynced(
    profileId: string,
    syncedAt: string = new Date().toISOString()
  ): PlayerProfile | null {
    const target = state.profiles.find((p) => p.id === profileId);
    if (!target) return null;
    target.pendingSync = false;
    target.lastSyncedAt = syncedAt;
    target.updatedAt = syncedAt;
    persist();
    return cloneProfile(target);
  }

  function removePendingDeletes(profileIds: readonly string[]): ProfilesState {
    if (profileIds.length === 0) return getState();
    const removeSet = new Set(profileIds);
    const nextDeletes = state.pendingDeletes.filter(
      (entry) => !removeSet.has(entry.profileId)
    );
    if (nextDeletes.length === state.pendingDeletes.length) {
      return getState();
    }
    state.pendingDeletes = nextDeletes;
    return persist();
  }

  function readProfileProgress(profileId: string): ProgressState {
    const store = createProgressStore(safeStorage, getProfileProgressStorageKey(profileId));
    return store.load();
  }

  return {
    load,
    save: persist,
    getState,
    getActiveProfile,
    createProfile,
    switchProfile,
    updateProfile,
    deleteProfile,
    recordDailyDelta,
    markProfileSynced,
    removePendingDeletes,
    readProfileProgress,
  };
}
