import React, { useEffect, useMemo, useState } from 'react';
import { playUiTap } from '../core/audio/sfx';
import {
  compareLeaderboardEntries,
  computeDailyScore,
  computeProfileStats,
} from '../core/game/scoring';
import {
  fetchDailyLeaderboard,
  fetchGlobalLeaderboard,
  isNavigatorOnline,
  isOnlineLeaderboardConfigured,
  type DailyLeaderboardRow,
  type GlobalLeaderboardRow,
} from '../core/online/leaderboardService';
import { PLAYER_COLORS } from '../core/render/palette';
import {
  getCairoDateString,
  type ProfilesState,
} from '../core/storage/profileStore';
import type { ProgressState } from '../core/storage/progressStore';
import { HkGamesLogo } from './HkGamesLogo';
import { AvatarShapeIcon } from './SetupModal';

export interface LeaderboardModalProps {
  profilesState: ProfilesState;
  readProfileProgress: (profileId: string) => ProgressState;
  totalGovernorates: number;
  totalPlayableCenters: number;
  onClose: () => void;
}

type LeaderboardTab = 'local' | 'daily' | 'global';

function rankBadge(index: number): string {
  if (index === 0) return '🥇';
  if (index === 1) return '🥈';
  if (index === 2) return '🥉';
  return `#${index + 1}`;
}

export const LeaderboardModal: React.FC<LeaderboardModalProps> = ({
  profilesState,
  readProfileProgress,
  totalGovernorates,
  totalPlayableCenters,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<LeaderboardTab>('local');
  const [isOnline, setIsOnline] = useState<boolean>(() => isNavigatorOnline());
  const isConfigured = isOnlineLeaderboardConfigured();

  const [globalRows, setGlobalRows] = useState<GlobalLeaderboardRow[]>([]);
  const [dailyRows, setDailyRows] = useState<DailyLeaderboardRow[]>([]);
  const [loadingRemote, setLoadingRemote] = useState(false);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        playUiTap();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => {
    const updateNet = () => setIsOnline(isNavigatorOnline());
    window.addEventListener('online', updateNet);
    window.addEventListener('offline', updateNet);
    return () => {
      window.removeEventListener('online', updateNet);
      window.removeEventListener('offline', updateNet);
    };
  }, []);

  useEffect(() => {
    if (activeTab === 'local') return;
    if (!isConfigured || !isOnline) {
      setLoadingRemote(false);
      setRemoteError(null);
      return;
    }

    let cancelled = false;
    setLoadingRemote(true);
    setRemoteError(null);

    const runFetch = async () => {
      if (activeTab === 'global') {
        const res = await fetchGlobalLeaderboard(50);
        if (cancelled) return;
        setLoadingRemote(false);
        if (res.ok) {
          setGlobalRows(res.rows);
        } else if (!res.skipped) {
          setRemoteError('تعذر تحديث اللوحة الآن — جرّب مرة أخرى.');
        }
      } else {
        const res = await fetchDailyLeaderboard(getCairoDateString(), 50);
        if (cancelled) return;
        setLoadingRemote(false);
        if (res.ok) {
          setDailyRows(res.rows);
        } else if (!res.skipped) {
          setRemoteError('تعذر تحديث قائمة أبطال اليوم الآن — جرّب مرة أخرى.');
        }
      }
    };

    void runFetch();
    return () => {
      cancelled = true;
    };
  }, [activeTab, isConfigured, isOnline, reloadNonce]);

  const rankedLocalEntries = useMemo(() => {
    return profilesState.profiles
      .map((profile) => {
        const progress = readProfileProgress(profile.id);
        const stats = computeProfileStats(progress);
        return { profile, stats };
      })
      .sort((a, b) => {
        const cmp = compareLeaderboardEntries(
          {
            score: a.stats.totalScore,
            completedGovs: a.stats.completedGovs,
            conqueredCenters: a.stats.conqueredCenters,
            totalAttempts: a.stats.totalAttempts,
          },
          {
            score: b.stats.totalScore,
            completedGovs: b.stats.completedGovs,
            conqueredCenters: b.stats.conqueredCenters,
            totalAttempts: b.stats.totalAttempts,
          }
        );
        if (cmp !== 0) return cmp;
        return a.profile.name.localeCompare(b.profile.name, 'ar');
      });
  }, [profilesState.profiles, readProfileProgress]);

  const activeIndex = rankedLocalEntries.findIndex(
    (entry) => entry.profile.id === profilesState.activeProfileId
  );
  const activeEntry =
    (activeIndex >= 0 ? rankedLocalEntries[activeIndex] : rankedLocalEntries[0]) ?? null;
  const activeProfileId = activeEntry?.profile.id ?? profilesState.activeProfileId;

  const canQueryOnline = isConfigured && isOnline;

  return (
    <div
      data-testid="leaderboard-modal"
      role="dialog"
      aria-modal="true"
      aria-label="لوحة المتصدرين"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-3 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          playUiTap();
          onClose();
        }
      }}
    >
      <div className="flex max-h-[90dvh] w-full max-w-xl flex-col overflow-hidden rounded-3xl border-4 border-[#1E3A5F] bg-white shadow-2xl">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b-2 border-slate-100 px-4 py-3 sm:px-5">
          <div className="flex items-center gap-2.5">
            <HkGamesLogo size="sm" />
            <div>
              <h2 className="text-lg font-black text-slate-900 sm:text-xl">
                لوحة المتصدرين 🏆
              </h2>
              <p className="text-xs font-bold text-slate-600">
                ترتيب أبطال الفتح حسب المحافظات والنجوم والمراكز
              </p>
            </div>
          </div>
          <button
            type="button"
            data-testid="close-leaderboard-button"
            onClick={() => {
              playUiTap();
              onClose();
            }}
            aria-label="إغلاق"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-2xl bg-slate-100 text-lg font-black text-slate-800 hover:bg-slate-200"
          >
            ✕
          </button>
        </div>

        {/* Active Player Summary Card */}
        {activeEntry && (
          <div
            data-testid="leaderboard-active-summary"
            className="shrink-0 border-b-2 border-[#007BFF]/15 bg-[#F0F8FF] px-4 py-2.5 sm:px-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="rounded-xl bg-white px-2.5 py-1 text-xs font-black text-[#0055B8] shadow-xs">
                  ترتيبك: {rankBadge(activeIndex >= 0 ? activeIndex : 0)}
                </span>
                <span className="text-sm font-black text-slate-900">
                  {activeEntry.profile.name}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-black">
                <span className="rounded-lg bg-amber-100 px-2 py-0.5 text-amber-900">
                  {activeEntry.stats.totalScore} نقطة
                </span>
                <span className="rounded-lg bg-emerald-100 px-2 py-0.5 text-emerald-900">
                  {activeEntry.stats.completedGovs}/{totalGovernorates} محافظة
                </span>
                <span className="rounded-lg bg-sky-100 px-2 py-0.5 text-sky-900">
                  {activeEntry.stats.conqueredCenters}/{totalPlayableCenters} مركز
                </span>
                <span className="rounded-lg bg-yellow-100 px-2 py-0.5 text-yellow-900">
                  ★ {activeEntry.stats.totalStars}
                </span>
                <span className="rounded-lg bg-slate-200 px-2 py-0.5 text-slate-800">
                  {activeEntry.stats.totalAttempts} محاولة
                </span>
              </div>
            </div>
          </div>
        )}

        {/* 3 Tabs */}
        <div className="grid shrink-0 grid-cols-3 gap-1.5 border-b-2 border-slate-100 bg-[#F8FBFF] px-4 py-2.5">
          <button
            type="button"
            data-testid="leaderboard-tab-local"
            onClick={() => {
              playUiTap();
              setActiveTab('local');
            }}
            className={`min-h-[40px] rounded-xl px-2 py-1.5 text-xs font-black transition sm:text-sm ${
              activeTab === 'local'
                ? 'border-b-2 border-[#0055B8] bg-[#007BFF] text-white shadow-xs'
                : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            على هذا الجهاز
          </button>
          <button
            type="button"
            data-testid="leaderboard-tab-daily"
            onClick={() => {
              playUiTap();
              setActiveTab('daily');
            }}
            className={`min-h-[40px] rounded-xl px-2 py-1.5 text-xs font-black transition sm:text-sm ${
              activeTab === 'daily'
                ? 'border-b-2 border-[#D4A800] bg-[#FFD600] text-slate-900 shadow-xs'
                : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            أبطال اليوم
          </button>
          <button
            type="button"
            data-testid="leaderboard-tab-global"
            onClick={() => {
              playUiTap();
              setActiveTab('global');
            }}
            className={`min-h-[40px] rounded-xl px-2 py-1.5 text-xs font-black transition sm:text-sm ${
              activeTab === 'global'
                ? 'border-b-2 border-[#009E36] bg-[#00D64B] text-white shadow-xs'
                : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            الأفضل عالمياً
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-4 sm:p-5">
          {activeTab === 'local' && (
            <div data-testid="leaderboard-local-panel" className="space-y-2.5">
              {rankedLocalEntries.map(({ profile, stats }, idx) => {
                const isActive = profile.id === profilesState.activeProfileId;
                const theme = PLAYER_COLORS[profile.colorId];
                return (
                  <div
                    key={profile.id}
                    data-testid={`leaderboard-row-${profile.id}`}
                    className={`flex flex-wrap items-center justify-between gap-2 rounded-2xl border-2 p-3 ${
                      isActive
                        ? 'border-[#007BFF] bg-[#F0F8FF] shadow-xs'
                        : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-sm font-black text-slate-900">
                        {rankBadge(idx)}
                      </span>
                      <AvatarShapeIcon
                        shapeId={profile.avatarShape}
                        fill={theme.fill}
                        stroke={theme.avatarBorder ?? theme.depth}
                        className="h-8 w-8 shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-sm font-black text-slate-900 sm:text-base">
                            {profile.name}
                          </span>
                          {isActive && (
                            <span className="rounded-full bg-[#007BFF] px-2 py-0.5 text-[10px] font-black text-white">
                              أنت
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-bold text-slate-600">
                          {profile.publicNickname}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-xs font-black">
                      <span
                        data-testid={`leaderboard-score-${profile.id}`}
                        className="rounded-xl bg-amber-100 px-2.5 py-1 text-amber-900"
                      >
                        {stats.totalScore} نقطة
                      </span>
                      <span className="rounded-xl bg-emerald-100 px-2 py-1 text-emerald-900">
                        {stats.completedGovs}/{totalGovernorates}
                      </span>
                      <span className="rounded-xl bg-sky-100 px-2 py-1 text-sky-900">
                        {stats.conqueredCenters}/{totalPlayableCenters}
                      </span>
                      <span className="rounded-xl bg-yellow-100 px-2 py-1 text-yellow-900">
                        ★ {stats.totalStars}
                      </span>
                      <span className="rounded-xl bg-slate-100 px-2 py-1 text-slate-700">
                        {stats.totalAttempts} محاولة
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {activeTab === 'daily' && (
            <div data-testid="leaderboard-daily-panel" className="space-y-3">
              {!canQueryOnline ? (
                <div className="rounded-2xl border-2 border-amber-300 bg-amber-50 p-4 text-center">
                  <div className="text-3xl">☀️</div>
                  <h3 className="mt-1 text-base font-black text-slate-900">
                    {!isOnline
                      ? 'أبطال اليوم (غير متصل بالإنترنت)'
                      : 'أبطال اليوم (الوضع الأوفلاين نشط)'}
                  </h3>
                  <p className="mt-1 text-xs font-bold leading-relaxed text-slate-700">
                    {!isOnline
                      ? 'أنت تلعب أوفلاين حالياً — سيتم تحميل قائمة أبطال اليوم فور عودة الاتصال بالإنترنت.'
                      : 'مشاركة الألقاب الآمنة تعمل عند ضبط خادم الترتيب وموافقة ولي الأمر في ملف اللاعب.'}
                  </p>
                </div>
              ) : (
                <>
                  {activeEntry && !activeEntry.profile.onlineEnabled && (
                    <div className="rounded-2xl border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-xs font-bold text-sky-900">
                      مشاركة نتيجتك اليوم تتطلب تفعيل المزامنة الأونلاين عبر بوابة ولي الأمر في
                      ملف اللاعب (الاسم الحقيقي لا يغادر الجهاز أبداً).
                    </div>
                  )}

                  <div className="flex items-center justify-between">
                    <span className="text-xs font-black text-slate-600">
                      توقيت القاهرة ({getCairoDateString()})
                    </span>
                    <button
                      type="button"
                      data-testid="leaderboard-refresh-button"
                      onClick={() => {
                        playUiTap();
                        setReloadNonce((n) => n + 1);
                      }}
                      className="min-h-[36px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-black text-slate-800 hover:bg-slate-50"
                    >
                      تحديث ↻
                    </button>
                  </div>

                  {loadingRemote && (
                    <div className="rounded-2xl border-2 border-slate-200 bg-slate-50 p-4 text-center text-sm font-black text-slate-600">
                      جارٍ تحميل أبطال اليوم...
                    </div>
                  )}

                  {remoteError && !loadingRemote && (
                    <div className="rounded-2xl border border-rose-200 bg-rose-50 p-3 text-center text-xs font-bold text-rose-700">
                      {remoteError}
                    </div>
                  )}

                  {!loadingRemote && !remoteError && dailyRows.length === 0 && (
                    <div className="rounded-2xl border-2 border-slate-200 bg-slate-50 p-4 text-center text-xs font-bold text-slate-600">
                      لا توجد نتائج مسجلة اليوم حتى الآن — كن أول بطل يفتح محافظة اليوم!
                    </div>
                  )}

                  {dailyRows.map((row, idx) => {
                    const isSelf = row.profile_id === activeProfileId;
                    const theme = PLAYER_COLORS[row.color_id];
                    return (
                      <div
                        key={row.profile_id}
                        className={`flex flex-wrap items-center justify-between gap-2 rounded-2xl border-2 p-3 ${
                          isSelf
                            ? 'border-[#007BFF] bg-[#F0F8FF]'
                            : 'border-slate-200 bg-white'
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-sm font-black text-slate-900">
                            {rankBadge(idx)}
                          </span>
                          <AvatarShapeIcon
                            shapeId={row.avatar_shape}
                            fill={theme.fill}
                            stroke={theme.avatarBorder ?? theme.depth}
                            className="h-8 w-8 shrink-0"
                          />
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-sm font-black text-slate-900">
                              {row.public_nickname}
                            </span>
                            {isSelf && (
                              <span className="rounded-full bg-[#007BFF] px-2 py-0.5 text-[10px] font-black text-white">
                                أنت
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 text-xs font-black">
                          <span className="rounded-xl bg-amber-100 px-2.5 py-1 text-amber-900">
                            {row.daily_score} نقطة
                          </span>
                          <span className="rounded-xl bg-emerald-100 px-2 py-1 text-emerald-900">
                            {row.daily_govs} محافظة
                          </span>
                          <span className="rounded-xl bg-sky-100 px-2 py-1 text-sky-900">
                            {row.daily_centers} مركز
                          </span>
                          <span className="rounded-xl bg-yellow-100 px-2 py-1 text-yellow-900">
                            ★ {row.daily_stars}
                          </span>
                          <span className="rounded-xl bg-slate-100 px-2 py-1 text-slate-700">
                            {row.daily_attempts} محاولة
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </>
              )}

              {activeEntry && (
                <div className="rounded-2xl border-2 border-slate-200 bg-white p-4">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs font-black text-slate-600">
                    <span>إنجاز {activeEntry.profile.name} اليوم (بتوقيت القاهرة)</span>
                    <div className="flex items-center gap-2">
                      <span className="rounded-lg bg-amber-100 px-2 py-0.5 text-amber-900">
                        {computeDailyScore(activeEntry.profile.dailyStats)} نقطة اليوم
                      </span>
                      <span dir="ltr">{activeEntry.profile.dailyStats.date}</span>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div className="rounded-xl bg-sky-50 p-2.5 text-center">
                      <div className="text-lg font-black text-sky-900">
                        {activeEntry.profile.dailyStats.centersConquered}
                      </div>
                      <div className="text-[11px] font-bold text-slate-600">مراكز اليوم</div>
                    </div>
                    <div className="rounded-xl bg-emerald-50 p-2.5 text-center">
                      <div className="text-lg font-black text-emerald-900">
                        {activeEntry.profile.dailyStats.govsCompleted}
                      </div>
                      <div className="text-[11px] font-bold text-slate-600">محافظات اليوم</div>
                    </div>
                    <div className="rounded-xl bg-amber-50 p-2.5 text-center">
                      <div className="text-lg font-black text-amber-900">
                        {activeEntry.profile.dailyStats.starsEarned}
                      </div>
                      <div className="text-[11px] font-bold text-slate-600">نجوم اليوم</div>
                    </div>
                    <div className="rounded-xl bg-slate-100 p-2.5 text-center">
                      <div className="text-lg font-black text-slate-900">
                        {activeEntry.profile.dailyStats.attempts}
                      </div>
                      <div className="text-[11px] font-bold text-slate-600">محاولات اليوم</div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'global' && (
            <div data-testid="leaderboard-global-panel" className="space-y-3">
              {!canQueryOnline ? (
                <div className="rounded-2xl border-2 border-emerald-300 bg-emerald-50 p-5 text-center">
                  <div className="text-3xl">🌍</div>
                  <h3 className="mt-1 text-base font-black text-slate-900">
                    {!isOnline
                      ? 'الأفضل عالمياً (غير متصل بالإنترنت)'
                      : 'لوحة الأفضل عالمياً (الوضع الأوفلاين نشط)'}
                  </h3>
                  <p className="mt-1 text-xs font-bold leading-relaxed text-slate-700">
                    {!isOnline
                      ? 'أنت تلعب أوفلاين حالياً — سيتم تحميل الترتيب العالمي فور عودة الاتصال بالإنترنت.'
                      : 'الترتيب العالمي يستخدم الألقاب الآمنة فقط عند ربط الخادم وموافقة ولي الأمر — اللعب والحفظ محليان 100%.'}
                  </p>
                </div>
              ) : (
                <>
                  {activeEntry && !activeEntry.profile.onlineEnabled && (
                    <div className="rounded-2xl border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-xs font-bold text-sky-900">
                      مشاركة اسمك الآمن في الترتيب العالمي تتطلب تفعيل المزامنة الأونلاين عبر
                      بوابة ولي الأمر في ملف اللاعب.
                    </div>
                  )}

                  <div className="flex items-center justify-between">
                    <span className="text-xs font-black text-slate-600">
                      أفضل 50 بطلاً حول العالم (باللقب الآمن فقط)
                    </span>
                    <button
                      type="button"
                      data-testid="leaderboard-refresh-button"
                      onClick={() => {
                        playUiTap();
                        setReloadNonce((n) => n + 1);
                      }}
                      className="min-h-[36px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-black text-slate-800 hover:bg-slate-50"
                    >
                      تحديث ↻
                    </button>
                  </div>

                  {loadingRemote && (
                    <div className="rounded-2xl border-2 border-slate-200 bg-slate-50 p-4 text-center text-sm font-black text-slate-600">
                      جارٍ تحميل الأفضل عالمياً...
                    </div>
                  )}

                  {remoteError && !loadingRemote && (
                    <div className="rounded-2xl border border-rose-200 bg-rose-50 p-3 text-center text-xs font-bold text-rose-700">
                      {remoteError}
                    </div>
                  )}

                  {!loadingRemote && !remoteError && globalRows.length === 0 && (
                    <div className="rounded-2xl border-2 border-slate-200 bg-slate-50 p-4 text-center text-xs font-bold text-slate-600">
                      لا توجد نتائج مسجلة بعد على الخادم.
                    </div>
                  )}

                  {globalRows.map((row, idx) => {
                    const isSelf = row.profile_id === activeProfileId;
                    const theme = PLAYER_COLORS[row.color_id];
                    return (
                      <div
                        key={row.profile_id}
                        className={`flex flex-wrap items-center justify-between gap-2 rounded-2xl border-2 p-3 ${
                          isSelf
                            ? 'border-[#007BFF] bg-[#F0F8FF]'
                            : 'border-slate-200 bg-white'
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-sm font-black text-slate-900">
                            {rankBadge(idx)}
                          </span>
                          <AvatarShapeIcon
                            shapeId={row.avatar_shape}
                            fill={theme.fill}
                            stroke={theme.avatarBorder ?? theme.depth}
                            className="h-8 w-8 shrink-0"
                          />
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-sm font-black text-slate-900">
                              {row.public_nickname}
                            </span>
                            {isSelf && (
                              <span className="rounded-full bg-[#007BFF] px-2 py-0.5 text-[10px] font-black text-white">
                                أنت
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 text-xs font-black">
                          <span className="rounded-xl bg-amber-100 px-2.5 py-1 text-amber-900">
                            {row.total_score} نقطة
                          </span>
                          <span className="rounded-xl bg-emerald-100 px-2 py-1 text-emerald-900">
                            {row.completed_govs}/{totalGovernorates}
                          </span>
                          <span className="rounded-xl bg-sky-100 px-2 py-1 text-sky-900">
                            {row.conquered_centers}/{totalPlayableCenters}
                          </span>
                          <span className="rounded-xl bg-yellow-100 px-2 py-1 text-yellow-900">
                            ★ {row.total_stars}
                          </span>
                          <span className="rounded-xl bg-slate-100 px-2 py-1 text-slate-700">
                            {row.total_attempts} محاولة
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
