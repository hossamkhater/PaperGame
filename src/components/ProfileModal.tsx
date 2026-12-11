import React, { useEffect, useMemo, useState } from 'react';
import { playUiTap } from '../core/audio/sfx';
import { computeProfileStats } from '../core/game/scoring';
import {
  AVATAR_SHAPES,
  AVATAR_SHAPE_IDS,
  type AvatarShapeId,
} from '../core/render/avatarShapes';
import { COLOR_IDS, PLAYER_COLORS, type PlayerColorId } from '../core/render/palette';
import type {
  CreateProfileInput,
  PlayerProfile,
  ProfilesState,
  UpdateProfilePatch,
} from '../core/storage/profileStore';
import type { ProgressState } from '../core/storage/progressStore';
import {
  buildPublicNicknameWithBase,
  extractPublicNicknameBase,
  generatePublicNickname,
  PUBLIC_NICKNAME_BASES,
} from '../core/storage/publicNicknames';
import { ParentGateModal } from './ParentGateModal';
import { AvatarShapeIcon } from './SetupModal';

export interface ProfileModalProps {
  profilesState: ProfilesState;
  readProfileProgress: (profileId: string) => ProgressState;
  totalGovernorates: number;
  totalPlayableCenters: number;
  onSwitchProfile: (profileId: string) => void;
  onCreateProfile: (input: CreateProfileInput) => void;
  onUpdateProfile: (profileId: string, patch: UpdateProfilePatch) => void;
  onDeleteProfile: (profileId: string) => void;
  onClose: () => void;
}

type GateAction =
  | { type: 'delete'; profile: PlayerProfile }
  | { type: 'toggle_online'; profile: PlayerProfile; nextOnline: boolean };

export const ProfileModal: React.FC<ProfileModalProps> = ({
  profilesState,
  readProfileProgress,
  totalGovernorates,
  totalPlayableCenters,
  onSwitchProfile,
  onCreateProfile,
  onUpdateProfile,
  onDeleteProfile,
  onClose,
}) => {
  const [formMode, setFormMode] = useState<'none' | 'create' | 'edit'>('none');
  const [editingProfileId, setEditingProfileId] = useState<string | null>(null);
  const [nameInput, setNameInput] = useState('');
  const [colorInput, setColorInput] = useState<PlayerColorId>('red');
  const [shapeInput, setShapeInput] = useState<AvatarShapeId>('rounded_square');
  const [nicknameInput, setNicknameInput] = useState(() => generatePublicNickname());
  const [gateAction, setGateAction] = useState<GateAction | null>(null);

  useEffect(() => {
    if (gateAction) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        playUiTap();
        if (formMode !== 'none') {
          setFormMode('none');
          setEditingProfileId(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [gateAction, formMode, onClose]);

  const profileRows = useMemo(() => {
    return profilesState.profiles.map((profile) => {
      const progress = readProfileProgress(profile.id);
      const breakdown = computeProfileStats(progress);
      return { profile, breakdown };
    });
  }, [profilesState.profiles, readProfileProgress]);

  const startCreateForm = () => {
    playUiTap();
    const nextColor =
      COLOR_IDS[profilesState.profiles.length % COLOR_IDS.length] ?? 'blue';
    const nextShape =
      AVATAR_SHAPE_IDS[profilesState.profiles.length % AVATAR_SHAPE_IDS.length] ??
      'circle';
    setFormMode('create');
    setEditingProfileId(null);
    setNameInput('');
    setColorInput(nextColor);
    setShapeInput(nextShape);
    setNicknameInput(generatePublicNickname());
  };

  const startEditForm = (profile: PlayerProfile) => {
    playUiTap();
    setFormMode('edit');
    setEditingProfileId(profile.id);
    setNameInput(profile.name);
    setColorInput(profile.colorId);
    setShapeInput(profile.avatarShape);
    setNicknameInput(profile.publicNickname);
  };

  const handleSubmitForm = (e: React.FormEvent) => {
    e.preventDefault();
    playUiTap();
    const trimmedName = nameInput.trim();
    if (formMode === 'create') {
      onCreateProfile({
        name: trimmedName || `بطل ${profilesState.profiles.length + 1}`,
        colorId: colorInput,
        avatarShape: shapeInput,
        publicNickname: nicknameInput,
      });
    } else if (formMode === 'edit' && editingProfileId) {
      onUpdateProfile(editingProfileId, {
        name: trimmedName || undefined,
        colorId: colorInput,
        avatarShape: shapeInput,
        publicNickname: nicknameInput,
      });
    }
    setFormMode('none');
    setEditingProfileId(null);
  };

  const selectedBase =
    extractPublicNicknameBase(nicknameInput) ?? PUBLIC_NICKNAME_BASES[0];

  return (
    <>
      <div
        data-testid="profile-modal"
        role="dialog"
        aria-modal="true"
        aria-label="ملفات اللاعبين"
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
          <div className="flex shrink-0 items-center justify-between border-b-2 border-slate-100 px-5 py-3.5">
            <div>
              <h2 className="text-xl font-black text-slate-900">ملفات اللاعبين</h2>
              <p className="text-xs font-bold text-slate-600">
                اسم الطفل يبقى على هذا الجهاز فقط — اللقب الآمن للمنافسات
              </p>
            </div>
            <button
              type="button"
              data-testid="close-profile-modal-button"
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

          {/* Scrollable Body */}
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 sm:p-5">
            {/* Add Player Button */}
            {formMode === 'none' && (
              <button
                type="button"
                data-testid="open-create-profile-button"
                onClick={startCreateForm}
                className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-[#007BFF] bg-[#F0F8FF] px-4 py-2.5 text-sm font-black text-[#0055B8] hover:bg-[#E0F0FF] active:scale-[0.99]"
              >
                <span>➕</span>
                <span>إضافة لاعب جديد على الجهاز</span>
              </button>
            )}

            {/* Create / Edit Form */}
            {formMode !== 'none' && (
              <form
                data-testid="profile-form"
                onSubmit={handleSubmitForm}
                className="space-y-3 rounded-2xl border-2 border-[#007BFF] bg-[#F8FBFF] p-4"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-base font-black text-slate-900">
                    {formMode === 'create' ? 'إضافة بطل جديد' : 'تعديل ملف اللاعب'}
                  </h3>
                  <button
                    type="button"
                    onClick={() => {
                      playUiTap();
                      setFormMode('none');
                      setEditingProfileId(null);
                    }}
                    className="min-h-[34px] rounded-xl bg-white px-2.5 text-xs font-black text-slate-600 hover:bg-slate-100"
                  >
                    إلغاء
                  </button>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-black text-slate-700">
                    اسم اللاعب (محلي على الجهاز فقط):
                  </label>
                  <input
                    type="text"
                    maxLength={20}
                    data-testid="profile-name-input"
                    value={nameInput}
                    onChange={(e) => setNameInput(e.target.value)}
                    placeholder="اكتب اسم البطل..."
                    className="w-full rounded-xl border-2 border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-900 select-text focus:border-[#007BFF] focus:outline-none"
                  />
                </div>

                {/* Color Selection */}
                <div>
                  <div className="mb-1.5 text-xs font-black text-slate-700">اللون المفضل:</div>
                  <div className="grid grid-cols-5 gap-2">
                    {COLOR_IDS.map((cid) => {
                      const theme = PLAYER_COLORS[cid];
                      const selected = colorInput === cid;
                      return (
                        <button
                          key={cid}
                          type="button"
                          data-testid={`profile-form-color-${cid}`}
                          aria-label={theme.nameAr}
                          aria-pressed={selected}
                          onClick={() => {
                            playUiTap();
                            setColorInput(cid);
                          }}
                          className={`flex min-h-[38px] items-center justify-center rounded-xl transition ${
                            selected ? 'ring-4 ring-[#0F172A] ring-offset-1' : 'hover:scale-105'
                          }`}
                          style={{
                            backgroundColor: theme.fill,
                            border: `2px solid ${theme.avatarBorder ?? theme.depth}`,
                          }}
                        >
                          {selected && (
                            <span
                              className="text-sm font-black"
                              style={{ color: theme.textOnFill }}
                            >
                              ✓
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Shape Selection */}
                <div>
                  <div className="mb-1.5 text-xs font-black text-slate-700">شكل البطل:</div>
                  <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                    {AVATAR_SHAPE_IDS.map((sid) => {
                      const selected = shapeInput === sid;
                      const theme = PLAYER_COLORS[colorInput];
                      return (
                        <button
                          key={sid}
                          type="button"
                          data-testid={`profile-form-shape-${sid}`}
                          aria-label={AVATAR_SHAPES[sid].nameAr}
                          aria-pressed={selected}
                          onClick={() => {
                            playUiTap();
                            setShapeInput(sid);
                          }}
                          className={`flex flex-col items-center justify-center gap-1 rounded-xl border-2 px-2 py-1.5 text-[11px] font-black transition ${
                            selected
                              ? 'border-[#0F172A] bg-amber-50 text-slate-900'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <AvatarShapeIcon
                            shapeId={sid}
                            fill={theme.fill}
                            stroke={theme.avatarBorder ?? theme.depth}
                            className="h-6 w-6"
                          />
                          <span className="truncate">{AVATAR_SHAPES[sid].nameAr}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Kid-safe public nickname selector */}
                <div>
                  <label className="mb-1 block text-xs font-black text-slate-700">
                    اللقب العام الآمن (للوحة المتصدرين):
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      data-testid="profile-nickname-select"
                      value={selectedBase}
                      onChange={(e) => {
                        playUiTap();
                        setNicknameInput(buildPublicNicknameWithBase(e.target.value));
                      }}
                      className="min-h-[40px] flex-1 rounded-xl border-2 border-slate-300 bg-white px-3 text-sm font-bold text-slate-900 focus:border-[#007BFF] focus:outline-none"
                    >
                      {PUBLIC_NICKNAME_BASES.map((base) => (
                        <option key={base} value={base}>
                          {base}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      data-testid="reroll-nickname-button"
                      onClick={() => {
                        playUiTap();
                        setNicknameInput(generatePublicNickname());
                      }}
                      className="min-h-[40px] rounded-xl border-2 border-amber-300 bg-amber-50 px-3 text-xs font-black text-amber-900 hover:bg-amber-100"
                    >
                      🎲 لقب عشوائي
                    </button>
                  </div>
                  <div className="mt-1.5 inline-flex items-center gap-1.5 rounded-xl bg-white px-2.5 py-1 text-xs font-black text-[#0055B8] shadow-xs">
                    <span>اللقب المختار:</span>
                    <span data-testid="profile-nickname-preview">{nicknameInput}</span>
                  </div>
                </div>

                <button
                  type="submit"
                  data-testid="save-profile-button"
                  className="min-h-[44px] w-full rounded-2xl border-b-4 border-[#009E36] bg-[#00D64B] px-4 py-2 text-sm font-black text-white hover:brightness-105"
                >
                  {formMode === 'create' ? 'حفظ والبدء بهذا اللاعب' : 'حفظ التعديلات'}
                </button>
              </form>
            )}

            {/* Existing Profiles List */}
            <div className="space-y-2.5">
              {profileRows.map(({ profile, breakdown }) => {
                const isActive = profile.id === profilesState.activeProfileId;
                const theme = PLAYER_COLORS[profile.colorId];
                const canDelete = profilesState.profiles.length > 1;
                return (
                  <div
                    key={profile.id}
                    data-testid={`profile-card-${profile.id}`}
                    data-profile-name={profile.name}
                    className={`rounded-2xl border-2 p-3.5 transition ${
                      isActive
                        ? 'border-[#007BFF] bg-[#F0F8FF] shadow-sm'
                        : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border-2 border-slate-200 bg-white shadow-xs">
                          <AvatarShapeIcon
                            shapeId={profile.avatarShape}
                            fill={theme.fill}
                            stroke={theme.avatarBorder ?? theme.depth}
                            className="h-7 w-7"
                          />
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-base font-black text-slate-900">
                              {profile.name}
                            </span>
                            {isActive && (
                              <span
                                data-testid={`active-profile-badge-${profile.id}`}
                                className="rounded-full bg-[#007BFF] px-2 py-0.5 text-[11px] font-black text-white"
                              >
                                نشط الآن
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 text-xs font-bold text-slate-600">
                            اللقب العام: <span className="text-slate-900">{profile.publicNickname}</span>
                          </div>
                        </div>
                      </div>

                      {/* Primary Action */}
                      <div className="flex items-center gap-1.5">
                        {!isActive && (
                          <button
                            type="button"
                            data-testid={`switch-profile-${profile.id}`}
                            onClick={() => {
                              playUiTap();
                              onSwitchProfile(profile.id);
                            }}
                            className="min-h-[38px] rounded-xl border-b-2 border-[#0055B8] bg-[#007BFF] px-3 py-1.5 text-xs font-black text-white hover:bg-[#0069D9]"
                          >
                            اختيار
                          </button>
                        )}
                        <button
                          type="button"
                          data-testid={`edit-profile-${profile.id}`}
                          onClick={() => startEditForm(profile)}
                          className="min-h-[38px] rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-black text-slate-700 hover:bg-slate-50"
                        >
                          تعديل
                        </button>
                        {canDelete && (
                          <button
                            type="button"
                            data-testid={`delete-profile-${profile.id}`}
                            onClick={() => {
                              playUiTap();
                              setGateAction({ type: 'delete', profile });
                            }}
                            aria-label={`حذف ${profile.name}`}
                            className="min-h-[38px] rounded-xl border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-black text-rose-700 hover:bg-rose-100"
                          >
                            حذف
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Stats Badges */}
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-xs font-black">
                      <span className="rounded-xl bg-amber-100 px-2.5 py-1 text-amber-900">
                        🏆 {breakdown.totalScore} نقطة
                      </span>
                      <span className="rounded-xl bg-emerald-100 px-2.5 py-1 text-emerald-900">
                        {breakdown.completedGovs}/{totalGovernorates} محافظة
                      </span>
                      <span className="rounded-xl bg-sky-100 px-2.5 py-1 text-sky-900">
                        {breakdown.conqueredCenters}/{totalPlayableCenters} مركز
                      </span>
                    </div>

                    {/* Parent-gated online sync switch */}
                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2">
                      <div className="text-[11px] font-bold text-slate-600">
                        {profile.onlineEnabled
                          ? profile.lastSyncedAt && !profile.pendingSync
                            ? 'المزامنة الأونلاين مفعّلة ✓ (تمت المزامنة باللقب الآمن)'
                            : 'المزامنة الأونلاين مفعّلة (تتم المزامنة تلقائياً عند الاتصال)'
                          : 'المزامنة الأونلاين متوقفة — اللعب محلي 100%'}
                      </div>
                      <button
                        type="button"
                        data-testid={`toggle-online-${profile.id}`}
                        aria-pressed={profile.onlineEnabled}
                        onClick={() => {
                          playUiTap();
                          setGateAction({
                            type: 'toggle_online',
                            profile,
                            nextOnline: !profile.onlineEnabled,
                          });
                        }}
                        className={`min-h-[34px] rounded-xl px-2.5 py-1 text-[11px] font-black transition ${
                          profile.onlineEnabled
                            ? 'border border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                            : 'border border-slate-300 bg-slate-100 text-slate-700 hover:bg-slate-200'
                        }`}
                      >
                        {profile.onlineEnabled ? '✓ أونلاين مفعّل' : '🔒 تفعيل الأونلاين'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {gateAction && (
        <ParentGateModal
          title={
            gateAction.type === 'delete'
              ? 'بوابة ولي الأمر — حذف ملف لاعب'
              : 'بوابة ولي الأمر — المزامنة الأونلاين'
          }
          description={
            gateAction.type === 'delete'
              ? `سيتم حذف ملف "${gateAction.profile.name}" وتقدّمه من هذا الجهاز نهائياً.`
              : gateAction.nextOnline
                ? `السماح بمشاركة اللقب الآمن "${gateAction.profile.publicNickname}" ونتائج النجوم في لوحة المتصدرين الأونلاين (الاسم الحقيقي لا يغادر الجهاز أبداً).`
                : `إيقاف مشاركة نتائج "${gateAction.profile.name}" وحذف لقبه العام من لوحة المتصدرين الأونلاين.`
          }
          onCancel={() => setGateAction(null)}
          onApprove={() => {
            if (gateAction.type === 'delete') {
              onDeleteProfile(gateAction.profile.id);
            } else {
              onUpdateProfile(gateAction.profile.id, {
                onlineEnabled: gateAction.nextOnline,
              });
            }
            setGateAction(null);
          }}
        />
      )}
    </>
  );
};
