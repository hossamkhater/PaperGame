import { useEffect } from 'react';
import { playUiTap } from '../core/audio/sfx';
import type { Difficulty, GameMode } from '../core/game/types';
import {
  AVATAR_SHAPES,
  AVATAR_SHAPE_IDS,
  type AvatarShapeId,
  type AvatarShapePreferences,
} from '../core/render/avatarShapes';
import {
  COLOR_IDS,
  PLAYER_COLORS,
  type PlayerColorId,
} from '../core/render/palette';
import type {
  PlayerPreferences,
  Session2PTally,
} from '../core/storage/progressStore';

export interface SetupModalProps {
  preferences: PlayerPreferences;
  avatarShapes: AvatarShapePreferences;
  session2PTally: Session2PTally;
  twoPlayerSupported: boolean;
  onUpdatePreferences: (patch: Partial<PlayerPreferences>) => void;
  onUpdateAvatarShapes: (patch: Partial<AvatarShapePreferences>) => void;
  onReset2PTally: () => void;
  onClose: () => void;
}

const DIFFICULTY_OPTIONS: readonly { id: Difficulty; labelAr: string }[] = [
  { id: 'easy', labelAr: 'سهل' },
  { id: 'medium', labelAr: 'متوسط' },
  { id: 'hard', labelAr: 'سريع' },
] as const;

function ColorSwatchGrid({
  selected,
  testIdPrefix,
  onSelect,
}: {
  selected: PlayerColorId;
  testIdPrefix: string;
  onSelect: (colorId: PlayerColorId) => void;
}) {
  return (
    <div
      data-testid={`${testIdPrefix}-color-grid`}
      className="grid grid-cols-5 gap-2"
    >
      {COLOR_IDS.map((colorId) => {
        const theme = PLAYER_COLORS[colorId];
        const isSelected = selected === colorId;
        return (
          <button
            key={colorId}
            type="button"
            data-testid={`${testIdPrefix}-color-${colorId}`}
            data-color-id={colorId}
            aria-label={theme.nameAr}
            aria-pressed={isSelected}
            title={theme.nameAr}
            onClick={() => {
              playUiTap();
              onSelect(colorId);
            }}
            className={`relative flex min-h-[42px] items-center justify-center rounded-xl transition active:scale-95 ${
              isSelected
                ? 'ring-4 ring-[#0F172A] ring-offset-2'
                : 'hover:scale-105'
            }`}
            style={{
              backgroundColor: theme.fill,
              border: `2.5px solid ${theme.avatarBorder ?? theme.depth}`,
            }}
          >
            {isSelected && (
              <span
                className="text-base font-black"
                style={{ color: theme.textOnFill }}
                aria-hidden="true"
              >
                ✓
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function AvatarShapeIcon({
  shapeId,
  fill,
  stroke,
  className = 'h-7 w-7',
}: {
  shapeId: AvatarShapeId;
  fill: string;
  stroke: string;
  className?: string;
}) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
      {shapeId === 'rounded_square' && (
        <rect
          x="5"
          y="5"
          width="22"
          height="22"
          rx="6"
          fill={fill}
          stroke={stroke}
          strokeWidth="2.2"
        />
      )}
      {shapeId === 'circle' && (
        <circle
          cx="16"
          cy="16"
          r="11.5"
          fill={fill}
          stroke={stroke}
          strokeWidth="2.2"
        />
      )}
      {shapeId === 'hexagon' && (
        <polygon
          points="27,16 21.5,25.5 10.5,25.5 5,16 10.5,6.5 21.5,6.5"
          fill={fill}
          stroke={stroke}
          strokeWidth="2.2"
          strokeLinejoin="round"
        />
      )}
      {shapeId === 'diamond' && (
        <polygon
          points="28,16 16,27 4,16 16,5"
          fill={fill}
          stroke={stroke}
          strokeWidth="2.2"
          strokeLinejoin="round"
        />
      )}
      {shapeId === 'star_badge' && (
        <polygon
          points="28,16 24.4,19.5 24.5,24.5 19.5,24.4 16,28 12.5,24.4 7.5,24.5 7.6,19.5 4,16 7.6,12.5 7.5,7.5 12.5,7.6 16,4 19.5,7.6 24.5,7.5 24.4,12.5"
          fill={fill}
          stroke={stroke}
          strokeWidth="1.9"
          strokeLinejoin="round"
        />
      )}
      {shapeId === 'pill' && (
        <rect
          x="3"
          y="7"
          width="26"
          height="18"
          rx="9"
          fill={fill}
          stroke={stroke}
          strokeWidth="2.2"
        />
      )}
      {/* Cute expressive mini eyes facing forward */}
      <circle cx="19" cy="13" r="2.2" fill="#FFFFFF" />
      <circle cx="19.7" cy="13" r="1.1" fill="#0F172A" />
      <circle cx="19" cy="19" r="2.2" fill="#FFFFFF" />
      <circle cx="19.7" cy="19" r="1.1" fill="#0F172A" />
    </svg>
  );
}

function AvatarShapeGrid({
  selected,
  colorId,
  testIdPrefix,
  onSelect,
}: {
  selected: AvatarShapeId;
  colorId: PlayerColorId;
  testIdPrefix: string;
  onSelect: (shapeId: AvatarShapeId) => void;
}) {
  const theme = PLAYER_COLORS[colorId];
  return (
    <div className="space-y-1.5 pt-1">
      <div className="text-xs font-black text-slate-600">شكل الشخصية</div>
      <div
        data-testid={`${testIdPrefix}-shape-grid`}
        className="grid grid-cols-6 gap-1.5"
      >
        {AVATAR_SHAPE_IDS.map((shapeId) => {
          const def = AVATAR_SHAPES[shapeId];
          const isSelected = selected === shapeId;
          return (
            <button
              key={shapeId}
              type="button"
              data-testid={`${testIdPrefix}-shape-${shapeId}`}
              data-shape-id={shapeId}
              aria-label={def.nameAr}
              aria-pressed={isSelected}
              title={def.nameAr}
              onClick={() => {
                playUiTap();
                onSelect(shapeId);
              }}
              className={`flex min-h-[44px] flex-col items-center justify-center rounded-xl border-2 bg-white p-1 transition active:scale-95 ${
                isSelected
                  ? 'border-[#0F172A] ring-2 ring-[#007BFF] ring-offset-1'
                  : 'border-slate-200 hover:border-slate-300 hover:bg-slate-50'
              }`}
            >
              <AvatarShapeIcon
                shapeId={shapeId}
                fill={theme.fill}
                stroke={theme.avatarBorder ?? theme.depth}
              />
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default function SetupModal({
  preferences,
  avatarShapes,
  session2PTally,
  twoPlayerSupported,
  onUpdatePreferences,
  onUpdateAvatarShapes,
  onReset2PTally,
  onClose,
}: SetupModalProps) {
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

  // Enforce 1P when 2P is unsupported on the current device
  const effectiveMode: GameMode = twoPlayerSupported ? preferences.mode : '1p';

  const handleModeChange = (nextMode: GameMode) => {
    if (nextMode === '2p' && !twoPlayerSupported) return;
    playUiTap();
    onUpdatePreferences({ mode: nextMode });
  };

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
        aria-label="إعدادات اللعب واللاعبين"
        data-testid="setup-modal"
        className="flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-3xl border-2 border-[#1E3A5F]/20 bg-white shadow-2xl"
      >
        {/* Modal Header */}
        <div className="flex shrink-0 items-center justify-between border-b-2 border-slate-100 px-5 py-3.5">
          <h2 className="text-xl font-black text-slate-900">إعدادات اللعب</h2>
          <button
            type="button"
            onClick={() => {
              playUiTap();
              onClose();
            }}
            aria-label="إغلاق إعدادات اللعب"
            className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl bg-slate-100 text-lg font-black text-slate-700 transition hover:bg-slate-200 active:scale-95"
          >
            ✕
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {/* Mode Selector (1P / 2P gated via isTwoPlayerSupported) */}
          <section className="space-y-2">
            <div className="text-sm font-black text-slate-800">وضع اللعب</div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                data-testid="mode-1p-button"
                aria-pressed={effectiveMode === '1p'}
                onClick={() => handleModeChange('1p')}
                className={`min-h-[48px] rounded-2xl border-2 px-3 py-2 text-sm font-black transition active:scale-[0.98] ${
                  effectiveMode === '1p'
                    ? 'border-[#0055B8] bg-[#007BFF] text-white shadow-sm'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                لاعب واحد
              </button>

              <button
                type="button"
                data-testid="mode-2p-button"
                disabled={!twoPlayerSupported}
                aria-pressed={effectiveMode === '2p'}
                onClick={() => handleModeChange('2p')}
                className={`min-h-[48px] rounded-2xl border-2 px-3 py-2 text-sm font-black transition active:scale-[0.98] ${
                  !twoPlayerSupported
                    ? 'cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400'
                    : effectiveMode === '2p'
                      ? 'border-[#009E36] bg-[#00D64B] text-white shadow-sm'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                لاعبان (شاشة مقسمة)
              </button>
            </div>
            {!twoPlayerSupported && (
              <p
                data-testid="two-player-unsupported-note"
                className="text-xs font-bold text-slate-500"
              >
                متاح على الكمبيوتر (لوحة المفاتيح)
              </p>
            )}
          </section>

          {/* Player 1 Setup */}
          <section className="space-y-2.5 rounded-2xl border-2 border-slate-100 bg-slate-50/70 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="p1-name-input"
                className="text-sm font-black text-slate-900"
              >
                اللاعب 1
              </label>
              {effectiveMode === '2p' && (
                <span
                  dir="ltr"
                  className="rounded-lg bg-white px-2 py-0.5 text-xs font-black text-slate-700 border border-slate-200"
                >
                  W A S D
                </span>
              )}
            </div>

            <input
              id="p1-name-input"
              type="text"
              maxLength={18}
              value={preferences.player1Name}
              onChange={(e) =>
                onUpdatePreferences({ player1Name: e.target.value })
              }
              className="w-full select-text rounded-xl border-2 border-slate-200 bg-white px-3 py-2 text-sm font-bold text-slate-900 outline-none focus:border-[#007BFF]"
              placeholder="اللاعب 1"
            />

            <ColorSwatchGrid
              selected={preferences.player1Color}
              testIdPrefix="p1"
              onSelect={(colorId) =>
                onUpdatePreferences({ player1Color: colorId })
              }
            />

            <AvatarShapeGrid
              selected={avatarShapes.player1Shape}
              colorId={preferences.player1Color}
              testIdPrefix="p1"
              onSelect={(shapeId) =>
                onUpdateAvatarShapes({ player1Shape: shapeId })
              }
            />
          </section>

          {/* Player 2 Setup (2P Mode Only) */}
          {effectiveMode === '2p' && twoPlayerSupported && (
            <section
              data-testid="p2-setup-section"
              className="space-y-2.5 rounded-2xl border-2 border-slate-100 bg-slate-50/70 p-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="p2-name-input"
                  className="text-sm font-black text-slate-900"
                >
                  اللاعب 2
                </label>
                <span
                  dir="ltr"
                  className="rounded-lg bg-white px-2 py-0.5 text-xs font-black text-slate-700 border border-slate-200"
                >
                  ← ↑ ↓ →
                </span>
              </div>

              <input
                id="p2-name-input"
                type="text"
                maxLength={18}
                value={preferences.player2Name}
                onChange={(e) =>
                  onUpdatePreferences({ player2Name: e.target.value })
                }
                className="w-full select-text rounded-xl border-2 border-slate-200 bg-white px-3 py-2 text-sm font-bold text-slate-900 outline-none focus:border-[#007BFF]"
                placeholder="اللاعب 2"
              />

              <ColorSwatchGrid
                selected={preferences.player2Color}
                testIdPrefix="p2"
                onSelect={(colorId) =>
                  onUpdatePreferences({ player2Color: colorId })
                }
              />

              <AvatarShapeGrid
                selected={avatarShapes.player2Shape}
                colorId={preferences.player2Color}
                testIdPrefix="p2"
                onSelect={(shapeId) =>
                  onUpdateAvatarShapes({ player2Shape: shapeId })
                }
              />

              {/* 2P Session Tally & Reset */}
              <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2">
                <div className="text-xs font-black text-amber-900">
                  نتيجة الجولات:{' '}
                  <span dir="ltr" className="inline-block">
                    {session2PTally.p1Wins} — {session2PTally.p2Wins}
                  </span>
                </div>
                <button
                  type="button"
                  data-testid="reset-2p-tally-button"
                  onClick={() => {
                    playUiTap();
                    onReset2PTally();
                  }}
                  className="min-h-[36px] rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-xs font-black text-amber-900 transition hover:bg-amber-100 active:scale-95"
                >
                  تصفير نتيجة الجولات
                </button>
              </div>
            </section>
          )}

          {/* Difficulty Selector */}
          <section className="space-y-2">
            <div className="text-sm font-black text-slate-800">مستوى الصعوبة</div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {DIFFICULTY_OPTIONS.map((opt) => {
                const active = preferences.difficulty === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`difficulty-${opt.id}`}
                    aria-pressed={active}
                    onClick={() => {
                      playUiTap();
                      onUpdatePreferences({ difficulty: opt.id });
                    }}
                    className={`min-h-[44px] rounded-2xl border-2 px-3 py-2 text-xs font-black transition active:scale-[0.98] ${
                      active
                        ? 'border-[#CC5B00] bg-[#FF7A00] text-white shadow-sm'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {opt.labelAr}
                  </button>
                );
              })}
            </div>
          </section>

          {/* Desktop-Only 1P Mouse Steering Toggle */}
          {effectiveMode === '1p' && twoPlayerSupported && (
            <section className="flex items-center justify-between gap-3 rounded-2xl border-2 border-slate-100 bg-slate-50/70 px-4 py-3">
              <div>
                <div className="text-sm font-black text-slate-900">
                  التحكم الحر بالماوس (360°)
                </div>
                <div className="text-xs font-bold text-slate-500">
                  يمكنك أيضًا استخدام الأسهم أو WASD في أي وقت
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={preferences.mouseSteering}
                data-testid="setup-mouse-steering-toggle"
                onClick={() => {
                  playUiTap();
                  onUpdatePreferences({
                    mouseSteering: !preferences.mouseSteering,
                  });
                }}
                className={`min-h-[40px] min-w-[68px] rounded-full border-2 px-3 text-xs font-black transition active:scale-95 ${
                  preferences.mouseSteering
                    ? 'border-[#009E36] bg-[#00D64B] text-white'
                    : 'border-slate-300 bg-white text-slate-600'
                }`}
              >
                {preferences.mouseSteering ? 'مفعّل' : 'متوقف'}
              </button>
            </section>
          )}
        </div>

        {/* Footer */}
        <div className="shrink-0 border-t-2 border-slate-100 bg-white px-5 py-3.5">
          <button
            type="button"
            onClick={() => {
              playUiTap();
              onClose();
            }}
            className="min-h-[48px] w-full rounded-2xl bg-[#007BFF] px-4 py-2.5 text-base font-black text-white shadow-md transition hover:brightness-105 active:scale-[0.98]"
          >
            حفظ وإغلاق
          </button>
        </div>
      </div>
    </div>
  );
}
