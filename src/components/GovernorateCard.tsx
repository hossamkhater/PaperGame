import { useEffect } from 'react';
import type { AdminUnitKind, GovernorateEntry } from '../content/packs/types';
import { formatConquestDisplayPercent } from '../core/game/constants';
import type { ProgressState } from '../core/storage/progressStore';

export interface GovernorateCardProps {
  governorate: GovernorateEntry;
  allGovernorates: readonly GovernorateEntry[];
  progress: ProgressState;
  escapeEnabled?: boolean;
  onStartMatch: (govId: string) => void;
  onClose: () => void;
}

function kindBadgeAr(kind: AdminUnitKind): string {
  if (kind === 'city') return 'مدينة';
  if (kind === 'district') return 'حي';
  return 'مركز';
}

export default function GovernorateCard({
  governorate,
  allGovernorates,
  progress,
  escapeEnabled = true,
  onStartMatch,
  onClose,
}: GovernorateCardProps) {
  useEffect(() => {
    if (!escapeEnabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [escapeEnabled, onClose]);

  const stats = progress.governorateStats[governorate.id];
  const isCompleted = Boolean(stats?.completed);
  const isUnlocked =
    progress.preferences.freePlay ||
    isCompleted ||
    progress.unlockedGovernorates.includes(governorate.id);
  const isHome = progress.homeGovId === governorate.id;

  const conqueredSet = new Set(
    progress.conqueredCentersByGov[governorate.id] ?? [],
  );
  const remainingCenters = governorate.centers.filter(
    (c) => !conqueredSet.has(c.id),
  );
  const conqueredCentersList = governorate.centers.filter((c) =>
    conqueredSet.has(c.id),
  );
  const conqueredCount = conqueredCentersList.length;
  const totalCenters = governorate.centers.length;
  const earnedStars = stats?.stars ?? 0;
  const bestPercent = stats?.bestPercent ?? 0;
  const bankedPercent = stats?.bankedPercent ?? 0;
  const attempts = stats?.attempts ?? 0;
  const isInProgress = !isCompleted && (bankedPercent > 0 || attempts > 0);

  const neighborNames = governorate.neighbors
    .map((nId) => allGovernorates.find((g) => g.id === nId)?.nameAr)
    .filter((name): name is string => Boolean(name));

  return (
    <>
      {/* Mobile backdrop for bottom sheet */}
      <div
        onClick={onClose}
        className="fixed inset-0 z-20 bg-slate-900/25 md:hidden"
        aria-hidden="true"
      />

      <aside
        dir="rtl"
        data-testid="governorate-card"
        aria-label={`تفاصيل محافظة ${governorate.nameAr}`}
        className="fixed inset-x-0 bottom-0 z-30 flex max-h-[60dvh] flex-col rounded-t-3xl border-t-2 border-[#1E3A5F]/20 bg-white shadow-2xl md:static md:z-10 md:h-full md:max-h-none md:w-80 md:shrink-0 md:rounded-none md:border-s-2 md:border-t-0 md:shadow-none lg:w-96"
      >
        {/* Header */}
        <div className="flex shrink-0 items-start justify-between gap-2 border-b-2 border-slate-100 p-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <h2 className="text-xl font-black text-slate-900">
                {governorate.nameAr}
              </h2>
              {isHome && (
                <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-black text-amber-900">
                  🏠 محافظتي
                </span>
              )}
              {isCompleted && (
                <span className="rounded-full bg-[#00D64B]/15 px-2 py-0.5 text-[11px] font-black text-[#009E36]">
                  ✓ مفتوحة
                </span>
              )}
            </div>

            {/* Stars, Banked Conquest Credit / Best Percent */}
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <div
                className="flex items-center gap-0.5 text-lg"
                aria-label={`${earnedStars} من 3 نجوم`}
              >
                {[1, 2, 3].map((n) => (
                  <span
                    key={n}
                    className={n <= earnedStars ? 'text-[#FFD600]' : 'text-slate-200'}
                  >
                    ★
                  </span>
                ))}
              </div>
              {isInProgress ? (
                <>
                  <span
                    data-testid="gov-card-banked"
                    className="rounded-lg bg-[#00D64B]/15 px-2 py-0.5 text-xs font-black text-[#009E36]"
                  >
                    رصيد الفتح: {formatConquestDisplayPercent(bankedPercent)}%
                  </span>
                  <span
                    data-testid="gov-card-attempts"
                    className="rounded-lg bg-[#CBE9FF]/60 px-2 py-0.5 text-xs font-black text-[#1E3A5F]"
                  >
                    المحاولات: {attempts}
                  </span>
                </>
              ) : (
                <span className="rounded-lg bg-[#CBE9FF]/60 px-2 py-0.5 text-xs font-black text-[#1E3A5F]">
                  أفضل سيطرة: {bestPercent.toFixed(1)}%
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق بطاقة المحافظة"
            className="flex min-h-[40px] min-w-[40px] shrink-0 items-center justify-center rounded-xl bg-slate-100 text-lg font-black text-slate-700 transition hover:bg-slate-200 active:scale-95"
          >
            ✕
          </button>
        </div>

        {/* Scrollable Centers List (Remaining unconquered centers prioritized first) */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-1.5">
            <h3 className="text-sm font-black text-slate-800">
              المراكز والمدن والأحياء
            </h3>
            <div className="flex items-center gap-1.5">
              {remainingCenters.length > 0 ? (
                <span
                  data-testid="gov-card-remaining-count"
                  className="rounded-lg bg-rose-50 border border-rose-200 px-2 py-0.5 text-xs font-black text-rose-700"
                >
                  المتبقية ({remainingCenters.length})
                </span>
              ) : (
                <span
                  data-testid="gov-card-remaining-count"
                  className="rounded-lg bg-[#00D64B]/15 px-2 py-0.5 text-xs font-black text-[#009E36]"
                >
                  مكتمل ✓
                </span>
              )}
              <span className="rounded-lg bg-amber-100 px-2 py-0.5 text-xs font-black text-amber-900">
                {conqueredCount} / {totalCenters}
              </span>
            </div>
          </div>

          <ul
            data-testid="governorate-centers-list"
            className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 md:grid-cols-1"
          >
            {remainingCenters.map((center) => (
              <li
                key={center.id}
                data-center-conquered="false"
                className="flex items-center justify-between gap-2 rounded-xl border-2 border-rose-200/80 bg-white px-3 py-2 text-xs font-bold text-slate-800 shadow-sm"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 border-rose-400 bg-rose-50 text-[11px] font-black text-rose-600">
                    ○
                  </span>
                  <span className="truncate font-black text-slate-900">
                    {center.nameAr}
                  </span>
                  {center.isCapital && (
                    <span className="shrink-0 text-[10px] font-black text-amber-700">
                      ★
                    </span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <span className="rounded-md bg-rose-100 px-1.5 py-0.5 text-[10px] font-black text-rose-700">
                    متبقٍ
                  </span>
                  <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">
                    {kindBadgeAr(center.kind)}
                  </span>
                </div>
              </li>
            ))}

            {conqueredCentersList.map((center) => (
              <li
                key={center.id}
                data-center-conquered="true"
                className="flex items-center justify-between gap-2 rounded-xl border-2 border-[#00D64B]/40 bg-[#00D64B]/10 px-3 py-2 text-xs font-bold text-slate-900"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#00D64B] text-[11px] font-black text-white">
                    ✓
                  </span>
                  <span className="truncate font-black text-slate-900">
                    {center.nameAr}
                  </span>
                  {center.isCapital && (
                    <span className="shrink-0 text-[10px] font-black text-amber-700">
                      ★
                    </span>
                  )}
                </div>

                <span className="shrink-0 rounded-md bg-[#00D64B]/20 px-1.5 py-0.5 text-[10px] font-black text-[#009E36]">
                  مفتوح
                </span>
              </li>
            ))}
          </ul>
        </div>

        {/* Footer CTA or Locked Reason */}
        <div className="shrink-0 border-t-2 border-slate-100 bg-white p-4">
          {isUnlocked ? (
            <button
              type="button"
              data-testid="start-governorate-button"
              onClick={() => onStartMatch(governorate.id)}
              className="min-h-[52px] w-full rounded-2xl bg-[#00D64B] px-4 py-3 text-base font-black text-white shadow-md transition hover:brightness-105 active:scale-[0.98]"
            >
              ابدأ الفتح!
            </button>
          ) : (
            <div className="space-y-2">
              <div
                data-testid="governorate-locked-reason"
                className="rounded-2xl border-2 border-[#94A3B8] bg-[#E2E8F0] p-3 text-xs font-bold leading-relaxed text-slate-800"
              >
                🔒 هذه المحافظة مغلقة في وضع الحملة. افتح إحدى المحافظات المجاورة أولاً
                {neighborNames.length > 0 ? `: ${neighborNames.join('، ')}` : ''}، أو فعّل وضع اللعب الحر.
              </div>
              <button
                type="button"
                data-testid="start-governorate-button"
                disabled
                className="min-h-[48px] w-full cursor-not-allowed rounded-2xl bg-slate-200 px-4 py-2.5 text-sm font-black text-slate-500"
              >
                ابدأ الفتح!
              </button>
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
