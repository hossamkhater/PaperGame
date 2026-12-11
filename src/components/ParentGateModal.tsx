import React, { useEffect, useState } from 'react';
import { playUiTap } from '../core/audio/sfx';
import { normalizeArabicDigits } from '../core/storage/publicNicknames';

export interface ParentGateModalProps {
  title: string;
  description: string;
  onApprove: () => void;
  onCancel: () => void;
}

interface MathChallenge {
  promptLtr: string;
  answer: number;
}

function generateChallenge(): MathChallenge {
  const useCompound = Math.random() >= 0.5;
  if (!useCompound) {
    const a = 12 + Math.floor(Math.random() * 8); // 12..19
    const b = 4 + Math.floor(Math.random() * 4); // 4..7
    return {
      promptLtr: `${a} × ${b} = ?`,
      answer: a * b,
    };
  }
  const a = 7 + Math.floor(Math.random() * 3); // 7..9
  const b = 7 + Math.floor(Math.random() * 3); // 7..9
  const c = 4 + Math.floor(Math.random() * 6); // 4..9
  return {
    promptLtr: `${a} × ${b} + ${c} = ?`,
    answer: a * b + c,
  };
}

export const ParentGateModal: React.FC<ParentGateModalProps> = ({
  title,
  description,
  onApprove,
  onCancel,
}) => {
  const [challenge, setChallenge] = useState<MathChallenge>(() => generateChallenge());
  const [inputValue, setInputValue] = useState('');
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        playUiTap();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onCancel]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = normalizeArabicDigits(inputValue).trim();
    const parsed = normalized ? Number(normalized) : NaN;
    if (!Number.isFinite(parsed) || Math.round(parsed) !== challenge.answer) {
      setErrorText('الإجابة غير صحيحة — جرّب مرة أخرى أو بدّل المسألة.');
      return;
    }
    playUiTap();
    onApprove();
  };

  const handleRefresh = () => {
    playUiTap();
    setChallenge(generateChallenge());
    setInputValue('');
    setErrorText(null);
  };

  return (
    <div
      data-testid="parent-gate-modal"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/55 p-3 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          playUiTap();
          onCancel();
        }
      }}
    >
      <div className="w-full max-w-sm rounded-3xl border-4 border-[#1E3A5F] bg-white p-5 shadow-2xl">
        <div className="mb-3 flex items-start justify-between gap-2">
          <div>
            <span className="inline-block rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-black text-amber-900">
              للكبار فقط
            </span>
            <h3 className="mt-1 text-lg font-black text-slate-900">{title}</h3>
          </div>
          <button
            type="button"
            data-testid="parent-gate-cancel"
            onClick={() => {
              playUiTap();
              onCancel();
            }}
            aria-label="إغلاق بوابة ولي الأمر"
            className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl bg-slate-100 font-black text-slate-800 hover:bg-slate-200"
          >
            ✕
          </button>
        </div>

        <p className="mb-4 text-sm font-bold leading-relaxed text-slate-700">{description}</p>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="flex items-center justify-between gap-2 rounded-2xl border-2 border-[#007BFF]/25 bg-[#F0F8FF] px-4 py-3">
            <span
              data-testid="parent-gate-equation"
              dir="ltr"
              className="text-xl font-black tracking-wide text-[#0F172A] select-text"
            >
              {challenge.promptLtr}
            </span>
            <button
              type="button"
              data-testid="parent-gate-refresh"
              onClick={handleRefresh}
              className="min-h-[36px] rounded-xl border border-slate-300 bg-white px-2.5 text-xs font-black text-slate-700 hover:bg-slate-50"
            >
              تغيير المسألة
            </button>
          </div>

          <div>
            <label className="mb-1 block text-xs font-black text-slate-700">
              اكتب الناتج للمتابعة:
            </label>
            <input
              type="text"
              inputMode="numeric"
              autoFocus
              data-testid="parent-gate-input"
              value={inputValue}
              onChange={(e) => {
                setInputValue(e.target.value);
                if (errorText) setErrorText(null);
              }}
              placeholder="مثال: 56 أو ٥٦"
              className="w-full rounded-xl border-2 border-slate-300 bg-white px-3 py-2.5 text-center text-lg font-black text-slate-900 select-text focus:border-[#007BFF] focus:outline-none"
            />
          </div>

          {errorText && (
            <p
              data-testid="parent-gate-error"
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700"
            >
              {errorText}
            </p>
          )}

          <div className="flex items-center gap-2 pt-1">
            <button
              type="submit"
              data-testid="parent-gate-submit"
              className="min-h-[44px] flex-1 rounded-2xl border-b-4 border-[#0055B8] bg-[#007BFF] px-4 py-2 text-sm font-black text-white hover:bg-[#0069D9] active:translate-y-0.5"
            >
              تأكيد
            </button>
            <button
              type="button"
              onClick={() => {
                playUiTap();
                onCancel();
              }}
              className="min-h-[44px] rounded-2xl border-2 border-slate-300 bg-white px-4 py-2 text-sm font-black text-slate-700 hover:bg-slate-50"
            >
              إلغاء
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
