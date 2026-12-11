import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { getPackById } from '../../content/packs/registry';
import type { PackCentersData } from '../../content/packs/types';
import { COLOR_IDS } from '../render/palette';
import {
  createMemoryStorage,
  createProgressStore,
  FULL_EGYPT_ARENA_ID,
  getGovernorateCenterCount,
  getGovernorateConqueredCount,
  getTotalConqueredCenters,
  getTotalPlayableCenters,
  PROGRESS_SCHEMA_VERSION,
  PROGRESS_STORAGE_KEY,
  type StorageLike,
} from './progressStore';

const ROOT_DIR = path.resolve(__dirname, '../../..');
const egyptPack = getPackById('egypt')!;
const canonicalCentersPath = path.join(
  ROOT_DIR,
  'public',
  egyptPack.centersPath!.replace(/^\.\//, ''),
);
const canonicalDataset: PackCentersData = JSON.parse(
  fs.readFileSync(canonicalCentersPath, 'utf8'),
);

describe('progressStore — Local Progress & Preferences Store', () => {
  it('initializes fresh defaults with EG-14 & EG-16 unlocked, homeGovId = null, and canonical preferences', () => {
    const mem = createMemoryStorage();
    const store = createProgressStore(mem);
    const state = store.getState();

    expect(state.version).toBe(PROGRESS_SCHEMA_VERSION);
    expect(state.homeGovId).toBeNull();
    expect(state.unlockedGovernorates).toEqual(['EG-14', 'EG-16']);
    expect(state.governorateStats).toEqual({});
    expect(state.conqueredCentersByGov).toEqual({});
    expect(state.fullEgyptStats).toEqual({
      completed: false,
      bestPercent: 0,
      stars: 0,
      bankedPercent: 0,
      attempts: 0,
      conqueredCapitalIds: [],
    });
    expect(state.preferences).toEqual({
      player1Name: 'اللاعب 1',
      player2Name: 'اللاعب 2',
      player1Color: 'red',
      player2Color: 'blue',
      difficulty: 'easy',
      mode: '1p',
      mouseSteering: true,
      freePlay: false,
      muted: false,
    });
    expect(state.session2PTally).toEqual({ p1Wins: 0, p2Wins: 0 });
  });

  it('derives total playable centers and per-governorate center counts dynamically from the canonical dataset', () => {
    const expectedTotal = canonicalDataset.governorates.reduce(
      (sum, gov) => sum + gov.centers.length,
      0,
    );
    expect(getTotalPlayableCenters(canonicalDataset)).toBe(expectedTotal);

    const qalyubia = canonicalDataset.governorates.find((g) => g.id === 'EG-16')!;
    expect(getGovernorateCenterCount(canonicalDataset, 'EG-16')).toBe(
      qalyubia.centers.length,
    );
    expect(getGovernorateCenterCount(canonicalDataset, 'UNKNOWN')).toBe(0);
  });

  it('unlocks ONLY the first homeGovId selection; subsequent changes update preference without unlocking or re-locking', () => {
    const mem = createMemoryStorage();
    const store = createProgressStore(mem);

    // First-time home selection: EG-23 (الأقصر)
    const afterFirst = store.setHomeGovernorate('EG-23');
    expect(afterFirst.homeGovId).toBe('EG-23');
    expect(afterFirst.unlockedGovernorates).toEqual(['EG-14', 'EG-16', 'EG-23']);

    // Second home selection: EG-01 (الإسكندرية) — updates preference ONLY!
    const afterSecond = store.setHomeGovernorate('EG-01');
    expect(afterSecond.homeGovId).toBe('EG-01');
    // Must NOT unlock EG-01 and must NOT re-lock EG-23
    expect(afterSecond.unlockedGovernorates).toEqual(['EG-14', 'EG-16', 'EG-23']);
    expect(afterSecond.unlockedGovernorates).not.toContain('EG-01');

    // Persists across reload
    const reloaded = createProgressStore(mem).load();
    expect(reloaded.homeGovId).toBe('EG-01');
    expect(reloaded.unlockedGovernorates).toEqual(['EG-14', 'EG-16', 'EG-23']);
  });

  it('persists conquered pins immediately, deduplicates them, ignores bots, and preserves them after elimination', () => {
    const mem = createMemoryStorage();
    const store = createProgressStore(mem);
    const qalyubia = canonicalDataset.governorates.find((g) => g.id === 'EG-16')!;
    const pin1 = qalyubia.centers[0].id;
    const pin2 = qalyubia.centers[1].id;

    // Bot pin conquest must be ignored
    store.recordPinConquered({ arenaId: 'EG-16', pinId: pin1, isHuman: false });
    expect(store.getState().conqueredCentersByGov['EG-16']).toBeUndefined();

    // Human pin conquest persists immediately and deduplicates
    store.recordPinConquered({ arenaId: 'EG-16', pinId: pin1, isHuman: true });
    store.recordPinConquered({ arenaId: 'EG-16', pinId: pin1, isHuman: true });
    store.recordPinConquered({ arenaId: 'EG-16', pinId: pin2, isHuman: true });

    // Confirm persisted in storage immediately BEFORE match end
    const midMatchReload = createProgressStore(mem).load();
    expect(midMatchReload.conqueredCentersByGov['EG-16']).toEqual([pin1, pin2]);

    // Player is eliminated (GAME_OVER) -> discovered centers survive!
    const afterDeath = store.handleMatchEnd({
      arenaId: 'EG-16',
      mode: '1p',
      outcome: 'GAME_OVER',
    });
    expect(afterDeath.conqueredCentersByGov['EG-16']).toEqual([pin1, pin2]);
    expect(afterDeath.governorateStats['EG-16']).toBeUndefined();
    expect(getGovernorateConqueredCount(afterDeath, canonicalDataset, 'EG-16')).toBe(2);
    expect(getTotalConqueredCenters(afterDeath, canonicalDataset)).toBe(2);
  });

  it('keeps EG-ALL strictly separated in fullEgyptStats.conqueredCapitalIds without polluting conqueredCentersByGov', () => {
    const mem = createMemoryStorage();
    const store = createProgressStore(mem);
    const cairoCap = canonicalDataset.governorates.find((g) => g.id === 'EG-14')!.capitalId;
    const alexCap = canonicalDataset.governorates.find((g) => g.id === 'EG-01')!.capitalId;

    store.recordPinConquered({ arenaId: FULL_EGYPT_ARENA_ID, pinId: cairoCap, isHuman: true });
    store.recordPinConquered({ arenaId: FULL_EGYPT_ARENA_ID, pinId: cairoCap, isHuman: true });
    store.handleMatchEnd({
      arenaId: FULL_EGYPT_ARENA_ID,
      mode: '1p',
      outcome: 'VICTORY',
      freePlay: false,
      percent: 78.5,
      stars: 2,
      conqueredPinIds: [cairoCap, alexCap],
      centersDataset: canonicalDataset,
    });

    const state = store.getState();
    expect(state.conqueredCentersByGov).toEqual({});
    expect(state.conqueredCentersByGov[FULL_EGYPT_ARENA_ID]).toBeUndefined();
    expect(state.governorateStats).toEqual({});
    expect(state.unlockedGovernorates).toEqual(['EG-14', 'EG-16']);
    expect(state.fullEgyptStats).toEqual({
      completed: true,
      bestPercent: 78.5,
      stars: 2,
      bankedPercent: 100,
      attempts: 1,
      conqueredCapitalIds: [cairoCap, alexCap],
    });
    expect(getTotalConqueredCenters(state, canonicalDataset)).toBe(0);

    // Lower subsequent victory never reduces prior Full Egypt progress
    store.handleVictory({
      arenaId: FULL_EGYPT_ARENA_ID,
      percent: 75.0,
      stars: 1,
    });
    expect(store.getState().fullEgyptStats.bestPercent).toBe(78.5);
    expect(store.getState().fullEgyptStats.stars).toBe(2);
  });

  it('unlocks all canonical neighbors[] on 1P Campaign victory and never reduces prior progress', () => {
    const mem = createMemoryStorage();
    const store = createProgressStore(mem);
    const qalyubia = canonicalDataset.governorates.find((g) => g.id === 'EG-16')!;

    const afterWin1 = store.handleMatchEnd({
      arenaId: 'EG-16',
      mode: '1p',
      outcome: 'VICTORY',
      freePlay: false,
      percent: 82.4,
      stars: 3,
      centersDataset: canonicalDataset,
    });

    expect(afterWin1.governorateStats['EG-16']).toEqual({
      completed: true,
      bestPercent: 82.4,
      stars: 3,
      bankedPercent: 100,
      attempts: 1,
    });
    for (const neighborId of qalyubia.neighbors) {
      expect(afterWin1.unlockedGovernorates).toContain(neighborId);
    }

    // Replaying with lower percent & fewer stars must NOT reduce prior progress
    const afterWin2 = store.handleVictory({
      arenaId: 'EG-16',
      percent: 71.0,
      stars: 1,
      freePlay: false,
      isCompletedReplay: true,
      centersDataset: canonicalDataset,
    });
    expect(afterWin2.governorateStats['EG-16']).toEqual({
      completed: true,
      bestPercent: 82.4,
      stars: 3,
      bankedPercent: 100,
      attempts: 1,
    });
  });

  it('saves stats and marks completed in 1P Free Play WITHOUT unlocking neighbors', () => {
    const mem = createMemoryStorage();
    const store = createProgressStore(mem);
    const qalyubia = canonicalDataset.governorates.find((g) => g.id === 'EG-16')!;
    const beforeUnlocks = [...store.getState().unlockedGovernorates];

    const afterFreeWin = store.handleMatchEnd({
      arenaId: 'EG-16',
      mode: '1p',
      outcome: 'VICTORY',
      freePlay: true,
      percent: 76.2,
      stars: 2,
      centersDataset: canonicalDataset,
    });

    expect(afterFreeWin.governorateStats['EG-16']).toEqual({
      completed: true,
      bestPercent: 76.2,
      stars: 2,
      bankedPercent: 100,
      attempts: 1,
    });
    expect(afterFreeWin.unlockedGovernorates).toEqual(beforeUnlocks);
    // Neighbors like EG-05 / EG-07 / EG-08 must remain locked
    const newNeighbors = qalyubia.neighbors.filter((n) => !beforeUnlocks.includes(n));
    expect(newNeighbors.length).toBeGreaterThan(0);
    for (const lockedNeighbor of newNeighbors) {
      expect(afterFreeWin.unlockedGovernorates).not.toContain(lockedNeighbor);
    }
  });

  it('updates ONLY conquered pins and session2PTally in 2P mode without unlocking or completing governorates', () => {
    const mem = createMemoryStorage();
    const store = createProgressStore(mem);
    const qalyubiaPin = canonicalDataset.governorates.find((g) => g.id === 'EG-16')!.centers[0].id;

    // P1 wins round 1
    store.handleMatchEnd({
      arenaId: 'EG-16',
      mode: '2p',
      outcome: 'ROUND_OVER',
      winnerSlot: 1,
      conqueredPinIds: [qalyubiaPin],
      centersDataset: canonicalDataset,
    });
    expect(store.getState().session2PTally).toEqual({ p1Wins: 1, p2Wins: 0 });
    expect(store.getState().conqueredCentersByGov['EG-16']).toEqual([qalyubiaPin]);
    expect(store.getState().governorateStats['EG-16']).toBeUndefined();
    expect(store.getState().unlockedGovernorates).toEqual(['EG-14', 'EG-16']);

    // P2 wins round 2
    store.handleMatchEnd({
      arenaId: 'EG-16',
      mode: '2p',
      outcome: 'ROUND_OVER',
      winnerSlot: 2,
      centersDataset: canonicalDataset,
    });
    expect(store.getState().session2PTally).toEqual({ p1Wins: 1, p2Wins: 1 });

    // Tie round (winnerSlot === null) leaves tally unchanged
    store.handleMatchEnd({
      arenaId: 'EG-16',
      mode: '2p',
      outcome: 'ROUND_OVER',
      winnerSlot: null,
      centersDataset: canonicalDataset,
    });
    expect(store.getState().session2PTally).toEqual({ p1Wins: 1, p2Wins: 1 });
    expect(store.getState().governorateStats).toEqual({});
    expect(store.getState().unlockedGovernorates).toEqual(['EG-14', 'EG-16']);
  });

  it('deterministically enforces distinct valid palette colors for P1 and P2', () => {
    const mem = createMemoryStorage();
    const store = createProgressStore(mem);

    // Defaults: P1 = red, P2 = blue. Setting P1 = blue must auto-resolve P2 to another valid color!
    const s1 = store.updatePreferences({ player1Color: 'blue' });
    expect(s1.preferences.player1Color).toBe('blue');
    expect(s1.preferences.player2Color).not.toBe('blue');
    expect(COLOR_IDS).toContain(s1.preferences.player2Color);

    // Setting P2 to match P1 ('blue') must keep P2 = 'blue' and deterministically resolve P1!
    const s2 = store.updatePreferences({ player2Color: 'blue' });
    expect(s2.preferences.player2Color).toBe('blue');
    expect(s2.preferences.player1Color).not.toBe('blue');
    expect(COLOR_IDS).toContain(s2.preferences.player1Color);

    // Setting both to identical color in one call resolves deterministically
    const s3 = store.updatePreferences({ player1Color: 'green', player2Color: 'green' });
    expect(s3.preferences.player1Color).toBe('green');
    expect(s3.preferences.player2Color).not.toBe('green');
    expect(COLOR_IDS).toContain(s3.preferences.player2Color);
  });

  it('recovers safely from invalid JSON, wrong schema version, and partially malformed stored payloads', () => {
    const mem = createMemoryStorage();

    // 1. Invalid JSON
    mem.setItem(PROGRESS_STORAGE_KEY, '{not valid json!!!');
    const store1 = createProgressStore(mem);
    expect(store1.getState().version).toBe(PROGRESS_SCHEMA_VERSION);
    expect(store1.getState().unlockedGovernorates).toEqual(['EG-14', 'EG-16']);
    // Normalized state was persisted back
    expect(() => JSON.parse(mem.getItem(PROGRESS_STORAGE_KEY)!)).not.toThrow();

    // 2. Wrong schema version
    mem.setItem(PROGRESS_STORAGE_KEY, JSON.stringify({ version: 999, homeGovId: 'EG-01' }));
    const store2 = createProgressStore(mem);
    expect(store2.getState().version).toBe(PROGRESS_SCHEMA_VERSION);
    expect(store2.getState().homeGovId).toBeNull();

    // 3. Partially malformed state (duplicate colors, missing defaults, EG-ALL polluted into conqueredCentersByGov)
    mem.setItem(
      PROGRESS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        homeGovId: 'EG-23',
        unlockedGovernorates: ['EG-23', 123],
        conqueredCentersByGov: {
          'EG-ALL': ['bad-entry'],
          'EG-16': ['eg-16-banha', 'eg-16-banha'],
        },
        preferences: {
          player1Color: 'purple',
          player2Color: 'purple',
          difficulty: 'impossible',
        },
        session2PTally: { p1Wins: -5, p2Wins: 3 },
      }),
    );
    const store3 = createProgressStore(mem);
    const recovered = store3.getState();
    expect(recovered.homeGovId).toBe('EG-23');
    expect(recovered.unlockedGovernorates).toEqual(['EG-14', 'EG-16', 'EG-23']);
    expect(recovered.conqueredCentersByGov['EG-ALL']).toBeUndefined();
    expect(recovered.conqueredCentersByGov['EG-16']).toEqual(['eg-16-banha']);
    expect(recovered.preferences.player1Color).toBe('purple');
    expect(recovered.preferences.player2Color).not.toBe('purple');
    expect(recovered.preferences.difficulty).toBe('easy');
    expect(recovered.session2PTally).toEqual({ p1Wins: 0, p2Wins: 3 });
  });

  it('falls back transparently to in-memory storage when storage throws or is unavailable (zero errors/warnings)', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const brokenStorage: StorageLike = {
      getItem() {
        throw new Error('SecurityError: blocked');
      },
      setItem() {
        throw new Error('QuotaExceededError');
      },
      removeItem() {
        throw new Error('SecurityError: blocked');
      },
    };

    expect(() => {
      const store = createProgressStore(brokenStorage);
      store.setHomeGovernorate('EG-01');
      store.updatePreferences({ muted: true });
      expect(store.getState().homeGovId).toBe('EG-01');
      expect(store.getState().preferences.muted).toBe(true);
      store.reset();
      expect(store.getState().homeGovId).toBeNull();
    }).not.toThrow();

    // Also test default Node/Vitest environment with no storage argument passed
    expect(() => {
      const nodeStore = createProgressStore();
      nodeStore.setHomeGovernorate('EG-27');
      expect(nodeStore.getState().unlockedGovernorates).toContain('EG-27');
    }).not.toThrow();

    expect(warnSpy).not.toHaveBeenCalled();
    expect(errSpy).not.toHaveBeenCalled();

    warnSpy.mockRestore();
    errSpy.mockRestore();
  });

  it('migrates schema v1 -> v2 losslessly, preserving unlocks, pins, stars, bestPercent, preferences, and fullEgyptStats', () => {
    const mem = createMemoryStorage();
    const v1Payload = {
      version: 1,
      homeGovId: 'EG-23',
      unlockedGovernorates: ['EG-14', 'EG-16', 'EG-23', 'EG-07'],
      governorateStats: {
        'EG-16': { completed: true, bestPercent: 88.5, stars: 3 },
        'EG-14': { completed: false, bestPercent: 40.2, stars: 0 },
      },
      conqueredCentersByGov: {
        'EG-16': ['eg-16-banha', 'eg-16-toukh'],
      },
      fullEgyptStats: {
        completed: false,
        bestPercent: 31.4,
        stars: 0,
        conqueredCapitalIds: ['eg-14-cairo'],
      },
      preferences: {
        player1Name: 'أحمد',
        player2Name: 'مريم',
        player1Color: 'green',
        player2Color: 'purple',
        difficulty: 'medium',
        mode: '1p',
        mouseSteering: false,
        freePlay: true,
        muted: true,
      },
      session2PTally: { p1Wins: 4, p2Wins: 2 },
    };

    mem.setItem(PROGRESS_STORAGE_KEY, JSON.stringify(v1Payload));
    const store = createProgressStore(mem);
    const migrated = store.getState();

    expect(migrated.version).toBe(2);
    expect(migrated.homeGovId).toBe('EG-23');
    expect(migrated.unlockedGovernorates).toEqual(['EG-14', 'EG-16', 'EG-23', 'EG-07']);
    expect(migrated.conqueredCentersByGov['EG-16']).toEqual(['eg-16-banha', 'eg-16-toukh']);
    expect(migrated.governorateStats['EG-16']).toEqual({
      completed: true,
      bestPercent: 88.5,
      stars: 3,
      bankedPercent: 100,
      attempts: 0,
    });
    expect(migrated.governorateStats['EG-14']).toEqual({
      completed: false,
      bestPercent: 40.2,
      stars: 0,
      bankedPercent: 0,
      attempts: 0,
    });
    expect(migrated.fullEgyptStats).toEqual({
      completed: false,
      bestPercent: 31.4,
      stars: 0,
      bankedPercent: 0,
      attempts: 0,
      conqueredCapitalIds: ['eg-14-cairo'],
    });
    expect(migrated.preferences.player1Name).toBe('أحمد');
    expect(migrated.preferences.freePlay).toBe(true);
    expect(migrated.session2PTally).toEqual({ p1Wins: 4, p2Wins: 2 });

    // Confirm upgraded v2 payload was persisted back to storage
    const storedJson = JSON.parse(mem.getItem(PROGRESS_STORAGE_KEY)!);
    expect(storedJson.version).toBe(2);
  });

  it('banks 1P attempts cumulatively (23% + 22% -> 45%), skips 0% exit banking, keeps EG-ALL isolated, and shields completed replays', () => {
    const mem = createMemoryStorage();
    const store = createProgressStore(mem);

    // Exiting with 0% gained (onlyIfPositive: true) must NOT increment attempts or bank credit
    const afterZeroExit = store.bankAttempt({
      arenaId: 'EG-16',
      attemptPercent: 0,
      onlyIfPositive: true,
    });
    expect(afterZeroExit.governorateStats['EG-16']).toBeUndefined();

    // Attempt 1 elimination banks 23% and increments attempts -> 1
    const afterA1 = store.bankAttempt({
      arenaId: 'EG-16',
      attemptPercent: 23,
      conqueredPinIds: ['eg-16-banha'],
    });
    expect(afterA1.governorateStats['EG-16']).toEqual({
      completed: false,
      bestPercent: 23,
      stars: 0,
      bankedPercent: 23,
      attempts: 1,
    });

    // Attempt 2 exit with 22% gained (onlyIfPositive: true) banks -> 45% and attempts -> 2
    const afterA2 = store.bankAttempt({
      arenaId: 'EG-16',
      attemptPercent: 22,
      onlyIfPositive: true,
    });
    expect(afterA2.governorateStats['EG-16']).toEqual({
      completed: false,
      bestPercent: 23,
      stars: 0,
      bankedPercent: 45,
      attempts: 2,
    });

    // EG-ALL banks strictly into fullEgyptStats without polluting governorateStats or conqueredCentersByGov
    const afterEgyptBank = store.bankAttempt({
      arenaId: FULL_EGYPT_ARENA_ID,
      attemptPercent: 31.5,
      conqueredPinIds: ['eg-14-cairo'],
    });
    expect(afterEgyptBank.fullEgyptStats.bankedPercent).toBe(31.5);
    expect(afterEgyptBank.fullEgyptStats.attempts).toBe(1);
    expect(afterEgyptBank.fullEgyptStats.conqueredCapitalIds).toEqual(['eg-14-cairo']);
    expect(afterEgyptBank.governorateStats[FULL_EGYPT_ARENA_ID]).toBeUndefined();
    expect(afterEgyptBank.conqueredCentersByGov[FULL_EGYPT_ARENA_ID]).toBeUndefined();

    // Complete EG-16 on attempt 3 with 2 stars
    store.handleMatchEnd({
      arenaId: 'EG-16',
      mode: '1p',
      outcome: 'VICTORY',
      percent: 100,
      stars: 2,
      centersDataset: canonicalDataset,
    });
    const savedCompleted = store.getState().governorateStats['EG-16'];
    expect(savedCompleted).toEqual({
      completed: true,
      bestPercent: 100,
      stars: 2,
      bankedPercent: 100,
      attempts: 3,
    });

    // Completed arena replay: bankAttempt & GAME_OVER must NEVER mutate saved Atlas progress!
    store.bankAttempt({ arenaId: 'EG-16', attemptPercent: 15 });
    store.handleMatchEnd({
      arenaId: 'EG-16',
      mode: '1p',
      outcome: 'GAME_OVER',
      isCompletedReplay: true,
      percent: 15,
    });
    expect(store.getState().governorateStats['EG-16']).toEqual(savedCompleted);

    // Replay VICTORY with 1 star must NOT reduce saved 2 stars
    store.handleMatchEnd({
      arenaId: 'EG-16',
      mode: '1p',
      outcome: 'VICTORY',
      isCompletedReplay: true,
      percent: 100,
      stars: 1,
    });
    expect(store.getState().governorateStats['EG-16'].stars).toBe(2);

    // Replay VICTORY with 3 stars upgrades stars ONLY (attempts/bankedPercent untouched)
    store.handleMatchEnd({
      arenaId: 'EG-16',
      mode: '1p',
      outcome: 'VICTORY',
      isCompletedReplay: true,
      percent: 100,
      stars: 3,
    });
    expect(store.getState().governorateStats['EG-16']).toEqual({
      completed: true,
      bestPercent: 100,
      stars: 3,
      bankedPercent: 100,
      attempts: 3,
    });
  });

  it('enforces single-bank per attempt across elimination + exit + pagehide and resets cleanly on rematch', () => {
    const mem = createMemoryStorage();
    const store = createProgressStore(mem);

    // Mirrors GameView.tsx attemptBankedRef guard lifecycle across 2 consecutive attempts
    const createAttemptBanker = () => {
      let attemptBanked = false;
      return {
        bankOnce(arenaId: string, pct: number, reason: 'elimination' | 'exit' | 'pagehide') {
          if (attemptBanked) return;
          if ((reason === 'exit' || reason === 'pagehide') && pct <= 0) return;
          attemptBanked = true;
          store.bankAttempt({
            arenaId,
            attemptPercent: pct,
            onlyIfPositive: reason !== 'elimination',
          });
        },
        resetForRematch() {
          attemptBanked = false;
        },
      };
    };

    const banker = createAttemptBanker();
    // Attempt 1: eliminated with 23% -> banks ONCE; subsequent exit + pagehide are strictly ignored!
    banker.bankOnce('EG-16', 23, 'elimination');
    banker.bankOnce('EG-16', 23, 'exit');
    banker.bankOnce('EG-16', 23, 'pagehide');
    expect(store.getState().governorateStats['EG-16']).toEqual({
      completed: false,
      bestPercent: 23,
      stars: 0,
      bankedPercent: 23,
      attempts: 1,
    });

    // Rematch ("محاولة جديدة") resets guard -> Attempt 2 banks 22% -> total 45%, attempts 2!
    banker.resetForRematch();
    banker.bankOnce('EG-16', 22, 'elimination');
    banker.bankOnce('EG-16', 22, 'pagehide');
    expect(store.getState().governorateStats['EG-16']).toEqual({
      completed: false,
      bestPercent: 23,
      stars: 0,
      bankedPercent: 45,
      attempts: 2,
    });
  });
});
