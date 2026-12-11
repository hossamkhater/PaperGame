import type { PackCentersData } from '../../content/packs/types';
import type { Difficulty, GameMode, PlayerSlot } from '../game/types';
import { COLOR_IDS, type PlayerColorId } from '../render/palette';

export const PROGRESS_SCHEMA_VERSION = 2 as const;
export const PROGRESS_STORAGE_KEY = 'paper-land-egypt:progress:v1';
export const LEGACY_PROGRESS_V2_STORAGE_KEY = 'paper-land-egypt:progress:v2';
export const FULL_EGYPT_ARENA_ID = 'EG-ALL' as const;

export function getProfileProgressStorageKey(profileId: string): string {
  return `${LEGACY_PROGRESS_V2_STORAGE_KEY}:${profileId}`;
}
export const DEFAULT_UNLOCKED_GOVERNORATES: readonly string[] = [
  'EG-14', // القاهرة
  'EG-16', // القليوبية
] as const;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface GovernorateProgress {
  completed: boolean;
  bestPercent: number;
  stars: 0 | 1 | 2 | 3;
  bankedPercent: number;
  attempts: number;
}

export interface FullEgyptStats {
  completed: boolean;
  bestPercent: number;
  stars: 0 | 1 | 2 | 3;
  bankedPercent: number;
  attempts: number;
  conqueredCapitalIds: string[];
}

export interface Session2PTally {
  p1Wins: number;
  p2Wins: number;
}

export interface PlayerPreferences {
  player1Name: string;
  player2Name: string;
  player1Color: PlayerColorId;
  player2Color: PlayerColorId;
  difficulty: Difficulty;
  mode: GameMode;
  mouseSteering: boolean;
  freePlay: boolean;
  muted: boolean;
}

export interface ProgressState {
  version: typeof PROGRESS_SCHEMA_VERSION;
  homeGovId: string | null;
  unlockedGovernorates: string[];
  governorateStats: Record<string, GovernorateProgress>;
  conqueredCentersByGov: Record<string, string[]>;
  fullEgyptStats: FullEgyptStats;
  preferences: PlayerPreferences;
  session2PTally: Session2PTally;
}

export interface RecordPinParams {
  arenaId: string;
  pinId: string;
  isHuman?: boolean;
}

export interface BankAttemptParams {
  arenaId: string;
  attemptPercent: number;
  conqueredPinIds?: readonly string[];
  /**
   * When true (exit / pagehide): ONLY bank & increment attempts if attemptPercent > 0.
   * When false/omitted (elimination): ALWAYS bank (even 0%) & increment attempts += 1.
   */
  onlyIfPositive?: boolean;
}

export interface VictoryProgressionParams {
  arenaId: string;
  percent: number;
  stars: 1 | 2 | 3;
  conqueredPinIds?: readonly string[];
  /** Explicit override; defaults to current state.preferences.freePlay */
  freePlay?: boolean;
  /** When true, replay of an already-completed arena ONLY upgrades stars if higher */
  isCompletedReplay?: boolean;
  /** Canonical loaded centers dataset used to resolve neighbors[] for 1P Campaign */
  centersDataset?: PackCentersData;
  /** Optional pre-resolved neighbors list from the canonical dataset */
  neighbors?: readonly string[];
}

export interface MatchEndProgressionParams {
  arenaId: string;
  mode: GameMode;
  outcome: 'VICTORY' | 'GAME_OVER' | 'ROUND_OVER';
  freePlay?: boolean;
  isCompletedReplay?: boolean;
  percent?: number;
  stars?: 1 | 2 | 3 | null;
  winnerSlot?: PlayerSlot | null;
  conqueredPinIds?: readonly string[];
  centersDataset?: PackCentersData;
  neighbors?: readonly string[];
}

export interface ProgressStore {
  load(): ProgressState;
  save(nextState?: ProgressState): ProgressState;
  reset(): ProgressState;
  getState(): ProgressState;
  setHomeGovernorate(govId: string): ProgressState;
  recordPinConquered(params: RecordPinParams): ProgressState;
  bankAttempt(params: BankAttemptParams): ProgressState;
  handleVictory(params: VictoryProgressionParams): ProgressState;
  handleMatchEnd(params: MatchEndProgressionParams): ProgressState;
  updatePreferences(patch: Partial<PlayerPreferences>): ProgressState;
}

const VALID_COLOR_SET = new Set<string>(COLOR_IDS);
const VALID_DIFFICULTIES = new Set<Difficulty>(['easy', 'medium', 'hard']);
const VALID_MODES = new Set<GameMode>(['1p', '2p']);

export function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem(key: string): string | null {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      map.set(key, String(value));
    },
    removeItem(key: string): void {
      map.delete(key);
    },
  };
}

export function resolveSafeStorage(injected?: StorageLike): StorageLike {
  const fallback = createMemoryStorage();
  let primary: StorageLike | null = injected ?? null;

  if (!primary) {
    try {
      if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
        const candidate = (globalThis as unknown as { localStorage?: StorageLike }).localStorage;
        if (
          candidate &&
          typeof candidate.getItem === 'function' &&
          typeof candidate.setItem === 'function' &&
          typeof candidate.removeItem === 'function'
        ) {
          const probeKey = '__paper_land_storage_probe__';
          candidate.setItem(probeKey, '1');
          candidate.removeItem(probeKey);
          primary = candidate;
        }
      }
    } catch {
      primary = null;
    }
  }

  if (!primary) {
    return fallback;
  }

  let useFallback = false;

  return {
    getItem(key: string): string | null {
      if (useFallback) return fallback.getItem(key);
      try {
        return primary.getItem(key);
      } catch {
        useFallback = true;
        return fallback.getItem(key);
      }
    },
    setItem(key: string, value: string): void {
      if (useFallback) {
        fallback.setItem(key, value);
        return;
      }
      try {
        primary.setItem(key, value);
      } catch {
        useFallback = true;
        fallback.setItem(key, value);
      }
    },
    removeItem(key: string): void {
      if (useFallback) {
        fallback.removeItem(key);
        return;
      }
      try {
        primary.removeItem(key);
      } catch {
        useFallback = true;
        fallback.removeItem(key);
      }
    },
  };
}

function isValidColorId(value: unknown): value is PlayerColorId {
  return typeof value === 'string' && VALID_COLOR_SET.has(value);
}

export function pickDistinctColor(taken: PlayerColorId): PlayerColorId {
  for (let i = 0; i < COLOR_IDS.length; i++) {
    if (COLOR_IDS[i] !== taken) {
      return COLOR_IDS[i];
    }
  }
  return taken === 'red' ? 'blue' : 'red';
}

function enforceDistinctColors(
  p1: PlayerColorId,
  p2: PlayerColorId,
  priority: 'p1' | 'p2' = 'p1',
): { player1Color: PlayerColorId; player2Color: PlayerColorId } {
  if (p1 !== p2) {
    return { player1Color: p1, player2Color: p2 };
  }
  if (priority === 'p2') {
    return { player1Color: pickDistinctColor(p2), player2Color: p2 };
  }
  return { player1Color: p1, player2Color: pickDistinctColor(p1) };
}

function dedupeStrings(values: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (typeof v === 'string' && v.trim().length > 0 && !seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out;
}

function clampPercent(value: unknown): number {
  const num = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  return Number(Math.max(0, Math.min(100, num)).toFixed(2));
}

function clampStars(value: unknown): 0 | 1 | 2 | 3 {
  if (value === 1 || value === 2 || value === 3) return value;
  if (typeof value === 'number' && Number.isFinite(value)) {
    const rounded = Math.max(0, Math.min(3, Math.floor(value)));
    return rounded as 0 | 1 | 2 | 3;
  }
  return 0;
}

function clampNonNegativeInt(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.floor(value);
  }
  return 0;
}

export function createDefaultProgressState(): ProgressState {
  return {
    version: PROGRESS_SCHEMA_VERSION,
    homeGovId: null,
    unlockedGovernorates: [...DEFAULT_UNLOCKED_GOVERNORATES],
    governorateStats: {},
    conqueredCentersByGov: {},
    fullEgyptStats: {
      completed: false,
      bestPercent: 0,
      stars: 0,
      bankedPercent: 0,
      attempts: 0,
      conqueredCapitalIds: [],
    },
    preferences: {
      player1Name: 'اللاعب 1',
      player2Name: 'اللاعب 2',
      player1Color: 'red',
      player2Color: 'blue',
      difficulty: 'easy',
      mode: '1p',
      mouseSteering: true,
      freePlay: false,
      muted: false,
    },
    session2PTally: {
      p1Wins: 0,
      p2Wins: 0,
    },
  };
}

function cloneState(state: ProgressState): ProgressState {
  const governorateStats: Record<string, GovernorateProgress> = {};
  for (const [k, v] of Object.entries(state.governorateStats)) {
    governorateStats[k] = { ...v };
  }

  const conqueredCentersByGov: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(state.conqueredCentersByGov)) {
    conqueredCentersByGov[k] = [...v];
  }

  return {
    version: PROGRESS_SCHEMA_VERSION,
    homeGovId: state.homeGovId,
    unlockedGovernorates: [...state.unlockedGovernorates],
    governorateStats,
    conqueredCentersByGov,
    fullEgyptStats: {
      ...state.fullEgyptStats,
      conqueredCapitalIds: [...state.fullEgyptStats.conqueredCapitalIds],
    },
    preferences: { ...state.preferences },
    session2PTally: { ...state.session2PTally },
  };
}

function normalizeProgressState(raw: unknown): { state: ProgressState; recovered: boolean } {
  const defaults = createDefaultProgressState();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { state: defaults, recovered: true };
  }

  const obj = raw as Record<string, unknown>;
  const isV1Migration = obj.version === 1;
  if (!isV1Migration && obj.version !== PROGRESS_SCHEMA_VERSION) {
    return { state: defaults, recovered: true };
  }

  let recovered = isV1Migration;

  const homeGovId =
    typeof obj.homeGovId === 'string' && obj.homeGovId.trim().length > 0
      ? obj.homeGovId.trim()
      : obj.homeGovId === null
        ? null
        : ((recovered = true), null);

  const rawUnlocked = Array.isArray(obj.unlockedGovernorates)
    ? dedupeStrings(obj.unlockedGovernorates)
    : ((recovered = true), []);
  const unlockedGovernorates = dedupeStrings([
    ...DEFAULT_UNLOCKED_GOVERNORATES,
    ...rawUnlocked,
  ]);
  if (unlockedGovernorates.length !== rawUnlocked.length) {
    recovered = true;
  }

  const governorateStats: Record<string, GovernorateProgress> = {};
  if (obj.governorateStats && typeof obj.governorateStats === 'object' && !Array.isArray(obj.governorateStats)) {
    for (const [govId, entry] of Object.entries(obj.governorateStats as Record<string, unknown>)) {
      if (govId === FULL_EGYPT_ARENA_ID || !entry || typeof entry !== 'object' || Array.isArray(entry)) {
        recovered = true;
        continue;
      }
      const rec = entry as Record<string, unknown>;
      const completed = Boolean(rec.completed);
      const bankedPercent =
        typeof rec.bankedPercent === 'number' && Number.isFinite(rec.bankedPercent)
          ? clampPercent(rec.bankedPercent)
          : completed
            ? 100
            : 0;
      const attempts = clampNonNegativeInt(rec.attempts);
      governorateStats[govId] = {
        completed,
        bestPercent: clampPercent(rec.bestPercent),
        stars: clampStars(rec.stars),
        bankedPercent,
        attempts,
      };
    }
  } else if (obj.governorateStats !== undefined) {
    recovered = true;
  }

  const conqueredCentersByGov: Record<string, string[]> = {};
  if (
    obj.conqueredCentersByGov &&
    typeof obj.conqueredCentersByGov === 'object' &&
    !Array.isArray(obj.conqueredCentersByGov)
  ) {
    for (const [govId, pins] of Object.entries(obj.conqueredCentersByGov as Record<string, unknown>)) {
      if (govId === FULL_EGYPT_ARENA_ID || !Array.isArray(pins)) {
        recovered = true;
        continue;
      }
      const cleaned = dedupeStrings(pins);
      if (cleaned.length > 0) {
        conqueredCentersByGov[govId] = cleaned;
      }
    }
  } else if (obj.conqueredCentersByGov !== undefined) {
    recovered = true;
  }

  let fullEgyptStats = defaults.fullEgyptStats;
  if (obj.fullEgyptStats && typeof obj.fullEgyptStats === 'object' && !Array.isArray(obj.fullEgyptStats)) {
    const fe = obj.fullEgyptStats as Record<string, unknown>;
    const completed = Boolean(fe.completed);
    const bankedPercent =
      typeof fe.bankedPercent === 'number' && Number.isFinite(fe.bankedPercent)
        ? clampPercent(fe.bankedPercent)
        : completed
          ? 100
          : 0;
    const attempts = clampNonNegativeInt(fe.attempts);
    fullEgyptStats = {
      completed,
      bestPercent: clampPercent(fe.bestPercent),
      stars: clampStars(fe.stars),
      bankedPercent,
      attempts,
      conqueredCapitalIds: Array.isArray(fe.conqueredCapitalIds)
        ? dedupeStrings(fe.conqueredCapitalIds)
        : ((recovered = true), []),
    };
  } else {
    recovered = true;
  }

  const rawPrefs =
    obj.preferences && typeof obj.preferences === 'object' && !Array.isArray(obj.preferences)
      ? (obj.preferences as Record<string, unknown>)
      : ((recovered = true), {});

  const rawP1Color = isValidColorId(rawPrefs.player1Color)
    ? rawPrefs.player1Color
    : ((recovered = true), defaults.preferences.player1Color);
  const rawP2Color = isValidColorId(rawPrefs.player2Color)
    ? rawPrefs.player2Color
    : ((recovered = true), defaults.preferences.player2Color);
  const resolvedColors = enforceDistinctColors(rawP1Color, rawP2Color, 'p1');
  if (resolvedColors.player1Color !== rawP1Color || resolvedColors.player2Color !== rawP2Color) {
    recovered = true;
  }

  const preferences: PlayerPreferences = {
    player1Name:
      typeof rawPrefs.player1Name === 'string' && rawPrefs.player1Name.trim().length > 0
        ? rawPrefs.player1Name.trim()
        : defaults.preferences.player1Name,
    player2Name:
      typeof rawPrefs.player2Name === 'string' && rawPrefs.player2Name.trim().length > 0
        ? rawPrefs.player2Name.trim()
        : defaults.preferences.player2Name,
    player1Color: resolvedColors.player1Color,
    player2Color: resolvedColors.player2Color,
    difficulty:
      typeof rawPrefs.difficulty === 'string' && VALID_DIFFICULTIES.has(rawPrefs.difficulty as Difficulty)
        ? (rawPrefs.difficulty as Difficulty)
        : defaults.preferences.difficulty,
    mode:
      typeof rawPrefs.mode === 'string' && VALID_MODES.has(rawPrefs.mode as GameMode)
        ? (rawPrefs.mode as GameMode)
        : defaults.preferences.mode,
    mouseSteering:
      typeof rawPrefs.mouseSteering === 'boolean'
        ? rawPrefs.mouseSteering
        : defaults.preferences.mouseSteering,
    freePlay:
      typeof rawPrefs.freePlay === 'boolean'
        ? rawPrefs.freePlay
        : defaults.preferences.freePlay,
    muted:
      typeof rawPrefs.muted === 'boolean'
        ? rawPrefs.muted
        : defaults.preferences.muted,
  };

  const rawTally =
    obj.session2PTally && typeof obj.session2PTally === 'object' && !Array.isArray(obj.session2PTally)
      ? (obj.session2PTally as Record<string, unknown>)
      : ((recovered = true), {});

  const session2PTally: Session2PTally = {
    p1Wins: clampNonNegativeInt(rawTally.p1Wins),
    p2Wins: clampNonNegativeInt(rawTally.p2Wins),
  };

  return {
    state: {
      version: PROGRESS_SCHEMA_VERSION,
      homeGovId,
      unlockedGovernorates,
      governorateStats,
      conqueredCentersByGov,
      fullEgyptStats,
      preferences,
      session2PTally,
    },
    recovered,
  };
}

// =====================================================================
// Dynamic Center Count Helpers (Derived strictly from canonical dataset)
// =====================================================================

export function getTotalPlayableCenters(dataset: PackCentersData): number {
  let total = 0;
  for (let i = 0; i < dataset.governorates.length; i++) {
    total += dataset.governorates[i].centers.length;
  }
  return total;
}

export function getGovernorateCenterCount(
  dataset: PackCentersData,
  govId: string,
): number {
  const gov = dataset.governorates.find((g) => g.id === govId);
  return gov ? gov.centers.length : 0;
}

export function getGovernorateConqueredCount(
  state: ProgressState,
  dataset: PackCentersData,
  govId: string,
): number {
  const gov = dataset.governorates.find((g) => g.id === govId);
  if (!gov) return 0;
  const saved = state.conqueredCentersByGov[govId];
  if (!saved || saved.length === 0) return 0;
  const validIds = new Set(gov.centers.map((c) => c.id));
  let count = 0;
  for (let i = 0; i < saved.length; i++) {
    if (validIds.has(saved[i])) count++;
  }
  return count;
}

export function getTotalConqueredCenters(
  state: ProgressState,
  dataset: PackCentersData,
): number {
  let total = 0;
  for (let i = 0; i < dataset.governorates.length; i++) {
    total += getGovernorateConqueredCount(state, dataset, dataset.governorates[i].id);
  }
  return total;
}

// =====================================================================
// Store Factory
// =====================================================================

export function createProgressStore(
  storage?: StorageLike,
  storageKey: string = PROGRESS_STORAGE_KEY
): ProgressStore {
  const safeStorage = resolveSafeStorage(storage);
  let state: ProgressState = createDefaultProgressState();

  function persist(): ProgressState {
    safeStorage.setItem(storageKey, JSON.stringify(state));
    return cloneState(state);
  }

  function addPinInternal(arenaId: string, pinId: string): boolean {
    if (!pinId || !arenaId) return false;
    if (arenaId === FULL_EGYPT_ARENA_ID) {
      if (!state.fullEgyptStats.conqueredCapitalIds.includes(pinId)) {
        state.fullEgyptStats.conqueredCapitalIds.push(pinId);
        return true;
      }
      return false;
    }

    const list = state.conqueredCentersByGov[arenaId] ?? [];
    if (!list.includes(pinId)) {
      state.conqueredCentersByGov[arenaId] = [...list, pinId];
      return true;
    }
    return false;
  }

  function load(): ProgressState {
    const rawText = safeStorage.getItem(storageKey);
    if (rawText === null) {
      state = createDefaultProgressState();
      return persist();
    }

    try {
      const parsed: unknown = JSON.parse(rawText);
      const { state: normalized, recovered } = normalizeProgressState(parsed);
      state = normalized;
      if (recovered) {
        return persist();
      }
      return cloneState(state);
    } catch {
      state = createDefaultProgressState();
      return persist();
    }
  }

  function save(nextState?: ProgressState): ProgressState {
    if (nextState !== undefined) {
      const { state: normalized } = normalizeProgressState(nextState);
      state = normalized;
    }
    return persist();
  }

  function reset(): ProgressState {
    safeStorage.removeItem(storageKey);
    state = createDefaultProgressState();
    return persist();
  }

  function setHomeGovernorate(govId: string): ProgressState {
    const trimmed = govId.trim();
    if (!trimmed || trimmed === FULL_EGYPT_ARENA_ID) {
      return cloneState(state);
    }

    const isFirstTimeSelection = state.homeGovId === null;
    state.homeGovId = trimmed;

    if (isFirstTimeSelection) {
      if (!state.unlockedGovernorates.includes(trimmed)) {
        state.unlockedGovernorates = [...state.unlockedGovernorates, trimmed];
      }
    }

    return persist();
  }

  function recordPinConquered(params: RecordPinParams): ProgressState {
    if (params.isHuman === false) {
      return cloneState(state);
    }
    const changed = addPinInternal(params.arenaId, params.pinId);
    if (changed) {
      return persist();
    }
    return cloneState(state);
  }

  function bankAttempt(params: BankAttemptParams): ProgressState {
    const { arenaId, attemptPercent, conqueredPinIds, onlyIfPositive } = params;
    if (!arenaId) return cloneState(state);

    // Completed arena guard: never overwrite or mutate saved Atlas stats for completed arenas
    const alreadyCompleted =
      arenaId === FULL_EGYPT_ARENA_ID
        ? state.fullEgyptStats.completed
        : Boolean(state.governorateStats[arenaId]?.completed);
    if (alreadyCompleted) {
      return cloneState(state);
    }

    let pinsChanged = false;
    if (conqueredPinIds) {
      for (let i = 0; i < conqueredPinIds.length; i++) {
        if (addPinInternal(arenaId, conqueredPinIds[i])) {
          pinsChanged = true;
        }
      }
    }

    const delta = clampPercent(attemptPercent);
    if (onlyIfPositive && delta <= 0) {
      return pinsChanged ? persist() : cloneState(state);
    }

    if (arenaId === FULL_EGYPT_ARENA_ID) {
      state.fullEgyptStats = {
        ...state.fullEgyptStats,
        bestPercent: Math.max(state.fullEgyptStats.bestPercent, delta),
        bankedPercent: clampPercent(
          Math.min(100, state.fullEgyptStats.bankedPercent + delta),
        ),
        attempts: state.fullEgyptStats.attempts + 1,
        conqueredCapitalIds: [...state.fullEgyptStats.conqueredCapitalIds],
      };
      return persist();
    }

    const prev = state.governorateStats[arenaId] ?? {
      completed: false,
      bestPercent: 0,
      stars: 0 as const,
      bankedPercent: 0,
      attempts: 0,
    };

    state.governorateStats[arenaId] = {
      completed: prev.completed,
      bestPercent: Math.max(prev.bestPercent, delta),
      stars: prev.stars,
      bankedPercent: clampPercent(Math.min(100, prev.bankedPercent + delta)),
      attempts: prev.attempts + 1,
    };

    return persist();
  }

  function handleVictory(params: VictoryProgressionParams): ProgressState {
    const {
      arenaId,
      percent,
      stars,
      conqueredPinIds,
      centersDataset,
      neighbors,
      isCompletedReplay,
    } = params;
    const isFreePlay = params.freePlay ?? state.preferences.freePlay;

    const cleanPercent = clampPercent(percent);
    const cleanStars = clampStars(stars);

    // Completed arena replay: ONLY upgrade stars (never mutate bankedPercent, attempts, unlocks, or pins)
    if (isCompletedReplay) {
      if (arenaId === FULL_EGYPT_ARENA_ID) {
        if (cleanStars > state.fullEgyptStats.stars) {
          state.fullEgyptStats = {
            ...state.fullEgyptStats,
            stars: cleanStars,
            conqueredCapitalIds: [...state.fullEgyptStats.conqueredCapitalIds],
          };
          return persist();
        }
        return cloneState(state);
      }

      const prevGov = state.governorateStats[arenaId];
      if (prevGov && cleanStars > prevGov.stars) {
        state.governorateStats[arenaId] = {
          ...prevGov,
          stars: cleanStars,
        };
        return persist();
      }
      return cloneState(state);
    }

    if (conqueredPinIds) {
      for (let i = 0; i < conqueredPinIds.length; i++) {
        addPinInternal(arenaId, conqueredPinIds[i]);
      }
    }

    if (arenaId === FULL_EGYPT_ARENA_ID) {
      state.fullEgyptStats = {
        completed: true,
        bestPercent: Math.max(state.fullEgyptStats.bestPercent, cleanPercent),
        stars: Math.max(state.fullEgyptStats.stars, cleanStars) as 0 | 1 | 2 | 3,
        bankedPercent: 100,
        attempts: state.fullEgyptStats.attempts + 1,
        conqueredCapitalIds: [...state.fullEgyptStats.conqueredCapitalIds],
      };
      return persist();
    }

    const prev = state.governorateStats[arenaId] ?? {
      completed: false,
      bestPercent: 0,
      stars: 0 as const,
      bankedPercent: 0,
      attempts: 0,
    };

    state.governorateStats[arenaId] = {
      completed: true,
      bestPercent: Math.max(prev.bestPercent, cleanPercent),
      stars: Math.max(prev.stars, cleanStars) as 0 | 1 | 2 | 3,
      bankedPercent: 100,
      attempts: prev.attempts + 1,
    };

    // 1P Campaign unlocks all neighbors[] from canonical dataset; 1P Free Play never unlocks neighbors
    if (!isFreePlay) {
      const resolvedNeighbors =
        neighbors ??
        centersDataset?.governorates.find((g) => g.id === arenaId)?.neighbors ??
        [];
      if (resolvedNeighbors.length > 0) {
        state.unlockedGovernorates = dedupeStrings([
          ...state.unlockedGovernorates,
          ...resolvedNeighbors,
        ]);
      }
    }

    return persist();
  }

  function handleMatchEnd(params: MatchEndProgressionParams): ProgressState {
    const {
      arenaId,
      mode,
      outcome,
      freePlay,
      isCompletedReplay,
      percent,
      stars,
      winnerSlot,
      conqueredPinIds,
      centersDataset,
      neighbors,
    } = params;

    if (mode === '2p') {
      if (conqueredPinIds) {
        for (let i = 0; i < conqueredPinIds.length; i++) {
          addPinInternal(arenaId, conqueredPinIds[i]);
        }
      }
      if (winnerSlot === 1) {
        state.session2PTally.p1Wins += 1;
      } else if (winnerSlot === 2) {
        state.session2PTally.p2Wins += 1;
      }
      return persist();
    }

    if (isCompletedReplay) {
      if (outcome === 'VICTORY') {
        return handleVictory({
          arenaId,
          percent: percent ?? 100,
          stars: (stars ?? 1) as 1 | 2 | 3,
          isCompletedReplay: true,
        });
      }
      // Completed replay non-victory: NEVER mutate saved Atlas progress
      return cloneState(state);
    }

    if (outcome === 'VICTORY') {
      return handleVictory({
        arenaId,
        percent: percent ?? 100,
        stars: (stars ?? 1) as 1 | 2 | 3,
        conqueredPinIds,
        freePlay,
        centersDataset,
        neighbors,
      });
    }

    // 1P GAME_OVER: retain conquered pins without marking completed or unlocking neighbors
    if (conqueredPinIds) {
      for (let i = 0; i < conqueredPinIds.length; i++) {
        addPinInternal(arenaId, conqueredPinIds[i]);
      }
    }
    return persist();
  }

  function updatePreferences(patch: Partial<PlayerPreferences>): ProgressState {
    const prev = state.preferences;

    const p1Changed = patch.player1Color !== undefined;
    const p2Changed = patch.player2Color !== undefined;

    const candidateP1: PlayerColorId =
      p1Changed && isValidColorId(patch.player1Color)
        ? patch.player1Color
        : prev.player1Color;
    const candidateP2: PlayerColorId =
      p2Changed && isValidColorId(patch.player2Color)
        ? patch.player2Color
        : prev.player2Color;

    const priority: 'p1' | 'p2' = p2Changed && !p1Changed ? 'p2' : 'p1';
    const resolvedColors = enforceDistinctColors(candidateP1, candidateP2, priority);

    state.preferences = {
      player1Name:
        typeof patch.player1Name === 'string' && patch.player1Name.trim().length > 0
          ? patch.player1Name.trim()
          : prev.player1Name,
      player2Name:
        typeof patch.player2Name === 'string' && patch.player2Name.trim().length > 0
          ? patch.player2Name.trim()
          : prev.player2Name,
      player1Color: resolvedColors.player1Color,
      player2Color: resolvedColors.player2Color,
      difficulty:
        patch.difficulty !== undefined && VALID_DIFFICULTIES.has(patch.difficulty)
          ? patch.difficulty
          : prev.difficulty,
      mode:
        patch.mode !== undefined && VALID_MODES.has(patch.mode)
          ? patch.mode
          : prev.mode,
      mouseSteering:
        typeof patch.mouseSteering === 'boolean'
          ? patch.mouseSteering
          : prev.mouseSteering,
      freePlay:
        typeof patch.freePlay === 'boolean' ? patch.freePlay : prev.freePlay,
      muted: typeof patch.muted === 'boolean' ? patch.muted : prev.muted,
    };

    return persist();
  }

  // Initialize from storage safely on creation
  load();

  return {
    load,
    save,
    reset,
    getState: () => cloneState(state),
    setHomeGovernorate,
    recordPinConquered,
    bankAttempt,
    handleVictory,
    handleMatchEnd,
    updatePreferences,
  };
}
