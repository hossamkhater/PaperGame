import { describe, expect, it } from 'vitest';
import {
  createProfileStore,
  DEFAULT_FIRST_PROFILE_NAME,
  getCairoDateString,
  PROFILES_STORAGE_KEY,
} from './profileStore';
import {
  createMemoryStorage,
  createProgressStore,
  getProfileProgressStorageKey,
  LEGACY_PROGRESS_V2_STORAGE_KEY,
  PROGRESS_STORAGE_KEY,
} from './progressStore';
import { isValidPublicNickname } from './publicNicknames';

describe('profileStore', () => {
  it('initializes with a single default profile on fresh launch and onlineEnabled=false', () => {
    const storage = createMemoryStorage();
    const store = createProfileStore(storage, () => 0.25);
    const state = store.load(new Date('2026-05-01T10:00:00Z'));

    expect(state.version).toBe(1);
    expect(state.profiles.length).toBe(1);
    expect(state.activeProfileId).toBe(state.profiles[0].id);
    expect(state.profiles[0].name).toBe(DEFAULT_FIRST_PROFILE_NAME);
    expect(state.profiles[0].onlineEnabled).toBe(false);
    expect(isValidPublicNickname(state.profiles[0].publicNickname)).toBe(true);
    expect(storage.getItem(PROFILES_STORAGE_KEY)).not.toBeNull();
  });

  it('losslessly copies legacy progress:v2 without deleting or modifying legacy keys', () => {
    const storage = createMemoryStorage();
    const legacyStore = createProgressStore(storage, LEGACY_PROGRESS_V2_STORAGE_KEY);
    legacyStore.load();
    legacyStore.recordPinConquered({
      arenaId: 'EG-16',
      pinId: 'EG-16-benha',
      isHuman: true,
    });
    legacyStore.updatePreferences({ player1Color: 'green', player1Name: 'سيف' });
    const legacySnapshotRaw = storage.getItem(LEGACY_PROGRESS_V2_STORAGE_KEY);
    expect(legacySnapshotRaw).not.toBeNull();

    const profileStore = createProfileStore(storage, () => 0.1);
    const state = profileStore.load();
    const first = state.profiles[0];

    expect(first.colorId).toBe('green');
    expect(first.onlineEnabled).toBe(false);

    // Migrated copy has the pins
    const copiedProgress = profileStore.readProfileProgress(first.id);
    expect(copiedProgress.conqueredCentersByGov['EG-16']).toContain('EG-16-benha');

    // Legacy key MUST remain completely intact
    expect(storage.getItem(LEGACY_PROGRESS_V2_STORAGE_KEY)).toBe(legacySnapshotRaw);
  });

  it('falls back to legacy progress:v1 copy when v2 is absent and leaves v1 intact', () => {
    const storage = createMemoryStorage();
    const legacyV1Payload = JSON.stringify({
      version: 1,
      unlockedGovernorates: ['EG-14', 'EG-16', 'EG-12'],
      governorateStats: {
        'EG-16': { bestPercent: 100, stars: 3, completed: true },
      },
      conqueredCentersByGov: { 'EG-16': ['EG-16-toukh'] },
      preferences: { player1Color: 'orange' },
    });
    storage.setItem(PROGRESS_STORAGE_KEY, legacyV1Payload);

    const profileStore = createProfileStore(storage);
    const state = profileStore.load();
    const first = state.profiles[0];

    expect(first.colorId).toBe('orange');
    const migrated = profileStore.readProfileProgress(first.id);
    expect(migrated.governorateStats['EG-16']?.completed).toBe(true);
    expect(migrated.conqueredCentersByGov['EG-16']).toContain('EG-16-toukh');
    expect(storage.getItem(PROGRESS_STORAGE_KEY)).toBe(legacyV1Payload);
  });

  it('creates isolated progress per profile and switches cleanly', () => {
    const storage = createMemoryStorage();
    const profileStore = createProfileStore(storage);
    const initial = profileStore.load();
    const firstId = initial.activeProfileId;

    // Seed progress on profile 1
    const p1Store = createProgressStore(storage, getProfileProgressStorageKey(firstId));
    p1Store.load();
    p1Store.recordPinConquered({ arenaId: 'EG-16', pinId: 'p1-pin', isHuman: true });

    // Create profile 2
    const second = profileStore.createProfile({
      name: 'سلمى',
      colorId: 'pink',
      avatarShape: 'star_badge',
    });
    expect(second.onlineEnabled).toBe(false);
    expect(profileStore.getActiveProfile().id).toBe(second.id);

    const p2Progress = profileStore.readProfileProgress(second.id);
    expect(p2Progress.conqueredCentersByGov['EG-16']).toBeUndefined();
    expect(p2Progress.preferences.player1Name).toBe('سلمى');
    expect(p2Progress.preferences.player1Color).toBe('pink');

    // Switch back to profile 1
    profileStore.switchProfile(firstId);
    expect(profileStore.getActiveProfile().id).toBe(firstId);
    expect(
      profileStore.readProfileProgress(firstId).conqueredCentersByGov['EG-16'],
    ).toContain('p1-pin');
  });

  it('forbids deleting the sole remaining profile and queues pendingDeletes for online-enabled deletes', () => {
    const storage = createMemoryStorage();
    const profileStore = createProfileStore(storage);
    const init = profileStore.load();
    const firstId = init.activeProfileId;

    // Cannot delete when only 1 profile exists
    const soleAttempt = profileStore.deleteProfile(firstId);
    expect(soleAttempt.deleted).toBe(false);
    expect(soleAttempt.reason).toBe('last_profile');
    expect(soleAttempt.state.profiles.length).toBe(1);

    // Create two more: one local-only, one online-enabled
    const localSecond = profileStore.createProfile({ name: 'عمر' });
    const onlineThird = profileStore.createProfile({ name: 'نور' });
    profileStore.updateProfile(onlineThird.id, { onlineEnabled: true });

    // Delete local-only -> should NOT queue pendingDeletes
    const delLocal = profileStore.deleteProfile(localSecond.id);
    expect(delLocal.deleted).toBe(true);
    expect(delLocal.state.pendingDeletes.length).toBe(0);
    expect(storage.getItem(getProfileProgressStorageKey(localSecond.id))).toBeNull();

    // Delete online-enabled active profile -> switches to firstId and queues pendingDeletes
    const delOnline = profileStore.deleteProfile(onlineThird.id);
    expect(delOnline.deleted).toBe(true);
    expect(delOnline.state.activeProfileId).toBe(firstId);
    expect(delOnline.state.pendingDeletes.length).toBe(1);
    expect(delOnline.state.pendingDeletes[0].profileId).toBe(onlineThird.id);
    expect(delOnline.state.pendingDeletes[0].writeToken).toBe(onlineThird.writeToken);
  });

  it('resets dailyStats automatically when the Africa/Cairo date rolls over', () => {
    const storage = createMemoryStorage();
    const profileStore = createProfileStore(storage);
    const day1 = new Date('2026-05-01T12:00:00Z');
    const state = profileStore.load(day1);
    const id = state.activeProfileId;

    const updated = profileStore.recordDailyDelta(
      id,
      { govsDelta: 1, centersDelta: 5, starsDelta: 3, attemptsDelta: 2 },
      day1,
    );
    expect(updated?.dailyStats).toEqual({
      date: getCairoDateString(day1),
      govsCompleted: 1,
      centersConquered: 5,
      starsEarned: 3,
      attempts: 2,
    });

    // Next Cairo day
    const day2 = new Date('2026-05-02T12:00:00Z');
    const reloaded = profileStore.load(day2);
    expect(reloaded.profiles[0].dailyStats).toEqual({
      date: getCairoDateString(day2),
      govsCompleted: 0,
      centersConquered: 0,
      starsEarned: 0,
      attempts: 0,
    });
  });

  it('recovers gracefully from malformed JSON without throwing', () => {
    const storage = createMemoryStorage();
    storage.setItem(PROFILES_STORAGE_KEY, '{corrupt json!!!');
    const profileStore = createProfileStore(storage);
    const state = profileStore.load();
    expect(state.profiles.length).toBe(1);
    expect(state.profiles[0].name).toBe(DEFAULT_FIRST_PROFILE_NAME);
  });

  it('queues pendingDeletes and resets lastSyncedAt when disabling onlineEnabled, and drains via markProfileSynced/removePendingDeletes', () => {
    const storage = createMemoryStorage();
    const profileStore = createProfileStore(storage);
    const state = profileStore.load();
    const id = state.activeProfileId;

    // Enable online sync
    const enabled = profileStore.updateProfile(id, { onlineEnabled: true });
    expect(enabled?.onlineEnabled).toBe(true);
    expect(enabled?.pendingSync).toBe(true);

    // Mark synced
    const synced = profileStore.markProfileSynced(id, '2026-05-01T12:00:00.000Z');
    expect(synced?.pendingSync).toBe(false);
    expect(synced?.lastSyncedAt).toBe('2026-05-01T12:00:00.000Z');

    // Disable online sync -> must queue pendingDeletes & reset lastSyncedAt
    const disabled = profileStore.updateProfile(id, { onlineEnabled: false });
    expect(disabled?.onlineEnabled).toBe(false);
    expect(disabled?.pendingSync).toBe(false);
    expect(disabled?.lastSyncedAt).toBeNull();

    const afterDisable = profileStore.getState();
    expect(afterDisable.pendingDeletes.length).toBe(1);
    expect(afterDisable.pendingDeletes[0].profileId).toBe(id);

    // Drain queued delete
    const drained = profileStore.removePendingDeletes([id]);
    expect(drained.pendingDeletes).toEqual([]);
  });
});
