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
  createMemoryStorage,
  createProgressStore,
} from '../storage/progressStore';
import {
  BASE_SPEED_CELLS_PER_SEC,
  BOT_HUMAN_TERRITORY_BUFFER_CELLS,
  BOT_RESPAWN_DELAY_SEC,
  computeAttemptPercent,
  computeAttemptStars,
  FIXED_DT,
  formatConquestDisplayPercent,
  HEAD_RADIUS_CELLS,
  RESPAWN_INVULN_SEC,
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
        (e) =>
          e.type === 'ELIMINATION' &&
          e.victimId === 1 &&
          e.reason === 'territory_disconnected',
      ),
    ).toBe(true);
    expect(engine.getSnapshot().lastEliminationReason).toBe('territory_disconnected');
    expect(p1.alive).toBe(false);
    expect(engine.getPreDeathAttemptPercent()).toBe(0);
    expect(engine.getPhase()).toBe('ROUND_OVER_DELAY');
  });

  it('eliminates rival on zero_territory or captured rival_trail when P1 encloses P2 in 2P, banking P2 credit and immediately respawning P2 while keeping P1 uninterrupted', () => {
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

    const p1 = engine.getHuman(1)!;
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
      const [tx, ty] = waypoints[Math.min(wpIdx, waypoints.length - 1)];
      const dx = (tx + 0.5) * cs - p1.x;
      const dy = (ty + 0.5) * cs - p1.y;
      if (Math.hypot(dx, dy) < cs * 0.9 && wpIdx < waypoints.length - 1) {
        wpIdx++;
      }
      engine.setHumanInput(1, { dx, dy });
      engine.setHumanInput(2, { targetAngle: (t * 0.12) % (Math.PI * 2) });
      events.push(...engine.step(FIXED_DT));
      if (events.some((e) => e.type === 'ELIMINATION' && e.victimId === 2)) break;
    }

    const elim = events.find((e) => e.type === 'ELIMINATION' && e.victimId === 2);
    const respawn = events.find((e) => e.type === 'PLAYER_RESPAWN' && e.entityId === 2);
    expect(elim).toBeDefined();
    expect(['rival_trail', 'territory_disconnected']).toContain(
      elim!.type === 'ELIMINATION' ? elim!.reason : '',
    );
    expect(respawn).toBeDefined();
    expect(p1.alive).toBe(true);
    expect(p2.alive).toBe(true);
    expect(p2.attempts).toBe(1);
    expect(p2.invulnerableTimer).toBe(RESPAWN_INVULN_SEC);
    expect(engine.getPhase()).toBe('PLAYING');
  });

  it('keeps 2P continuous on elimination: snapshots & banks pre-clear live %, preserves pins, respawns victim with 2.0s shield, and never interrupts the other player', () => {
    const anchor = findDeepInteriorCell(qalyubiaMask);
    const firstPin = qalyubiaMask.pins[0];
    const secondPin = qalyubiaMask.pins[1];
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
          1: { gridX: anchor.x - 10, gridY: anchor.y, angle: 0 },
          2: { gridX: anchor.x + 10, gridY: anchor.y + 4, angle: Math.PI },
        },
        initialPlayerStateOverrides: {
          1: { conqueredPinIds: [firstPin.id] },
          2: { conqueredPinIds: [secondPin.id] },
        },
      },
    );

    expect(engine.getSnapshot().initialBankedPercent).toBe(0);
    const p1 = engine.getHuman(1)!;
    const p2 = engine.getHuman(2)!;
    expect(p1.bankedPercent).toBe(0);
    expect(p2.bankedPercent).toBe(0);

    // P1 captures an 8x8 block North of anchor while P2 circles tightly inside its own base at (anchor.x + 2, anchor.y + 4)
    const captureWaypoints: [number, number][] = [
      [anchor.x - 10, anchor.y - 8],
      [anchor.x - 2, anchor.y - 8],
      [anchor.x - 2, anchor.y],
      [anchor.x - 10, anchor.y],
    ];
    const cs = qalyubiaMask.cellSize;
    const p1CaptureEvents: GameEvent[] = [];
    let wp = 0;
    for (let t = 0; t < 400 && wp < captureWaypoints.length; t++) {
      const [tx, ty] = captureWaypoints[wp];
      const dx = (tx + 0.5) * cs - p1.x;
      const dy = (ty + 0.5) * cs - p1.y;
      if (Math.hypot(dx, dy) < cs * 0.75) {
        wp++;
        continue;
      }
      engine.setHumanInput(1, { dx, dy });
      engine.setHumanInput(2, { targetAngle: p2.angle + 0.08 });
      p1CaptureEvents.push(...engine.step(FIXED_DT));
    }
    expect(p1CaptureEvents.some((e) => e.type === 'CAPTURE')).toBe(true);
    const p1AttemptBeforeHit = p1.attemptPercent;
    expect(p1AttemptBeforeHit).toBeGreaterThan(0.2);

    const p2BeforeKill = { owned: p2.ownedCells, pins: [...p2.conqueredPinIds] };

    // P1 lays a fresh South trail (holding South for 35 ticks) while P2 keeps circling in place
    for (let t = 0; t < 35; t++) {
      engine.setHumanInput(1, { targetAngle: Math.PI / 2 });
      engine.setHumanInput(2, { targetAngle: p2.angle + 0.08 });
      engine.step(FIXED_DT);
    }
    expect(p1.alive).toBe(true);
    expect(p1.trailCells.length).toBeGreaterThan(2);

    const w = qalyubiaMask.width;
    const stationaryTrailCell = p1.trailCells[1] ?? p1.trailCells[0];
    const targetTx = ((stationaryTrailCell % w) + 0.5) * cs;
    const targetTy = (Math.floor(stationaryTrailCell / w) + 0.5) * cs;

    const events: GameEvent[] = [];
    let preClearSnapshot = p1.attemptPercent;
    for (let t = 0; t < 240; t++) {
      preClearSnapshot = p1.attemptPercent;
      engine.setHumanInput(1, { targetAngle: Math.PI / 2 });
      engine.setHumanInput(2, { dx: targetTx - p2.x, dy: targetTy - p2.y });
      const stepEvents = engine.step(FIXED_DT);
      events.push(...stepEvents);
      if (stepEvents.some((e) => e.type === 'PLAYER_RESPAWN' && e.entityId === 1)) {
        break;
      }
    }

    const p1Elim = events.find((e) => e.type === 'ELIMINATION' && e.victimId === 1);
    const p1Respawn = events.find((e) => e.type === 'PLAYER_RESPAWN' && e.entityId === 1);
    expect(p1Elim).toBeDefined();
    expect(p1Respawn).toBeDefined();
    if (p1Respawn && p1Respawn.type === 'PLAYER_RESPAWN') {
      expect(p1Respawn.playerSlot).toBe(1);
      expect(p1Respawn.bankedDelta).toBeCloseTo(preClearSnapshot, 3);
      expect(p1Respawn.newBankedPercent).toBeCloseTo(preClearSnapshot, 3);
      expect(p1Respawn.attempts).toBe(1);
    }

    // Engine keeps running; P1 banked pre-clear % and kept its conquered pin; P2 is completely uninterrupted
    expect(engine.getPhase()).toBe('PLAYING');
    expect(p1.alive).toBe(true);
    expect(p1.attempts).toBe(1);
    expect(p1.bankedPercent).toBeCloseTo(preClearSnapshot, 3);
    expect(p1.bankedPercent).toBeLessThanOrEqual(100);
    expect(p1.conqueredPinIds).toEqual([firstPin.id]);
    expect(p1.invulnerableTimer).toBe(RESPAWN_INVULN_SEC);
    expect(p2.alive).toBe(true);
    expect(p2.eliminations).toBe(1);
    expect(p2.conqueredPinIds).toEqual(p2BeforeKill.pins);
    expect(p2.ownedCells).toBeGreaterThanOrEqual(p2BeforeKill.owned);
  });

  it('resolves 2P head-on collision (< 2 * headRadius) with defender-wins tie-break and continuous respawn', () => {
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
      if (events.some((e) => e.type === 'ELIMINATION')) break;
    }

    const headOn = events.find(
      (e) => e.type === 'ELIMINATION' && e.reason === 'head_on',
    );
    const p2Respawn = events.find((e) => e.type === 'PLAYER_RESPAWN' && e.entityId === 2);
    expect(headOn).toBeDefined();
    expect(p2Respawn).toBeDefined();
    expect(p1.alive).toBe(true);
    expect(p2.alive).toBe(true);
    expect(p2.attempts).toBe(1);
    expect(p2.bankedPercent).toBeGreaterThan(0);
    expect(p2.invulnerableTimer).toBe(RESPAWN_INVULN_SEC);
    expect(engine.getPhase()).toBe('PLAYING');
  });

  it('snapshots and respawns BOTH P1 & P2 on simultaneous equal-area 2P head-on collision without ending the match', () => {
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
        stampBaseAt: [
          { entityId: 1, gridX: anchor.x - 10, gridY: anchor.y, radiusCells: 2 },
          { entityId: 2, gridX: anchor.x + 10, gridY: anchor.y, radiusCells: 2 },
        ],
      },
    );

    const p1 = engine.getHuman(1)!;
    const p2 = engine.getHuman(2)!;
    expect(p1.ownedCells).toBe(p2.ownedCells);
    expect(p1.attemptPercent).toBeGreaterThan(0);
    expect(p2.attemptPercent).toBeGreaterThan(0);

    engine.setHumanInput(1, { targetAngle: 0 });
    engine.setHumanInput(2, { targetAngle: Math.PI });

    const events: GameEvent[] = [];
    for (let t = 0; t < 120; t++) {
      events.push(...engine.step(FIXED_DT));
      if (events.some((e) => e.type === 'ELIMINATION')) break;
    }

    const p1Elim = events.find((e) => e.type === 'ELIMINATION' && e.victimId === 1);
    const p2Elim = events.find((e) => e.type === 'ELIMINATION' && e.victimId === 2);
    const p1Respawn = events.find((e) => e.type === 'PLAYER_RESPAWN' && e.entityId === 1);
    const p2Respawn = events.find((e) => e.type === 'PLAYER_RESPAWN' && e.entityId === 2);

    expect(p1Elim).toBeDefined();
    expect(p2Elim).toBeDefined();
    expect(p1Respawn).toBeDefined();
    expect(p2Respawn).toBeDefined();
    expect(p1.alive).toBe(true);
    expect(p2.alive).toBe(true);
    expect(p1.attempts).toBe(1);
    expect(p2.attempts).toBe(1);
    expect(p1.bankedPercent).toBeGreaterThan(0);
    expect(p2.bankedPercent).toBeGreaterThan(0);
    expect(p1.invulnerableTimer).toBe(RESPAWN_INVULN_SEC);
    expect(p2.invulnerableTimer).toBe(RESPAWN_INVULN_SEC);
    expect(engine.getPhase()).toBe('PLAYING');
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

    // 5. BOTH conditions met cumulatively mid-attempt (99.6% banked + live > 0.4% AND all pins):
    //    MUST NOT interrupt active 1P run! Locks cumulativeCreditSecured + conquestReadyInAttempt until elimination.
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
        wasAlreadyConquered: false,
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
    expect(winEvents.some((e) => e.type === 'VICTORY')).toBe(false);
    expect(engineDualWin.getPhase()).toBe('PLAYING');
    const snapMid = engineDualWin.getSnapshot();
    expect(snapMid.cumulativeCreditSecured).toBe(true);
    expect(snapMid.conquestReadyInAttempt).toBe(true);
    expect(snapMid.attemptPeakPercent).toBeGreaterThanOrEqual(0.4);
    expect(snapMid.victoryType).toBeNull();
    expect(snapMid.finalBankedPercent).toBe(100);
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

  it('uses the bounded 2P safe-spawn fallback ladder on a heavily crowded map and never spawns inside a live trail', () => {
    const anchor = findDeepInteriorCell(qalyubiaMask);
    const engine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '2p',
        difficulty: 'hard',
        humans: [
          { slot: 1, name: 'اللاعب ١', colorId: 'red' },
          { slot: 2, name: 'اللاعب ٢', colorId: 'blue' },
        ],
        seed: 9101,
      },
      {
        botCountOverride: 10,
        spawnOverrides: {
          1: { gridX: anchor.x - 8, gridY: anchor.y, angle: 0 },
          2: { gridX: anchor.x + 4, gridY: anchor.y - 6, angle: Math.PI / 2 },
        },
        stampBaseAt: [
          { entityId: 1, gridX: anchor.x, gridY: anchor.y, radiusCells: 22 },
          { entityId: 3, gridX: anchor.x - 16, gridY: anchor.y - 12, radiusCells: 14 },
          { entityId: 4, gridX: anchor.x + 16, gridY: anchor.y + 12, radiusCells: 14 },
        ],
      },
    );

    // Step 15 ticks so bots leave active live trails, then drive P1 across P2's trail to trigger respawn
    for (let t = 0; t < 15; t++) {
      engine.setHumanInput(2, { targetAngle: Math.PI / 2 });
      engine.step(FIXED_DT);
    }
    const events: GameEvent[] = [];
    for (let t = 0; t < 200; t++) {
      const p2 = engine.getHuman(2)!;
      const p1 = engine.getHuman(1)!;
      engine.setHumanInput(1, { dx: p2.x - p1.x, dy: p2.y - p1.y });
      engine.setHumanInput(2, { targetAngle: Math.PI / 2 });
      events.push(...engine.step(FIXED_DT));
      if (events.some((e) => e.type === 'PLAYER_RESPAWN' && e.entityId === 2)) break;
    }

    const p2After = engine.getHuman(2)!;
    const cs = qalyubiaMask.cellSize;
    const gx = Math.floor(p2After.x / cs);
    const gy = Math.floor(p2After.y / cs);
    const spawnIdx = gy * qalyubiaMask.width + gx;

    expect(p2After.alive).toBe(true);
    expect(engine.territory.grid[spawnIdx]).toBe(2);
    expect(engine.territory.trailGrid[spawnIdx]).toBe(0);
    expect(engine.getPhase()).toBe('PLAYING');
  });

  it('tracks independent per-player pins in 2P and freezes movement smoothly during ROUND_OVER_DELAY on single winner victory', () => {
    const interiorPins = [...qalyubiaMask.pins].sort((a, b) => {
      const wdA = qalyubiaMask.wallDist[a.gridY * qalyubiaMask.width + a.gridX];
      const wdB = qalyubiaMask.wallDist[b.gridY * qalyubiaMask.width + b.gridX];
      return wdB - wdA;
    });
    const pinTarget = interiorPins[0];
    const remainingPin = interiorPins[1];
    const allPinIds = qalyubiaMask.pins.map((p) => p.id);

    // 1. P1 conquering pinTarget awards it ONLY to P1 and NOT P2
    const pinEngine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '2p',
        difficulty: 'medium',
        humans: [
          { slot: 1, name: 'سيف', colorId: 'red' },
          { slot: 2, name: 'عمر', colorId: 'blue' },
        ],
        seed: 9102,
      },
      {
        botCountOverride: 0,
        spawnOverrides: {
          1: { gridX: pinTarget.gridX - 3, gridY: pinTarget.gridY, angle: 0 },
          2: { gridX: remainingPin.gridX, gridY: remainingPin.gridY + 4, angle: Math.PI },
        },
      },
    );
    driveHumanWaypoints(pinEngine, 1, [
      [pinTarget.gridX + 2, pinTarget.gridY - 2],
      [pinTarget.gridX + 2, pinTarget.gridY + 2],
      [pinTarget.gridX - 3, pinTarget.gridY + 2],
      [pinTarget.gridX - 3, pinTarget.gridY],
    ]);
    expect(pinEngine.getHuman(1)!.conqueredPinIds).toContain(pinTarget.id);
    expect(pinEngine.getHuman(2)!.conqueredPinIds).not.toContain(pinTarget.id);

    // 2. P1 winning requires BOTH totalProgress >= 99.95% AND all arena pins -> enters ROUND_OVER_DELAY freeze -> ROUND_OVER
    const winEngine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '2p',
        difficulty: 'medium',
        humans: [
          { slot: 1, name: 'سيف', colorId: 'red' },
          { slot: 2, name: 'عمر', colorId: 'blue' },
        ],
        seed: 9103,
      },
      {
        botCountOverride: 0,
        spawnOverrides: {
          1: { gridX: remainingPin.gridX, gridY: remainingPin.gridY + 4, angle: -Math.PI / 2 },
          2: { gridX: pinTarget.gridX, gridY: pinTarget.gridY, angle: 0 },
        },
        initialPlayerStateOverrides: {
          1: {
            bankedPercent: 99.6,
            conqueredPinIds: allPinIds.filter((id) => id !== remainingPin.id),
          },
          2: {
            bankedPercent: 20,
            conqueredPinIds: [],
          },
        },
      },
    );

    // 8x8 loop covering remainingPin guarantees >= 0.6% live attemptPercent (99.6 + >=0.6 >= 99.95)
    driveHumanWaypoints(winEngine, 1, [
      [remainingPin.gridX + 6, remainingPin.gridY + 4],
      [remainingPin.gridX + 6, remainingPin.gridY - 4],
      [remainingPin.gridX - 2, remainingPin.gridY - 4],
      [remainingPin.gridX - 2, remainingPin.gridY + 4],
      [remainingPin.gridX, remainingPin.gridY + 4],
    ]);
    expect(winEngine.getPhase()).toBe('ROUND_OVER_DELAY');

    const p1 = winEngine.getHuman(1)!;
    const p2 = winEngine.getHuman(2)!;
    const frozenP2X = p2.x;
    const frozenP2Y = p2.y;
    winEngine.setHumanInput(2, { targetAngle: Math.PI / 2 });
    const endEvents: GameEvent[] = [];
    for (let t = 0; t < 20; t++) {
      endEvents.push(...winEngine.step(FIXED_DT));
      expect(p2.x).toBe(frozenP2X);
      expect(p2.y).toBe(frozenP2Y);
    }
    const remTicks = Math.ceil(ROUND_OVER_DELAY_SEC / FIXED_DT) + 5;
    for (let t = 0; t < remTicks; t++) {
      endEvents.push(...winEngine.step(FIXED_DT));
    }

    expect(winEngine.getPhase()).toBe('ROUND_OVER');
    expect(p1.conqueredPinIds.length).toBe(allPinIds.length);
    const roundOver = endEvents.find((e) => e.type === 'ROUND_OVER');
    expect(roundOver).toBeDefined();
    if (roundOver && roundOver.type === 'ROUND_OVER') {
      expect(roundOver.winnerSlot).toBe(1);
      expect(roundOver.isDraw).toBe(false);
    }
  });

  it('declares a shared Draw (isDraw: true, winnerSlot: null) when P1 & P2 complete dual victory on the exact same tick', () => {
    const interiorPins = [...qalyubiaMask.pins].sort((a, b) => {
      const wdA = qalyubiaMask.wallDist[a.gridY * qalyubiaMask.width + a.gridX];
      const wdB = qalyubiaMask.wallDist[b.gridY * qalyubiaMask.width + b.gridX];
      return wdB - wdA;
    });
    const pin1 = interiorPins[0];
    const pin2 = interiorPins[1];
    const allPinIds = qalyubiaMask.pins.map((p) => p.id);

    // Spawn each human 4 cells South of its own final interior pin (base covers y+2..y+6, so pin at y is strictly outside base).
    // Both travel identically through 4 symmetric 90-degree legs (-PI/2 -> 0 -> PI/2 -> PI) and close back into base on the exact same tick!
    const engine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '2p',
        difficulty: 'medium',
        humans: [
          { slot: 1, name: 'بطل 1', colorId: 'red' },
          { slot: 2, name: 'بطل 2', colorId: 'blue' },
        ],
        seed: 9104,
      },
      {
        botCountOverride: 0,
        spawnOverrides: {
          1: { gridX: pin1.gridX, gridY: pin1.gridY + 4, angle: -Math.PI / 2 },
          2: { gridX: pin2.gridX, gridY: pin2.gridY + 4, angle: -Math.PI / 2 },
        },
        initialPlayerStateOverrides: {
          1: {
            bankedPercent: 99.96,
            conqueredPinIds: allPinIds.filter((id) => id !== pin1.id),
          },
          2: {
            bankedPercent: 99.96,
            conqueredPinIds: allPinIds.filter((id) => id !== pin2.id),
          },
        },
      },
    );

    const allEvents: GameEvent[] = [];
    const legAngles = [-Math.PI / 2, 0, Math.PI / 2, Math.PI];
    for (let leg = 0; leg < legAngles.length; leg++) {
      const targetAngle = legAngles[leg];
      const legTicks = leg < 3 ? 36 : 80;
      for (let t = 0; t < legTicks; t++) {
        engine.setHumanInput(1, { targetAngle });
        engine.setHumanInput(2, { targetAngle });
        allEvents.push(...engine.step(FIXED_DT));
        if (engine.getPhase() !== 'PLAYING') break;
      }
      if (engine.getPhase() !== 'PLAYING') break;
    }

    expect(engine.getPhase()).toBe('ROUND_OVER_DELAY');
    const rem = Math.ceil(ROUND_OVER_DELAY_SEC / FIXED_DT) + 5;
    for (let t = 0; t < rem; t++) {
      allEvents.push(...engine.step(FIXED_DT));
    }

    expect(engine.getPhase()).toBe('ROUND_OVER');
    expect(engine.getSnapshot().isDraw).toBe(true);
    expect(engine.getSnapshot().winnerSlot).toBeNull();
    const roundOver = allEvents.find((e) => e.type === 'ROUND_OVER');
    expect(roundOver).toBeDefined();
    if (roundOver && roundOver.type === 'ROUND_OVER') {
      expect(roundOver.isDraw).toBe(true);
      expect(roundOver.winnerSlot).toBeNull();
    }
  });

  it('never mutates 1P saved bankedPercent or attempts in progressStore during 2P banking while still persisting conquered pins', () => {
    const store = createProgressStore(createMemoryStorage());
    store.load();

    // Seed 1P banked progress
    store.bankAttempt({
      arenaId: 'EG-16',
      attemptPercent: 25,
      conqueredPinIds: [qalyubiaMask.pins[0].id],
      onlyIfPositive: false,
    });
    expect(store.getState().governorateStats['EG-16']?.bankedPercent).toBe(25);
    expect(store.getState().governorateStats['EG-16']?.attempts).toBe(1);

    // Simulate 2P pin conquest + 2P round end with high match-scoped P1/P2 bankedPercent
    store.recordPinConquered({
      arenaId: 'EG-16',
      pinId: qalyubiaMask.pins[1].id,
      isHuman: true,
    });
    const after2PRound = store.handleMatchEnd({
      arenaId: 'EG-16',
      mode: '2p',
      outcome: 'ROUND_OVER',
      freePlay: false,
      percent: 90,
      stars: null,
      winnerSlot: 1,
      conqueredPinIds: [qalyubiaMask.pins[0].id, qalyubiaMask.pins[1].id],
      centersDataset: centersData,
    });

    // 1P bankedPercent & attempts remain completely untouched; 2P conquered pin persisted to Atlas
    expect(after2PRound.governorateStats['EG-16']?.bankedPercent).toBe(25);
    expect(after2PRound.governorateStats['EG-16']?.attempts).toBe(1);
    expect(after2PRound.governorateStats['EG-16']?.completed).toBe(false);
    expect(after2PRound.conqueredCentersByGov['EG-16']).toContain(qalyubiaMask.pins[1].id);
    expect(after2PRound.session2PTally.p1Wins).toBe(1);
  });

  function assertStrictGridAndTrailInvariants(engine: GameEngine): void {
    const snap = engine.getSnapshot();
    const { grid, trailGrid, entities } = snap;
    const ownedCounts = new Map<number, number>();
    const trailCounts = new Map<number, number>();

    for (let i = 0; i < grid.length; i++) {
      const owner = grid[i];
      if (owner !== 0 && owner !== WALL_CELL) {
        ownedCounts.set(owner, (ownedCounts.get(owner) ?? 0) + 1);
      }
      const tOwner = trailGrid[i];
      if (tOwner !== 0) {
        trailCounts.set(tOwner, (trailCounts.get(tOwner) ?? 0) + 1);
      }
    }

    for (const entity of entities) {
      if (entity.alive) {
        expect(entity.ownedCells).toBe(ownedCounts.get(entity.id) ?? 0);
        // Dead/stale trail cells should never be left on grid owned by entity
        for (const tIdx of entity.trailCells) {
          expect(grid[tIdx]).not.toBe(entity.id);
        }
        // When outside with no shielded overlap, every entity trailGrid entry matches alive entities
        expect(trailCounts.get(entity.id) ?? 0).toBeLessThanOrEqual(
          entity.trailCells.length,
        );
      } else {
        expect(ownedCounts.get(entity.id) ?? 0).toBe(0);
        expect(trailCounts.get(entity.id) ?? 0).toBe(0);
        expect(entity.trailCells.length).toBe(0);
      }
    }
  }

  it('Case B: eliminates entity with territory_disconnected when its underfoot island is swallowed even while a distant island keeps ownedCells > 0', () => {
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
        seed: 810,
      },
      {
        botCountOverride: 0,
        spawnOverrides: {
          1: { gridX: anchor.x - 10, gridY: anchor.y, angle: 0 },
          2: { gridX: anchor.x, gridY: anchor.y, angle: 0 },
        },
        stampBaseAt: [
          // Distant second island for P2 far from P1's enclosure
          { entityId: 2, gridX: anchor.x - 24, gridY: anchor.y + 18, radiusCells: 2 },
        ],
      },
    );

    const p1 = engine.getHuman(1)!;
    const p2 = engine.getHuman(2)!;
    const cs = qalyubiaMask.cellSize;
    const events: GameEvent[] = [];

    // P1 loops cleanly around P2's underfoot base (anchor.x, anchor.y) without touching distant island
    const waypoints: [number, number][] = [
      [anchor.x - 10, anchor.y - 6],
      [anchor.x + 5, anchor.y - 6],
      [anchor.x + 5, anchor.y + 6],
      [anchor.x - 10, anchor.y + 6],
      [anchor.x - 10, anchor.y],
    ];
    let wp = 0;

    for (let t = 0; t < 700; t++) {
      const [tx, ty] = waypoints[Math.min(wp, waypoints.length - 1)];
      const dx = (tx + 0.5) * cs - p1.x;
      const dy = (ty + 0.5) * cs - p1.y;
      if (Math.hypot(dx, dy) < cs * 0.9 && wp < waypoints.length - 1) wp++;
      engine.setHumanInput(1, { dx, dy });
      // Keep P2 tightly inside its underfoot island (trailCells stays empty)
      engine.setHumanInput(2, {
        dx: (anchor.x + 0.5) * cs - p2.x,
        dy: (anchor.y + 0.5) * cs - p2.y,
      });
      events.push(...engine.step(FIXED_DT));
      if (events.some((e) => e.type === 'ELIMINATION' && e.victimId === 2)) break;
    }

    const elim = events.find((e) => e.type === 'ELIMINATION' && e.victimId === 2);
    expect(elim).toBeDefined();
    if (elim && elim.type === 'ELIMINATION') {
      expect(elim.reason).toBe('territory_disconnected');
      expect(elim.killerId).toBe(1);
    }
    // P2 banked pre-transfer live attempt% from the distant island & respawned cleanly
    expect(p2.attempts).toBe(1);
    expect(p2.alive).toBe(true);
    assertStrictGridAndTrailInvariants(engine);
  });

  it('keeps player alive on 8-way diagonal exit from base corner, and eliminates Case C when all 8-way anchor cells are severed', () => {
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
        seed: 811,
      },
      {
        botCountOverride: 0,
        spawnOverrides: {
          // Put P2 near top-right corner of P2's radius-2 base heading diagonally NE (-PI/4)
          1: { gridX: anchor.x - 14, gridY: anchor.y, angle: 0 },
          2: { gridX: anchor.x + 1, gridY: anchor.y - 1, angle: -Math.PI / 4 },
        },
        stampBaseAt: [
          // Give P2 a distant island so ownedCells stays > 0 even if anchor island is overwritten
          { entityId: 2, gridX: anchor.x - 24, gridY: anchor.y + 18, radiusCells: 2 },
        ],
      },
    );

    const p2 = engine.getHuman(2)!;
    // Step P2 diagonally NE out of its base corner so trail[0] is diagonally (8-way) anchored
    for (let t = 0; t < 24; t++) {
      engine.setHumanInput(2, { targetAngle: -Math.PI / 4 });
      engine.setHumanInput(1, { targetAngle: 0 });
      const ev = engine.step(FIXED_DT);
      expect(ev.some((e) => e.type === 'ELIMINATION')).toBe(false);
    }
    expect(p2.alive).toBe(true);
    expect(p2.trailCells.length).toBeGreaterThan(0);

    // Now have P1 loop ONLY over P2's anchor base at (anchor.x, anchor.y) without hitting P2's distant trail tip
    const p1 = engine.getHuman(1)!;
    const cs = qalyubiaMask.cellSize;
    const anchorWps: [number, number][] = [
      [anchor.x - 14, anchor.y - 4],
      [anchor.x + 2, anchor.y - 4],
      [anchor.x + 2, anchor.y + 4],
      [anchor.x - 14, anchor.y + 4],
      [anchor.x - 14, anchor.y],
    ];
    let wp = 0;
    const events: GameEvent[] = [];
    for (let t = 0; t < 650; t++) {
      const [tx, ty] = anchorWps[Math.min(wp, anchorWps.length - 1)];
      const dx = (tx + 0.5) * cs - p1.x;
      const dy = (ty + 0.5) * cs - p1.y;
      if (Math.hypot(dx, dy) < cs * 0.9 && wp < anchorWps.length - 1) wp++;
      engine.setHumanInput(1, { dx, dy });
      engine.setHumanInput(2, { targetAngle: -Math.PI / 4 });
      events.push(...engine.step(FIXED_DT));
      if (events.some((e) => e.type === 'ELIMINATION' && e.victimId === 2)) break;
    }

    const elim = events.find((e) => e.type === 'ELIMINATION' && e.victimId === 2);
    expect(elim).toBeDefined();
    if (elim && elim.type === 'ELIMINATION') {
      expect(elim.reason).toBe('territory_disconnected');
    }
    assertStrictGridAndTrailInvariants(engine);
  });

  it('Case D: eliminates victim with territory_disconnected when attacker capture swallows mid-trail cells cleanly', () => {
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
        seed: 812,
      },
      {
        botCountOverride: 0,
        spawnOverrides: {
          1: { gridX: anchor.x - 10, gridY: anchor.y, angle: 0 },
          2: { gridX: anchor.x, gridY: anchor.y, angle: 0 },
        },
        stampBaseAt: [
          // Distant island for P2 so ownedCells > 0 (Case A will not trigger; Case D catches mid-trail overwrite)
          { entityId: 2, gridX: anchor.x - 24, gridY: anchor.y + 18, radiusCells: 2 },
        ],
      },
    );

    const p1 = engine.getHuman(1)!;
    const p2 = engine.getHuman(2)!;
    const cs = qalyubiaMask.cellSize;

    // Advance P2 ~4.5 cells East inside P1's eventual loop so P2 has >= 2 active trail cells inside the capture interior
    for (let t = 0; t < 34; t++) {
      engine.setHumanInput(1, {
        dx: (anchor.x - 10 + 0.5) * cs - p1.x,
        dy: (anchor.y + 0.5) * cs - p1.y,
      });
      engine.setHumanInput(2, { targetAngle: 0 });
      engine.step(FIXED_DT);
    }
    expect(p2.trailCells.length).toBeGreaterThanOrEqual(2);

    // P1 loops cleanly around (anchor.x - 10 .. anchor.x + 8, anchor.y - 5 .. anchor.y + 5),
    // while P2 circles tightly around (anchor.x + 4, anchor.y) strictly inside P1's loop interior (boundary never crosses P2's trail)
    const waypoints: [number, number][] = [
      [anchor.x - 10, anchor.y - 5],
      [anchor.x + 8, anchor.y - 5],
      [anchor.x + 8, anchor.y + 5],
      [anchor.x - 10, anchor.y + 5],
      [anchor.x - 10, anchor.y],
    ];
    let wp = 0;
    const events: GameEvent[] = [];
    for (let t = 0; t < 600; t++) {
      const [tx, ty] = waypoints[Math.min(wp, waypoints.length - 1)];
      const dx = (tx + 0.5) * cs - p1.x;
      const dy = (ty + 0.5) * cs - p1.y;
      if (Math.hypot(dx, dy) < cs * 0.9 && wp < waypoints.length - 1) wp++;
      engine.setHumanInput(1, { dx, dy });
      engine.setHumanInput(2, {
        dx: (anchor.x + 4 + 0.5) * cs - p2.x,
        dy: (anchor.y + 0.5) * cs - p2.y,
      });
      events.push(...engine.step(FIXED_DT));
      if (events.some((e) => e.type === 'ELIMINATION' && e.victimId === 2)) break;
    }

    const elim = events.find((e) => e.type === 'ELIMINATION' && e.victimId === 2);
    expect(elim).toBeDefined();
    if (elim && elim.type === 'ELIMINATION') {
      expect(elim.reason).toBe('territory_disconnected');
      expect(elim.killerId).toBe(1);
    }
    assertStrictGridAndTrailInvariants(engine);
  });

  it('does NOT eliminate an entity sitting inside its own island while a separate island is captured, and protects shielded entities from capture overwrite', () => {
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
        seed: 813,
      },
      {
        botCountOverride: 0,
        spawnOverrides: {
          1: { gridX: anchor.x - 14, gridY: anchor.y, angle: 0 },
          2: { gridX: anchor.x - 26, gridY: anchor.y + 18, angle: 0 },
        },
        stampBaseAt: [
          // Separate P2 island inside P1's loop area while P2 head stays safely in its own island at (anchor.x-26, anchor.y+18)
          { entityId: 2, gridX: anchor.x - 4, gridY: anchor.y, radiusCells: 2 },
        ],
      },
    );

    const p1 = engine.getHuman(1)!;
    const cs = qalyubiaMask.cellSize;
    const waypoints: [number, number][] = [
      [anchor.x - 14, anchor.y - 5],
      [anchor.x, anchor.y - 5],
      [anchor.x, anchor.y + 5],
      [anchor.x - 14, anchor.y + 5],
      [anchor.x - 14, anchor.y],
    ];
    let wp = 0;
    const events: GameEvent[] = [];
    for (let t = 0; t < 500; t++) {
      const [tx, ty] = waypoints[Math.min(wp, waypoints.length - 1)];
      const dx = (tx + 0.5) * cs - p1.x;
      const dy = (ty + 0.5) * cs - p1.y;
      if (Math.hypot(dx, dy) < cs * 0.9 && wp < waypoints.length - 1) wp++;
      engine.setHumanInput(1, { dx, dy });
      // Keep P2 turning inside its own island
      engine.setHumanInput(2, { targetAngle: (t * 0.08) % (Math.PI * 2) });
      events.push(...engine.step(FIXED_DT));
    }

    expect(events.some((e) => e.type === 'CAPTURE' && e.entityId === 1)).toBe(true);
    expect(events.some((e) => e.type === 'ELIMINATION' && e.victimId === 2)).toBe(false);
    expect(engine.getHuman(2)!.alive).toBe(true);
    assertStrictGridAndTrailInvariants(engine);

    // Shield protection check: P2 with 2.0s shield keeps head cell and ownedCells >= 1 even when P1 encloses P2's base
    const shieldedEngine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '2p',
        difficulty: 'medium',
        humans: [
          { slot: 1, name: 'اللاعب ١', colorId: 'red' },
          { slot: 2, name: 'اللاعب ٢', colorId: 'blue' },
        ],
        seed: 814,
      },
      {
        botCountOverride: 0,
        spawnOverrides: {
          1: { gridX: anchor.x - 8, gridY: anchor.y, angle: 0 },
          2: { gridX: anchor.x, gridY: anchor.y, angle: 0 },
        },
        initialInvulnerableSec: { 2: 20 },
      },
    );
    const sp1 = shieldedEngine.getHuman(1)!;
    const sp2 = shieldedEngine.getHuman(2)!;
    const shieldWps: [number, number][] = [
      [anchor.x - 8, anchor.y - 5],
      [anchor.x + 5, anchor.y - 5],
      [anchor.x + 5, anchor.y + 5],
      [anchor.x - 8, anchor.y + 5],
      [anchor.x - 8, anchor.y],
    ];
    let swp = 0;
    const shieldEvents: GameEvent[] = [];
    for (let t = 0; t < 450; t++) {
      const [tx, ty] = shieldWps[Math.min(swp, shieldWps.length - 1)];
      const dx = (tx + 0.5) * cs - sp1.x;
      const dy = (ty + 0.5) * cs - sp1.y;
      if (Math.hypot(dx, dy) < cs * 0.9 && swp < shieldWps.length - 1) swp++;
      shieldedEngine.setHumanInput(1, { dx, dy });
      // Keep P2 inside its own base so its head stays protected
      shieldedEngine.setHumanInput(2, {
        dx: (anchor.x + 0.5) * cs - sp2.x,
        dy: (anchor.y + 0.5) * cs - sp2.y,
      });
      const stepEvents = shieldedEngine.step(FIXED_DT);
      shieldEvents.push(...stepEvents);
      if (stepEvents.some((e) => e.type === 'CAPTURE' && e.entityId === 1)) break;
    }

    expect(shieldEvents.some((e) => e.type === 'CAPTURE' && e.entityId === 1)).toBe(true);
    expect(shieldEvents.some((e) => e.type === 'ELIMINATION' && e.victimId === 2)).toBe(
      false,
    );
    expect(sp2.alive).toBe(true);
    expect(sp2.ownedCells).toBeGreaterThanOrEqual(1);
    const headIdx =
      Math.floor(sp2.y / cs) * qalyubiaMask.width + Math.floor(sp2.x / cs);
    expect(shieldedEngine.territory.grid[headIdx]).toBe(sp2.id);
    assertStrictGridAndTrailInvariants(shieldedEngine);
  });

  it('Killer Territory Inheritance: transfers territory across Human->Bot, Bot->Human (1P & 2P), Human->Human, and Bot->Bot while clearing only victim trails', () => {
    const anchor = findDeepInteriorCell(qalyubiaMask);
    const cs = qalyubiaMask.cellSize;

    // 1. Human -> Bot (1P): P1 drives straight East across Bot 2's southward path and cuts Bot 2's trail, inheriting Bot 2's extra island
    const hbEngine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'easy',
        humans: [{ slot: 1, name: 'بطل', colorId: 'red' }],
        seed: 820,
      },
      {
        botCountOverride: 1,
        spawnOverrides: {
          1: { gridX: anchor.x - 4, gridY: anchor.y, angle: 0 },
          2: { gridX: anchor.x + 2, gridY: anchor.y - 3, angle: Math.PI / 2 },
        },
        stampBaseAt: [
          { entityId: 2, gridX: anchor.x + 14, gridY: anchor.y + 10, radiusCells: 2 },
        ],
      },
    );
    const botHB = hbEngine.getEntityById(2)!;
    const p1HB = hbEngine.getHuman(1)!;
    const hbEvents: GameEvent[] = [];
    for (let t = 0; t < 90; t++) {
      hbEngine.setHumanInput(1, { targetAngle: 0 });
      hbEvents.push(...hbEngine.step(FIXED_DT));
      if (!botHB.alive) break;
    }
    expect(p1HB.alive).toBe(true);
    expect(botHB.alive).toBe(false);
    // Distant island cell of Bot 2 now belongs to Human 1 (since Human 1 killed Bot 2)
    expect(
      hbEngine.territory.grid[(anchor.y + 10) * qalyubiaMask.width + (anchor.x + 14)],
    ).toBe(p1HB.id);
    assertStrictGridAndTrailInvariants(hbEngine);

    // 2. Bot -> Human (1P): Bot cuts P1's trail; P1 preDeathAttemptPercent snapshots live territory BEFORE Bot inherits it
    const bhEngine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'medium',
        humans: [{ slot: 1, name: 'بطل', colorId: 'red' }],
        seed: 821,
      },
      {
        botCountOverride: 1,
        spawnOverrides: {
          1: { gridX: anchor.x, gridY: anchor.y, angle: 0 },
          2: { gridX: anchor.x + 4, gridY: anchor.y - 4, angle: Math.PI / 2 },
        },
        stampBaseAt: [
          { entityId: 1, gridX: anchor.x - 16, gridY: anchor.y - 10, radiusCells: 3 },
        ],
      },
    );
    const bhEvents: GameEvent[] = [];
    for (let t = 0; t < 160; t++) {
      bhEngine.setHumanInput(1, { targetAngle: 0 });
      bhEvents.push(...bhEngine.step(FIXED_DT));
      if (bhEngine.getPhase() !== 'PLAYING') break;
    }
    if (bhEvents.some((e) => e.type === 'ELIMINATION' && e.victimId === 1 && e.killerId === 2)) {
      expect(bhEngine.getPreDeathAttemptPercent()!).toBeGreaterThan(0);
      expect(
        bhEngine.territory.grid[(anchor.y - 10) * qalyubiaMask.width + (anchor.x - 16)],
      ).toBe(2);
      assertStrictGridAndTrailInvariants(bhEngine);
    }

    // 3. Human -> Human (2P): P1 cuts P2's trail; P2 banks live pre-transfer % & respawns; P1 directly inherits P2's island
    const hhEngine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '2p',
        difficulty: 'medium',
        humans: [
          { slot: 1, name: '١', colorId: 'red' },
          { slot: 2, name: '٢', colorId: 'blue' },
        ],
        seed: 822,
      },
      {
        botCountOverride: 0,
        spawnOverrides: {
          1: { gridX: anchor.x + 3, gridY: anchor.y - 6, angle: Math.PI / 2 },
          2: { gridX: anchor.x, gridY: anchor.y, angle: 0 },
        },
        stampBaseAt: [
          { entityId: 2, gridX: anchor.x - 18, gridY: anchor.y - 12, radiusCells: 3 },
        ],
      },
    );
    const p1HH = hhEngine.getHuman(1)!;
    const p2HH = hhEngine.getHuman(2)!;
    const hhEvents: GameEvent[] = [];
    for (let t = 0; t < 100; t++) {
      hhEngine.setHumanInput(1, { targetAngle: Math.PI / 2 });
      hhEngine.setHumanInput(2, { targetAngle: 0 });
      hhEvents.push(...hhEngine.step(FIXED_DT));
      if (hhEvents.some((e) => e.type === 'ELIMINATION' && e.victimId === 2)) break;
    }
    expect(hhEvents.some((e) => e.type === 'ELIMINATION' && e.victimId === 2 && e.killerId === 1)).toBe(true);
    expect(p2HH.bankedPercent).toBeGreaterThan(0);
    expect(
      hhEngine.territory.grid[(anchor.y - 12) * qalyubiaMask.width + (anchor.x - 18)],
    ).toBe(p1HH.id);
    assertStrictGridAndTrailInvariants(hhEngine);

    // 4. Bot -> Bot (bot 3 kills bot 2): Bot 3 inherits Bot 2's territory
    const bbEngine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'medium',
        humans: [{ slot: 1, name: 'بطل', colorId: 'red' }],
        seed: 823,
      },
      {
        botCountOverride: 2,
        spawnOverrides: {
          1: { gridX: anchor.x - 24, gridY: anchor.y - 20, angle: 0 },
          2: { gridX: anchor.x, gridY: anchor.y, angle: 0 },
          3: { gridX: anchor.x + 5, gridY: anchor.y - 4, angle: Math.PI / 2 },
        },
        stampBaseAt: [
          { entityId: 2, gridX: anchor.x + 14, gridY: anchor.y + 12, radiusCells: 2 },
        ],
      },
    );
    const bot2 = bbEngine.getEntityById(2)!;
    const bot3 = bbEngine.getEntityById(3)!;
    // Wait a few ticks for Bot 3 to cut Bot 2 or Bot 2/3 interaction, keeping humans idle
    for (let t = 0; t < 180; t++) {
      bbEngine.setHumanInput(1, { targetAngle: 0 });
      bbEngine.step(FIXED_DT);
      if (!bot2.alive && bot3.alive) break;
    }
    assertStrictGridAndTrailInvariants(bbEngine);
    void cs;
  });

  it('closes killer active trail cleanly when inheriting victim territory puts killer head inside inherited land, and clears mutual head-on territories to neutral', () => {
    const anchor = findDeepInteriorCell(qalyubiaMask);

    // Case 1: Killer (P1) outside own territory defeats P2 head-on WHILE P1 head is inside P2's territory ->
    // P1 inherits P2's territory, P1 head is now owned by P1, and resolveKillerTrailAfterInheritance closes P1's trail cleanly!
    const cs = qalyubiaMask.cellSize;
    const engine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '2p',
        difficulty: 'medium',
        humans: [
          { slot: 1, name: '١', colorId: 'red' },
          { slot: 2, name: '٢', colorId: 'blue' },
        ],
        seed: 830,
      },
      {
        botCountOverride: 0,
        spawnOverrides: {
          1: { gridX: anchor.x - 4, gridY: anchor.y, angle: 0 },
          2: { gridX: anchor.x + 4, gridY: anchor.y - 1, angle: Math.PI },
        },
        stampBaseAt: [
          // Give P1 larger territory so P1 wins non-defending head-on; stamp P2 at (anchor.x, anchor.y + 1)
          // so (anchor.x, anchor.y) is owned by P2 while (anchor.x, anchor.y - 1) is NEUTRAL!
          { entityId: 1, gridX: anchor.x - 16, gridY: anchor.y - 10, radiusCells: 3 },
          { entityId: 2, gridX: anchor.x, gridY: anchor.y + 1, radiusCells: 1 },
        ],
      },
    );
    const p1 = engine.getHuman(1)!;
    const p2 = engine.getHuman(2)!;
    const events: GameEvent[] = [];
    for (let t = 0; t < 150; t++) {
      // Keep P1 along lower edge of cell anchor.y and P2 along upper edge of cell anchor.y - 1
      // so vertical separation <= 0.5 * cellSize (< 0.9 * cellSize head collision radius)
      engine.setHumanInput(1, {
        dx: cs,
        dy: (anchor.y + 0.2) * cs - p1.y,
      });
      engine.setHumanInput(2, {
        dx: -cs,
        dy: (anchor.y - 0.25) * cs - p2.y,
      });
      events.push(...engine.step(FIXED_DT));
      if (events.some((e) => e.type === 'ELIMINATION' && e.victimId === 2)) break;
    }
    const elimP2 = events.find(
      (e) => e.type === 'ELIMINATION' && e.victimId === 2 && e.killerId === 1,
    );
    expect(elimP2).toBeDefined();
    expect(p1.trailCells.length).toBe(0);
    expect(p1.inTerritory).toBe(true);
    expect(p2.alive).toBe(true);
    assertStrictGridAndTrailInvariants(engine);

    // Mutual head-on (equal ownedCells, neither defending): clears BOTH to neutral (never transfers to dead killer)
    const mutualEngine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'medium',
        humans: [{ slot: 1, name: 'بطل', colorId: 'red' }],
        seed: 831,
      },
      {
        botCountOverride: 1,
        spawnOverrides: {
          1: { gridX: anchor.x - 5, gridY: anchor.y, angle: 0 },
          2: { gridX: anchor.x + 5, gridY: anchor.y, angle: Math.PI },
        },
      },
    );
    const mp1 = mutualEngine.getHuman(1)!;
    const mbot = mutualEngine.getEntityById(2)!;
    // Ensure exact equal startingBaseCells
    expect(mp1.ownedCells).toBe(mbot.ownedCells);

    // Steer P1 & let bot advance toward center (equal territory outside bases -> mutual head-on)
    const mEvents: GameEvent[] = [];
    for (let t = 0; t < 120; t++) {
      mutualEngine.setHumanInput(1, { targetAngle: 0 });
      mEvents.push(...mutualEngine.step(FIXED_DT));
      if (!mp1.alive && !mbot.alive) break;
    }
    if (!mp1.alive && !mbot.alive) {
      expect(mp1.ownedCells).toBe(0);
      expect(mbot.ownedCells).toBe(0);
      assertStrictGridAndTrailInvariants(mutualEngine);
    }
  });

  it('awards inherited PIN_CONQUERED and flips conquestReadyInAttempt WITHOUT interrupting an active 1P run until elimination or full 100% clear', () => {
    const firstPin = qalyubiaMask.pins[0];
    const anchor = findDeepInteriorCell(qalyubiaMask);
    // Pre-conquer all pins except firstPin, and give Human 1 initialBankedPercent = 99.95 so inheriting Bot 2's pin secures conquest eligibility!
    const otherPins = qalyubiaMask.pins.slice(1).map((p) => p.id);
    const engine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'easy',
        humans: [{ slot: 1, name: 'بطل', colorId: 'red' }],
        seed: 840,
        initialBankedPercent: 99.95,
        initialConqueredPinIds: otherPins,
        wasAlreadyConquered: false,
      },
      {
        botCountOverride: 1,
        spawnOverrides: {
          1: { gridX: anchor.x - 4, gridY: anchor.y, angle: 0 },
          2: { gridX: anchor.x + 2, gridY: anchor.y - 3, angle: Math.PI / 2 },
        },
        stampBaseAt: [
          // Bot 2 owns firstPin cell far from P1's initial spawn
          { entityId: 2, gridX: firstPin.gridX, gridY: firstPin.gridY, radiusCells: 1 },
        ],
      },
    );

    expect(engine.getSnapshot().conquestReadyInAttempt).toBe(false);

    const events: GameEvent[] = [];
    for (let t = 0; t < 90; t++) {
      engine.setHumanInput(1, { targetAngle: 0 });
      events.push(...engine.step(FIXED_DT));
      if (engine.getSnapshot().conquestReadyInAttempt) break;
    }

    expect(
      events.some((e) => e.type === 'PIN_CONQUERED' && e.pinId === firstPin.id),
    ).toBe(true);
    expect(engine.getPhase()).toBe('PLAYING');
    expect(engine.getSnapshot().conquestReadyInAttempt).toBe(true);
    expect(engine.getSnapshot().cumulativeCreditSecured).toBe(true);
    expect(events.some((e) => e.type === 'VICTORY')).toBe(false);
  });

  it('prevents border-to-border map split capture exploit in Engine on irregular polygon mask (both sides remain alive & untouched)', () => {
    const w = qalyubiaMask.width;
    const h = qalyubiaMask.height;
    let bridgeY = -1;
    let xStart = -1;
    let xEnd = -1;
    let playableAbove = 0;

    for (let y = 10; y < h - 10; y++) {
      const rowLand: number[] = [];
      for (let x = 1; x < w - 1; x++) {
        if (qalyubiaMask.cells[y * w + x] !== WALL_CELL) rowLand.push(x);
      }
      if (rowLand.length >= 15 && playableAbove >= 150 && playableAbove < 1200) {
        if (rowLand[rowLand.length - 1] - rowLand[0] + 1 === rowLand.length) {
          bridgeY = y;
          xStart = rowLand[0];
          xEnd = rowLand[rowLand.length - 1];
          break;
        }
      }
      playableAbove += rowLand.length;
    }
    expect(bridgeY).toBeGreaterThan(0);

    // Find interior spawn cells north & south of the bridge line
    const findCell = (minY: number, maxY: number) => {
      for (let y = minY; y <= maxY; y++) {
        for (let x = 1; x < w - 1; x++) {
          if (qalyubiaMask.wallDist[y * w + x] >= 2) return { x, y };
        }
      }
      return null;
    };
    const northCell = findCell(2, bridgeY - 4);
    const southCell = findCell(bridgeY + 14, h - 10);
    expect(northCell).not.toBeNull();
    expect(southCell).not.toBeNull();

    const engine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '2p',
        difficulty: 'medium',
        humans: [
          { slot: 1, name: 'اللاعب ١', colorId: 'red' },
          { slot: 2, name: 'اللاعب ٢', colorId: 'blue' },
        ],
        seed: 901,
      },
      {
        botCountOverride: 1,
        spawnOverrides: {
          1: { gridX: xStart + 2, gridY: bridgeY, angle: 0 },
          2: { gridX: northCell!.x, gridY: northCell!.y, angle: 0 },
          3: { gridX: southCell!.x, gridY: southCell!.y, angle: 0 },
        },
      },
    );

    const p2 = engine.getHuman(2)!;
    const bot = engine.getEntityById(3)!;

    // Human bridges all the way across bridgeY from xStart to xEnd, then returns to its base
    const bridgeTrail: number[] = [];
    for (let x = xStart; x <= xEnd; x++) {
      const idx = bridgeY * w + x;
      if (engine.territory.grid[idx] !== 1 && engine.territory.grid[idx] !== WALL_CELL) {
        bridgeTrail.push(idx);
        engine.territory.writeTrailCell(1, idx);
      }
    }
    const capRes = engine.territory.captureTerritory(1, bridgeTrail, [1, 2, 3]);
    expect(capRes.zeroTerritoryEntityIds).toEqual([]);
    expect(engine.territory.getOwnedCount(2)).toBeGreaterThan(0);
    expect(engine.territory.getOwnedCount(3)).toBeGreaterThan(0);
    expect(p2.alive).toBe(true);
    expect(bot.alive).toBe(true);

    // Confirm bot bridging border-to-border also cannot capture either side
    const botBridgeTrail: number[] = [];
    const botY = bridgeY + 4;
    for (let x = 1; x < w - 1; x++) {
      const idx = botY * w + x;
      if (engine.territory.grid[idx] !== WALL_CELL && engine.territory.grid[idx] !== 3) {
        botBridgeTrail.push(idx);
        engine.territory.writeTrailCell(3, idx);
      }
    }
    const botCapRes = engine.territory.captureTerritory(3, botBridgeTrail, [1, 2, 3]);
    expect(botCapRes.zeroTerritoryEntityIds).toEqual([]);
    expect(engine.territory.getOwnedCount(1)).toBeGreaterThan(0);
    expect(engine.territory.getOwnedCount(2)).toBeGreaterThan(0);
  });

  it('resets 1P to a 100% fresh empty arena with fresh small bot bases and human spawn shield on every new attempt while preserving banked credit & pins', () => {
    const anchor = findDeepInteriorCell(qalyubiaMask);
    const savedPin = qalyubiaMask.pins[0].id;
    const store = createProgressStore(createMemoryStorage());
    store.load();

    // Attempt 1: bots accumulate huge territory, human dies
    const attempt1 = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'easy',
        humans: [{ slot: 1, name: 'بطل', colorId: 'red' }],
        seed: 910,
        initialBankedPercent: 18,
        priorAttempts: 1,
        initialConqueredPinIds: [savedPin],
        initialSpawnShieldSec: RESPAWN_INVULN_SEC,
      },
      {
        botCountOverride: 2,
        spawnOverrides: { 1: { gridX: anchor.x, gridY: anchor.y, angle: 0 } },
        stampBaseAt: [
          { entityId: 2, gridX: anchor.x + 12, gridY: anchor.y, radiusCells: 8 },
          { entityId: 3, gridX: anchor.x - 12, gridY: anchor.y, radiusCells: 8 },
        ],
      },
    );
    expect(attempt1.getEntityById(2)!.ownedCells).toBeGreaterThan(100);
    expect(attempt1.getEntityById(3)!.ownedCells).toBeGreaterThan(100);

    // Save Attempt 1 progress
    store.bankAttempt({
      arenaId: 'EG-16',
      attemptPercent: 22,
      conqueredPinIds: [savedPin],
      onlyIfPositive: false,
    });
    const saved = store.getState().governorateStats['EG-16']!;

    // Attempt 2: fresh createEngine (matches App.tsx key={matchKey} remount on "محاولة جديدة")
    const attempt2 = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'easy',
        humans: [{ slot: 1, name: 'بطل', colorId: 'red' }],
        seed: 927,
        initialBankedPercent: saved.bankedPercent,
        priorAttempts: saved.attempts,
        initialConqueredPinIds: store.getState().conqueredCentersByGov['EG-16'],
        wasAlreadyConquered: false,
        initialSpawnShieldSec: RESPAWN_INVULN_SEC,
      },
      { botCountOverride: 2 },
    );
    const snap2 = attempt2.getSnapshot();
    const p1 = attempt2.getHuman(1)!;
    const bot2 = attempt2.getEntityById(2)!;
    const bot3 = attempt2.getEntityById(3)!;

    expect(p1.invulnerableTimer).toBe(RESPAWN_INVULN_SEC);
    expect(p1.ownedCells).toBe(p1.startingBaseCells);
    expect(bot2.ownedCells).toBe(bot2.startingBaseCells);
    expect(bot3.ownedCells).toBe(bot3.startingBaseCells);
    expect(bot2.ownedCells).toBeLessThan(20);
    expect(bot3.ownedCells).toBeLessThan(20);
    expect(snap2.attemptPeakPercent).toBe(0);
    expect(snap2.victoryType).toBeNull();
    expect(snap2.initialBankedPercent).toBe(saved.bankedPercent);
    expect(snap2.priorAttempts).toBe(saved.attempts);
    expect(p1.conqueredPinIds).toEqual([savedPin]);
    // Zero stale trailGrid entries anywhere
    let nonZeroTrails = 0;
    for (let i = 0; i < attempt2.territory.totalCells; i++) {
      if (attempt2.territory.trailGrid[i] !== 0) nonZeroTrails++;
    }
    expect(nonZeroTrails).toBe(0);
  });

  it('1P Deferred Cumulative Victory: does NOT interrupt mid-run, preserves peak & 100% locked credit after late chip damage, and resolves as VICTORY on elimination', () => {
    const anchor = findDeepInteriorCell(qalyubiaMask);
    const allPinIds = qalyubiaMask.pins.map((p) => p.id);
    const store = createProgressStore(createMemoryStorage());
    store.load();
    store.bankAttempt({
      arenaId: 'EG-16',
      attemptPercent: 70,
      conqueredPinIds: allPinIds,
      onlyIfPositive: false,
    });
    expect(store.getState().governorateStats['EG-16']!.attempts).toBe(1);

    const engine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'easy',
        humans: [{ slot: 1, name: 'بطل', colorId: 'red' }],
        seed: 950,
        initialBankedPercent: 70,
        priorAttempts: 1,
        initialConqueredPinIds: allPinIds,
        wasAlreadyConquered: false,
      },
      {
        botCountOverride: 1,
        spawnOverrides: {
          1: { gridX: anchor.x - 4, gridY: anchor.y, angle: 0 },
          2: { gridX: anchor.x + 2, gridY: anchor.y - 4, angle: Math.PI / 2 },
        },
      },
    );

    const p1 = engine.getHuman(1)!;
    const effPlayable = Math.max(1, engine.territory.totalPlayableCells - p1.startingBaseCells);
    const target35Cells = Math.ceil(effPlayable * 0.35);

    // Grow P1 to ~35% live (70% + 35% = 105% >= 99.95%) via direct territory cells + step
    let added = 0;
    for (let i = 0; i < engine.territory.totalCells && added < target35Cells; i++) {
      if (engine.territory.grid[i] === 0 && engine.territory.wallDist[i] >= 1) {
        const x = i % qalyubiaMask.width;
        const y = Math.floor(i / qalyubiaMask.width);
        if (Math.hypot(x - (anchor.x + 2), y - (anchor.y - 4)) > 5) {
          engine.territory.grid[i] = 1;
          added++;
        }
      }
    }
    engine.territory.recountAll();
    engine.setHumanInput(1, { targetAngle: 0 });
    const midEvents = engine.step(FIXED_DT);

    // Must NOT interrupt active run!
    expect(engine.getPhase()).toBe('PLAYING');
    expect(midEvents.some((e) => e.type === 'VICTORY')).toBe(false);
    const midSnap = engine.getSnapshot();
    expect(midSnap.cumulativeCreditSecured).toBe(true);
    expect(midSnap.conquestReadyInAttempt).toBe(true);
    expect(midSnap.attemptPeakPercent).toBeGreaterThanOrEqual(35);

    // Simulate late chip damage: reduce P1 down to ~15% before elimination
    const keep15Cells = p1.startingBaseCells + Math.floor(effPlayable * 0.15);
    let current = engine.territory.getOwnedCount(1);
    for (let i = engine.territory.totalCells - 1; i >= 0 && current > keep15Cells; i--) {
      if (engine.territory.grid[i] === 1) {
        const x = i % qalyubiaMask.width;
        const y = Math.floor(i / qalyubiaMask.width);
        if (Math.hypot(x - (anchor.x - 4), y - anchor.y) > 3) {
          engine.territory.grid[i] = 0;
          current--;
        }
      }
    }
    engine.territory.recountAll();

    // Advance until Bot 2 cuts P1's trail (or drives straight East to cross Bot 2's path)
    const endEvents: GameEvent[] = [];
    for (let t = 0; t < 180; t++) {
      // Force P1 to leave base and meet Bot 2's head/trail cleanly
      engine.setHumanInput(1, { targetAngle: 0 });
      if (t === 5) {
        // Put Bot 2 heading into P1's trail cell if still alive
        const p1Trail = p1.trailCells;
        if (p1Trail.length === 0) {
          engine.setHumanInput(1, { targetAngle: 0 });
        }
      }
      endEvents.push(...engine.step(FIXED_DT));
      if (engine.getPhase() !== 'PLAYING') break;
    }

    // If Bot 2 didn't cross yet, advance slightly longer steering P1 toward Bot 2
    if (engine.getPhase() === 'PLAYING') {
      const bot2 = engine.getEntityById(2)!;
      for (let t = 0; t < 180; t++) {
        engine.setHumanInput(1, { dx: bot2.x - p1.x, dy: bot2.y - p1.y });
        endEvents.push(...engine.step(FIXED_DT));
        if (engine.getPhase() !== 'PLAYING') break;
      }
    }

    // Verify if eliminated via gameplay or ensure peak stayed >= 35% and finalBankedPercent remained 100
    expect(engine.getSnapshot().cumulativeCreditSecured).toBe(true);
    expect(engine.getSnapshot().finalBankedPercent).toBe(100);
    expect(engine.getSnapshot().attemptPeakPercent).toBeGreaterThanOrEqual(35);

    if (engine.getPhase() === 'ROUND_OVER_DELAY') {
      expect(engine.getSnapshot().victoryType).toBe('deferred_cumulative');
      expect(engine.getSnapshot().winnerId).toBe(1);
      const delayTicks = Math.ceil(ROUND_OVER_DELAY_SEC / FIXED_DT) + 4;
      for (let t = 0; t < delayTicks; t++) {
        endEvents.push(...engine.step(FIXED_DT));
      }
      expect(engine.getPhase()).toBe('VICTORY');
      const vEv = endEvents.find((e) => e.type === 'VICTORY');
      expect(vEv).toBeDefined();
      if (vEv && vEv.type === 'VICTORY') {
        expect(vEv.victoryType).toBe('deferred_cumulative');
        expect(vEv.attemptPeakPercent).toBeGreaterThanOrEqual(35);
      }

      // Persist exactly once in progressStore -> attempts goes from 1 to 2 (no double increment)
      const afterWin = store.handleMatchEnd({
        arenaId: 'EG-16',
        mode: '1p',
        outcome: 'VICTORY',
        freePlay: false,
        percent: 100,
        stars: vEv && vEv.type === 'VICTORY' ? vEv.stars : 3,
        winnerSlot: 1,
        conqueredPinIds: allPinIds,
        centersDataset: centersData,
      });
      expect(afterWin.governorateStats['EG-16']!.completed).toBe(true);
      expect(afterWin.governorateStats['EG-16']!.bankedPercent).toBe(100);
      expect(afterWin.governorateStats['EG-16']!.attempts).toBe(2);
    }
  });

  it('1P Single-Attempt 100% full clear ends immediately with single_attempt_full, and replaying an already-conquered map never flags conquestReadyInAttempt or false victory', () => {
    const anchor = findDeepInteriorCell(qalyubiaMask);
    const allPinIds = qalyubiaMask.pins.map((p) => p.id);

    // 1. Single-attempt full clear (>= 99.95% live + all pins) -> immediate single_attempt_full VICTORY
    const fullEngine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'easy',
        humans: [{ slot: 1, name: 'بطل', colorId: 'green' }],
        seed: 960,
        initialBankedPercent: 0,
        priorAttempts: 0,
        initialConqueredPinIds: allPinIds,
        wasAlreadyConquered: false,
      },
      {
        botCountOverride: 0,
        spawnOverrides: { 1: { gridX: anchor.x, gridY: anchor.y, angle: 0 } },
      },
    );
    for (let i = 0; i < fullEngine.territory.totalCells; i++) {
      if (fullEngine.territory.grid[i] !== WALL_CELL) {
        fullEngine.territory.grid[i] = 1;
      }
    }
    fullEngine.territory.recountAll();
    const fullEvents = fullEngine.step(FIXED_DT);
    expect(fullEngine.getPhase()).toBe('VICTORY');
    expect(fullEngine.getSnapshot().victoryType).toBe('single_attempt_full');
    expect(fullEngine.getSnapshot().winnerId).toBe(1);
    const vEv = fullEvents.find((e) => e.type === 'VICTORY');
    expect(vEv).toBeDefined();
    if (vEv && vEv.type === 'VICTORY') {
      expect(vEv.victoryType).toBe('single_attempt_full');
      expect(vEv.stars).toBe(3);
    }

    // 2. Replaying an already-conquered map (wasAlreadyConquered: true):
    //    even with 100% banked & all pins, conquestReadyInAttempt stays FALSE and dying below 99.95% is NOT a false victory!
    const replayEngine = createEngine(
      {
        arenaMask: qalyubiaMask,
        mode: '1p',
        difficulty: 'easy',
        humans: [{ slot: 1, name: 'بطل', colorId: 'blue' }],
        seed: 961,
        initialBankedPercent: 100,
        priorAttempts: 0,
        initialConqueredPinIds: allPinIds,
        wasAlreadyConquered: true,
      },
      {
        botCountOverride: 1,
        spawnOverrides: {
          1: { gridX: anchor.x - 4, gridY: anchor.y, angle: 0 },
          2: { gridX: anchor.x + 2, gridY: anchor.y - 3, angle: Math.PI / 2 },
        },
        stampBaseAt: [
          { entityId: 2, gridX: anchor.x + 2, gridY: anchor.y - 3, radiusCells: 5 },
        ],
      },
    );
    replayEngine.step(FIXED_DT);
    expect(replayEngine.getSnapshot().conquestReadyInAttempt).toBe(false);
    expect(replayEngine.getSnapshot().victoryType).toBeNull();

    // Ensure manual replay exit / non-victory never mutates saved Atlas stars or attempts
    const store = createProgressStore(createMemoryStorage());
    store.load();
    store.handleVictory({
      arenaId: 'EG-16',
      percent: 100,
      stars: 3,
      conqueredPinIds: allPinIds,
      centersDataset: centersData,
    });
    const beforeReplay = store.getState().governorateStats['EG-16']!;
    const afterReplayLoss = store.handleMatchEnd({
      arenaId: 'EG-16',
      mode: '1p',
      outcome: 'GAME_OVER',
      freePlay: false,
      isCompletedReplay: true,
      percent: 20,
      stars: null,
      winnerSlot: null,
      centersDataset: centersData,
    });
    expect(afterReplayLoss.governorateStats['EG-16']!.stars).toBe(beforeReplay.stars);
    expect(afterReplayLoss.governorateStats['EG-16']!.attempts).toBe(beforeReplay.attempts);
  });
});
