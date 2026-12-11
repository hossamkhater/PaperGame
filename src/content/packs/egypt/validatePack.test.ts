import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  Adm1FeatureCollection,
  GeoJsonGeometry,
  GeoJsonRing,
  PackCentersData,
} from '../types';
import {
  buildFullEgyptArenaMask,
  buildGovernorateArenaMask,
  GRID_SIZE,
  NEUTRAL_CELL,
  WALL_CELL,
} from '../../../core/map/arenaMask';

const ROOT_DIR = path.resolve(__dirname, '../../../..');
const ADM1_PATH = path.join(ROOT_DIR, 'public', 'content', 'packs', 'egypt', 'adm1.json');
const CENTERS_PATH = path.join(ROOT_DIR, 'public', 'content', 'packs', 'egypt', 'centers.json');

const adm1Raw = fs.readFileSync(ADM1_PATH, 'utf8');
const centersRaw = fs.readFileSync(CENTERS_PATH, 'utf8');
const adm1: Adm1FeatureCollection = JSON.parse(adm1Raw);
const centersData: PackCentersData = JSON.parse(centersRaw);

const VALID_KINDS = new Set(['markaz', 'city', 'district']);

function extractPolygons(geometry: GeoJsonGeometry): GeoJsonRing[][] {
  return geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
}

function pointInRing(px: number, py: number, ring: GeoJsonRing): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersects = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function pointToSegmentDist(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  let x = ax;
  let y = ay;
  let dx = bx - x;
  let dy = by - y;
  if (dx !== 0 || dy !== 0) {
    const t = ((px - x) * dx + (py - y) * dy) / (dx * dx + dy * dy);
    if (t > 1) {
      x = bx;
      y = by;
    } else if (t > 0) {
      x += dx * t;
      y += dy * t;
    }
  }
  return Math.hypot(px - x, py - y);
}

function isInsideOrNearGeometry(
  lng: number,
  lat: number,
  geometry: GeoJsonGeometry,
  toleranceDeg: number,
): boolean {
  const polys = extractPolygons(geometry);
  let minEdgeDist = Infinity;

  for (const poly of polys) {
    if (poly.length === 0) continue;
    let inside = pointInRing(lng, lat, poly[0]);
    if (inside) {
      for (let h = 1; h < poly.length; h++) {
        if (pointInRing(lng, lat, poly[h])) {
          inside = false;
          break;
        }
      }
    }
    if (inside) return true;

    for (const ring of poly) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const d = pointToSegmentDist(
          lng,
          lat,
          ring[i][0],
          ring[i][1],
          ring[j][0],
          ring[j][1],
        );
        if (d < minEdgeDist) minEdgeDist = d;
      }
    }
  }

  return minEdgeDist <= toleranceDeg;
}

function count4ConnectedPlayableComponents(cells: Uint8Array): number {
  const total = GRID_SIZE * GRID_SIZE;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let components = 0;

  for (let i = 0; i < total; i++) {
    if (cells[i] !== NEUTRAL_CELL || visited[i]) continue;
    components++;
    let head = 0;
    let tail = 0;
    visited[i] = 1;
    queue[tail++] = i;

    while (head < tail) {
      const idx = queue[head++];
      const x = idx % GRID_SIZE;
      const y = (idx - x) / GRID_SIZE;

      if (x > 0 && cells[idx - 1] === NEUTRAL_CELL && !visited[idx - 1]) {
        visited[idx - 1] = 1;
        queue[tail++] = idx - 1;
      }
      if (x < GRID_SIZE - 1 && cells[idx + 1] === NEUTRAL_CELL && !visited[idx + 1]) {
        visited[idx + 1] = 1;
        queue[tail++] = idx + 1;
      }
      if (y > 0 && cells[idx - GRID_SIZE] === NEUTRAL_CELL && !visited[idx - GRID_SIZE]) {
        visited[idx - GRID_SIZE] = 1;
        queue[tail++] = idx - GRID_SIZE;
      }
      if (y < GRID_SIZE - 1 && cells[idx + GRID_SIZE] === NEUTRAL_CELL && !visited[idx + GRID_SIZE]) {
        visited[idx + GRID_SIZE] = 1;
        queue[tail++] = idx + GRID_SIZE;
      }
    }
  }

  return components;
}

describe('Egypt Pack — Metadata, ADM2 Integrity & Geographic Coordinates', () => {
  it('keeps centers.json lean (< 150 KB) with no raw ADM2 polygon rings', () => {
    const bytes = Buffer.byteLength(centersRaw, 'utf8');
    expect(bytes).toBeLessThan(150 * 1024);
    expect(centersRaw).not.toContain('"coordinates"');
  });

  it('matches all 27 governorates 1:1 between adm1.json and centers.json', () => {
    expect(adm1.features).toHaveLength(27);
    expect(centersData.governorates).toHaveLength(27);

    const adm1Ids = new Set(adm1.features.map((f) => f.properties.id));
    const centerGovIds = new Set(centersData.governorates.map((g) => g.id));
    expect(adm1Ids.size).toBe(27);
    expect(centerGovIds).toEqual(adm1Ids);
  });

  it('has 100% symmetric neighbors[] across all 27 governorates', () => {
    const govMap = new Map(centersData.governorates.map((g) => [g.id, g]));

    for (const gov of centersData.governorates) {
      expect(gov.neighbors.length).toBeGreaterThan(0);
      expect(new Set(gov.neighbors).size).toBe(gov.neighbors.length);
      expect(gov.neighbors).not.toContain(gov.id);

      for (const neighborId of gov.neighbors) {
        const peer = govMap.get(neighborId);
        expect(peer, `Neighbor ${neighborId} of ${gov.id} must exist`).toBeDefined();
        expect(
          peer!.neighbors,
          `Symmetry check failed: ${gov.id} lists ${neighborId} but not vice versa`,
        ).toContain(gov.id);
      }
    }
  });

  it('validates every governorate entry schema, counts (4..14), uniqueness, and zero Latin characters', () => {
    const allCenterIds = new Set<string>();

    for (const gov of centersData.governorates) {
      expect(gov.nameAr.trim().length).toBeGreaterThan(0);
      expect(/[A-Za-z]/.test(gov.nameAr)).toBe(false);

      expect(gov.centers.length).toBeGreaterThanOrEqual(4);
      expect(gov.centers.length).toBeLessThanOrEqual(14);

      const namesInGov = new Set<string>();
      const capitals = gov.centers.filter((c) => c.isCapital);
      expect(capitals, `${gov.id} must have exactly one capital`).toHaveLength(1);
      expect(gov.capitalId).toBe(capitals[0].id);

      for (const center of gov.centers) {
        expect(allCenterIds.has(center.id), `Duplicate center id ${center.id}`).toBe(false);
        allCenterIds.add(center.id);

        expect(namesInGov.has(center.nameAr), `Duplicate Arabic name ${center.nameAr} in ${gov.id}`).toBe(false);
        namesInGov.add(center.nameAr);

        expect(center.nameAr.trim().length).toBeGreaterThan(0);
        expect(/[A-Za-z]/.test(center.nameAr), `Latin character found in ${center.nameAr}`).toBe(false);
        expect(VALID_KINDS.has(center.kind), `Invalid kind ${center.kind}`).toBe(true);
        expect(center.sourceAdm2Names.length).toBeGreaterThan(0);
        expect(Number.isFinite(center.lat)).toBe(true);
        expect(Number.isFinite(center.lng)).toBe(true);
      }
    }
  });

  it('places every center coordinate strictly inside (or within <= 0.05° coastal tolerance of) its adm1.json governorate', () => {
    const adm1ById = new Map(adm1.features.map((f) => [f.properties.id, f]));

    for (const gov of centersData.governorates) {
      const feature = adm1ById.get(gov.id)!;
      for (const center of gov.centers) {
        const inside = isInsideOrNearGeometry(
          center.lng,
          center.lat,
          feature.geometry,
          0.05,
        );
        expect(
          inside,
          `${gov.id} (${gov.nameAr}) -> ${center.nameAr} (${center.lat}, ${center.lng}) is outside adm1 polygon`,
        ).toBe(true);
      }
    }
  });

  it('includes both حلايب and الشلاتين inside Red Sea (EG-27) per authoritative 22°N border', () => {
    const redSea = centersData.governorates.find((g) => g.id === 'EG-27')!;
    const names = redSea.centers.map((c) => c.nameAr);
    expect(names).toContain('حلايب');
    expect(names).toContain('الشلاتين');

    const redSeaFeature = adm1.features.find((f) => f.properties.id === 'EG-27')!;
    for (const target of ['حلايب', 'الشلاتين']) {
      const entry = redSea.centers.find((c) => c.nameAr === target)!;
      expect(isInsideOrNearGeometry(entry.lng, entry.lat, redSeaFeature.geometry, 0)).toBe(true);
    }
  });
});

describe('Egypt Pack — Geographic Arena Masks (All 27 Governorates + Full Egypt = 28 Arenas)', () => {
  for (const gov of centersData.governorates) {
    it(`builds valid single-connected arena mask for ${gov.id} (${gov.nameAr})`, () => {
      const mask = buildGovernorateArenaMask(adm1, gov);

      expect(mask.width).toBe(GRID_SIZE);
      expect(mask.height).toBe(GRID_SIZE);
      expect(mask.cells.length).toBe(GRID_SIZE * GRID_SIZE);
      expect(mask.wallDist.length).toBe(GRID_SIZE * GRID_SIZE);

      // 100% single-connected playable landmass
      expect(count4ConnectedPlayableComponents(mask.cells)).toBe(1);

      // Healthy playable cell count
      expect(mask.totalPlayableCells).toBeGreaterThanOrEqual(800);

      // Verify wallDist consistency
      let countedPlayable = 0;
      for (let i = 0; i < mask.cells.length; i++) {
        if (mask.cells[i] === WALL_CELL) {
          expect(mask.wallDist[i]).toBe(0);
        } else {
          expect(mask.cells[i]).toBe(NEUTRAL_CELL);
          expect(mask.wallDist[i]).toBeGreaterThanOrEqual(1);
          countedPlayable++;
        }
      }
      expect(countedPlayable).toBe(mask.totalPlayableCells);

      // Projected pins: all inside wallDist >= 2, bounded nudge <= 6, spacing >= 5
      expect(mask.pins).toHaveLength(gov.centers.length);
      for (const pin of mask.pins) {
        const idx = pin.gridY * GRID_SIZE + pin.gridX;
        expect(mask.cells[idx]).toBe(NEUTRAL_CELL);
        expect(mask.wallDist[idx]).toBeGreaterThanOrEqual(2);
        expect(pin.wallDist).toBeGreaterThanOrEqual(2);
        expect(pin.nudgedDistance).toBeLessThanOrEqual(6.01);
      }

      for (let i = 0; i < mask.pins.length; i++) {
        for (let j = i + 1; j < mask.pins.length; j++) {
          const dist = Math.hypot(
            mask.pins[i].gridX - mask.pins[j].gridX,
            mask.pins[i].gridY - mask.pins[j].gridY,
          );
          expect(
            dist,
            `Pins "${mask.pins[i].nameAr}" and "${mask.pins[j].nameAr}" in ${gov.id} are only ${dist.toFixed(2)} cells apart (< 5)`,
          ).toBeGreaterThanOrEqual(5 - 1e-6);
        }
      }

      // Deterministic safe spawns
      expect(mask.humanSpawns.length).toBeGreaterThanOrEqual(2);
      const minClearance = mask.metadata.humanSpawnPinClearanceFallback ? 4 : 5;
      for (const spawn of mask.humanSpawns) {
        const idx = spawn.y * GRID_SIZE + spawn.x;
        expect(mask.cells[idx]).toBe(NEUTRAL_CELL);
        expect(mask.wallDist[idx]).toBeGreaterThanOrEqual(4);
        for (const pin of mask.pins) {
          const d = Math.hypot(spawn.x - pin.gridX, spawn.y - pin.gridY);
          expect(d).toBeGreaterThanOrEqual(minClearance - 1e-6);
        }
      }
      const humanSep = Math.hypot(
        mask.humanSpawns[0].x - mask.humanSpawns[1].x,
        mask.humanSpawns[0].y - mask.humanSpawns[1].y,
      );
      expect(humanSep).toBeGreaterThanOrEqual(10);

      expect(mask.botSpawns.length).toBeGreaterThanOrEqual(3);
      for (const bot of mask.botSpawns) {
        const idx = bot.y * GRID_SIZE + bot.x;
        expect(mask.cells[idx]).toBe(NEUTRAL_CELL);
        expect(mask.wallDist[idx]).toBeGreaterThanOrEqual(3);
        for (const human of mask.humanSpawns) {
          const d = Math.hypot(bot.x - human.x, bot.y - human.y);
          expect(d).toBeGreaterThanOrEqual(mask.metadata.botSpawnMinHumanSeparation - 1e-6);
        }
      }
    });
  }

  it('builds valid single-connected Full Egypt arena mask (27 capitals, >= 3 cell pin spacing)', () => {
    const mask = buildFullEgyptArenaMask(adm1, centersData.governorates);

    expect(mask.width).toBe(GRID_SIZE);
    expect(mask.height).toBe(GRID_SIZE);

    // 100% single-connected (including Sinai bridged if needed)
    expect(count4ConnectedPlayableComponents(mask.cells)).toBe(1);
    expect(mask.totalPlayableCells).toBeGreaterThanOrEqual(8000);

    // 27 governorate capital pins
    expect(mask.pins).toHaveLength(27);
    for (const pin of mask.pins) {
      const idx = pin.gridY * GRID_SIZE + pin.gridX;
      expect(mask.cells[idx]).toBe(NEUTRAL_CELL);
      expect(mask.wallDist[idx]).toBeGreaterThanOrEqual(2);
      expect(pin.nudgedDistance).toBeLessThanOrEqual(6.01);
    }

    for (let i = 0; i < mask.pins.length; i++) {
      for (let j = i + 1; j < mask.pins.length; j++) {
        const dist = Math.hypot(
          mask.pins[i].gridX - mask.pins[j].gridX,
          mask.pins[i].gridY - mask.pins[j].gridY,
        );
        expect(
          dist,
          `Full Egypt capitals "${mask.pins[i].nameAr}" and "${mask.pins[j].nameAr}" are only ${dist.toFixed(2)} cells apart (< 3)`,
        ).toBeGreaterThanOrEqual(3 - 1e-6);
      }
    }

    // Safe spawns
    expect(mask.humanSpawns.length).toBeGreaterThanOrEqual(2);
    for (const spawn of mask.humanSpawns) {
      expect(spawn.wallDist).toBeGreaterThanOrEqual(4);
      for (const pin of mask.pins) {
        const d = Math.hypot(spawn.x - pin.gridX, spawn.y - pin.gridY);
        expect(d).toBeGreaterThanOrEqual(
          (mask.metadata.humanSpawnPinClearanceFallback ? 4 : 5) - 1e-6,
        );
      }
    }

    expect(mask.botSpawns.length).toBeGreaterThanOrEqual(3);
    for (const bot of mask.botSpawns) {
      expect(bot.wallDist).toBeGreaterThanOrEqual(3);
      for (const human of mask.humanSpawns) {
        const d = Math.hypot(bot.x - human.x, bot.y - human.y);
        expect(d).toBeGreaterThanOrEqual(15 - 1e-6);
      }
    }
  });
});
