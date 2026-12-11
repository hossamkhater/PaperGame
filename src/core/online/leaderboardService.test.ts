import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createDefaultProgressState } from '../storage/progressStore';
import type { PendingDeleteEntry, PlayerProfile } from '../storage/profileStore';
import { PUBLIC_NICKNAME_BASES } from '../storage/publicNicknames';
import {
  fetchDailyLeaderboard,
  fetchGlobalLeaderboard,
  flushPendingLeaderboardDeletes,
  isOnlineLeaderboardConfigured,
  syncProfileToLeaderboard,
} from './leaderboardService';

function makeSampleProfile(overrides: Partial<PlayerProfile> = {}): PlayerProfile {
  return {
    id: '11111111-1111-4111-a111-111111111111',
    writeToken: 'abcdef0123456789abcdef0123456789',
    name: 'الطفل الحقيقي سري',
    publicNickname: 'صقر الدلتا #42',
    onlineEnabled: true,
    colorId: 'red',
    avatarShape: 'star_badge',
    createdAt: '2026-05-01T10:00:00.000Z',
    updatedAt: '2026-05-01T10:00:00.000Z',
    dailyStats: {
      date: '2026-05-01',
      govsCompleted: 1,
      centersConquered: 4,
      starsEarned: 3,
      attempts: 2,
    },
    pendingSync: true,
    lastSyncedAt: null,
    ...overrides,
  };
}

describe('leaderboardService (Phase 5B security & offline-first guarantees)', () => {
  const configuredEnv = {
    url: 'https://demo-project.supabase.co/',
    anonKey: 'demo-anon-key',
  };

  it('issues ZERO fetch calls when env is missing, offline, or onlineEnabled=false', async () => {
    const fetchSpy = vi.fn();
    const profile = makeSampleProfile();
    const progress = createDefaultProgressState();

    // Missing env
    expect(isOnlineLeaderboardConfigured({ url: '', anonKey: '' })).toBe(false);
    const missingRes = await syncProfileToLeaderboard(profile, progress, {
      env: { url: '', anonKey: '' },
      fetchFn: fetchSpy as unknown as typeof fetch,
      isOnline: () => true,
    });
    expect(missingRes.skipped).toBe(true);

    // Offline
    const offlineRes = await syncProfileToLeaderboard(profile, progress, {
      env: configuredEnv,
      fetchFn: fetchSpy as unknown as typeof fetch,
      isOnline: () => false,
    });
    expect(offlineRes.skipped).toBe(true);

    // onlineEnabled = false
    const optOutRes = await syncProfileToLeaderboard(
      makeSampleProfile({ onlineEnabled: false }),
      progress,
      {
        env: configuredEnv,
        fetchFn: fetchSpy as unknown as typeof fetch,
        isOnline: () => true,
      },
    );
    expect(optOutRes.skipped).toBe(true);

    // Unconfigured / offline reads also issue zero requests
    const globalSkip = await fetchGlobalLeaderboard(50, {
      env: configuredEnv,
      fetchFn: fetchSpy as unknown as typeof fetch,
      isOnline: () => false,
    });
    const dailySkip = await fetchDailyLeaderboard('2026-05-01', 50, {
      env: { url: '', anonKey: '' },
      fetchFn: fetchSpy as unknown as typeof fetch,
      isOnline: () => true,
    });
    expect(globalSkip.skipped).toBe(true);
    expect(dailySkip.skipped).toBe(true);

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('submits ONLY publicNickname and NEVER exposes local child name over the wire', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(
        JSON.stringify({ ok: true, total_score: 215, daily_score: 0, day_date: '2026-05-01' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const profile = makeSampleProfile({ name: 'سارة أحمد الخاصة جداً' });
    const progress = createDefaultProgressState();
    progress.governorateStats['EG-16'] = {
      bankedPercent: 100,
      attempts: 2,
      bestPercent: 100,
      stars: 3,
      completed: true,
    };
    progress.conqueredCentersByGov['EG-16'] = ['c1', 'c2', 'c3', 'c4'];

    const res = await syncProfileToLeaderboard(profile, progress, {
      env: configuredEnv,
      fetchFn: mockFetch as unknown as typeof fetch,
      isOnline: () => true,
    });

    expect(res.ok).toBe(true);
    expect(calls.length).toBe(1);
    expect(calls[0].url).toBe(
      'https://demo-project.supabase.co/rest/v1/rpc/submit_leaderboard_score',
    );
    const bodyText = String(calls[0].init?.body ?? '');
    expect(bodyText).toContain('صقر الدلتا #42');
    expect(bodyText).not.toContain('سارة أحمد الخاصة جداً');

    const parsedBody = JSON.parse(bodyText) as Record<string, unknown>;
    expect(parsedBody.p_public_nickname).toBe('صقر الدلتا #42');
    expect(parsedBody.p_completed_govs).toBe(1);
    expect(parsedBody.p_conquered_centers).toBe(4);
    expect(parsedBody.p_total_stars).toBe(3);
    expect(parsedBody.p_total_attempts).toBe(2);
    expect('name' in parsedBody).toBe(false);
    expect('p_name' in parsedBody).toBe(false);
  });

  it('uses exact compareLeaderboardEntries order parameters on global & daily queries', async () => {
    const requestedUrls: string[] = [];
    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      const str = String(url);
      requestedUrls.push(str);
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    await fetchGlobalLeaderboard(50, {
      env: configuredEnv,
      fetchFn: mockFetch as unknown as typeof fetch,
      isOnline: () => true,
    });
    await fetchDailyLeaderboard('2026-05-01', 50, {
      env: configuredEnv,
      fetchFn: mockFetch as unknown as typeof fetch,
      isOnline: () => true,
    });

    expect(requestedUrls[0]).toContain(
      'order=total_score.desc,completed_govs.desc,conquered_centers.desc,total_attempts.asc',
    );
    expect(requestedUrls[1]).toContain('day_date=eq.2026-05-01');
    expect(requestedUrls[1]).toContain(
      'order=daily_score.desc,daily_govs.desc,daily_centers.desc,daily_attempts.asc',
    );
  });

  it('flushes pending deletes: removes succeeded/not_found items and retains network failures', async () => {
    const entries: PendingDeleteEntry[] = [
      {
        profileId: 'p-ok',
        writeToken: '11111111111111111111111111111111',
        deletedAt: '2026-05-01T10:00:00.000Z',
      },
      {
        profileId: 'p-notfound',
        writeToken: '22222222222222222222222222222222',
        deletedAt: '2026-05-01T10:00:00.000Z',
      },
      {
        profileId: 'p-fail',
        writeToken: '33333333333333333333333333333333',
        deletedAt: '2026-05-01T10:00:00.000Z',
      },
    ];

    const mockFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { p_profile_id?: string };
      if (body.p_profile_id === 'p-ok') {
        return new Response(JSON.stringify({ ok: true, deleted: true }), { status: 200 });
      }
      if (body.p_profile_id === 'p-notfound') {
        return new Response(
          JSON.stringify({ ok: true, deleted: false, reason: 'not_found' }),
          { status: 200 },
        );
      }
      throw new Error('transient network timeout');
    });

    const res = await flushPendingLeaderboardDeletes(entries, {
      env: configuredEnv,
      fetchFn: mockFetch as unknown as typeof fetch,
      isOnline: () => true,
    });

    expect(res.skipped).toBe(false);
    expect(res.removedProfileIds).toEqual(['p-ok', 'p-notfound']);
    expect(res.retainedDeletes.map((d) => d.profileId)).toEqual(['p-fail']);
  });

  it('keeps the 40-item SQL allowlist in supabase/leaderboard.sql strictly in sync with PUBLIC_NICKNAME_BASES', () => {
    const sqlPath = path.resolve(process.cwd(), 'supabase', 'leaderboard.sql');
    const sqlContent = fs.readFileSync(sqlPath, 'utf8');

    expect(PUBLIC_NICKNAME_BASES.length).toBe(40);
    for (const base of PUBLIC_NICKNAME_BASES) {
      expect(sqlContent).toContain(`'${base}'`);
    }
  });
});
