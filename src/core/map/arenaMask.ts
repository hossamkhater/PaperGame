import type {
  Adm1Feature,
  Adm1FeatureCollection,
  AdminCenter,
  AdminUnitKind,
  GeoJsonGeometry,
  GeoJsonRing,
  GovernorateEntry,
} from '../../content/packs/types';

export const GRID_SIZE = 180;
export const CELL_SIZE = 12;
export const WORLD_SIZE = GRID_SIZE * CELL_SIZE; // 2160px
export const WALL_CELL = 255;
export const NEUTRAL_CELL = 0;
export const OUTER_MARGIN_RATIO = 0.08;

export type ArenaMode = 'governorate' | 'full_egypt';

export interface GridPoint {
  x: number;
  y: number;
  worldX: number;
  worldY: number;
  wallDist: number;
}

export interface ArenaPinInput {
  id: string;
  nameAr: string;
  kind: AdminUnitKind;
  isCapital: boolean;
  lat: number;
  lng: number;
  governorateId?: string;
}

export interface ProjectedArenaPin extends ArenaPinInput {
  rawGridX: number;
  rawGridY: number;
  gridX: number;
  gridY: number;
  worldX: number;
  worldY: number;
  wallDist: number;
  snapped: boolean;
  nudgedDistance: number;
}

export interface GeoProjection {
  minLng: number;
  maxLng: number;
  minLat: number;
  maxLat: number;
  midLng: number;
  midLat: number;
  cosLat: number;
  scale: number;
  centerCell: number;
  latLngToGrid(lat: number, lng: number): { x: number; y: number };
  gridToLatLng(x: number, y: number): { lat: number; lng: number };
}

export interface ArenaMaskMetadata {
  mode: ArenaMode;
  arenaId: string;
  nameAr: string;
  closingPassesApplied: number;
  sinaiBridged: boolean;
  narrowCoreSmoothingApplied: boolean;
  minPinSpacingRequired: number;
  actualMinPinSpacing: number;
  maxPinNudgeApplied: number;
  humanSpawnMinPinClearance: number;
  humanSpawnPinClearanceFallback: boolean;
  botSpawnMinHumanSeparation: number;
  maxWallDist: number;
  arenaDiameterCells: number;
}

export interface ArenaMask {
  width: number;
  height: number;
  cellSize: number;
  worldSize: number;
  /** 255 = WALL (outside border/sea), 0 = playable neutral land */
  cells: Uint8Array;
  /** 4-connected BFS distance from all WALL cells (0 on walls, >=1 on playable land) */
  wallDist: Uint8Array;
  totalPlayableCells: number;
  projection: GeoProjection;
  pins: ProjectedArenaPin[];
  humanSpawns: GridPoint[];
  botSpawns: GridPoint[];
  metadata: ArenaMaskMetadata;
}

interface Polygon2D {
  exterior: [number, number][];
  holes: [number, number][][];
}

function extractPolygons(geometry: GeoJsonGeometry): GeoJsonRing[][] {
  if (geometry.type === 'Polygon') {
    return [geometry.coordinates];
  }
  return geometry.coordinates;
}

function computeBoundingBox(features: Adm1Feature[]): {
  minLng: number;
  maxLng: number;
  minLat: number;
  maxLat: number;
} {
  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;

  for (const feature of features) {
    const polys = extractPolygons(feature.geometry);
    for (const poly of polys) {
      for (const ring of poly) {
        for (const [lng, lat] of ring) {
          if (lng < minLng) minLng = lng;
          if (lng > maxLng) maxLng = lng;
          if (lat < minLat) minLat = lat;
          if (lat > maxLat) maxLat = lat;
        }
      }
    }
  }

  return { minLng, maxLng, minLat, maxLat };
}

function createProjection(features: Adm1Feature[]): GeoProjection {
  const { minLng, maxLng, minLat, maxLat } = computeBoundingBox(features);
  const midLng = (minLng + maxLng) / 2;
  const midLat = (minLat + maxLat) / 2;
  const cosLat = Math.cos((midLat * Math.PI) / 180);

  const spanX = (maxLng - minLng) * cosLat;
  const spanY = maxLat - minLat;
  const maxSpan = Math.max(spanX, spanY, 1e-6);
  const usableCells = GRID_SIZE * (1 - 2 * OUTER_MARGIN_RATIO);
  const scale = usableCells / maxSpan;
  const centerCell = GRID_SIZE / 2;

  return {
    minLng,
    maxLng,
    minLat,
    maxLat,
    midLng,
    midLat,
    cosLat,
    scale,
    centerCell,
    latLngToGrid(lat: number, lng: number) {
      return {
        x: centerCell + (lng - midLng) * cosLat * scale,
        y: centerCell - (lat - midLat) * scale,
      };
    },
    gridToLatLng(x: number, y: number) {
      return {
        lat: midLat - (y - centerCell) / scale,
        lng: midLng + (x - centerCell) / (scale * cosLat),
      };
    },
  };
}

function pointInRing(px: number, py: number, ring: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];

    const intersects =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersects) {
      inside = !inside;
    }
  }
  return inside;
}

function pointInPolygon2D(px: number, py: number, poly: Polygon2D): boolean {
  if (!pointInRing(px, py, poly.exterior)) {
    return false;
  }
  for (const hole of poly.holes) {
    if (pointInRing(px, py, hole)) {
      return false;
    }
  }
  return true;
}

function rasterizeFeatures(
  features: Adm1Feature[],
  projection: GeoProjection,
): Uint8Array {
  const cells = new Uint8Array(GRID_SIZE * GRID_SIZE);
  cells.fill(WALL_CELL);

  const projectedPolys: {
    poly: Polygon2D;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
  }[] = [];

  for (const feature of features) {
    for (const rings of extractPolygons(feature.geometry)) {
      if (rings.length === 0) continue;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;

      const projRings: [number, number][][] = rings.map((ring) =>
        ring.map(([lng, lat]) => {
          const pt = projection.latLngToGrid(lat, lng);
          if (pt.x < minX) minX = pt.x;
          if (pt.x > maxX) maxX = pt.x;
          if (pt.y < minY) minY = pt.y;
          if (pt.y > maxY) maxY = pt.y;
          return [pt.x, pt.y];
        }),
      );

      projectedPolys.push({
        poly: {
          exterior: projRings[0],
          holes: projRings.slice(1),
        },
        minX,
        maxX,
        minY,
        maxY,
      });
    }
  }

  // Keep 1-cell outer wall ring strictly WALL_CELL for clean distance fields
  for (const item of projectedPolys) {
    const xStart = Math.max(1, Math.floor(item.minX));
    const xEnd = Math.min(GRID_SIZE - 2, Math.ceil(item.maxX));
    const yStart = Math.max(1, Math.floor(item.minY));
    const yEnd = Math.min(GRID_SIZE - 2, Math.ceil(item.maxY));

    for (let y = yStart; y <= yEnd; y++) {
      const py = y + 0.5;
      const rowOffset = y * GRID_SIZE;
      for (let x = xStart; x <= xEnd; x++) {
        if (cells[rowOffset + x] === NEUTRAL_CELL) continue;
        const px = x + 0.5;
        if (pointInPolygon2D(px, py, item.poly)) {
          cells[rowOffset + x] = NEUTRAL_CELL;
        }
      }
    }
  }

  return cells;
}

function dilateLand1(src: Uint8Array): Uint8Array {
  const dst = new Uint8Array(src);
  for (let y = 1; y < GRID_SIZE - 1; y++) {
    const row = y * GRID_SIZE;
    for (let x = 1; x < GRID_SIZE - 1; x++) {
      if (src[row + x] === NEUTRAL_CELL) continue;
      // 8-neighborhood dilation seals diagonal seam cracks cleanly
      let hasLand = false;
      for (let dy = -1; dy <= 1 && !hasLand; dy++) {
        const nRow = (y + dy) * GRID_SIZE;
        for (let dx = -1; dx <= 1; dx++) {
          if (src[nRow + x + dx] === NEUTRAL_CELL) {
            hasLand = true;
            break;
          }
        }
      }
      if (hasLand) {
        dst[row + x] = NEUTRAL_CELL;
      }
    }
  }
  return dst;
}

function erodeLand1(src: Uint8Array): Uint8Array {
  const dst = new Uint8Array(src);
  for (let y = 1; y < GRID_SIZE - 1; y++) {
    const row = y * GRID_SIZE;
    for (let x = 1; x < GRID_SIZE - 1; x++) {
      if (src[row + x] === WALL_CELL) continue;
      let hasWall = false;
      for (let dy = -1; dy <= 1 && !hasWall; dy++) {
        const nRow = (y + dy) * GRID_SIZE;
        for (let dx = -1; dx <= 1; dx++) {
          if (src[nRow + x + dx] === WALL_CELL) {
            hasWall = true;
            break;
          }
        }
      }
      if (hasWall) {
        dst[row + x] = WALL_CELL;
      }
    }
  }
  return dst;
}

function morphologicalClose1(src: Uint8Array): Uint8Array {
  return erodeLand1(dilateLand1(src));
}

interface ConnectedComponentsResult {
  labels: Int32Array;
  sizes: number[];
  cellsByComponent: number[][];
}

function find4ConnectedComponents(cells: Uint8Array): ConnectedComponentsResult {
  const total = GRID_SIZE * GRID_SIZE;
  const labels = new Int32Array(total);
  labels.fill(-1);
  const sizes: number[] = [];
  const cellsByComponent: number[][] = [];
  const queue = new Int32Array(total);

  for (let i = 0; i < total; i++) {
    if (cells[i] !== NEUTRAL_CELL || labels[i] !== -1) continue;
    const compId = sizes.length;
    const compCells: number[] = [];
    let head = 0;
    let tail = 0;
    labels[i] = compId;
    queue[tail++] = i;

    while (head < tail) {
      const idx = queue[head++];
      compCells.push(idx);
      const x = idx % GRID_SIZE;
      const y = (idx - x) / GRID_SIZE;

      if (x > 0) {
        const n = idx - 1;
        if (cells[n] === NEUTRAL_CELL && labels[n] === -1) {
          labels[n] = compId;
          queue[tail++] = n;
        }
      }
      if (x < GRID_SIZE - 1) {
        const n = idx + 1;
        if (cells[n] === NEUTRAL_CELL && labels[n] === -1) {
          labels[n] = compId;
          queue[tail++] = n;
        }
      }
      if (y > 0) {
        const n = idx - GRID_SIZE;
        if (cells[n] === NEUTRAL_CELL && labels[n] === -1) {
          labels[n] = compId;
          queue[tail++] = n;
        }
      }
      if (y < GRID_SIZE - 1) {
        const n = idx + GRID_SIZE;
        if (cells[n] === NEUTRAL_CELL && labels[n] === -1) {
          labels[n] = compId;
          queue[tail++] = n;
        }
      }
    }

    sizes.push(compCells.length);
    cellsByComponent.push(compCells);
  }

  return { labels, sizes, cellsByComponent };
}

function keepLargestComponent(cells: Uint8Array): void {
  const { labels, sizes } = find4ConnectedComponents(cells);
  if (sizes.length <= 1) return;

  let bestId = 0;
  let bestSize = sizes[0];
  for (let i = 1; i < sizes.length; i++) {
    if (sizes[i] > bestSize) {
      bestSize = sizes[i];
      bestId = i;
    }
  }

  for (let i = 0; i < cells.length; i++) {
    if (cells[i] === NEUTRAL_CELL && labels[i] !== bestId) {
      cells[i] = WALL_CELL;
    }
  }
}

function extractBoundaryCells(cells: Uint8Array, compCells: number[]): [number, number][] {
  const boundary: [number, number][] = [];
  for (const idx of compCells) {
    const x = idx % GRID_SIZE;
    const y = (idx - x) / GRID_SIZE;
    const touchesWall =
      x === 0 ||
      x === GRID_SIZE - 1 ||
      y === 0 ||
      y === GRID_SIZE - 1 ||
      cells[idx - 1] === WALL_CELL ||
      cells[idx + 1] === WALL_CELL ||
      cells[idx - GRID_SIZE] === WALL_CELL ||
      cells[idx + GRID_SIZE] === WALL_CELL;
    if (touchesWall) {
      boundary.push([x, y]);
    }
  }
  return boundary;
}

function paintCorridor(
  cells: Uint8Array,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  widthCells: number,
): void {
  const radius = widthCells / 2;
  const rCeil = Math.ceil(radius);
  const r2 = radius * radius;
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1) * 2;

  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const cx = x0 + (x1 - x0) * t;
    const cy = y0 + (y1 - y0) * t;
    const ix = Math.round(cx);
    const iy = Math.round(cy);

    for (let dy = -rCeil; dy <= rCeil; dy++) {
      const ny = iy + dy;
      if (ny < 1 || ny >= GRID_SIZE - 1) continue;
      for (let dx = -rCeil; dx <= rCeil; dx++) {
        const nx = ix + dx;
        if (nx < 1 || nx >= GRID_SIZE - 1) continue;
        if (dx * dx + dy * dy <= r2) {
          cells[ny * GRID_SIZE + nx] = NEUTRAL_CELL;
        }
      }
    }
  }
}

function bridgeDisconnectedMajorComponents(
  cells: Uint8Array,
  corridorWidth: number,
  minComponentCells: number,
): boolean {
  let bridged = false;

  while (true) {
    const { sizes, cellsByComponent } = find4ConnectedComponents(cells);
    if (sizes.length <= 1) break;

    let mainId = 0;
    for (let i = 1; i < sizes.length; i++) {
      if (sizes[i] > sizes[mainId]) mainId = i;
    }

    // Find largest secondary component meeting threshold (e.g. Sinai peninsula)
    let secondaryId = -1;
    let secondarySize = 0;
    for (let i = 0; i < sizes.length; i++) {
      if (i === mainId) continue;
      if (sizes[i] >= minComponentCells && sizes[i] > secondarySize) {
        secondaryId = i;
        secondarySize = sizes[i];
      }
    }

    if (secondaryId === -1) break;

    const mainBoundary = extractBoundaryCells(cells, cellsByComponent[mainId]);
    const secBoundary = extractBoundaryCells(cells, cellsByComponent[secondaryId]);

    let bestDist2 = Infinity;
    let bestA: [number, number] = mainBoundary[0];
    let bestB: [number, number] = secBoundary[0];

    for (const a of mainBoundary) {
      for (const b of secBoundary) {
        const dx = a[0] - b[0];
        const dy = a[1] - b[1];
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDist2) {
          bestDist2 = d2;
          bestA = a;
          bestB = b;
        }
      }
    }

    paintCorridor(cells, bestA[0], bestA[1], bestB[0], bestB[1], corridorWidth);
    bridged = true;
  }

  return bridged;
}

export function computeWallDistanceField(cells: Uint8Array): {
  wallDist: Uint8Array;
  totalPlayableCells: number;
  maxWallDist: number;
} {
  const total = GRID_SIZE * GRID_SIZE;
  const wallDist = new Uint8Array(total);
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  let totalPlayableCells = 0;

  for (let i = 0; i < total; i++) {
    if (cells[i] === WALL_CELL) {
      wallDist[i] = 0;
      visited[i] = 1;
      queue[tail++] = i;
    } else {
      totalPlayableCells++;
    }
  }

  let maxWallDist = 0;

  while (head < tail) {
    const idx = queue[head++];
    const nextDist = Math.min(255, wallDist[idx] + 1);
    const x = idx % GRID_SIZE;
    const y = (idx - x) / GRID_SIZE;

    if (x > 0) {
      const n = idx - 1;
      if (!visited[n]) {
        visited[n] = 1;
        wallDist[n] = nextDist;
        if (nextDist > maxWallDist) maxWallDist = nextDist;
        queue[tail++] = n;
      }
    }
    if (x < GRID_SIZE - 1) {
      const n = idx + 1;
      if (!visited[n]) {
        visited[n] = 1;
        wallDist[n] = nextDist;
        if (nextDist > maxWallDist) maxWallDist = nextDist;
        queue[tail++] = n;
      }
    }
    if (y > 0) {
      const n = idx - GRID_SIZE;
      if (!visited[n]) {
        visited[n] = 1;
        wallDist[n] = nextDist;
        if (nextDist > maxWallDist) maxWallDist = nextDist;
        queue[tail++] = n;
      }
    }
    if (y < GRID_SIZE - 1) {
      const n = idx + GRID_SIZE;
      if (!visited[n]) {
        visited[n] = 1;
        wallDist[n] = nextDist;
        if (nextDist > maxWallDist) maxWallDist = nextDist;
        queue[tail++] = n;
      }
    }
  }

  return { wallDist, totalPlayableCells, maxWallDist };
}

/**
 * Checks whether a single governorate has playable bottlenecks narrower than 5 cells
 * (i.e., cells with wallDist >= 3 split into multiple significant sub-cores, or maxWallDist < 5,
 * or substantial parts separated by narrow cracks).
 */
function hasNarrowBottlenecks(cells: Uint8Array): boolean {
  const comps = find4ConnectedComponents(cells);
  const significantComps = comps.sizes.filter((s) => s >= 20);
  if (significantComps.length > 1) {
    return true;
  }

  const { wallDist, maxWallDist } = computeWallDistanceField(cells);
  if (maxWallDist < 5) {
    return true;
  }

  // A channel >= 5 cells wide has a continuous spine of cells with wallDist >= 3.
  // Check if thresholding at wallDist >= 3 splits the playable core into multiple substantial pieces.
  const coreMask = new Uint8Array(GRID_SIZE * GRID_SIZE);
  coreMask.fill(WALL_CELL);
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] === NEUTRAL_CELL && wallDist[i] >= 3) {
      coreMask[i] = NEUTRAL_CELL;
    }
  }

  const coreComps = find4ConnectedComponents(coreMask);
  const significantCores = coreComps.sizes.filter((s) => s >= 25);
  return significantCores.length > 1;
}

function findNearestInteriorCell(
  targetX: number,
  targetY: number,
  cells: Uint8Array,
  wallDist: Uint8Array,
  minWallDist: number,
): { x: number; y: number } {
  const clampedX = Math.max(1, Math.min(GRID_SIZE - 2, Math.round(targetX)));
  const clampedY = Math.max(1, Math.min(GRID_SIZE - 2, Math.round(targetY)));

  const startIdx = clampedY * GRID_SIZE + clampedX;
  if (cells[startIdx] === NEUTRAL_CELL && wallDist[startIdx] >= minWallDist) {
    return { x: clampedX, y: clampedY };
  }

  let bestX = clampedX;
  let bestY = clampedY;
  let bestDist2 = Infinity;

  for (let y = 1; y < GRID_SIZE - 1; y++) {
    const row = y * GRID_SIZE;
    for (let x = 1; x < GRID_SIZE - 1; x++) {
      const idx = row + x;
      if (cells[idx] !== NEUTRAL_CELL || wallDist[idx] < minWallDist) continue;
      const dx = x - targetX;
      const dy = y - targetY;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestDist2) {
        bestDist2 = d2;
        bestX = x;
        bestY = y;
      }
    }
  }

  return { x: bestX, y: bestY };
}

function projectAndSpacePins(
  pinInputs: ArenaPinInput[],
  projection: GeoProjection,
  cells: Uint8Array,
  wallDist: Uint8Array,
  minSpacing: number,
  maxNudge: number,
): {
  pins: ProjectedArenaPin[];
  actualMinPinSpacing: number;
  maxPinNudgeApplied: number;
} {
  // Sort deterministically: capitals first, then by id
  const ordered = [...pinInputs].sort((a, b) => {
    if (a.isCapital !== b.isCapital) return a.isCapital ? -1 : 1;
    return a.id.localeCompare(b.id);
  });

  const anchors = ordered.map((pin) => {
    const raw = projection.latLngToGrid(pin.lat, pin.lng);
    const rawCellX = Math.max(1, Math.min(GRID_SIZE - 2, Math.floor(raw.x)));
    const rawCellY = Math.max(1, Math.min(GRID_SIZE - 2, Math.floor(raw.y)));
    const rawIdx = rawCellY * GRID_SIZE + rawCellX;
    const isAlreadyInterior =
      cells[rawIdx] === NEUTRAL_CELL && wallDist[rawIdx] >= 2;

    const snappedPt = isAlreadyInterior
      ? { x: rawCellX, y: rawCellY }
      : findNearestInteriorCell(raw.x - 0.5, raw.y - 0.5, cells, wallDist, 2);

    return {
      pin,
      rawGridX: raw.x,
      rawGridY: raw.y,
      anchorX: snappedPt.x,
      anchorY: snappedPt.y,
      x: snappedPt.x,
      y: snappedPt.y,
      snapped: !isAlreadyInterior,
    };
  });

  const minSpacing2 = minSpacing * minSpacing;
  const maxNudge2 = maxNudge * maxNudge;

  function minDistToOthers(index: number, cx: number, cy: number): number {
    let minD2 = Infinity;
    for (let k = 0; k < anchors.length; k++) {
      if (k === index) continue;
      const dx = cx - anchors[k].x;
      const dy = cy - anchors[k].y;
      const d2 = dx * dx + dy * dy;
      if (d2 < minD2) minD2 = d2;
    }
    return Math.sqrt(minD2);
  }

  function findBestCandidateForPin(index: number, allowedRadius: number): {
    x: number;
    y: number;
    minOtherDist: number;
    anchorDist: number;
  } {
    const item = anchors[index];
    const rCeil = Math.ceil(allowedRadius);
    const r2 = allowedRadius * allowedRadius;
    let best = {
      x: item.x,
      y: item.y,
      minOtherDist: minDistToOthers(index, item.x, item.y),
      anchorDist: Math.hypot(item.x - item.anchorX, item.y - item.anchorY),
    };

    for (let dy = -rCeil; dy <= rCeil; dy++) {
      const ny = item.anchorY + dy;
      if (ny < 1 || ny >= GRID_SIZE - 1) continue;
      for (let dx = -rCeil; dx <= rCeil; dx++) {
        if (dx * dx + dy * dy > r2 + 1e-9) continue;
        const nx = item.anchorX + dx;
        if (nx < 1 || nx >= GRID_SIZE - 1) continue;
        const idx = ny * GRID_SIZE + nx;
        if (cells[idx] !== NEUTRAL_CELL || wallDist[idx] < 2) continue;

        const dOther = minDistToOthers(index, nx, ny);
        const dAnchor = Math.hypot(dx, dy);

        const bestSatisfies = best.minOtherDist >= minSpacing - 1e-9;
        const candSatisfies = dOther >= minSpacing - 1e-9;

        if (candSatisfies && !bestSatisfies) {
          best = { x: nx, y: ny, minOtherDist: dOther, anchorDist: dAnchor };
        } else if (candSatisfies && bestSatisfies) {
          if (
            dAnchor < best.anchorDist - 1e-9 ||
            (Math.abs(dAnchor - best.anchorDist) <= 1e-9 &&
              dOther > best.minOtherDist)
          ) {
            best = { x: nx, y: ny, minOtherDist: dOther, anchorDist: dAnchor };
          }
        } else if (!candSatisfies && !bestSatisfies) {
          if (
            dOther > best.minOtherDist + 1e-9 ||
            (Math.abs(dOther - best.minOtherDist) <= 1e-9 &&
              dAnchor < best.anchorDist)
          ) {
            best = { x: nx, y: ny, minOtherDist: dOther, anchorDist: dAnchor };
          }
        }
      }
    }

    return best;
  }

  // Iterative bounded nudging within maxNudge
  for (let iter = 0; iter < 80; iter++) {
    let worstI = -1;
    let worstJ = -1;
    let worstD2 = Infinity;

    for (let i = 0; i < anchors.length; i++) {
      for (let j = i + 1; j < anchors.length; j++) {
        const dx = anchors[i].x - anchors[j].x;
        const dy = anchors[i].y - anchors[j].y;
        const d2 = dx * dx + dy * dy;
        if (d2 < worstD2) {
          worstD2 = d2;
          worstI = i;
          worstJ = j;
        }
      }
    }

    if (worstD2 >= minSpacing2 - 1e-9 || worstI === -1) {
      break;
    }

    // Try moving the non-capital pin first (or whichever improves spacing more with less nudge)
    const candJ = findBestCandidateForPin(worstJ, maxNudge);
    const candI = findBestCandidateForPin(worstI, maxNudge);

    const prevDist = Math.sqrt(worstD2);
    const moveJImproves = candJ.minOtherDist > prevDist + 1e-6;
    const moveIImproves = candI.minOtherDist > prevDist + 1e-6;

    if (moveJImproves && (!moveIImproves || candJ.minOtherDist >= candI.minOtherDist)) {
      anchors[worstJ].x = candJ.x;
      anchors[worstJ].y = candJ.y;
    } else if (moveIImproves) {
      anchors[worstI].x = candI.x;
      anchors[worstI].y = candI.y;
    } else {
      // Joint simultaneous push of both pins apart inside their maxNudge disks
      let moved = false;
      const vx = anchors[worstJ].x - anchors[worstI].x || 1;
      const vy = anchors[worstJ].y - anchors[worstI].y || 0;
      const len = Math.hypot(vx, vy) || 1;
      const ux = vx / len;
      const uy = vy / len;

      for (const [idx, sign] of [
        [worstI, -1],
        [worstJ, 1],
      ] as const) {
        const a = anchors[idx];
        const nx = Math.round(a.x + sign * ux);
        const ny = Math.round(a.y + sign * uy);
        const nIdx = ny * GRID_SIZE + nx;
        const nd2 = (nx - a.anchorX) ** 2 + (ny - a.anchorY) ** 2;
        if (
          nx >= 1 &&
          nx < GRID_SIZE - 1 &&
          ny >= 1 &&
          ny < GRID_SIZE - 1 &&
          nd2 <= maxNudge2 + 1e-9 &&
          cells[nIdx] === NEUTRAL_CELL &&
          wallDist[nIdx] >= 2 &&
          (nx !== a.x || ny !== a.y)
        ) {
          a.x = nx;
          a.y = ny;
          moved = true;
        }
      }
      if (!moved) break;
    }
  }

  // Re-order back to input order for predictable consumption
  const byId = new Map(anchors.map((a) => [a.pin.id, a]));
  let maxPinNudgeApplied = 0;

  const pins: ProjectedArenaPin[] = pinInputs.map((pin) => {
    const a = byId.get(pin.id)!;
    const nudgedDistance = Math.hypot(a.x - a.anchorX, a.y - a.anchorY);
    if (nudgedDistance > maxPinNudgeApplied) {
      maxPinNudgeApplied = nudgedDistance;
    }
    return {
      ...pin,
      rawGridX: Number(a.rawGridX.toFixed(2)),
      rawGridY: Number(a.rawGridY.toFixed(2)),
      gridX: a.x,
      gridY: a.y,
      worldX: (a.x + 0.5) * CELL_SIZE,
      worldY: (a.y + 0.5) * CELL_SIZE,
      wallDist: wallDist[a.y * GRID_SIZE + a.x],
      snapped: a.snapped,
      nudgedDistance: Number(nudgedDistance.toFixed(2)),
    };
  });

  let actualMinPinSpacing = Infinity;
  for (let i = 0; i < pins.length; i++) {
    for (let j = i + 1; j < pins.length; j++) {
      const d = Math.hypot(
        pins[i].gridX - pins[j].gridX,
        pins[i].gridY - pins[j].gridY,
      );
      if (d < actualMinPinSpacing) actualMinPinSpacing = d;
    }
  }
  if (!Number.isFinite(actualMinPinSpacing)) actualMinPinSpacing = 0;

  return {
    pins,
    actualMinPinSpacing: Number(actualMinPinSpacing.toFixed(2)),
    maxPinNudgeApplied: Number(maxPinNudgeApplied.toFixed(2)),
  };
}

function toGridPoint(x: number, y: number, wallDist: Uint8Array): GridPoint {
  return {
    x,
    y,
    worldX: (x + 0.5) * CELL_SIZE,
    worldY: (y + 0.5) * CELL_SIZE,
    wallDist: wallDist[y * GRID_SIZE + x],
  };
}

function collectExtremeCandidates(
  candidates: [number, number][],
): [number, number][] {
  if (candidates.length <= 400) return candidates;
  const rowMin = new Map<number, [number, number]>();
  const rowMax = new Map<number, [number, number]>();

  for (const pt of candidates) {
    const y = pt[1];
    const curMin = rowMin.get(y);
    if (!curMin || pt[0] < curMin[0]) rowMin.set(y, pt);
    const curMax = rowMax.get(y);
    if (!curMax || pt[0] > curMax[0]) rowMax.set(y, pt);
  }

  const seen = new Set<number>();
  const extremes: [number, number][] = [];
  for (const pt of [...rowMin.values(), ...rowMax.values()]) {
    const key = pt[1] * GRID_SIZE + pt[0];
    if (!seen.has(key)) {
      seen.add(key);
      extremes.push(pt);
    }
  }
  return extremes;
}

function computeArenaDiameter(cells: Uint8Array): number {
  const land: [number, number][] = [];
  for (let y = 1; y < GRID_SIZE - 1; y++) {
    const row = y * GRID_SIZE;
    for (let x = 1; x < GRID_SIZE - 1; x++) {
      if (cells[row + x] === NEUTRAL_CELL) {
        land.push([x, y]);
      }
    }
  }
  const extremes = collectExtremeCandidates(land);
  let maxD2 = 0;
  for (let i = 0; i < extremes.length; i++) {
    for (let j = i + 1; j < extremes.length; j++) {
      const dx = extremes[i][0] - extremes[j][0];
      const dy = extremes[i][1] - extremes[j][1];
      const d2 = dx * dx + dy * dy;
      if (d2 > maxD2) maxD2 = d2;
    }
  }
  return Math.sqrt(maxD2);
}

function computeSafeSpawns(
  cells: Uint8Array,
  wallDist: Uint8Array,
  pins: ProjectedArenaPin[],
  arenaDiameterCells: number,
): {
  humanSpawns: GridPoint[];
  botSpawns: GridPoint[];
  humanSpawnMinPinClearance: number;
  humanSpawnPinClearanceFallback: boolean;
  botSpawnMinHumanSeparation: number;
} {
  function gatherHumanCandidates(minPinClearance: number): [number, number][] {
    const minPin2 = minPinClearance * minPinClearance;
    const out: [number, number][] = [];
    for (let y = 1; y < GRID_SIZE - 1; y++) {
      const row = y * GRID_SIZE;
      for (let x = 1; x < GRID_SIZE - 1; x++) {
        const idx = row + x;
        if (cells[idx] !== NEUTRAL_CELL || wallDist[idx] < 4) continue;
        let clear = true;
        for (const pin of pins) {
          const dx = x - pin.gridX;
          const dy = y - pin.gridY;
          if (dx * dx + dy * dy < minPin2 - 1e-9) {
            clear = false;
            break;
          }
        }
        if (clear) {
          out.push([x, y]);
        }
      }
    }
    return out;
  }

  let humanSpawnMinPinClearance = 5;
  let humanSpawnPinClearanceFallback = false;
  let humanCandidates = gatherHumanCandidates(5);

  if (humanCandidates.length < 2) {
    humanSpawnMinPinClearance = 4;
    humanSpawnPinClearanceFallback = true;
    humanCandidates = gatherHumanCandidates(4);
  }

  // Select 2 maximally separated human spawns deterministically
  const extremes = collectExtremeCandidates(humanCandidates);
  let bestPair: [[number, number], [number, number]] | null = null;
  let bestPairScore = -1;

  for (let i = 0; i < extremes.length; i++) {
    for (let j = i + 1; j < extremes.length; j++) {
      const a = extremes[i];
      const b = extremes[j];
      const dist = Math.hypot(a[0] - b[0], a[1] - b[1]);
      // Tiny tie-breaker favoring deeper interior wallDist
      const wdBonus =
        (Math.min(wallDist[a[1] * GRID_SIZE + a[0]], 12) +
          Math.min(wallDist[b[1] * GRID_SIZE + b[0]], 12)) *
        0.01;
      const score = dist + wdBonus;
      if (score > bestPairScore) {
        bestPairScore = score;
        bestPair = [a, b];
      }
    }
  }

  const humanSpawns: GridPoint[] = [];
  if (bestPair) {
    humanSpawns.push(
      toGridPoint(bestPair[0][0], bestPair[0][1], wallDist),
      toGridPoint(bestPair[1][0], bestPair[1][1], wallDist),
    );
  } else if (humanCandidates.length === 1) {
    humanSpawns.push(
      toGridPoint(humanCandidates[0][0], humanCandidates[0][1], wallDist),
    );
  }

  // Bot spawns: >= 3 candidates with wallDist >= 3, separated from humanSpawns by >= 15 cells
  // where arena diameter permits (graceful fallback if small diameter)
  const targetHumanSep = arenaDiameterCells >= 32 ? 15 : Math.max(8, Math.floor(arenaDiameterCells * 0.4));
  const sepThresholds = Array.from(
    new Set([targetHumanSep, 15, 12, 10, 8, 5, 3]),
  ).filter((v) => v <= targetHumanSep || targetHumanSep < 15);
  sepThresholds.sort((a, b) => b - a);

  const botSpawns: GridPoint[] = [];
  let botSpawnMinHumanSeparation = 0;

  for (const minSep of sepThresholds) {
    const minSep2 = minSep * minSep;
    const pool: [number, number][] = [];

    for (let y = 1; y < GRID_SIZE - 1; y++) {
      const row = y * GRID_SIZE;
      for (let x = 1; x < GRID_SIZE - 1; x++) {
        const idx = row + x;
        if (cells[idx] !== NEUTRAL_CELL || wallDist[idx] < 3) continue;
        let farEnough = true;
        for (const h of humanSpawns) {
          const dx = x - h.x;
          const dy = y - h.y;
          if (dx * dx + dy * dy < minSep2 - 1e-9) {
            farEnough = false;
            break;
          }
        }
        if (farEnough) {
          pool.push([x, y]);
        }
      }
    }

    if (pool.length < 3) continue;

    // Pick 4 (at least 3) well-separated bot spawns using deterministic farthest-point sampling
    const chosen: [number, number][] = [];
    const desiredCount = Math.min(4, pool.length);

    for (let k = 0; k < desiredCount; k++) {
      let bestPt: [number, number] | null = null;
      let bestScore = -1;

      for (const pt of pool) {
        let minDist = Infinity;
        for (const h of humanSpawns) {
          const d = Math.hypot(pt[0] - h.x, pt[1] - h.y);
          if (d < minDist) minDist = d;
        }
        for (const b of chosen) {
          const d = Math.hypot(pt[0] - b[0], pt[1] - b[1]);
          if (d < minDist) minDist = d;
        }
        if (minDist < 1e-6) continue;

        // Slight preference for deeper interior & pin clearance on ties
        let minPinD = Infinity;
        for (const p of pins) {
          const d = Math.hypot(pt[0] - p.gridX, pt[1] - p.gridY);
          if (d < minPinD) minPinD = d;
        }
        const wd = Math.min(wallDist[pt[1] * GRID_SIZE + pt[0]], 10);
        const score = minDist + Math.min(minPinD, 6) * 0.15 + wd * 0.05;
        if (score > bestScore) {
          bestScore = score;
          bestPt = pt;
        }
      }

      if (bestPt) {
        chosen.push(bestPt);
      }
    }

    if (chosen.length >= 3) {
      botSpawnMinHumanSeparation = minSep;
      for (const pt of chosen) {
        botSpawns.push(toGridPoint(pt[0], pt[1], wallDist));
      }
      break;
    }
  }

  return {
    humanSpawns,
    botSpawns,
    humanSpawnMinPinClearance,
    humanSpawnPinClearanceFallback,
    botSpawnMinHumanSeparation,
  };
}

export function buildArenaMask(params: {
  mode: ArenaMode;
  arenaId: string;
  nameAr: string;
  features: Adm1Feature[];
  pins: ArenaPinInput[];
}): ArenaMask {
  const { mode, arenaId, nameAr, features, pins: pinInputs } = params;
  const projection = createProjection(features);
  let cells = rasterizeFeatures(features, projection);

  let closingPassesApplied = 0;
  let sinaiBridged = false;
  let narrowCoreSmoothingApplied = false;

  if (mode === 'full_egypt') {
    // 1. Seal internal governorate seam cracks with a 1-cell morphological closing
    cells = morphologicalClose1(cells);
    closingPassesApplied = 1;

    // 2. If Sinai disconnects from Mainland across Suez, bridge closest pair with a 6-cell-wide corridor
    sinaiBridged = bridgeDisconnectedMajorComponents(cells, 6, 80);

    // 3. Keep only the single largest 4-connected landmass
    keepLargestComponent(cells);
  } else {
    // Governorate mode: apply at most 1-2 gentle closing/smoothing passes ONLY if bottlenecks < 5 cells wide
    for (let pass = 0; pass < 2; pass++) {
      if (!hasNarrowBottlenecks(cells)) break;
      const closed = morphologicalClose1(cells);
      cells = closed;
      closingPassesApplied++;
      narrowCoreSmoothingApplied = true;
    }

    // If a narrow governorate still has maxWallDist < 5 after closing (e.g. razor-thin canal strip),
    // apply at most one gentle 1-cell dilation while staying strictly within <= 2 total smoothing ops
    const preField = computeWallDistanceField(cells);
    if (preField.maxWallDist < 5 && closingPassesApplied <= 2) {
      cells = dilateLand1(cells);
      narrowCoreSmoothingApplied = true;
    }

    // Keep only the single largest 4-connected landmass
    keepLargestComponent(cells);
  }

  const { wallDist, totalPlayableCells, maxWallDist } =
    computeWallDistanceField(cells);
  const arenaDiameterCells = computeArenaDiameter(cells);

  const minPinSpacingRequired = mode === 'full_egypt' ? 3 : 5;
  const maxNudge = 6;
  const { pins, actualMinPinSpacing, maxPinNudgeApplied } = projectAndSpacePins(
    pinInputs,
    projection,
    cells,
    wallDist,
    minPinSpacingRequired,
    maxNudge,
  );

  const spawnResult = computeSafeSpawns(
    cells,
    wallDist,
    pins,
    arenaDiameterCells,
  );

  return {
    width: GRID_SIZE,
    height: GRID_SIZE,
    cellSize: CELL_SIZE,
    worldSize: WORLD_SIZE,
    cells,
    wallDist,
    totalPlayableCells,
    projection,
    pins,
    humanSpawns: spawnResult.humanSpawns,
    botSpawns: spawnResult.botSpawns,
    metadata: {
      mode,
      arenaId,
      nameAr,
      closingPassesApplied,
      sinaiBridged,
      narrowCoreSmoothingApplied,
      minPinSpacingRequired,
      actualMinPinSpacing,
      maxPinNudgeApplied,
      humanSpawnMinPinClearance: spawnResult.humanSpawnMinPinClearance,
      humanSpawnPinClearanceFallback:
        spawnResult.humanSpawnPinClearanceFallback,
      botSpawnMinHumanSeparation: spawnResult.botSpawnMinHumanSeparation,
      maxWallDist,
      arenaDiameterCells: Number(arenaDiameterCells.toFixed(1)),
    },
  };
}

export function buildGovernorateArenaMask(
  adm1: Adm1FeatureCollection,
  governorate: GovernorateEntry,
): ArenaMask {
  const feature = adm1.features.find((f) => f.properties.id === governorate.id);
  if (!feature) {
    throw new Error(`Governorate ${governorate.id} not found in adm1.json`);
  }

  const pinInputs: ArenaPinInput[] = governorate.centers.map((c: AdminCenter) => ({
    id: c.id,
    nameAr: c.nameAr,
    kind: c.kind,
    isCapital: c.isCapital,
    lat: c.lat,
    lng: c.lng,
    governorateId: governorate.id,
  }));

  return buildArenaMask({
    mode: 'governorate',
    arenaId: governorate.id,
    nameAr: governorate.nameAr,
    features: [feature],
    pins: pinInputs,
  });
}

export function buildFullEgyptArenaMask(
  adm1: Adm1FeatureCollection,
  governorates: GovernorateEntry[],
): ArenaMask {
  const capitalPins: ArenaPinInput[] = governorates.map((gov) => {
    const cap = gov.centers.find((c) => c.id === gov.capitalId);
    if (!cap) {
      throw new Error(
        `Capital ${gov.capitalId} not found in governorate ${gov.id}`,
      );
    }
    return {
      id: cap.id,
      nameAr: gov.nameAr,
      kind: cap.kind,
      isCapital: true,
      lat: cap.lat,
      lng: cap.lng,
      governorateId: gov.id,
    };
  });

  return buildArenaMask({
    mode: 'full_egypt',
    arenaId: 'EG-ALL',
    nameAr: 'جمهورية مصر العربية',
    features: adm1.features,
    pins: capitalPins,
  });
}
