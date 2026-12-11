import { useEffect, useMemo, useState } from 'react';
import type {
  Adm1FeatureCollection,
  PackCentersData,
} from '../content/packs/types';
import { playUiTap } from '../core/audio/sfx';
import type { AvatarShapePreferences } from '../core/render/avatarShapes';
import { PLAYER_COLORS, resolvePlayerColor } from '../core/render/palette';
import type {
  CreateProfileInput,
  ProfilesState,
  UpdateProfilePatch,
} from '../core/storage/profileStore';
import {
  getTotalConqueredCenters,
  getTotalPlayableCenters,
  type PlayerPreferences,
  type ProgressState,
} from '../core/storage/progressStore';
import CountryHubModal from './CountryHubModal';
import EgyptAtlasMap from './EgyptAtlasMap';
import GovernorateCard from './GovernorateCard';
import { HkGamesLogo } from './HkGamesLogo';
import { LeaderboardModal } from './LeaderboardModal';
import { ProfileModal } from './ProfileModal';
import SetupModal, { AvatarShapeIcon } from './SetupModal';

export interface AtlasHubProps {
  adm1: Adm1FeatureCollection;
  centersData: PackCentersData;
  progress: ProgressState;
  profilesState: ProfilesState;
  readProfileProgress: (profileId: string) => ProgressState;
  avatarShapes: AvatarShapePreferences;
  twoPlayerSupported: boolean;
  onSwitchProfile: (profileId: string) => void;
  onCreateProfile: (input: CreateProfileInput) => void;
  onUpdateProfile: (profileId: string, patch: UpdateProfilePatch) => void;
  onDeleteProfile: (profileId: string) => void;
  onSelectHomeGovernorate: (govId: string) => void;
  onUpdatePreferences: (patch: Partial<PlayerPreferences>) => void;
  onUpdateAvatarShapes: (patch: Partial<AvatarShapePreferences>) => void;
  onReset2PTally: () => void;
  onToggleMute: () => void;
  onStartGovernorate: (govId: string) => void;
  onStartFullEgypt: () => void;
}

function SoundIcon({ muted }: { muted: boolean }) {
  if (muted) {
    return (
      <svg
        viewBox="0 0 24 24"
        className="h-5 w-5"
        fill="none"
        stroke="#FF2A3C"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M11 5L6 9H2v6h4l5 4V5z" fill="#FF2A3C" />
        <line x1="22" y1="9" x2="16" y2="15" />
        <line x1="16" y1="9" x2="22" y2="15" />
      </svg>
    );
  }
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-5 w-5"
      fill="none"
      stroke="#0F172A"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M11 5L6 9H2v6h4l5 4V5z" fill="#0F172A" />
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
    </svg>
  );
}

export default function AtlasHub({
  adm1,
  centersData,
  progress,
  profilesState,
  readProfileProgress,
  avatarShapes,
  twoPlayerSupported,
  onSwitchProfile,
  onCreateProfile,
  onUpdateProfile,
  onDeleteProfile,
  onSelectHomeGovernorate,
  onUpdatePreferences,
  onUpdateAvatarShapes,
  onReset2PTally,
  onToggleMute,
  onStartGovernorate,
  onStartFullEgypt,
}: AtlasHubProps) {
  // On wide desktop screens default to showing القليوبية (EG-16) docked; on narrow mobile keep sheet closed until user taps
  const [selectedGovId, setSelectedGovId] = useState<string | null>(() =>
    typeof window !== 'undefined' && window.innerWidth >= 768 ? 'EG-16' : null,
  );
  const [showSetupModal, setShowSetupModal] = useState(false);
  const [showCountryModal, setShowCountryModal] = useState(false);
  const [showHomeModal, setShowHomeModal] = useState(false);
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [showLeaderboardModal, setShowLeaderboardModal] = useState(false);

  // Close home-governorate picker on Escape
  useEffect(() => {
    if (!showHomeModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setShowHomeModal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showHomeModal]);

  const totalGovernorates = centersData.governorates.length;
  const completedGovernorates = useMemo(
    () =>
      centersData.governorates.filter(
        (g) => progress.governorateStats[g.id]?.completed,
      ).length,
    [centersData.governorates, progress.governorateStats],
  );
  const totalCenters = useMemo(
    () => getTotalPlayableCenters(centersData),
    [centersData],
  );
  const conqueredCenters = useMemo(
    () => getTotalConqueredCenters(progress, centersData),
    [progress, centersData],
  );

  const selectedGov = useMemo(
    () => centersData.governorates.find((g) => g.id === selectedGovId) ?? null,
    [centersData.governorates, selectedGovId],
  );

  const homeGov = useMemo(
    () =>
      progress.homeGovId
        ? centersData.governorates.find((g) => g.id === progress.homeGovId) ?? null
        : null,
    [centersData.governorates, progress.homeGovId],
  );

  const effectiveMode = twoPlayerSupported ? progress.preferences.mode : '1p';
  const p1Theme = resolvePlayerColor(progress.preferences.player1Color);
  const p2Theme = resolvePlayerColor(progress.preferences.player2Color);
  const freePlay = progress.preferences.freePlay;
  const activeProfile =
    profilesState.profiles.find((p) => p.id === profilesState.activeProfileId) ??
    profilesState.profiles[0] ??
    null;

  return (
    <div
      dir="rtl"
      data-testid="atlas-hub"
      className="flex h-screen [height:100dvh] w-full flex-col overflow-hidden bg-[#CBE9FF] select-none"
    >
      {/* Top Bar */}
      <header className="shrink-0 border-b-2 border-[#1E3A5F]/15 bg-white px-2.5 py-2 shadow-sm sm:px-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Start: Brand Logo + Title + Dynamic Progress Counters */}
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <HkGamesLogo size="sm" />
            <h1 className="truncate text-sm font-black text-slate-900 sm:text-xl">
              أرض الألوان — فتح مصر
            </h1>

            <div className="flex flex-wrap items-center gap-1.5 text-xs font-black">
              <span
                data-testid="atlas-gov-progress"
                className="rounded-xl bg-[#00D64B]/15 px-2.5 py-1 text-[#009E36]"
              >
                {completedGovernorates} / {totalGovernorates} محافظة
              </span>
              <span
                data-testid="atlas-centers-progress"
                className="rounded-xl bg-amber-100 px-2.5 py-1 text-amber-900"
              >
                {conqueredCenters} / {totalCenters} مركز ومدينة
              </span>
            </div>
          </div>

          {/* End: Profile Switcher, Leaderboard, Country Selector, Setup, Mute Button */}
          <div className="flex flex-wrap items-center gap-1.5">
            {activeProfile && (
              <button
                type="button"
                data-testid="profile-switcher-button"
                onClick={() => {
                  playUiTap();
                  setShowProfileModal(true);
                }}
                aria-label={`ملف اللاعب الحالي: ${activeProfile.name}`}
                className="flex min-h-[40px] items-center gap-1.5 rounded-xl border-2 border-[#00D64B]/40 bg-emerald-50 px-2.5 py-1 text-xs font-black text-slate-900 transition hover:bg-emerald-100 active:scale-95 sm:min-h-[44px]"
              >
                <AvatarShapeIcon
                  shapeId={activeProfile.avatarShape}
                  fill={PLAYER_COLORS[activeProfile.colorId].fill}
                  stroke={
                    PLAYER_COLORS[activeProfile.colorId].avatarBorder ??
                    PLAYER_COLORS[activeProfile.colorId].depth
                  }
                  className="h-5 w-5 shrink-0"
                />
                <span className="max-w-[78px] truncate sm:max-w-[115px]">
                  {activeProfile.name}
                </span>
                <span aria-hidden="true" className="text-[10px] text-slate-500">
                  ▾
                </span>
              </button>
            )}

            <button
              type="button"
              data-testid="leaderboard-button"
              onClick={() => {
                playUiTap();
                setShowLeaderboardModal(true);
              }}
              aria-label="لوحة المتصدرين"
              className="flex min-h-[40px] min-w-[40px] items-center justify-center gap-1 rounded-xl border-2 border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-black text-amber-900 transition hover:bg-amber-100 active:scale-95 sm:min-h-[44px]"
            >
              <span aria-hidden="true">🏆</span>
              <span className="hidden sm:inline">المتصدرون</span>
            </button>

            <button
              type="button"
              data-testid="country-selector-button"
              onClick={() => {
                playUiTap();
                setShowCountryModal(true);
              }}
              className="flex min-h-[40px] items-center gap-1 rounded-xl border-2 border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-black text-slate-900 transition hover:bg-slate-100 active:scale-95 sm:min-h-[44px] sm:px-3"
            >
              <span>مصر</span>
              <span aria-hidden="true" className="text-[10px] text-slate-500">
                ▾
              </span>
            </button>

            <button
              type="button"
              data-testid="open-setup-button"
              onClick={() => {
                playUiTap();
                setShowSetupModal(true);
              }}
              className="flex min-h-[40px] items-center gap-1.5 rounded-xl border-2 border-[#007BFF]/30 bg-[#CBE9FF]/50 px-2.5 py-1 text-xs font-black text-slate-900 transition hover:bg-[#CBE9FF] active:scale-95 sm:min-h-[44px] sm:px-3"
            >
              <span className="flex items-center gap-1">
                <span
                  className="h-3.5 w-3.5 rounded-sm border border-slate-900/20"
                  style={{ backgroundColor: p1Theme.fill }}
                />
                {effectiveMode === '2p' && (
                  <span
                    className="h-3.5 w-3.5 rounded-sm border border-slate-900/20"
                    style={{ backgroundColor: p2Theme.fill }}
                  />
                )}
              </span>
              <span className="hidden max-w-[110px] truncate md:inline">
                {effectiveMode === '2p'
                  ? 'لاعبان'
                  : progress.preferences.player1Name}
              </span>
              <span className="rounded-md bg-white px-1.5 py-0.5 text-[10px] text-slate-700">
                إعدادات
              </span>
            </button>

            <button
              type="button"
              data-testid="mute-button"
              onClick={() => {
                onToggleMute();
                if (progress.preferences.muted) {
                  playUiTap();
                }
              }}
              aria-label={progress.preferences.muted ? 'تشغيل الصوت' : 'كتم الصوت'}
              className={`flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border-2 transition active:scale-95 ${
                progress.preferences.muted
                  ? 'border-rose-300 bg-rose-50 hover:bg-rose-100'
                  : 'border-slate-200 bg-slate-50 hover:bg-slate-100'
              }`}
            >
              <SoundIcon muted={progress.preferences.muted} />
            </button>
          </div>
        </div>

        {/* Action Bar */}
        <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2">
          <button
            type="button"
            data-testid="start-full-egypt-button"
            onClick={() => {
              playUiTap();
              onStartFullEgypt();
            }}
            className="flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#FF7A00] px-3 py-1.5 text-xs font-black text-white shadow-sm transition hover:brightness-105 active:scale-95"
          >
            <span>🗺️</span>
            <span>خريطة مصر الكاملة</span>
            <span className="rounded-md bg-white/20 px-1.5 py-0.5 text-[10px]">
              {progress.fullEgyptStats.conqueredCapitalIds.length}/27
            </span>
          </button>

          <button
            type="button"
            role="switch"
            aria-checked={freePlay}
            data-testid="free-play-toggle"
            onClick={() => {
              playUiTap();
              onUpdatePreferences({ freePlay: !freePlay });
            }}
            className={`flex min-h-[40px] items-center gap-1.5 rounded-xl border-2 px-3 py-1.5 text-xs font-black transition active:scale-95 ${
              freePlay
                ? 'border-[#009E36] bg-[#00D64B] text-white'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <span>وضع اللعب الحر</span>
            <span className="text-[11px]">{freePlay ? '✓' : '○'}</span>
          </button>

          <button
            type="button"
            data-testid="home-governorate-button"
            onClick={() => {
              playUiTap();
              setShowHomeModal(true);
            }}
            className="flex min-h-[40px] items-center gap-1.5 rounded-xl border-2 border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-black text-amber-950 transition hover:bg-amber-100 active:scale-95"
          >
            <span>🏠</span>
            <span>
              {homeGov ? `محافظتي: ${homeGov.nameAr}` : 'ابدأ من محافظتي'}
            </span>
          </button>
        </div>
      </header>

      {/* Main Atlas Workspace (Map + Docked Desktop Card / Mobile Bottom Sheet) */}
      <main className="relative flex min-h-0 flex-1 overflow-hidden">
        <EgyptAtlasMap
          adm1={adm1}
          governorates={centersData.governorates}
          progress={progress}
          selectedGovId={selectedGovId}
          onSelectGovernorate={(govId) => {
            playUiTap();
            setSelectedGovId(govId);
          }}
        />

        {selectedGov && (
          <GovernorateCard
            governorate={selectedGov}
            allGovernorates={centersData.governorates}
            progress={progress}
            escapeEnabled={
              !showSetupModal &&
              !showCountryModal &&
              !showHomeModal &&
              !showProfileModal &&
              !showLeaderboardModal
            }
            onStartMatch={(govId) => {
              playUiTap();
              onStartGovernorate(govId);
            }}
            onClose={() => {
              playUiTap();
              setSelectedGovId(null);
            }}
          />
        )}
      </main>

      {/* Setup Modal */}
      {showSetupModal && (
        <SetupModal
          preferences={progress.preferences}
          avatarShapes={avatarShapes}
          session2PTally={progress.session2PTally}
          twoPlayerSupported={twoPlayerSupported}
          onUpdatePreferences={onUpdatePreferences}
          onUpdateAvatarShapes={onUpdateAvatarShapes}
          onReset2PTally={onReset2PTally}
          onClose={() => setShowSetupModal(false)}
        />
      )}

      {/* Country Hub Modal */}
      {showCountryModal && (
        <CountryHubModal
          completedGovernoratesCount={completedGovernorates}
          totalGovernoratesCount={totalGovernorates}
          conqueredCentersCount={conqueredCenters}
          totalCentersCount={totalCenters}
          onClose={() => setShowCountryModal(false)}
        />
      )}

      {/* Profile Manager Modal */}
      {showProfileModal && (
        <ProfileModal
          profilesState={profilesState}
          readProfileProgress={readProfileProgress}
          totalGovernorates={totalGovernorates}
          totalPlayableCenters={totalCenters}
          onSwitchProfile={onSwitchProfile}
          onCreateProfile={onCreateProfile}
          onUpdateProfile={onUpdateProfile}
          onDeleteProfile={onDeleteProfile}
          onClose={() => setShowProfileModal(false)}
        />
      )}

      {/* Offline Leaderboard Modal */}
      {showLeaderboardModal && (
        <LeaderboardModal
          profilesState={profilesState}
          readProfileProgress={readProfileProgress}
          totalGovernorates={totalGovernorates}
          totalPlayableCenters={totalCenters}
          onClose={() => setShowLeaderboardModal(false)}
        />
      )}

      {/* One-Time Home Governorate Picker Modal */}
      {showHomeModal && (
        <div
          dir="rtl"
          className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setShowHomeModal(false);
            }
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="اختر محافظتك"
            data-testid="home-governorate-modal"
            className="flex max-h-[85dvh] w-full max-w-md flex-col overflow-hidden rounded-3xl border-2 border-[#1E3A5F]/20 bg-white shadow-2xl"
          >
            <div className="flex shrink-0 items-center justify-between border-b-2 border-slate-100 px-5 py-3.5">
              <div>
                <h2 className="text-lg font-black text-slate-900">
                  ابدأ من محافظتي
                </h2>
                <p className="text-xs font-bold text-slate-500">
                  {progress.homeGovId === null
                    ? 'اختر محافظتك لفتحها مجانًا لمرة واحدة!'
                    : 'يمكنك تغيير تفضيل محافظتك (الفتح المجاني يُمنح لأول اختيار فقط).'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  playUiTap();
                  setShowHomeModal(false);
                }}
                aria-label="إغلاق اختيار المحافظة"
                className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl bg-slate-100 text-lg font-black text-slate-700 hover:bg-slate-200"
              >
                ✕
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {centersData.governorates.map((gov) => {
                  const isCurrentHome = progress.homeGovId === gov.id;
                  return (
                    <button
                      key={gov.id}
                      type="button"
                      data-testid={`home-pick-${gov.id}`}
                      onClick={() => {
                        playUiTap();
                        onSelectHomeGovernorate(gov.id);
                        setSelectedGovId(gov.id);
                        setShowHomeModal(false);
                      }}
                      className={`min-h-[44px] rounded-xl border-2 px-2.5 py-2 text-xs font-black transition active:scale-95 ${
                        isCurrentHome
                          ? 'border-[#0055B8] bg-[#007BFF] text-white'
                          : 'border-slate-200 bg-slate-50 text-slate-800 hover:bg-[#CBE9FF]/60'
                      }`}
                    >
                      {gov.nameAr}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
