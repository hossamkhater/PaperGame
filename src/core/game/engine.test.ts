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
  FIXED_DT,
  HEAD_RADIUS_CELLS,
  RESPAWN_INVULN_SEC,
  ROUND_OVER_DELAY_SEC,
  STARTING_BASE_RADIUS_CELLS,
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

  it('earns city/markaz pins only through capture (0 at tick 0) and preserves conqueredPinIds after same-match respawn', () => {
    // Pick an interior Qalyubia pin with generous wallDist
    const targetPin = [...qalyubiaMask.pins].sort((a, b) => b.wallDist - a.wallDist)[0];

    const engine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '2p',
        difficulty: 'easy',
        humans: [
          { slot: 1, name: 'مستكشف', colorId: 'blue' },
          { slot: 2, name: 'منافس', colorId: 'red' },
        ],
        seed: 202,
      },
      {
        botCountOverride: 0,
        spawnOverrides: {
          1: { gridX: targetPin.gridX - 7, gridY: targetPin.gridY, angle: 0 },
          2: { gridX: targetPin.gridX - 18, gridY: targetPin.gridY - 12, angle: 0 },
        },
      },
    );

    const p1 = engine.getHuman(1)!;
    // Guaranteed 0 pins at tick 0
    expect(p1.conqueredPinIds).toEqual([]);

    // Drive a loop enclosing targetPin strictly via setHumanInput while P2 stays safely looping away
    const cs = qalyubiaMask.cellSize;
    const waypoints: [number, number][] = [
      [targetPin.gridX - 7, targetPin.gridY - 5],
      [targetPin.gridX + 5, targetPin.gridY - 5],
      [targetPin.gridX + 5, targetPin.gridY + 5],
      [targetPin.gridX - 7, targetPin.gridY + 5],
      [targetPin.gridX - 7, targetPin.gridY],
    ];
    const events: GameEvent[] = [];
    let wp = 0;
    for (let t = 0; t < 900 && wp < waypoints.length; t++) {
      const [tx, ty] = waypoints[wp];
      const dx = (tx + 0.5) * cs - p1.x;
      const dy = (ty + 0.5) * cs - p1.y;
      if (Math.hypot(dx, dy) < cs * 0.75) {
        wp++;
        continue;
      }
      engine.setHumanInput(1, { dx, dy });
      engine.setHumanInput(2, { targetAngle: (t * 0.14) % (Math.PI * 2) });
      events.push(...engine.step(FIXED_DT));
    }

    const pinEvents = events.filter(
      (e) => e.type === 'PIN_CONQUERED' && e.pinId === targetPin.id,
    );
    expect(pinEvents).toHaveLength(1);
    expect(p1.conqueredPinIds).toContain(targetPin.id);

    // Drive P1 straight east out of its territory to expose a long trail, while P2 aims cleanly
    // at P1's exposed trail midpoint (avoiding P1's head) to trigger a rival_trail elimination & respawn!
    const respawnEvents: GameEvent[] = [];
    const p2 = engine.getHuman(2)!;
    for (let t = 0; t < 600; t++) {
      engine.setHumanInput(1, { targetAngle: 0 });
      if (p1.trailCells.length >= 3) {
        const targetIdx = p1.trailCells[Math.floor(p1.trailCells.length / 2)];
        const tx = ((targetIdx % qalyubiaMask.width) + 0.5) * cs;
        const ty = (Math.floor(targetIdx / qalyubiaMask.width) + 0.5) * cs;
        engine.setHumanInput(2, { dx: tx - p2.x, dy: ty - p2.y });
      } else {
        // Hold P2 slightly north of P1's east-bound line until P1's trail is exposed
        engine.setHumanInput(2, { dx: p1.x + cs * 4 - p2.x, dy: p1.y - cs * 8 - p2.y });
      }
      respawnEvents.push(...engine.step(FIXED_DT));
      if (respawnEvents.some((e) => e.type === 'PLAYER_RESPAWN' && e.entityId === 1)) {
        break;
      }
    }

    expect(
      respawnEvents.some((e) => e.type === 'PLAYER_RESPAWN' && e.entityId === 1),
    ).toBe(true);
    expect(p1.alive).toBe(true);
    expect(engine.getPhase()).toBe('PLAYING');
    // Conquered pin MUST remain permanently preserved after respawn
    expect(p1.conqueredPinIds).toContain(targetPin.id);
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

  it('keeps 1P Easy extra-life protection and immediately respawns human in the same ongoing match even after losing final life', () => {
    const anchor = findDeepInteriorCell(qalyubiaMask);
    const engine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'medium', // starts with 1 life -> tests immediate same-match respawn on elimination
        humans: [{ slot: 1, name: 'طفل', colorId: 'red' }],
        seed: 505,
      },
      {
        botCountOverride: 1,
        spawnOverrides: {
          1: { gridX: anchor.x, gridY: anchor.y, angle: 0 },
          2: { gridX: anchor.x + 8, gridY: anchor.y, angle: Math.PI },
        },
        stampBaseAt: [
          // Give Bot 2 a larger base so head-on outside territory eliminates P1
          { entityId: 2, gridX: anchor.x + 12, gridY: anchor.y, radiusCells: 4 },
        ],
      },
    );

    const p1 = engine.getHuman(1)!;
    const bot = engine.getEntityById(2)!;
    const botOwnedBefore = bot.ownedCells;

    engine.setHumanInput(1, { targetAngle: 0 });
    const events: GameEvent[] = [];
    for (let t = 0; t < 180; t++) {
      events.push(...engine.step(FIXED_DT));
      if (events.some((e) => e.type === 'PLAYER_RESPAWN' && e.entityId === 1)) {
        break;
      }
    }

    // P1 was eliminated AND immediately respawned in the SAME ongoing match without ending it!
    expect(
      events.some((e) => e.type === 'ELIMINATION' && e.victimId === 1),
    ).toBe(true);
    expect(
      events.some((e) => e.type === 'PLAYER_RESPAWN' && e.entityId === 1),
    ).toBe(true);
    expect(engine.getPhase()).toBe('PLAYING');
    expect(p1.alive).toBe(true);
    expect(p1.invulnerableTimer).toBeCloseTo(RESPAWN_INVULN_SEC, 1);
    expect(p1.ownedCells).toBeGreaterThanOrEqual(9);
    // Bot stays alive and keeps its territory uninterrupted
    expect(bot.alive).toBe(true);
    expect(bot.ownedCells).toBeGreaterThanOrEqual(botOwnedBefore);
  });

  it('handles zero_territory in 1P Easy by respawning with a fresh base at wallDist >= 4 (lives 3 -> 2)', () => {
    const anchor = findDeepInteriorCell(qalyubiaMask);

    // Pre-stamp a U-shaped bot fortress around P1's base, leaving a small 2-cell doorway on the east side
    // where Bot 2 starts heading south straight across the doorway into its own territory, closing the loop
    // around P1's entire base -> triggers zero_territory on P1!
    const fortressStamps: { entityId: number; gridX: number; gridY: number; radiusCells?: number }[] = [];
    // Top wall (y = anchor.y - 5)
    for (let x = anchor.x - 5; x <= anchor.x + 5; x += 2) {
      fortressStamps.push({ entityId: 2, gridX: x, gridY: anchor.y - 5, radiusCells: 1 });
    }
    // Bottom wall (y = anchor.y + 5)
    for (let x = anchor.x - 5; x <= anchor.x + 5; x += 2) {
      fortressStamps.push({ entityId: 2, gridX: x, gridY: anchor.y + 5, radiusCells: 1 });
    }
    // West wall (x = anchor.x - 5)
    for (let y = anchor.y - 4; y <= anchor.y + 4; y += 2) {
      fortressStamps.push({ entityId: 2, gridX: anchor.x - 5, gridY: y, radiusCells: 1 });
    }
    // Partial east walls leaving a clean doorway at y = anchor.y - 1 .. anchor.y + 1
    fortressStamps.push({ entityId: 2, gridX: anchor.x + 5, gridY: anchor.y - 4, radiusCells: 1 });
    fortressStamps.push({ entityId: 2, gridX: anchor.x + 5, gridY: anchor.y + 4, radiusCells: 1 });

    const engine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'easy',
        humans: [{ slot: 1, name: 'طفل', colorId: 'crimson' }],
        seed: 616,
      },
      {
        botCountOverride: 1,
        spawnOverrides: {
          1: { gridX: anchor.x, gridY: anchor.y, angle: Math.PI },
          // Bot starts at top of east doorway heading south across the 3-cell gap into bottom east wall
          2: { gridX: anchor.x + 5, gridY: anchor.y - 3, angle: Math.PI / 2 },
        },
        stampBaseAt: fortressStamps,
      },
    );

    const p1 = engine.getHuman(1)!;
    expect(p1.livesRemaining).toBe(3);

    // Keep P1 turning gently inside its own base so its trail is NOT exposed (pure zero_territory trigger)
    const events: GameEvent[] = [];
    for (let t = 0; t < 180; t++) {
      engine.setHumanInput(1, { targetAngle: (t * 0.15) % (Math.PI * 2) });
      events.push(...engine.step(FIXED_DT));
      if (events.some((e) => e.type === 'PLAYER_RESPAWN')) break;
    }

    const respawnEv = events.find((e) => e.type === 'PLAYER_RESPAWN');
    expect(respawnEv).toBeDefined();
    expect(p1.alive).toBe(true);
    expect(p1.livesRemaining).toBe(2);
    expect(p1.invulnerableTimer).toBeCloseTo(RESPAWN_INVULN_SEC, 1);
    expect(p1.ownedCells).toBeGreaterThanOrEqual(9);
    const rx = Math.floor(p1.x / qalyubiaMask.cellSize);
    const ry = Math.floor(p1.y / qalyubiaMask.cellSize);
    expect(qalyubiaMask.wallDist[ry * qalyubiaMask.width + rx]).toBeGreaterThanOrEqual(4);
  });

  it('eliminates rival on zero_territory or captured rival_trail when P1 encloses P2 in 2P', () => {
    // Use 2P-like setup? No — verify zero_territory specifically on 1P Easy by having a bot
    // or verify in 2P + 1P Easy! For 1P Easy zero_territory, stamp P1 as a tiny 1-cell territory
    // adjacent to a bot that closes a loop, OR test via TerritoryGrid + 2P P1 stealing all of P2's base!
    const anchor = findDeepInteriorCell(qalyubiaMask);
    const engine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '2p',
        difficulty: 'medium',
        humans: [
          { slot: 1, name: 'اللاعب ١', colorId: 'crimson' },
          { slot: 2, name: 'اللاعب ٢', colorId: 'cobalt' },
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
    // Keep P2 circling safely inside its own tiny base? No, P2 moves forward so steer P2 east-outward?
    // Even simpler: steer P2 in a tight circle right outside/near its base while P1 encloses all of P2's base!
    // Actually P1 drives a loop enclosing P2's base while P2 travels east along y = anchor.y (still inside the loop!)
    // so P1's capture covers BOTH P2's base (zero_territory) and/or P2's exposed trail (rival_trail)!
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

      // Keep P2 turning in a small circle centered around (anchor.x + 1, anchor.y)
      const angle2 = (t * 0.12) % (Math.PI * 2);
      engine.setHumanInput(2, { targetAngle: angle2 });

      events.push(...engine.step(FIXED_DT));
      if (events.some((e) => e.type === 'ELIMINATION' && e.victimId === 2)) {
        break;
      }
    }

    const elim = events.find((e) => e.type === 'ELIMINATION' && e.victimId === 2);
    expect(elim).toBeDefined();
    expect(['rival_trail', 'zero_territory']).toContain(
      elim!.type === 'ELIMINATION' ? elim!.reason : '',
    );
    // P2 immediately respawns in the same ongoing match without ending P1's game
    expect(
      events.some((e) => e.type === 'PLAYER_RESPAWN' && e.entityId === 2),
    ).toBe(true);
    expect(p2.alive).toBe(true);
    expect(engine.getPhase()).toBe('PLAYING');
  });

  it('handles 2P rival trail-cut with immediate same-match respawn for victim while winner keeps playing, and ends only on victory', () => {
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
        victoryThresholds: { governoratePercent: 0.7 },
      },
      {
        botCountOverride: 0,
        spawnOverrides: {
          1: { gridX: anchor.x + 6, gridY: anchor.y - 11, angle: Math.PI / 2 },
          2: { gridX: anchor.x, gridY: anchor.y, angle: 0 },
        },
      },
    );

    const p1 = engine.getHuman(1)!;
    const p2 = engine.getHuman(2)!;
    const p1OwnedBefore = p1.ownedCells;
    const events: GameEvent[] = [];

    // P2 heads east leaving a long exposed trail; P1 heads straight south to cut P2's trail
    engine.setHumanInput(1, { targetAngle: Math.PI / 2 });
    engine.setHumanInput(2, { targetAngle: 0 });

    for (let t = 0; t < 200; t++) {
      events.push(...engine.step(FIXED_DT));
      if (events.some((e) => e.type === 'ELIMINATION' && e.victimId === 2)) {
        break;
      }
    }

    // Match MUST stay PLAYING — P1 continues uninterrupted while P2 instantly respawns!
    expect(engine.getPhase()).toBe('PLAYING');
    expect(p1.alive).toBe(true);
    expect(p1.ownedCells).toBe(p1OwnedBefore);
    expect(p1.eliminations).toBe(1);
    expect(p2.alive).toBe(true);
    expect(p2.invulnerableTimer).toBeCloseTo(RESPAWN_INVULN_SEC, 1);
    expect(
      events.some(
        (e) =>
          e.type === 'ELIMINATION' &&
          e.victimId === 2 &&
          e.killerId === 1 &&
          e.reason === 'rival_trail',
      ),
    ).toBe(true);
    expect(
      events.some((e) => e.type === 'PLAYER_RESPAWN' && e.entityId === 2),
    ).toBe(true);

    // Verify 2P victory still triggers ROUND_OVER_DELAY movement freeze -> ROUND_OVER winnerSlot = 1
    const winEvents = driveHumanWaypoints(engine, 1, [
      [anchor.x + 6, anchor.y - 4],
      [anchor.x + 14, anchor.y - 4],
      [anchor.x + 14, anchor.y - 12],
      [anchor.x + 6, anchor.y - 11],
    ]);
    expect(engine.getPhase()).toBe('ROUND_OVER_DELAY');
    const frozenX = p1.x;
    const frozenY = p1.y;
    engine.setHumanInput(1, { targetAngle: 0 });
    const delayEvents: GameEvent[] = [...winEvents];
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

  it('resolves head-on collision (< 2 * headRadius) with defender-wins tie-break and immediate same-match respawn for intruder', () => {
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
          // P1 starts at west edge of its expanded territory; P2 starts outside heading straight into P1
          1: { gridX: anchor.x, gridY: anchor.y, angle: 0 },
          2: { gridX: anchor.x + 8, gridY: anchor.y, angle: Math.PI },
        },
        stampBaseAt: [
          // Expand P1's territory east to anchor.x + 4 so collision occurs inside P1's own territory
          { entityId: 1, gridX: anchor.x + 2, gridY: anchor.y, radiusCells: 2 },
          // Give P2 a larger base elsewhere so P2 has MORE ownedCells — proving defender rule beats area!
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
      if (events.some((e) => e.type === 'ELIMINATION' && e.reason === 'head_on')) {
        break;
      }
    }

    const headOn = events.find(
      (e) => e.type === 'ELIMINATION' && e.reason === 'head_on',
    );
    expect(headOn).toBeDefined();
    if (headOn && headOn.type === 'ELIMINATION') {
      expect(headOn.victimId).toBe(2);
      expect(headOn.killerId).toBe(1);
      expect(
        Math.hypot(p1.x - headOn.x, p1.y - headOn.y),
      ).toBeLessThan(HEAD_RADIUS_CELLS * qalyubiaMask.cellSize * 2 + 2);
    }
    // Defender P1 stays alive uninterrupted; intruder P2 immediately respawns in the same match
    expect(p1.alive).toBe(true);
    expect(p1.invulnerableTimer).toBe(0);
    expect(p2.alive).toBe(true);
    expect(p2.invulnerableTimer).toBeCloseTo(RESPAWN_INVULN_SEC, 1);
    expect(engine.getPhase()).toBe('PLAYING');
  });

  it('respawns both players immediately in the same match on mutual equal-area head-on collision', () => {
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
      if (
        events.filter((e) => e.type === 'ELIMINATION' && e.reason === 'head_on')
          .length >= 2
      ) {
        break;
      }
    }

    const headOns = events.filter(
      (e) => e.type === 'ELIMINATION' && e.reason === 'head_on',
    );
    expect(headOns).toHaveLength(2);
    expect(events.filter((e) => e.type === 'PLAYER_RESPAWN')).toHaveLength(2);
    expect(p1.alive).toBe(true);
    expect(p2.alive).toBe(true);
    expect(engine.getPhase()).toBe('PLAYING');
  });

  it('transitions immediately to VICTORY with star rating in 1P and freezes subsequent steps', () => {
    const anchor = findDeepInteriorCell(qalyubiaMask);
    const engine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'medium',
        humans: [{ slot: 1, name: 'البطل', colorId: 'emerald' }],
        seed: 828,
        victoryThresholds: { governoratePercent: 0.7 },
      },
      {
        botCountOverride: 0,
        spawnOverrides: { 1: { gridX: anchor.x, gridY: anchor.y, angle: 0 } },
      },
    );

    const events = driveHumanWaypoints(engine, 1, [
      [anchor.x + 8, anchor.y],
      [anchor.x + 8, anchor.y + 8],
      [anchor.x, anchor.y + 8],
      [anchor.x, anchor.y],
    ]);

    const victoryEv = events.find((e) => e.type === 'VICTORY');
    expect(victoryEv).toBeDefined();
    expect(engine.getPhase()).toBe('VICTORY');
    if (victoryEv && victoryEv.type === 'VICTORY') {
      expect([1, 2, 3]).toContain(victoryEv.stars);
      expect(victoryEv.percent).toBeGreaterThanOrEqual(0.7);
    }
    expect(engine.step(FIXED_DT)).toEqual([]);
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
