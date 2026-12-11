export type PlayerColorId =
  | 'red'
  | 'yellow'
  | 'green'
  | 'blue'
  | 'orange'
  | 'pink'
  | 'cyan'
  | 'purple'
  | 'black'
  | 'gray';

export interface PlayerColorTheme {
  id: PlayerColorId;
  nameAr: string;
  fill: string;
  depth: string;
  /** RGB tuples pre-parsed for zero-alloc ImageData pixel writes */
  fillRgb: readonly [number, number, number];
  depthRgb: readonly [number, number, number];
  /** Optional crisp outer rim/border color for high contrast against white/coastlines */
  avatarBorder?: string;
  /** Eye sclera color (bright white pops cleanly on all avatars including black) */
  eyeColor: string;
  pupilColor: string;
  textOnFill: string;
}

export const ARENA_COLORS = {
  neutralLand: '#FFFFFF',
  neutralLandRgb: [255, 255, 255] as readonly [number, number, number],
  gridLine: '#E2EDF8',
  seaWall: '#CBE9FF',
  seaWallRgb: [203, 233, 255] as readonly [number, number, number],
  coastlineOutline: '#1E3A5F',
  splitDivider: '#0F172A',
  pinLabelHalo: '#FFFFFF',
  pinLabelText: '#0F172A',
  pinGoldRim: '#F59E0B',
  crownGold: '#FFD600',
  crownStroke: '#9A6700',
} as const;

export const PLAYER_COLORS: Record<PlayerColorId, PlayerColorTheme> = {
  red: {
    id: 'red',
    nameAr: 'أحمر ناري',
    fill: '#FF2A3C',
    depth: '#C41022',
    fillRgb: [255, 42, 60],
    depthRgb: [196, 16, 34],
    eyeColor: '#FFFFFF',
    pupilColor: '#0F172A',
    textOnFill: '#FFFFFF',
  },
  yellow: {
    id: 'yellow',
    nameAr: 'أصفر مشرق',
    fill: '#FFD600',
    depth: '#D4A800',
    fillRgb: [255, 214, 0],
    depthRgb: [212, 168, 0],
    avatarBorder: '#8A6D00',
    eyeColor: '#FFFFFF',
    pupilColor: '#0F172A',
    textOnFill: '#1F242D',
  },
  green: {
    id: 'green',
    nameAr: 'أخضر حيوي',
    fill: '#00D64B',
    depth: '#009E36',
    fillRgb: [0, 214, 75],
    depthRgb: [0, 158, 54],
    eyeColor: '#FFFFFF',
    pupilColor: '#0F172A',
    textOnFill: '#FFFFFF',
  },
  blue: {
    id: 'blue',
    nameAr: 'أزرق ملكي',
    fill: '#007BFF',
    depth: '#0055B8',
    fillRgb: [0, 123, 255],
    depthRgb: [0, 85, 184],
    eyeColor: '#FFFFFF',
    pupilColor: '#0F172A',
    textOnFill: '#FFFFFF',
  },
  orange: {
    id: 'orange',
    nameAr: 'برتقالي فاقع',
    fill: '#FF7A00',
    depth: '#CC5B00',
    fillRgb: [255, 122, 0],
    depthRgb: [204, 91, 0],
    eyeColor: '#FFFFFF',
    pupilColor: '#0F172A',
    textOnFill: '#FFFFFF',
  },
  pink: {
    id: 'pink',
    nameAr: 'فوشيا',
    fill: '#FF2E93',
    depth: '#C7146B',
    fillRgb: [255, 46, 147],
    depthRgb: [199, 20, 107],
    eyeColor: '#FFFFFF',
    pupilColor: '#0F172A',
    textOnFill: '#FFFFFF',
  },
  cyan: {
    id: 'cyan',
    nameAr: 'سماوي لامع',
    fill: '#00D4FF',
    depth: '#0099BA',
    fillRgb: [0, 212, 255],
    depthRgb: [0, 153, 186],
    eyeColor: '#FFFFFF',
    pupilColor: '#0F172A',
    textOnFill: '#0F172A',
  },
  purple: {
    id: 'purple',
    nameAr: 'بنفسجي زاهي',
    fill: '#9D2BFF',
    depth: '#6F0DC4',
    fillRgb: [157, 43, 255],
    depthRgb: [111, 13, 196],
    eyeColor: '#FFFFFF',
    pupilColor: '#0F172A',
    textOnFill: '#FFFFFF',
  },
  black: {
    id: 'black',
    nameAr: 'أسود فحمي',
    fill: '#1F242D',
    depth: '#090B0F',
    fillRgb: [31, 36, 45],
    depthRgb: [9, 11, 15],
    avatarBorder: '#E2E8F0',
    eyeColor: '#FFFFFF',
    pupilColor: '#090B0F',
    textOnFill: '#FFFFFF',
  },
  gray: {
    id: 'gray',
    nameAr: 'رصاصي فضي',
    fill: '#7E8A99',
    depth: '#525D6B',
    fillRgb: [126, 138, 153],
    depthRgb: [82, 93, 107],
    eyeColor: '#FFFFFF',
    pupilColor: '#0F172A',
    textOnFill: '#FFFFFF',
  },
};

export const COLOR_IDS: readonly PlayerColorId[] = [
  'red',
  'yellow',
  'green',
  'blue',
  'orange',
  'pink',
  'cyan',
  'purple',
  'black',
  'gray',
] as const;

/**
 * Bot color priority: high-contrast vivid colors first, falling back to yellow / gray ONLY if needed.
 */
export const BOT_COLOR_PRIORITY: readonly PlayerColorId[] = [
  'red',
  'green',
  'blue',
  'orange',
  'pink',
  'cyan',
  'purple',
  'black',
  'yellow',
  'gray',
] as const;

const LEGACY_COLOR_ALIASES: Record<string, PlayerColorId> = {
  crimson: 'red',
  cobalt: 'blue',
  emerald: 'green',
  amber: 'orange',
  violet: 'purple',
  teal: 'cyan',
  coral: 'pink',
  indigo: 'black',
};

export function resolvePlayerColor(colorId: string): PlayerColorTheme {
  if (colorId in PLAYER_COLORS) {
    return PLAYER_COLORS[colorId as PlayerColorId];
  }
  const alias = LEGACY_COLOR_ALIASES[colorId];
  if (alias) {
    return PLAYER_COLORS[alias];
  }
  return PLAYER_COLORS.blue;
}
