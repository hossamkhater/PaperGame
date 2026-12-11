import type { ProjectedArenaPin } from './arenaMask';

export interface ActiveTargetPinResolution {
  targetPin: ProjectedArenaPin | null;
  isFocused: boolean;
  remainingCount: number;
  distancePx: number;
}

export interface ViewportRectLike {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RectBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface EdgeWayfinderPlacementInput {
  viewport: ViewportRectLike;
  camX: number;
  camY: number;
  zoom: number;
  targetWorldX: number;
  targetWorldY: number;
  badgeWidth: number;
  badgeHeight: number;
  topSafeInset?: number;
  edgeMargin?: number;
  avoidRect?: RectBox;
  avoidRects?: readonly RectBox[];
}

export interface EdgeWayfinderPlacement {
  isOffScreen: boolean;
  pinScreenX: number;
  pinScreenY: number;
  badgeCenterX: number;
  badgeCenterY: number;
  angleRad: number;
}

/**
 * Returns remaining unconquered pins in canonical arena order.
 */
export function resolveRemainingPins(
  pins: readonly ProjectedArenaPin[],
  conqueredPinIds: readonly string[],
): ProjectedArenaPin[] {
  if (pins.length === 0) return [];
  const conquered = new Set(conqueredPinIds);
  const out: ProjectedArenaPin[] = [];
  for (let i = 0; i < pins.length; i++) {
    if (!conquered.has(pins[i].id)) {
      out.push(pins[i]);
    }
  }
  return out;
}

/**
 * Resolves the active navigation target pin for a player:
 * 1. If all pins are conquered -> targetPin = null.
 * 2. If focusedPinId refers to a still-unconquered pin -> use focusedPinId (isFocused = true).
 * 3. Otherwise (focusedPinId is null or already conquered) -> fall back automatically
 *    to the nearest unconquered pin to (playerX, playerY).
 */
export function resolveActiveTargetPin(params: {
  pins: readonly ProjectedArenaPin[];
  conqueredPinIds: readonly string[];
  focusedPinId: string | null;
  playerX: number;
  playerY: number;
}): ActiveTargetPinResolution {
  const remaining = resolveRemainingPins(params.pins, params.conqueredPinIds);
  if (remaining.length === 0) {
    return {
      targetPin: null,
      isFocused: false,
      remainingCount: 0,
      distancePx: 0,
    };
  }

  if (params.focusedPinId) {
    for (let i = 0; i < remaining.length; i++) {
      const pin = remaining[i];
      if (pin.id === params.focusedPinId) {
        return {
          targetPin: pin,
          isFocused: true,
          remainingCount: remaining.length,
          distancePx: Math.hypot(
            pin.worldX - params.playerX,
            pin.worldY - params.playerY,
          ),
        };
      }
    }
  }

  let bestPin = remaining[0];
  let bestDist2 = Infinity;
  for (let i = 0; i < remaining.length; i++) {
    const pin = remaining[i];
    const dx = pin.worldX - params.playerX;
    const dy = pin.worldY - params.playerY;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestDist2) {
      bestDist2 = d2;
      bestPin = pin;
    }
  }

  return {
    targetPin: bestPin,
    isFocused: false,
    remainingCount: remaining.length,
    distancePx: Math.sqrt(bestDist2),
  };
}

/**
 * Shared corner minimap dimensions (bottom-left of any given viewport).
 * Uses ~78px on narrow mobile (<= 480px) and ~108px on wider viewports.
 */
export function getViewportMinimapMetrics(vp: ViewportRectLike): {
  innerRect: RectBox;
  cardRect: RectBox;
  exclusionRect: RectBox;
} {
  const isNarrow = vp.width <= 480;
  const size = isNarrow ? 78 : 108;
  const pad = isNarrow ? 10 : 12;
  const cardPad = 4;

  const innerX = vp.x + pad;
  const innerY = vp.y + vp.height - size - pad;

  const innerRect: RectBox = {
    x: innerX,
    y: innerY,
    width: size,
    height: size,
  };
  const cardRect: RectBox = {
    x: innerX - cardPad,
    y: innerY - cardPad,
    width: size + cardPad * 2,
    height: size + cardPad * 2,
  };
  const exclusionMargin = 6;
  const exclusionRect: RectBox = {
    x: cardRect.x - exclusionMargin,
    y: cardRect.y - exclusionMargin,
    width: cardRect.width + exclusionMargin * 2,
    height: cardRect.height + exclusionMargin * 2,
  };

  return { innerRect, cardRect, exclusionRect };
}

function rectsOverlap(a: RectBox, b: RectBox): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

/**
 * Computes clamped off-screen edge wayfinder badge placement & outward pointer angle
 * within safe viewport bounds (respecting top HUD bar and bottom-left minimap exclusion zone).
 */
export function computeEdgeWayfinderPlacement(
  input: EdgeWayfinderPlacementInput,
): EdgeWayfinderPlacement {
  const {
    viewport,
    camX,
    camY,
    zoom,
    targetWorldX,
    targetWorldY,
    badgeWidth,
    badgeHeight,
    topSafeInset = viewport.width <= 480 ? 114 : 96,
    edgeMargin = 14,
    avoidRect,
  } = input;

  const vpCenterX = viewport.x + viewport.width * 0.5;
  const vpCenterY = viewport.y + viewport.height * 0.5;
  const pinScreenX = vpCenterX + (targetWorldX - camX) * zoom;
  const pinScreenY = vpCenterY + (targetWorldY - camY) * zoom;

  const offScreenInset = 6;
  const isOffScreen =
    pinScreenX < viewport.x + offScreenInset ||
    pinScreenX > viewport.x + viewport.width - offScreenInset ||
    pinScreenY < viewport.y + offScreenInset ||
    pinScreenY > viewport.y + viewport.height - offScreenInset;

  if (!isOffScreen) {
    return {
      isOffScreen: false,
      pinScreenX,
      pinScreenY,
      badgeCenterX: pinScreenX,
      badgeCenterY: pinScreenY,
      angleRad: Math.atan2(pinScreenY - vpCenterY, pinScreenX - vpCenterX),
    };
  }

  const halfW = badgeWidth * 0.5;
  const halfH = badgeHeight * 0.5;

  const minX = viewport.x + edgeMargin + halfW;
  const maxX = Math.max(minX, viewport.x + viewport.width - edgeMargin - halfW);
  const rawMaxY = viewport.y + viewport.height - edgeMargin - halfH;
  const minY = Math.min(viewport.y + topSafeInset + halfH, rawMaxY);
  const maxY = Math.max(minY, rawMaxY);

  const anchorX = Math.max(minX, Math.min(maxX, vpCenterX));
  const anchorY = Math.max(minY, Math.min(maxY, vpCenterY));

  let dx = pinScreenX - anchorX;
  let dy = pinScreenY - anchorY;
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) {
    dy = -1;
  }

  const tx =
    dx > 0
      ? (maxX - anchorX) / dx
      : dx < 0
        ? (minX - anchorX) / dx
        : Infinity;
  const ty =
    dy > 0
      ? (maxY - anchorY) / dy
      : dy < 0
        ? (minY - anchorY) / dy
        : Infinity;

  const t = Math.min(tx, ty);
  const step = Number.isFinite(t) ? t : 1;

  let cx = Math.max(minX, Math.min(maxX, anchorX + dx * step));
  let cy = Math.max(minY, Math.min(maxY, anchorY + dy * step));

  const exclusionZones: RectBox[] = [];
  if (avoidRect) exclusionZones.push(avoidRect);
  if (input.avoidRects) {
    for (let i = 0; i < input.avoidRects.length; i++) {
      exclusionZones.push(input.avoidRects[i]);
    }
  }

  const overlapsAnyExclusion = (candX: number, candY: number): RectBox | null => {
    const r: RectBox = {
      x: candX - halfW,
      y: candY - halfH,
      width: badgeWidth,
      height: badgeHeight,
    };
    for (let i = 0; i < exclusionZones.length; i++) {
      if (rectsOverlap(r, exclusionZones[i])) {
        return exclusionZones[i];
      }
    }
    return null;
  };

  const firstHit = overlapsAnyExclusion(cx, cy);
  if (firstHit) {
    const rawCandidates: { x: number; y: number }[] = [];
    for (let i = 0; i < exclusionZones.length; i++) {
      const ex = exclusionZones[i];
      rawCandidates.push(
        { x: ex.x - halfW - 2, y: cy },
        { x: ex.x + ex.width + halfW + 2, y: cy },
        { x: cx, y: ex.y - halfH - 2 },
        { x: cx, y: ex.y + ex.height + halfH + 2 },
      );
    }

    let bestX = cx;
    let bestY = cy;
    let bestShiftDist = Infinity;

    for (let i = 0; i < rawCandidates.length; i++) {
      const clampedX = Math.max(minX, Math.min(maxX, rawCandidates[i].x));
      const clampedY = Math.max(minY, Math.min(maxY, rawCandidates[i].y));
      if (overlapsAnyExclusion(clampedX, clampedY) !== null) {
        continue;
      }
      const d = Math.hypot(clampedX - cx, clampedY - cy);
      if (d < bestShiftDist) {
        bestShiftDist = d;
        bestX = clampedX;
        bestY = clampedY;
      }
    }

    if (Number.isFinite(bestShiftDist)) {
      cx = bestX;
      cy = bestY;
    } else {
      // Fallback: keep above minimap / below single hit zone safely
      cy = Math.max(minY, Math.min(maxY, firstHit.y + firstHit.height + halfH + 2));
    }
  }

  const angleRad = Math.atan2(pinScreenY - cy, pinScreenX - cx);
  return {
    isOffScreen: true,
    pinScreenX,
    pinScreenY,
    badgeCenterX: cx,
    badgeCenterY: cy,
    angleRad,
  };
}
