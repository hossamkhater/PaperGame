import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Adm1FeatureCollection, PackCentersData } from '../../content/packs/types';
import {
  buildGovernorateArenaMask,
  NEUTRAL_CELL,
  WALL_CELL,
} from '../map/arenaMask';
import { TerritoryGrid } from './territoryGrid';

const ROOT_DIR = path.resolve(__dirname, '../../..');
const adm1: Adm1FeatureCollection = JSON.parse(
  fs.readFileSync(
    path.join(ROOT_DIR, 'public', 'content', 'packs', 'egypt', 'adm1.json'),
    'utf8',
  ),
);
const centersData: PackCentersData = JSON.parse(
  fs.readFileSync(
    path.join(ROOT_DIR, 'public', 'content', 'packs', 'egypt', 'centers.json'),
    'utf8',
  ),
);

const qalyubiaGov = centersData.governorates.find((g) => g.id === 'EG-16')!;
const qalyubiaMask = buildGovernorateArenaMask(adm1, qalyubiaGov);

function findDeepInteriorAnchor(): { x: number; y: number } {
  let bestX = 90;
  let bestY = 90;
  let bestWd = -1;
  for (let y = 1; y < qalyubiaMask.height - 1; y++) {
    for (let x = 1; x < qalyubiaMask.width - 1; x++) {
      const wd = qalyubiaMask.wallDist[y * qalyubiaMask.width + x];
      if (wd > bestWd) {
        bestWd = wd;
        bestX = x;
        bestY = y;
      }
    }
  }
  return { x: bestX, y: bestY };
}

describe('TerritoryGrid — Zero-Allocation Hybrid Flood Fill on Real EG-16 Mask', () => {
  it('captures an enclosed interior loop inside EG-16 while leaving outer land untouched', () => {
    const tg = new TerritoryGrid(qalyubiaMask);
    const center = findDeepInteriorAnchor();
    const ownerId = 1;

    // Stamp base at center
    tg.stampBase(ownerId, center.x, center.y, 2);
    const initialOwned = tg.getOwnedCount(ownerId);
    tg.clearDirty();

    // Build a rectangular trail loop to the east & south of base (pure interior, touchesWall = false)
    const trail: number[] = [];
    const pushCell = (x: number, y: number) => {
      const idx = tg.cellIndex(x, y);
      if (tg.grid[idx] !== ownerId && tg.grid[idx] !== WALL_CELL) {
        trail.push(idx);
        tg.writeTrailCell(ownerId, idx);
      }
    };

    for (let x = center.x + 2; x <= center.x + 12; x++) pushCell(x, center.y - 2);
    for (let y = center.y - 1; y <= center.y + 8; y++) pushCell(center.x + 12, y);
    for (let x = center.x + 11; x >= center.x + 1; x--) pushCell(x, center.y + 8);
    for (let y = center.y + 7; y >= center.y + 2; y--) pushCell(center.x + 1, y);

    const res = tg.captureTerritory(ownerId, trail, [ownerId]);

    expect(trail.length).toBe(0);
    expect(res.cellsGained).toBeGreaterThan(80);
    expect(tg.getOwnedCount(ownerId)).toBe(initialOwned + res.cellsGained);
    expect(tg.dirty).toBe(true);

    // Interior cell strictly inside loop must be captured
    expect(tg.grid[tg.cellIndex(center.x + 6, center.y + 3)]).toBe(ownerId);
    // Exterior cell outside loop must remain neutral
    expect(tg.grid[tg.cellIndex(center.x - 10, center.y)]).toBe(NEUTRAL_CELL);
    // All owner trail cells cleared from trailGrid
    for (let i = 0; i < tg.totalCells; i++) {
      expect(tg.trailGrid[i]).toBe(0);
    }
  });

  it('captures the smaller coastal pocket when bridging coast-to-coast against WALL = 255', () => {
    const tg = new TerritoryGrid(qalyubiaMask);
    const ownerId = 1;

    // Find a horizontal scanline near the northern tip of EG-16 that spans coast-to-coast
    // cleanly with a smaller pocket above and a much larger landmass below.
    let bridgeY = -1;
    let xStart = -1;
    let xEnd = -1;
    let playableAbove = 0;

    for (let y = 10; y < tg.height - 10; y++) {
      const rowLand: number[] = [];
      for (let x = 1; x < tg.width - 1; x++) {
        if (tg.grid[tg.cellIndex(x, y)] === NEUTRAL_CELL) {
          rowLand.push(x);
        }
      }
      if (rowLand.length >= 15 && playableAbove >= 150 && playableAbove < 1200) {
        // Check contiguous single segment on this scanline
        const contiguous = rowLand[rowLand.length - 1] - rowLand[0] + 1 === rowLand.length;
        if (contiguous) {
          bridgeY = y;
          xStart = rowLand[0];
          xEnd = rowLand[rowLand.length - 1];
          break;
        }
      }
      playableAbove += rowLand.length;
    }

    expect(bridgeY).toBeGreaterThan(0);

    // Paint a coast-to-coast trail across bridgeY
    const trail: number[] = [];
    for (let x = xStart; x <= xEnd; x++) {
      const idx = tg.cellIndex(x, bridgeY);
      trail.push(idx);
      tg.writeTrailCell(ownerId, idx);
    }

    const res = tg.captureTerritory(ownerId, trail, [ownerId]);

    // The smaller northern coastal pocket must be captured, while the large southern mainland remains neutral
    expect(res.cellsGained).toBeGreaterThan(playableAbove);
    expect(tg.getOwnedCount(ownerId)).toBeLessThan(tg.totalPlayableCells * 0.4);
    expect(tg.getOwnedCount(NEUTRAL_CELL)).toBeGreaterThan(tg.totalPlayableCells * 0.6);
  });

  it('captures a giant > 50% interior loop regardless of exceeding half the arena', () => {
    const tg = new TerritoryGrid(qalyubiaMask);
    const ownerId = 1;

    // Build a closed trail along every cell with wallDist === 4, enclosing the massive >50% interior core
    // while leaving the contiguous 3-cell-thick coastal band (wallDist <= 3, touchesWall === true) untouched!
    const trail: number[] = [];
    let coreCells = 0;
    for (let i = 0; i < tg.totalCells; i++) {
      if (tg.grid[i] === WALL_CELL) continue;
      const wd = tg.wallDist[i];
      if (wd === 4) {
        trail.push(i);
        tg.writeTrailCell(ownerId, i);
      } else if (wd >= 5) {
        coreCells++;
      }
    }

    // Confirm the enclosed interior core is strictly > 50% of total playable cells
    expect(coreCells).toBeGreaterThan(tg.totalPlayableCells * 0.5);

    const res = tg.captureTerritory(ownerId, trail, [ownerId]);

    // Entire >50% interior core MUST be captured
    expect(res.cellsGained).toBeGreaterThanOrEqual(coreCells + trail.length);
    expect(tg.getOwnedCount(ownerId)).toBeGreaterThan(tg.totalPlayableCells * 0.5);

    // Outer contiguous wall-touching coastal band (wallDist <= 3) must remain untouched neutral!
    let untouchedCoastalBand = 0;
    for (let i = 0; i < tg.totalCells; i++) {
      if (tg.wallDist[i] >= 1 && tg.wallDist[i] <= 3 && tg.grid[i] === NEUTRAL_CELL) {
        untouchedCoastalBand++;
      }
    }
    expect(untouchedCoastalBand).toBeGreaterThan(1000);
  });

  it('steals enemy territory, flags zero-territory elimination, and flags captured rival trails', () => {
    const tg = new TerritoryGrid(qalyubiaMask);
    const center = findDeepInteriorAnchor();
    const capturerId = 1;
    const victimBaseId = 2;
    const victimTrailId = 3;

    // Capturer base on left
    tg.stampBase(capturerId, center.x - 10, center.y, 2);
    // Victim 2 small base strictly inside the loop to be captured
    tg.stampBase(victimBaseId, center.x, center.y, 2);
    expect(tg.getOwnedCount(victimBaseId)).toBeGreaterThan(0);

    // Victim 3 base outside the loop, but exposed trail extends inside the loop
    tg.stampBase(victimTrailId, center.x + 18, center.y, 2);
    const rivalExposedIdx = tg.cellIndex(center.x + 3, center.y + 1);
    tg.writeTrailCell(victimTrailId, rivalExposedIdx);

    // Capturer encloses [center.x - 8 .. center.x + 8] x [center.y - 6 .. center.y + 6]
    const trail: number[] = [];
    const add = (x: number, y: number) => {
      const idx = tg.cellIndex(x, y);
      if (tg.grid[idx] !== capturerId && tg.grid[idx] !== WALL_CELL) {
        trail.push(idx);
        tg.writeTrailCell(capturerId, idx);
      }
    };
    for (let x = center.x - 8; x <= center.x + 8; x++) add(x, center.y - 6);
    for (let y = center.y - 5; y <= center.y + 6; y++) add(center.x + 8, y);
    for (let x = center.x + 7; x >= center.x - 8; x--) add(x, center.y + 6);
    for (let y = center.y + 5; y >= center.y - 5; y--) add(center.x - 8, y);

    const res = tg.captureTerritory(capturerId, trail, [
      capturerId,
      victimBaseId,
      victimTrailId,
    ]);

    expect(res.zeroTerritoryEntityIds).toContain(victimBaseId);
    expect(tg.getOwnedCount(victimBaseId)).toBe(0);
    expect(res.capturedRivalTrailIds).toContain(victimTrailId);
    // Safe trail clearing check: clearTrail for capturer must not erase victimTrailId's cell
    expect(tg.trailGrid[rivalExposedIdx]).toBe(victimTrailId);
  });
});
