import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Adm1FeatureCollection, PackCentersData } from '../../content/packs/types';
import {
  buildFullEgyptArenaMask,
  buildGovernorateArenaMask,
  WALL_CELL,
  type ArenaMask,
} from '../map/arenaMask';
import {
  BASE_SPEED_CELLS_PER_SEC,
  BOT_HUMAN_TERRITORY_BUFFER_CELLS,
  BOT_RESPAWN_DELAY_SEC,
  computeAttemptPercent,
  computeAttemptStars,
  FIXED_DT,
  formatConquestDisplayPercent,
  HEAD_RADIUS_CELLS,
  ROUND_OVER_DELAY_SEC,
  STARTING_BASE_RADIUS_CELLS,
  VICTORY_PERCENT_EPSILON,
} from './constants';
import { computeAdaptiveBotCount, createEngine, type GameEngine } from './engine';
import type { GameEvent, PlayerSlot } from './types';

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
const fullEgyptMask = buildFullEgyptArenaMask(adm1, centersData.governorates);

function findDeepInteriorCell(mask: ArenaMask): { x: number; y: number } {
  let bestX = 90;
  let bestY = 90;
  let bestWd = -1;
  for (let y = 1; y < mask.height - 1; y++) {
    for (let x = 1; x < mask.width - 1; x++) {
      const wd = mask.wallDist[y * mask.width + x];
      if (wd > bestWd) {
        bestWd = wd;
        bestX = x;
        bestY = y;
      }
    }
  }
  return { x: bestX, y: bestY };
}

/**
 * Drives a human strictly via engine.setHumanInput() along a sequence of grid waypoints.
 * NEVER mutates entity.x or entity.y directly.
 */
function driveHumanWaypoints(
  engine: GameEngine,
  slot: PlayerSlot,
  waypoints: [number, number][],
  maxTicksPerLeg = 240,
): GameEvent[] {
  const allEvents: GameEvent[] = [];
  const cs = engine.arenaMask.cellSize;

  for (const [tx, ty] of waypoints) {
    const targetWorldX = (tx + 0.5) * cs;
    const targetWorldY = (ty + 0.5) * cs;

    for (let t = 0; t < maxTicksPerLeg; t++) {
      const human = engine.getHuman(slot);
      if (!human || !human.alive || engine.getPhase() !== 'PLAYING') {
        return allEvents;
      }

      const dx = targetWorldX - human.x;
      const dy = targetWorldY - human.y;
      if (Math.hypot(dx, dy) < cs * 0.75) {
        break;
      }

      engine.setHumanInput(slot, { dx, dy });
      allEvents.push(...engine.step(FIXED_DT));
    }
  }

  return allEvents;
}

describe('GameEngine — Deterministic 60Hz Core Mechanics (Strictly via setHumanInput)', () => {
  it('captures an interior loop in real EG-16 when driven purely via setHumanInput', () => {
    const anchor = findDeepInteriorCell(qalyubiaMask);
    const engine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'medium',
        humans: [{ slot: 1, name: 'اللاعب', colorId: 'crimson' }],
        seed: 101,
      },
      {
        botCountOverride: 0,
        spawnOverrides: { 1: { gridX: anchor.x, gridY: anchor.y, angle: 0 } },
      },
    );

    const p1 = engine.getHuman(1)!;
    const initialOwned = p1.ownedCells;

    const events = driveHumanWaypoints(engine, 1, [
      [anchor.x + 8, anchor.y],
      [anchor.x + 8, anchor.y + 8],
      [anchor.x, anchor.y + 8],
      [anchor.x, anchor.y],
    ]);

    const captureEvents = events.filter((e) => e.type === 'CAPTURE');
    expect(captureEvents.length).toBeGreaterThanOrEqual(1);
    expect(p1.alive).toBe(true);
    expect(p1.ownedCells).toBeGreaterThan(initialOwned + 35);
    expect(p1.trailCells.length).toBe(0);
  });

  it('pre-conquered pins count toward total, do not re-fire PIN_CONQUERED, and are excluded from attemptNewPinIds', () => {
    const sortedPins = [...qalyubiaMask.pins].sort((a, b) => b.wallDist - a.wallDist);
    const prePin = sortedPins[0];
    const newPin = sortedPins[1];

    const engine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'easy',
        humans: [{ slot: 1, name: 'مستكشف', colorId: 'blue' }],
        seed: 202,
        initialConqueredPinIds: [prePin.id],
      },
      {
        botCountOverride: 0,
        spawnOverrides: {
          1: { gridX: prePin.gridX - 7, gridY: prePin.gridY, angle: 0 },
        },
      },
    );

    const p1 = engine.getHuman(1)!;
    // Pre-conquered pin is present immediately on tick 0, while attemptNewPinIds starts empty
    expect(p1.conqueredPinIds).toEqual([prePin.id]);
    expect(p1.attemptNewPinIds).toEqual([]);
    expect(engine.getSnapshot().preConqueredPinIds).toEqual([prePin.id]);

    // Drive a loop enclosing prePin -> MUST NOT re-fire PIN_CONQUERED or enter attemptNewPinIds
    const preEvents = driveHumanWaypoints(engine, 1, [
      [prePin.gridX - 7, prePin.gridY - 5],
      [prePin.gridX + 5, prePin.gridY - 5],
      [prePin.gridX + 5, prePin.gridY + 5],
      [prePin.gridX - 7, prePin.gridY + 5],
      [prePin.gridX - 7, prePin.gridY],
    ]);
    expect(
      preEvents.filter((e) => e.type === 'PIN_CONQUERED' && e.pinId === prePin.id),
    ).toHaveLength(0);
    expect(p1.attemptNewPinIds).toEqual([]);

    // Now start a second engine around newPin (still with prePin pre-conquered) and capture newPin
    const engine2 = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'easy',
        humans: [{ slot: 1, name: 'مستكشف', colorId: 'blue' }],
        seed: 203,
        initialConqueredPinIds: [prePin.id],
      },
      {
        botCountOverride: 0,
        spawnOverrides: {
          1: { gridX: newPin.gridX - 7, gridY: newPin.gridY, angle: 0 },
        },
      },
    );
    const p1b = engine2.getHuman(1)!;
    const newEvents = driveHumanWaypoints(engine2, 1, [
      [newPin.gridX - 7, newPin.gridY - 5],
      [newPin.gridX + 5, newPin.gridY - 5],
      [newPin.gridX + 5, newPin.gridY + 5],
      [newPin.gridX - 7, newPin.gridY + 5],
      [newPin.gridX - 7, newPin.gridY],
    ]);
    expect(
      newEvents.filter((e) => e.type === 'PIN_CONQUERED' && e.pinId === newPin.id),
    ).toHaveLength(1);
    expect(p1b.conqueredPinIds).toContain(prePin.id);
    expect(p1b.conqueredPinIds).toContain(newPin.id);
    expect(p1b.attemptNewPinIds).toEqual([newPin.id]);
    expect(p1b.attemptNewPinIds).not.toContain(prePin.id);
  });

  it('does NOT eliminate the player when crossing own active trail, keeping trail active until closing territory', () => {
    const anchor = findDeepInteriorCell(qalyubiaMask);
    const engine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'medium',
        humans: [{ slot: 1, name: 'اللاعب', colorId: 'green' }],
        seed: 303,
      },
      {
        botCountOverride: 0,
        spawnOverrides: { 1: { gridX: anchor.x, gridY: anchor.y, angle: 0 } },
      },
    );

    const p1 = engine.getHuman(1)!;
    const initialOwned = p1.ownedCells;

    // Leave territory east, turn south, loop west and north straight across own earlier trail,
    // then close back into owned territory at anchor!
    const events = driveHumanWaypoints(engine, 1, [
      [anchor.x + 8, anchor.y],
      [anchor.x + 8, anchor.y + 5],
      [anchor.x + 5, anchor.y + 5],
      [anchor.x + 5, anchor.y - 3],
    ]);

    // Must survive crossing own active trail with zero self_trail elimination and active trail intact
    expect(
      events.some((e) => e.type === 'ELIMINATION' && e.reason === 'self_trail'),
    ).toBe(false);
    expect(p1.alive).toBe(true);
    expect(engine.getPhase()).toBe('PLAYING');
    expect(p1.trailCells.length).toBeGreaterThan(5);

    // Now return into owned base -> closes trail and captures area cleanly
    const closeEvents = driveHumanWaypoints(engine, 1, [
      [anchor.x, anchor.y - 3],
      [anchor.x, anchor.y],
    ]);
    expect(closeEvents.some((e) => e.type === 'CAPTURE')).toBe(true);
    expect(p1.alive).toBe(true);
    expect(p1.trailCells.length).toBe(0);
    expect(p1.ownedCells).toBeGreaterThan(initialOwned + 20);
  });

  it('slides/clamps safely along map/governorate borders (WALL) without eliminating the player', () => {
    // Find a straight vertical run of >= 7 cells where wallDist === 1 and x-1 is WALL_CELL
    let runX = -1;
    let runStartY = -1;
    const w = qalyubiaMask.width;
    const h = qalyubiaMask.height;

    outer: for (let x = 2; x < w - 2; x++) {
      let streak = 0;
      for (let y = 2; y < h - 2; y++) {
        const idx = y * w + x;
        if (
          qalyubiaMask.wallDist[idx] === 1 &&
          qalyubiaMask.cells[idx - 1] === WALL_CELL &&
          qalyubiaMask.cells[idx + 1] !== WALL_CELL
        ) {
          streak++;
          if (streak >= 7) {
            runX = x;
            runStartY = y - 6;
            break outer;
          }
        } else {
          streak = 0;
        }
      }
    }

    expect(runX).toBeGreaterThan(0);

    const engine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'medium',
        humans: [{ slot: 1, name: 'اللاعب', colorId: 'orange' }],
        seed: 404,
      },
      {
        botCountOverride: 0,
        spawnOverrides: { 1: { gridX: runX, gridY: runStartY, angle: Math.PI / 2 } },
      },
    );

    const p1 = engine.getHuman(1)!;
    // Skim straight south along wallDist === 1 cells
    engine.setHumanInput(1, { targetAngle: Math.PI / 2 });
    const events: GameEvent[] = [];
    for (let t = 0; t < 30; t++) {
      events.push(...engine.step(FIXED_DT));
    }
    expect(p1.alive).toBe(true);

    // Now steer diagonally & straight west directly into WALL_CELL for 120 ticks -> MUST survive & stay playable
    engine.setHumanInput(1, { targetAngle: Math.PI * 0.85 });
    for (let t = 0; t < 60; t++) {
      events.push(...engine.step(FIXED_DT));
    }
    engine.setHumanInput(1, { targetAngle: Math.PI });
    for (let t = 0; t < 60; t++) {
      events.push(...engine.step(FIXED_DT));
    }

    expect(events.some((e) => e.type === 'ELIMINATION' && e.reason === 'wall')).toBe(
      false,
    );
    expect(p1.alive).toBe(true);
    expect(engine.getPhase()).toBe('PLAYING');
    const curCellX = Math.floor(p1.x / qalyubiaMask.cellSize);
    const curCellY = Math.floor(p1.y / qalyubiaMask.cellSize);
    expect(qalyubiaMask.cells[curCellY * w + curCellX]).not.toBe(WALL_CELL);
  });

  it('snapshots live attemptPercent immediately BEFORE clearing territory on 1P elimination and ends attempt via ROUND_OVER_DELAY -> GAME_OVER', () => {
    const anchor = findDeepInteriorCell(qalyubiaMask);
    const engine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'easy', // Unlimited attempts (no 3-heart in-match respawn!)
        humans: [{ slot: 1, name: 'طفل', colorId: 'red' }],
        seed: 505,
      },
      {
        botCountOverride: 1,
        spawnOverrides: {
          1: { gridX: anchor.x, gridY: anchor.y, angle: 0 },
          2: { gridX: anchor.x + 12, gridY: anchor.y, angle: Math.PI },
        },
        stampBaseAt: [
          // Give P1 extra captured territory so live attemptPercent > 0 before death
          { entityId: 1, gridX: anchor.x - 4, gridY: anchor.y, radiusCells: 4 },
          // Give Bot 2 an even larger base so head-on outside territory eliminates P1
          { entityId: 2, gridX: anchor.x + 18, gridY: anchor.y, radiusCells: 6 },
        ],
      },
    );

    const p1 = engine.getHuman(1)!;
    const expectedAttemptPctBeforeDeath = p1.attemptPercent;
    expect(expectedAttemptPctBeforeDeath).toBeGreaterThan(0.3);

    engine.setHumanInput(1, { targetAngle: 0 });
    const events: GameEvent[] = [];
    for (let t = 0; t < 240; t++) {
      events.push(...engine.step(FIXED_DT));
      if (engine.getPhase() === 'ROUND_OVER_DELAY') break;
    }

    expect(events.some((e) => e.type === 'ELIMINATION' && e.victimId === 1)).toBe(true);
    expect(engine.getPhase()).toBe('ROUND_OVER_DELAY');
    expect(p1.alive).toBe(false);
    // Territory was cleared AFTER snapshotting preDeathAttemptPercent!
    expect(p1.ownedCells).toBe(0);
    expect(engine.getPreDeathAttemptPercent()).toBeCloseTo(
      expectedAttemptPctBeforeDeath,
      4,
    );

    const delayTicks = Math.ceil(ROUND_OVER_DELAY_SEC / FIXED_DT) + 2;
    for (let t = 0; t < delayTicks; t++) {
      engine.step(FIXED_DT);
    }
    expect(engine.getPhase()).toBe('GAME_OVER');
    expect(engine.step(FIXED_DT)).toEqual([]);
  });

  it('snapshots 0% preDeathAttemptPercent on 1P zero_territory elimination and ends attempt cleanly', () => {
    const anchor = findDeepInteriorCell(qalyubiaMask);

    const fortressStamps: { entityId: number; gridX: number; gridY: number; radiusCells?: number }[] = [
      // Radius-3 inner base so P1 stays strictly inside own territory while circling (zero exposed trail)
      { entityId: 1, gridX: anchor.x, gridY: anchor.y, radiusCells: 3 },
    ];
    for (let x = anchor.x - 6; x <= anchor.x + 6; x += 2) {
      fortressStamps.push({ entityId: 2, gridX: x, gridY: anchor.y - 6, radiusCells: 1 });
      fortressStamps.push({ entityId: 2, gridX: x, gridY: anchor.y + 6, radiusCells: 1 });
    }
    for (let y = anchor.y - 5; y <= anchor.y + 5; y += 2) {
      fortressStamps.push({ entityId: 2, gridX: anchor.x - 6, gridY: y, radiusCells: 1 });
    }
    // East wall with a narrow 3-cell doorway at y = anchor.y - 1 .. anchor.y + 1
    fortressStamps.push({ entityId: 2, gridX: anchor.x + 6, gridY: anchor.y - 5, radiusCells: 1 });
    fortressStamps.push({ entityId: 2, gridX: anchor.x + 6, gridY: anchor.y - 3, radiusCells: 1 });
    fortressStamps.push({ entityId: 2, gridX: anchor.x + 6, gridY: anchor.y + 3, radiusCells: 1 });
    fortressStamps.push({ entityId: 2, gridX: anchor.x + 6, gridY: anchor.y + 5, radiusCells: 1 });

    const engine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'easy',
        humans: [{ slot: 1, name: 'طفل', colorId: 'red' }],
        seed: 616,
      },
      {
        botCountOverride: 1,
        spawnOverrides: {
          1: { gridX: anchor.x, gridY: anchor.y, angle: Math.PI },
          2: { gridX: anchor.x + 6, gridY: anchor.y - 2, angle: Math.PI / 2 },
        },
        stampBaseAt: fortressStamps,
      },
    );

    const p1 = engine.getHuman(1)!;
    const events: GameEvent[] = [];
    for (let t = 0; t < 180; t++) {
      // Smooth heading well inside max human turn rate -> circles cleanly inside own radius-3 base
      engine.setHumanInput(1, { targetAngle: p1.angle + 0.08 });
      events.push(...engine.step(FIXED_DT));
      if (engine.getPhase() === 'ROUND_OVER_DELAY') break;
    }

    expect(
      events.some(
        (e) => e.type === 'ELIMINATION' && e.victimId === 1 && e.reason === 'zero_territory',
      ),
    ).toBe(true);
    expect(p1.alive).toBe(false);
    expect(engine.getPreDeathAttemptPercent()).toBe(0);
    expect(engine.getPhase()).toBe('ROUND_OVER_DELAY');
  });

  it('eliminates rival on zero_territory or captured rival_trail when P1 encloses P2 in 2P and ends the round decisively', () => {
    const anchor = findDeepInteriorCell(qalyubiaMask);
    const engine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '2p',
        difficulty: 'medium',
        humans: [
          { slot: 1, name: 'اللاعب ١', colorId: 'red' },
          { slot: 2, name: 'اللاعب ٢', colorId: 'blue' },
        ],
        seed: 606,
      },
      {
        botCountOverride: 0,
        spawnOverrides: {
          1: { gridX: anchor.x - 10, gridY: anchor.y, angle: 0 },
          2: { gridX: anchor.x, gridY: anchor.y, angle: 0 },
        },
      },
    );

    const p2 = engine.getHuman(2)!;
    const events: GameEvent[] = [];
    const waypoints: [number, number][] = [
      [anchor.x - 10, anchor.y - 8],
      [anchor.x + 12, anchor.y - 8],
      [anchor.x + 12, anchor.y + 8],
      [anchor.x - 10, anchor.y + 8],
      [anchor.x - 10, anchor.y],
    ];
    const cs = qalyubiaMask.cellSize;
    let wpIdx = 0;

    for (let t = 0; t < 800; t++) {
      if (engine.getPhase() !== 'PLAYING') break;
      const p1 = engine.getHuman(1)!;
      const [tx, ty] = waypoints[Math.min(wpIdx, waypoints.length - 1)];
      const dx = (tx + 0.5) * cs - p1.x;
      const dy = (ty + 0.5) * cs - p1.y;
      if (Math.hypot(dx, dy) < cs * 0.9 && wpIdx < waypoints.length - 1) {
        wpIdx++;
      }
      engine.setHumanInput(1, { dx, dy });
      engine.setHumanInput(2, { targetAngle: (t * 0.12) % (Math.PI * 2) });
      events.push(...engine.step(FIXED_DT));
    }

    const elim = events.find((e) => e.type === 'ELIMINATION' && e.victimId === 2);
    expect(elim).toBeDefined();
    expect(['rival_trail', 'zero_territory']).toContain(
      elim!.type === 'ELIMINATION' ? elim!.reason : '',
    );
    expect(p2.alive).toBe(false);
    expect(engine.getPhase()).toBe('ROUND_OVER_DELAY');
  });

  it('ends 2P split-screen round decisively on first human elimination with ROUND_OVER_DELAY freeze and zero banked credit', () => {
    const anchor = findDeepInteriorCell(qalyubiaMask);
    const engine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '2p',
        difficulty: 'medium',
        humans: [
          { slot: 1, name: 'اللاعب ١', colorId: 'red' },
          { slot: 2, name: 'اللاعب ٢', colorId: 'blue' },
        ],
        seed: 707,
        initialBankedPercent: 50, // MUST be ignored in 2P
      },
      {
        botCountOverride: 0,
        spawnOverrides: {
          1: { gridX: anchor.x + 6, gridY: anchor.y - 11, angle: Math.PI / 2 },
          2: { gridX: anchor.x, gridY: anchor.y, angle: 0 },
        },
      },
    );

    expect(engine.getSnapshot().initialBankedPercent).toBe(0);
    const p1 = engine.getHuman(1)!;
    const p2 = engine.getHuman(2)!;
    const events: GameEvent[] = [];

    engine.setHumanInput(1, { targetAngle: Math.PI / 2 });
    engine.setHumanInput(2, { targetAngle: 0 });

    for (let t = 0; t < 200; t++) {
      events.push(...engine.step(FIXED_DT));
      if (engine.getPhase() === 'ROUND_OVER_DELAY') break;
    }

    expect(engine.getPhase()).toBe('ROUND_OVER_DELAY');
    expect(p2.alive).toBe(false);
    expect(p1.alive).toBe(true);
    expect(p1.eliminations).toBe(1);
    expect(
      events.some(
        (e) =>
          e.type === 'ELIMINATION' &&
          e.victimId === 2 &&
          e.killerId === 1 &&
          e.reason === 'rival_trail',
      ),
    ).toBe(true);

    // Verify STRICT movement freeze during ROUND_OVER_DELAY (0.6s)
    const frozenX = p1.x;
    const frozenY = p1.y;
    engine.setHumanInput(1, { targetAngle: 0 });
    const delayEvents: GameEvent[] = [];
    for (let t = 0; t < 25; t++) {
      delayEvents.push(...engine.step(FIXED_DT));
      expect(p1.x).toBe(frozenX);
      expect(p1.y).toBe(frozenY);
    }

    const remainingTicks = Math.ceil(ROUND_OVER_DELAY_SEC / FIXED_DT) + 5;
    for (let t = 0; t < remainingTicks; t++) {
      delayEvents.push(...engine.step(FIXED_DT));
    }
    expect(engine.getPhase()).toBe('ROUND_OVER');
    const roundOver = delayEvents.find((e) => e.type === 'ROUND_OVER');
    expect(roundOver).toBeDefined();
    if (roundOver && roundOver.type === 'ROUND_OVER') {
      expect(roundOver.winnerSlot).toBe(1);
      expect(roundOver.scores).toHaveLength(2);
    }
  });

  it('resolves 2P head-on collision (< 2 * headRadius) with defender-wins tie-break inside own territory', () => {
    const anchor = findDeepInteriorCell(qalyubiaMask);
    const engine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '2p',
        difficulty: 'medium',
        humans: [
          { slot: 1, name: 'المدافع', colorId: 'red' },
          { slot: 2, name: 'المهاجم', colorId: 'blue' },
        ],
        seed: 808,
      },
      {
        botCountOverride: 0,
        spawnOverrides: {
          1: { gridX: anchor.x, gridY: anchor.y, angle: 0 },
          2: { gridX: anchor.x + 8, gridY: anchor.y, angle: Math.PI },
        },
        stampBaseAt: [
          { entityId: 1, gridX: anchor.x + 2, gridY: anchor.y, radiusCells: 2 },
          { entityId: 2, gridX: anchor.x + 14, gridY: anchor.y, radiusCells: 4 },
        ],
      },
    );

    const p1 = engine.getHuman(1)!;
    const p2 = engine.getHuman(2)!;
    expect(p2.ownedCells).toBeGreaterThan(p1.ownedCells);

    engine.setHumanInput(1, { targetAngle: 0 });
    engine.setHumanInput(2, { targetAngle: Math.PI });

    const events: GameEvent[] = [];
    for (let t = 0; t < 120; t++) {
      events.push(...engine.step(FIXED_DT));
      if (engine.getPhase() !== 'PLAYING') break;
    }

    const headOn = events.find(
      (e) => e.type === 'ELIMINATION' && e.reason === 'head_on',
    );
    expect(headOn).toBeDefined();
    expect(
      Math.hypot(p1.x - p2.x, p1.y - p2.y),
    ).toBeLessThan(HEAD_RADIUS_CELLS * qalyubiaMask.cellSize * 2 + 2);
    expect(p1.alive).toBe(true);
    expect(p2.alive).toBe(false);
    expect(engine.getPhase()).toBe('ROUND_OVER_DELAY');
  });

  it('resolves mutual equal-area 2P head-on collision with winnerSlot = null', () => {
    const anchor = findDeepInteriorCell(qalyubiaMask);
    const engine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '2p',
        difficulty: 'medium',
        humans: [
          { slot: 1, name: 'اللاعب ١', colorId: 'red' },
          { slot: 2, name: 'اللاعب ٢', colorId: 'blue' },
        ],
        seed: 818,
      },
      {
        botCountOverride: 0,
        spawnOverrides: {
          1: { gridX: anchor.x - 6, gridY: anchor.y, angle: 0 },
          2: { gridX: anchor.x + 6, gridY: anchor.y, angle: Math.PI },
        },
      },
    );

    const p1 = engine.getHuman(1)!;
    const p2 = engine.getHuman(2)!;
    expect(p1.ownedCells).toBe(p2.ownedCells);

    engine.setHumanInput(1, { targetAngle: 0 });
    engine.setHumanInput(2, { targetAngle: Math.PI });

    const events: GameEvent[] = [];
    for (let t = 0; t < 160; t++) {
      events.push(...engine.step(FIXED_DT));
      if (engine.getPhase() === 'ROUND_OVER') break;
    }

    expect(p1.alive).toBe(false);
    expect(p2.alive).toBe(false);
    expect(engine.getPhase()).toBe('ROUND_OVER');
    const roundOver = events.find((e) => e.type === 'ROUND_OVER');
    expect(roundOver).toBeDefined();
    if (roundOver && roundOver.type === 'ROUND_OVER') {
      expect(roundOver.winnerSlot).toBeNull();
    }
  });

  it('enforces exact 0%->100% attempt denominator, floating-point display guard, strict dual victory (mid-attempt), and star tiers', () => {
    // 1. Pure formula & floating-point display consistency tests
    expect(computeAttemptPercent(13, 13, 1000)).toBe(0);
    expect(computeAttemptPercent(1000, 13, 1000)).toBe(100);
    expect(computeAttemptPercent(8, 13, 1000)).toBe(0);
    // Floating-point guard: 99.8% NEVER displays 100%; >= 99.95% displays 100%
    expect(formatConquestDisplayPercent(99.8)).toBe(99);
    expect(formatConquestDisplayPercent(99.94)).toBe(99);
    expect(formatConquestDisplayPercent(VICTORY_PERCENT_EPSILON)).toBe(100);
    expect(formatConquestDisplayPercent(100)).toBe(100);
    // Star tiers: <= 3 -> 3★, <= 6 -> 2★, > 6 -> 1★
    expect(computeAttemptStars(1)).toBe(3);
    expect(computeAttemptStars(3)).toBe(3);
    expect(computeAttemptStars(4)).toBe(2);
    expect(computeAttemptStars(6)).toBe(2);
    expect(computeAttemptStars(7)).toBe(1);

    // 2. Starting base only = 0% live attemptPercent; rival eating human land via real capture lowers live attemptPercent
    const anchor = findDeepInteriorCell(qalyubiaMask);
    const engineLoss = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '2p',
        difficulty: 'medium',
        humans: [
          { slot: 1, name: 'اللاعب', colorId: 'red' },
          { slot: 2, name: 'المنافس', colorId: 'blue' },
        ],
        seed: 825,
      },
      {
        botCountOverride: 0,
        spawnOverrides: {
          1: { gridX: anchor.x - 4, gridY: anchor.y, angle: 0 },
          2: { gridX: anchor.x + 14, gridY: anchor.y + 4, angle: Math.PI },
        },
        stampBaseAt: [
          { entityId: 2, gridX: anchor.x + 14, gridY: anchor.y + 4, radiusCells: 3 },
        ],
      },
    );
    const p1Loss = engineLoss.getHuman(1)!;
    const p2Loss = engineLoss.getHuman(2)!;
    expect(p1Loss.attemptPercent).toBe(0);

    // P1 captures an 8x8 square while P2 circles tightly inside its own radius-3 base
    const cs = qalyubiaMask.cellSize;
    const p1Loop: [number, number][] = [
      [anchor.x + 4, anchor.y],
      [anchor.x + 4, anchor.y + 8],
      [anchor.x - 4, anchor.y + 8],
      [anchor.x - 4, anchor.y],
    ];
    let wp = 0;
    for (let t = 0; t < 700 && wp < p1Loop.length; t++) {
      const [tx, ty] = p1Loop[wp];
      const dx = (tx + 0.5) * cs - p1Loss.x;
      const dy = (ty + 0.5) * cs - p1Loss.y;
      if (Math.hypot(dx, dy) < cs * 0.75) {
        wp++;
        continue;
      }
      engineLoss.setHumanInput(1, { dx, dy });
      engineLoss.setHumanInput(2, { targetAngle: p2Loss.angle + 0.08 });
      engineLoss.step(FIXED_DT);
    }
    expect(p1Loss.alive).toBe(true);
    const pctAfterGain = p1Loss.attemptPercent;
    expect(pctAfterGain).toBeGreaterThan(0.3);

    // Now P2 drives a loop biting into P1's captured east edge while P1 circles safely inside its base
    const p2Bite: [number, number][] = [
      [anchor.x + 1, anchor.y + 2],
      [anchor.x + 1, anchor.y + 7],
      [anchor.x + 14, anchor.y + 7],
      [anchor.x + 14, anchor.y + 4],
    ];
    let wp2 = 0;
    for (let t = 0; t < 700 && wp2 < p2Bite.length; t++) {
      const [tx, ty] = p2Bite[wp2];
      const dx = (tx + 0.5) * cs - p2Loss.x;
      const dy = (ty + 0.5) * cs - p2Loss.y;
      if (Math.hypot(dx, dy) < cs * 0.75) {
        wp2++;
        continue;
      }
      engineLoss.setHumanInput(1, { targetAngle: p1Loss.angle + 0.08 });
      engineLoss.setHumanInput(2, { dx, dy });
      engineLoss.step(FIXED_DT);
    }
    expect(p1Loss.alive).toBe(true);
    expect(p1Loss.attemptPercent).toBeLessThan(pctAfterGain);

    // 3. Strict Dual Victory Condition A alone (>= 99.95% without all pins) MUST NOT win!
    const allPinIds = qalyubiaMask.pins.map((p) => p.id);
    const enginePctOnly = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'medium',
        humans: [{ slot: 1, name: 'البطل', colorId: 'green' }],
        seed: 828,
        initialBankedPercent: 99.6,
        priorAttempts: 1,
        initialConqueredPinIds: allPinIds.slice(0, allPinIds.length - 1), // Missing 1 pin!
      },
      {
        botCountOverride: 0,
        spawnOverrides: { 1: { gridX: anchor.x, gridY: anchor.y, angle: 0 } },
      },
    );
    const eventsPctOnly = driveHumanWaypoints(enginePctOnly, 1, [
      [anchor.x + 8, anchor.y],
      [anchor.x + 8, anchor.y + 8],
      [anchor.x, anchor.y + 8],
      [anchor.x, anchor.y],
    ]);
    expect(99.6 + enginePctOnly.getHuman(1)!.attemptPercent).toBeGreaterThanOrEqual(
      VICTORY_PERCENT_EPSILON,
    );
    expect(eventsPctOnly.some((e) => e.type === 'VICTORY')).toBe(false);
    expect(enginePctOnly.getPhase()).toBe('PLAYING');

    // 4. Strict Dual Victory Condition B alone (all pins conquered, banked + live < 99.95%) MUST NOT win!
    const enginePinsOnly = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'medium',
        humans: [{ slot: 1, name: 'البطل', colorId: 'green' }],
        seed: 829,
        initialBankedPercent: 40,
        priorAttempts: 2,
        initialConqueredPinIds: allPinIds, // All pins already conquered!
      },
      {
        botCountOverride: 0,
        spawnOverrides: { 1: { gridX: anchor.x, gridY: anchor.y, angle: 0 } },
      },
    );
    const eventsPinsOnly = driveHumanWaypoints(enginePinsOnly, 1, [
      [anchor.x + 8, anchor.y],
      [anchor.x + 8, anchor.y + 8],
      [anchor.x, anchor.y + 8],
      [anchor.x, anchor.y],
    ]);
    expect(eventsPinsOnly.some((e) => e.type === 'VICTORY')).toBe(false);
    expect(enginePinsOnly.getPhase()).toBe('PLAYING');

    // 5. BOTH conditions met mid-attempt (>= 99.95% AND all pins) -> immediate VICTORY with attempt-based stars!
    const engineDualWin = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'medium',
        humans: [{ slot: 1, name: 'البطل', colorId: 'green' }],
        seed: 830,
        initialBankedPercent: 99.6,
        priorAttempts: 4, // This is attempt #5 -> 2★ (4..6 attempts)
        initialConqueredPinIds: allPinIds,
      },
      {
        botCountOverride: 0,
        spawnOverrides: { 1: { gridX: anchor.x, gridY: anchor.y, angle: 0 } },
      },
    );
    const winEvents = driveHumanWaypoints(engineDualWin, 1, [
      [anchor.x + 8, anchor.y],
      [anchor.x + 8, anchor.y + 8],
      [anchor.x, anchor.y + 8],
      [anchor.x, anchor.y],
    ]);
    const victoryEv = winEvents.find((e) => e.type === 'VICTORY');
    expect(victoryEv).toBeDefined();
    expect(engineDualWin.getPhase()).toBe('VICTORY');
    if (victoryEv && victoryEv.type === 'VICTORY') {
      expect(victoryEv.stars).toBe(2);
      expect(victoryEv.percent).toBe(100);
    }
    expect(engineDualWin.step(FIXED_DT)).toEqual([]);
  });

  it('respawns an eliminated bot after BOT_RESPAWN_DELAY_SEC (3.0s)', () => {
    const anchor = findDeepInteriorCell(qalyubiaMask);
    const engine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'easy',
        humans: [{ slot: 1, name: 'اللاعب', colorId: 'crimson' }],
        seed: 909,
        humanAutopilot: true,
      },
      {
        botCountOverride: 1,
        spawnOverrides: {
          // Place bot right next to a wall facing into it so it gets eliminated or cut,
          // OR place P1 and Bot1 head-on where P1 is defending!
          1: { gridX: anchor.x, gridY: anchor.y, angle: 0 },
          2: { gridX: anchor.x + 5, gridY: anchor.y, angle: Math.PI },
        },
        stampBaseAt: [
          { entityId: 1, gridX: anchor.x + 2, gridY: anchor.y, radiusCells: 2 },
        ],
      },
    );

    const bot = engine.getEntityById(2)!;
    expect(bot.isHuman).toBe(false);

    // Override P1 input to collide head-on while defending, then release to autopilot
    engine.setHumanInput(1, { targetAngle: 0 });
    let botDiedTick = -1;

    for (let t = 0; t < 300; t++) {
      engine.step(FIXED_DT);
      if (!bot.alive && botDiedTick === -1) {
        botDiedTick = engine.getTick();
        engine.setHumanInput(1, null); // hand back to autopilot
        break;
      }
    }

    expect(botDiedTick).toBeGreaterThan(0);
    expect(bot.alive).toBe(false);

    // Step just under 3.0s -> bot must still be dead
    const ticksBeforeRespawn = Math.floor((BOT_RESPAWN_DELAY_SEC - 0.15) / FIXED_DT);
    for (let t = 0; t < ticksBeforeRespawn; t++) {
      engine.step(FIXED_DT);
    }
    expect(bot.alive).toBe(false);

    // Step past 3.0s -> bot respawns with a fresh base
    for (let t = 0; t < 30; t++) {
      engine.step(FIXED_DT);
    }
    expect(bot.alive).toBe(true);
    expect(bot.ownedCells).toBeGreaterThan(0);
  });

  it('passes deterministic 600-tick (10s) humanAutopilot soak test on EG-16 (القليوبية)', () => {
    const runSoak = (seed: number) => {
      const engine = createEngine({
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'medium',
        humans: [{ slot: 1, name: 'اللاعب', colorId: 'crimson' }],
        seed,
        humanAutopilot: true,
      });

      let captures = 0;
      let eliminations = 0;
      let botRespawns = 0;
      const prevBotAlive = new Map<number, boolean>();
      for (const e of engine.getEntities()) {
        if (!e.isHuman) prevBotAlive.set(e.id, e.alive);
      }

      let maxPercent = 0;
      let ticksRun = 0;

      for (let t = 0; t < 600; t++) {
        const events = engine.step(FIXED_DT);
        ticksRun++;

        for (const ev of events) {
          if (ev.type === 'CAPTURE') captures++;
          if (ev.type === 'ELIMINATION') eliminations++;
        }

        for (const e of engine.getEntities()) {
          expect(Number.isNaN(e.x)).toBe(false);
          expect(Number.isNaN(e.y)).toBe(false);
          expect(Number.isNaN(e.angle)).toBe(false);
          expect(e.percent).toBeGreaterThanOrEqual(0);
          expect(e.percent).toBeLessThanOrEqual(100);
          if (e.percent > maxPercent) maxPercent = e.percent;

          if (!e.isHuman) {
            if (!prevBotAlive.get(e.id) && e.alive) {
              botRespawns++;
            }
            prevBotAlive.set(e.id, e.alive);
          }
        }
      }

      return {
        phase: engine.getPhase(),
        ticksRun,
        captures,
        eliminations,
        botRespawns,
        maxPercent,
        botsAlive: engine.getEntities().filter((e) => !e.isHuman && e.alive).length,
        p1X: engine.getHuman(1)!.x,
        p1Y: engine.getHuman(1)!.y,
      };
    };

    const r1 = runSoak(2026);
    const r2 = runSoak(2026);

    // Determinism check
    expect(r1).toEqual(r2);
    expect(['PLAYING', 'ROUND_OVER_DELAY', 'GAME_OVER', 'VICTORY']).toContain(r1.phase);
    expect(r1.captures).toBeGreaterThan(0);
    expect(r1.maxPercent).toBeGreaterThan(0);
    console.info(
      `[SOAK EG-16] phase=${r1.phase} ticks=${r1.ticksRun} captures=${r1.captures} eliminations=${r1.eliminations} botsAlive=${r1.botsAlive} botRespawns=${r1.botRespawns} maxPercent=${r1.maxPercent}%`,
    );
  });

  it('passes deterministic 600-tick (10s) humanAutopilot soak test on EG-ALL (مصر بالكامل)', () => {
    const engine = createEngine({
      arenaMask: fullEgyptMask,
      mode: '1p',
      difficulty: 'medium',
      humans: [{ slot: 1, name: 'اللاعب', colorId: 'cobalt' }],
      seed: 4242,
      humanAutopilot: true,
    });

    let captures = 0;
    let botRespawns = 0;
    let maxPercent = 0;
    const prevBotAlive = new Map<number, boolean>();
    for (const e of engine.getEntities()) {
      if (!e.isHuman) prevBotAlive.set(e.id, e.alive);
    }

    for (let t = 0; t < 600; t++) {
      const events = engine.step(FIXED_DT);
      for (const ev of events) {
        if (ev.type === 'CAPTURE') captures++;
      }
      for (const e of engine.getEntities()) {
        expect(Number.isNaN(e.x)).toBe(false);
        expect(Number.isNaN(e.y)).toBe(false);
        expect(Number.isNaN(e.angle)).toBe(false);
        expect(e.percent).toBeGreaterThanOrEqual(0);
        expect(e.percent).toBeLessThanOrEqual(100);
        if (e.percent > maxPercent) maxPercent = e.percent;
        if (!e.isHuman) {
          if (!prevBotAlive.get(e.id) && e.alive) botRespawns++;
          prevBotAlive.set(e.id, e.alive);
        }
      }
    }

    expect(['PLAYING', 'ROUND_OVER_DELAY', 'GAME_OVER', 'VICTORY']).toContain(
      engine.getPhase(),
    );
    expect(captures).toBeGreaterThan(0);
    expect(maxPercent).toBeGreaterThan(0);
    expect(botRespawns).toBeGreaterThanOrEqual(0);
    const botsAlive = engine.getEntities().filter((e) => !e.isHuman && e.alive).length;
    console.info(
      `[SOAK EG-ALL] phase=${engine.getPhase()} ticks=${engine.getTick()} captures=${captures} botsAlive=${botsAlive} botRespawns=${botRespawns} maxPercent=${maxPercent}%`,
    );
  });

  it('replays 600 ticks on EG-16 (humanAutopilot) identically across two runs with the same seed (entities + exact territoryGrid.grid byte equality)', () => {
    const runReplay = (seed: number) => {
      const engine = createEngine({
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'medium',
        humans: [{ slot: 1, name: 'اللاعب', colorId: 'red' }],
        seed,
        humanAutopilot: true,
      });

      for (let t = 0; t < 600; t++) {
        engine.step(FIXED_DT);
      }

      const snap = engine.getSnapshot();
      // Compute FNV-1a 32-bit hash AND keep exact byte copy for full grid equality assertion
      const gridBytes = new Uint8Array(engine.territory.grid);
      let fnv = 0x811c9dc5;
      for (let i = 0; i < gridBytes.length; i++) {
        fnv ^= gridBytes[i];
        fnv = Math.imul(fnv, 0x01000193) >>> 0;
      }

      return {
        phase: snap.phase,
        tick: snap.tick,
        gridHash: fnv,
        gridBytes,
        entities: snap.entities.map((e) => ({
          id: e.id,
          colorId: e.colorId,
          alive: e.alive,
          x: e.x,
          y: e.y,
          angle: e.angle,
          ownedCells: e.ownedCells,
          percent: e.percent,
        })),
      };
    };

    const runA = runReplay(7777);
    const runB = runReplay(7777);

    expect(runA.phase).toBe(runB.phase);
    expect(runA.tick).toBe(runB.tick);
    expect(runA.entities).toEqual(runB.entities);
    expect(runA.gridHash).toBe(runB.gridHash);
    expect(Buffer.compare(runA.gridBytes, runB.gridBytes)).toBe(0);
  });

  it('never spawns or respawns bots inside, adjacent to, or overlapping human territory or active trails', () => {
    const anchor = findDeepInteriorCell(qalyubiaMask);
    // Cover all precomputed botSpawns with human territory stamps so bot respawns MUST find
    // strictly safe non-human-owned cells with full safety buffer!
    const coverStamps = qalyubiaMask.botSpawns.map((sp) => ({
      entityId: 1,
      gridX: sp.x,
      gridY: sp.y,
      radiusCells: 4,
    }));

    const engine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'medium',
        humans: [{ slot: 1, name: 'اللاعب', colorId: 'red' }],
        seed: 1234,
      },
      {
        botCountOverride: 1,
        spawnOverrides: {
          1: { gridX: anchor.x, gridY: anchor.y, angle: 0 },
          2: { gridX: anchor.x + 5, gridY: anchor.y, angle: Math.PI },
        },
        stampBaseAt: [
          { entityId: 1, gridX: anchor.x + 2, gridY: anchor.y, radiusCells: 2 },
          ...coverStamps,
        ],
      },
    );

    const p1 = engine.getHuman(1)!;
    const bot = engine.getEntityById(2)!;
    const cs = qalyubiaMask.cellSize;
    const w = qalyubiaMask.width;
    const h = qalyubiaMask.height;

    // Eliminate Bot 2 via defending head-on, then leave an exposed human trail while waiting for bot respawn
    engine.setHumanInput(1, { targetAngle: 0 });
    for (let t = 0; t < 120 && bot.alive; t++) {
      engine.step(FIXED_DT);
    }
    expect(bot.alive).toBe(false);

    // Snapshot human-owned cells right before bot respawn (keep P1 moving to have an active trail too)
    const ticksBeforeRespawn = Math.floor((BOT_RESPAWN_DELAY_SEC - 0.05) / FIXED_DT);
    for (let t = 0; t < ticksBeforeRespawn; t++) {
      engine.step(FIXED_DT);
    }
    expect(bot.alive).toBe(false);
    const humanOwnedBefore = new Uint8Array(engine.territory.grid);
    const activeTrailBefore = new Uint8Array(engine.territory.trailGrid);

    for (let t = 0; t < 20 && !bot.alive; t++) {
      engine.step(FIXED_DT);
    }
    expect(bot.alive).toBe(true);
    expect(p1.alive).toBe(true);

    const bx = Math.floor(bot.x / cs);
    const by = Math.floor(bot.y / cs);

    // Every cell within BOT_HUMAN_TERRITORY_BUFFER_CELLS of the bot's respawn center MUST have been
    // clear of human-owned territory and active trails!
    const r = BOT_HUMAN_TERRITORY_BUFFER_CELLS;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r) continue;
        const nx = bx + dx;
        const ny = by + dy;
        if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
        const idx = ny * w + nx;
        expect(humanOwnedBefore[idx]).not.toBe(1);
        expect(activeTrailBefore[idx]).toBe(0);
      }
    }

    // Also confirm initial bot spawns across Qalyubia have zero overlap with human base + buffer
    const fresh = createEngine({
      arenaMask: qalyubiaMask,
      mode: '1p',
      difficulty: 'easy',
      humans: [{ slot: 1, name: 'اللاعب', colorId: 'red' }],
      seed: 2027,
    });
    const freshHuman = fresh.getHuman(1)!;
    const hx = Math.floor(freshHuman.x / cs);
    const hy = Math.floor(freshHuman.y / cs);
    for (const e of fresh.getEntities()) {
      if (e.isHuman || !e.alive) continue;
      const ex = Math.floor(e.x / cs);
      const ey = Math.floor(e.y / cs);
      expect(Math.hypot(ex - hx, ey - hy)).toBeGreaterThanOrEqual(
        STARTING_BASE_RADIUS_CELLS + BOT_HUMAN_TERRITORY_BUFFER_CELLS,
      );
    }
  });

  it('uses noticeably higher adaptive bot counts, slightly higher fair movement speed, and distinct avatar shapes', () => {
    // Increased adaptive bot counts across compact, medium, large, and Full Egypt arenas
    expect(computeAdaptiveBotCount(4000, '1p', 'governorate')).toBeGreaterThanOrEqual(5);
    expect(computeAdaptiveBotCount(4000, '2p', 'governorate')).toBeGreaterThanOrEqual(4);
    expect(computeAdaptiveBotCount(8500, '1p', 'governorate')).toBeGreaterThanOrEqual(6);
    expect(computeAdaptiveBotCount(15000, '1p', 'full_egypt')).toBeGreaterThanOrEqual(9);
    expect(computeAdaptiveBotCount(15000, '2p', 'full_egypt')).toBeGreaterThanOrEqual(8);

    // Slightly faster fair base speed (> previous 7 cells/sec)
    expect(BASE_SPEED_CELLS_PER_SEC).toBeGreaterThan(7);

    const qalyubiaEngine = createEngine({
      arenaMask: qalyubiaMask,
      mode: '1p',
      difficulty: 'medium',
      humans: [{ slot: 1, name: 'اللاعب', colorId: 'red', shapeId: 'star_badge' }],
      seed: 3141,
    });
    const fullEgyptEngine = createEngine({
      arenaMask: fullEgyptMask,
      mode: '1p',
      difficulty: 'medium',
      humans: [{ slot: 1, name: 'اللاعب', colorId: 'red', shapeId: 'hexagon' }],
      seed: 3142,
    });

    const qBots = qalyubiaEngine.getEntities().filter((e) => !e.isHuman);
    const feBots = fullEgyptEngine.getEntities().filter((e) => !e.isHuman);
    expect(qBots.length).toBeGreaterThanOrEqual(6);
    expect(feBots.length).toBeGreaterThanOrEqual(9);

    // Human keeps selected avatar shape; bots have varied shapes distinct from human
    expect(qalyubiaEngine.getHuman(1)!.shapeId).toBe('star_badge');
    const botShapes = new Set(qBots.map((b) => b.shapeId));
    expect(botShapes.size).toBeGreaterThanOrEqual(4);
    expect(botShapes.has('star_badge')).toBe(false);

    // Fair equal speed for all entities at increased BASE_SPEED_CELLS_PER_SEC
    const expectedSpeedPx = BASE_SPEED_CELLS_PER_SEC * qalyubiaMask.cellSize;
    for (const e of qalyubiaEngine.getEntities()) {
      expect(e.speed).toBeCloseTo(expectedSpeedPx, 5);
    }
  });
});
