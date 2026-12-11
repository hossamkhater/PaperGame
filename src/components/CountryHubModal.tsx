import { useEffect } from 'react';
import { PACK_REGISTRY } from '../content/packs/registry';
import { playUiTap } from '../core/audio/sfx';
import { HkGamesLogo } from './HkGamesLogo';

export interface CountryHubModalProps {
  completedGovernoratesCount: number;
  totalGovernoratesCount: number;
  conqueredCentersCount: number;
  totalCentersCount: number;
  onClose: () => void;
}

export default function CountryHubModal({
  completedGovernoratesCount,
  totalGovernoratesCount,
  conqueredCentersCount,
  totalCentersCount,
  onClose,
}: CountryHubModalProps) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      dir="rtl"
      className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="خرائط الدول"
        data-testid="country-hub-modal"
        className="flex max-h-[85dvh] w-full max-w-md flex-col overflow-hidden rounded-3xl border-2 border-[#1E3A5F]/20 bg-white shadow-2xl"
      >
        <div className="flex shrink-0 items-center justify-between border-b-2 border-slate-100 px-5 py-3.5">
          <div>
            <h2 className="text-xl font-black text-slate-900">خرائط العالم</h2>
            <p className="text-xs font-bold text-slate-500">مجموعة ألعاب HK</p>
          </div>
          <div className="flex items-center gap-2">
            <HkGamesLogo size="sm" showWordmark />
            <button
              type="button"
              onClick={() => {
                playUiTap();
                onClose();
              }}
              aria-label="إغلاق خرائط العالم"
              className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl bg-slate-100 text-lg font-black text-slate-700 transition hover:bg-slate-200 active:scale-95"
            >
              ✕
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-5">
          {PACK_REGISTRY.map((pack) => {
            const isActive = pack.status === 'active';
            const displayName = pack.id === 'egypt' ? 'مصر' : pack.nameAr;

            return (
              <div
                key={pack.id}
                data-testid={`country-pack-${pack.id}`}
                className={`rounded-2xl border-2 p-4 ${
                  isActive
                    ? 'border-[#00D64B] bg-[#00D64B]/10'
                    : 'border-slate-200 bg-[#E2E8F0]/60'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-lg font-black text-slate-900">
                      {displayName}
                    </span>
                    {pack.id === 'egypt' && (
                      <span className="text-xs font-bold text-slate-600">
                        ({pack.nameAr})
                      </span>
                    )}
                  </div>
                  <span
                    className={`rounded-full px-3 py-0.5 text-xs font-black ${
                      isActive
                        ? 'bg-[#00D64B] text-white'
                        : 'bg-white text-slate-600 border border-slate-300'
                    }`}
                  >
                    {isActive ? 'نشط' : pack.previewBadgeAr ?? 'قريبًا'}
                  </span>
                </div>

                <p className="mt-1 text-xs font-bold text-slate-600">
                  {pack.subtitleAr}
                </p>

                {isActive && (
                  <div className="mt-3 flex flex-wrap items-center gap-2 text-xs font-black">
                    <span className="rounded-xl bg-white px-2.5 py-1 text-[#009E36] border border-[#00D64B]/30">
                      {completedGovernoratesCount} / {totalGovernoratesCount} محافظة
                    </span>
                    <span className="rounded-xl bg-white px-2.5 py-1 text-amber-800 border border-amber-300">
                      {conqueredCentersCount} / {totalCentersCount} مركز ومدينة
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
