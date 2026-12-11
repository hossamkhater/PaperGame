import type { StorageLike } from '../storage/progressStore';

export type AvatarShapeId =
  | 'rounded_square'
  | 'circle'
  | 'hexagon'
  | 'diamond'
  | 'star_badge'
  | 'pill';

export interface AvatarShapeDef {
  id: AvatarShapeId;
  nameAr: string;
}

export interface AvatarShapePreferences {
  player1Shape: AvatarShapeId;
  player2Shape: AvatarShapeId;
}

export const AVATAR_SHAPE_STORAGE_KEY = 'paper-land-egypt:avatar-shapes:v1';

export const AVATAR_SHAPE_IDS: readonly AvatarShapeId[] = [
  'rounded_square',
  'circle',
  'hexagon',
  'diamond',
  'star_badge',
  'pill',
] as const;

export const AVATAR_SHAPES: Record<AvatarShapeId, AvatarShapeDef> = {
  rounded_square: { id: 'rounded_square', nameAr: 'مربع ناعم' },
  circle: { id: 'circle', nameAr: 'دائرة' },
  hexagon: { id: 'hexagon', nameAr: 'سداسي' },
  diamond: { id: 'diamond', nameAr: 'ماسة' },
  star_badge: { id: 'star_badge', nameAr: 'نجمة' },
  pill: { id: 'pill', nameAr: 'كبسولة' },
};

export const DEFAULT_AVATAR_SHAPE_PREFS: AvatarShapePreferences = {
  player1Shape: 'rounded_square',
  player2Shape: 'circle',
};

const VALID_SHAPE_SET = new Set<string>(AVATAR_SHAPE_IDS);

export function isValidAvatarShape(value: unknown): value is AvatarShapeId {
  return typeof value === 'string' && VALID_SHAPE_SET.has(value);
}

export function resolveAvatarShape(shapeId?: string | null): AvatarShapeId {
  if (shapeId && isValidAvatarShape(shapeId)) {
    return shapeId;
  }
  return 'rounded_square';
}

/**
 * Picks a deterministic varied avatar shape for bot `botIndex`, prioritizing
 * shapes not currently used by human players so players and bots look distinct.
 */
export function pickBotAvatarShape(
  botIndex: number,
  humanShapes: readonly AvatarShapeId[],
): AvatarShapeId {
  const taken = new Set<AvatarShapeId>(humanShapes);
  const preferred = AVATAR_SHAPE_IDS.filter((s) => !taken.has(s));
  const pool = preferred.length > 0 ? preferred : AVATAR_SHAPE_IDS;
  const safeIdx = ((botIndex % pool.length) + pool.length) % pool.length;
  return pool[safeIdx];
}

// =====================================================================
// Pure Geometry Helper (Node/Vitest testable + Browser Canvas compatible)
// =====================================================================

export interface ShapeVertex {
  x: number;
  y: number;
}

/**
 * Generates normalized closed polygon vertices (for regular/star shapes) around (0, 0).
 * Useful both for Canvas tracing and deterministic Node unit tests.
 */
export function getRegularPolygonVertices(
  sides: number,
  radius: number,
  angleOffset = 0,
): ShapeVertex[] {
  const pts: ShapeVertex[] = [];
  for (let i = 0; i < sides; i++) {
    const a = angleOffset + (i * Math.PI * 2) / sides;
    pts.push({ x: Math.cos(a) * radius, y: Math.sin(a) * radius });
  }
  return pts;
}

export function getStarBadgeVertices(
  points: number,
  outerRadius: number,
  innerRadius: number,
  angleOffset = 0,
): ShapeVertex[] {
  const pts: ShapeVertex[] = [];
  const total = points * 2;
  for (let i = 0; i < total; i++) {
    const a = angleOffset + (i * Math.PI * 2) / total;
    const r = i % 2 === 0 ? outerRadius : innerRadius;
    pts.push({ x: Math.cos(a) * r, y: Math.sin(a) * r });
  }
  return pts;
}

function traceRoundedPolygon(
  ctx: CanvasRenderingContext2D,
  verts: readonly ShapeVertex[],
  cornerBlend: number,
): void {
  const n = verts.length;
  if (n < 3) return;

  for (let i = 0; i < n; i++) {
    const prev = verts[(i - 1 + n) % n];
    const curr = verts[i];
    const next = verts[(i + 1) % n];

    const startX = curr.x + (prev.x - curr.x) * cornerBlend;
    const startY = curr.y + (prev.y - curr.y) * cornerBlend;
    const endX = curr.x + (next.x - curr.x) * cornerBlend;
    const endY = curr.y + (next.y - curr.y) * cornerBlend;

    if (i === 0) {
      ctx.moveTo(startX, startY);
    } else {
      ctx.lineTo(startX, startY);
    }
    ctx.quadraticCurveTo(curr.x, curr.y, endX, endY);
  }
  ctx.closePath();
}

/**
 * Traces the requested kid-friendly avatar shape centered at (0, 0), oriented along local +x.
 */
export function traceAvatarShapePath(
  ctx: CanvasRenderingContext2D,
  shapeId: AvatarShapeId,
  size: number,
): void {
  const half = size * 0.5;
  ctx.beginPath();

  switch (shapeId) {
    case 'circle': {
      ctx.arc(0, 0, half * 1.06, 0, Math.PI * 2);
      break;
    }
    case 'hexagon': {
      const verts = getRegularPolygonVertices(6, half * 1.14, 0);
      traceRoundedPolygon(ctx, verts, 0.22);
      break;
    }
    case 'diamond': {
      const verts = [
        { x: half * 1.24, y: 0 },
        { x: 0, y: half * 1.06 },
        { x: -half * 1.12, y: 0 },
        { x: 0, y: -half * 1.06 },
      ];
      traceRoundedPolygon(ctx, verts, 0.26);
      break;
    }
    case 'star_badge': {
      const verts = getStarBadgeVertices(8, half * 1.18, half * 0.84, 0);
      traceRoundedPolygon(ctx, verts, 0.32);
      break;
    }
    case 'pill': {
      const w = size * 1.2;
      const h = size * 0.86;
      ctx.roundRect(-w * 0.5, -h * 0.5, w, h, h * 0.5);
      break;
    }
    case 'rounded_square':
    default: {
      ctx.roundRect(-half, -half, size, size, size * 0.24);
      break;
    }
  }
}

// =====================================================================
// Safe Standalone Persistence (Keeps progressStore v1 contract frozen)
// =====================================================================

const memoryFallbackMap = new Map<string, string>();

function getSafeStorage(injected?: StorageLike): StorageLike | null {
  if (injected) return injected;
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      const candidate = (globalThis as unknown as { localStorage?: StorageLike }).localStorage;
      if (
        candidate &&
        typeof candidate.getItem === 'function' &&
        typeof candidate.setItem === 'function'
      ) {
        return candidate;
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function loadAvatarShapePrefs(storage?: StorageLike): AvatarShapePreferences {
  const safe = getSafeStorage(storage);
  try {
    const raw = safe
      ? safe.getItem(AVATAR_SHAPE_STORAGE_KEY)
      : (memoryFallbackMap.get(AVATAR_SHAPE_STORAGE_KEY) ?? null);
    if (!raw) return { ...DEFAULT_AVATAR_SHAPE_PREFS };
    const parsed = JSON.parse(raw) as Partial<Record<keyof AvatarShapePreferences, unknown>>;
    return {
      player1Shape: isValidAvatarShape(parsed.player1Shape)
        ? parsed.player1Shape
        : DEFAULT_AVATAR_SHAPE_PREFS.player1Shape,
      player2Shape: isValidAvatarShape(parsed.player2Shape)
        ? parsed.player2Shape
        : DEFAULT_AVATAR_SHAPE_PREFS.player2Shape,
    };
  } catch {
    return { ...DEFAULT_AVATAR_SHAPE_PREFS };
  }
}

export function saveAvatarShapePrefs(
  prefs: AvatarShapePreferences,
  storage?: StorageLike,
): AvatarShapePreferences {
  const normalized: AvatarShapePreferences = {
    player1Shape: resolveAvatarShape(prefs.player1Shape),
    player2Shape: resolveAvatarShape(prefs.player2Shape),
  };
  const serialized = JSON.stringify(normalized);
  memoryFallbackMap.set(AVATAR_SHAPE_STORAGE_KEY, serialized);
  const safe = getSafeStorage(storage);
  if (safe) {
    try {
      safe.setItem(AVATAR_SHAPE_STORAGE_KEY, serialized);
    } catch {
      // Fall back silently to memory map
    }
  }
  return normalized;
}
