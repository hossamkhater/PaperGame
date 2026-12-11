import type { PackDefinition } from './types';

export const PACK_REGISTRY: readonly PackDefinition[] = [
  {
    id: 'egypt',
    nameAr: 'فتح مصر',
    subtitleAr: '٢٧ محافظة — مراكز ومدن وأحياء حقيقية',
    status: 'active',
    regionCount: 27,
    adm1Path: './content/packs/egypt/adm1.json',
    centersPath: './content/packs/egypt/centers.json',
  },
  {
    id: 'saudi',
    nameAr: 'المملكة العربية السعودية',
    subtitleAr: '١٣ منطقة إدارية — قريبًا',
    status: 'locked',
    regionCount: 13,
    previewBadgeAr: 'قريبًا',
  },
  {
    id: 'arab_world',
    nameAr: 'الوطن العربي',
    subtitleAr: '٢٢ دولة عربية — قريبًا',
    status: 'locked',
    regionCount: 22,
    previewBadgeAr: 'قريبًا',
  },
  {
    id: 'world',
    nameAr: 'خريطة العالم',
    subtitleAr: 'قارات ودول العالم — قريبًا',
    status: 'locked',
    previewBadgeAr: 'قريبًا',
  },
] as const;

export function getPackById(packId: string): PackDefinition | undefined {
  return PACK_REGISTRY.find((pack) => pack.id === packId);
}

export function getActivePacks(): PackDefinition[] {
  return PACK_REGISTRY.filter((pack) => pack.status === 'active');
}
