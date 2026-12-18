import type { AdminUnitKind } from '../../content/packs/types';
import type { ArenaMask } from '../map/arenaMask';
import type { AvatarShapeId } from '../render/avatarShapes';

export type GameMode = '1p' | '2p';
export type Difficulty = 'easy' | 'medium' | 'hard';
export type PlayerSlot = 1 | 2;

export type MatchPhase =
  | 'PLAYING'
  | 'PAUSED'
  | 'ROUND_OVER_DELAY'
  | 'ROUND_OVER'
  | 'GAME_OVER'
  | 'VICTORY';

export type EliminationReason =
  | 'wall'
  | 'self_trail'
  | 'rival_trail'
  | 'head_on'
  | 'zero_territory'
  | 'territory_disconnected';

export type BotAIStateName =
  | 'EXPAND'
  | 'RETURN_HOME'
  | 'AVOID_WALL'
  | 'OPPORTUNISTIC_CUT';

export interface BotDifficultyTuning {
  turnRateDeg: number;
  reactionDelaySec: number;
  minLoopCells: number;
  maxLoopCells: number;
  aggression: number;
  cutScanRadiusCells: number;
  curveRateRadPerSec: number;
}

export interface BotRuntimeState {
  state: BotAIStateName;
  decisionTimer: number;
  desiredAngle: number;
  loopBudgetCells: number;
  loopTurnDir: 1 | -1;
  expandTimer: number;
  respawnTimer: number;
  homeCellX: number;
  homeCellY: number;
}

export type HumanInput =
  | { targetAngle: number }
  | { dx: number; dy: number }
  | null;

export interface HumanPlayerSetup {
  slot: PlayerSlot;
  name: string;
  colorId: string;
  shapeId?: AvatarShapeId;
}

export interface Entity {
  id: number;
  isHuman: boolean;
  playerSlot: PlayerSlot | null;
  name: string;
  colorId: string;
  shapeId: AvatarShapeId;
  /** World pixel X coordinate */
  x: number;
  /** World pixel Y coordinate */
  y: number;
  /** Current heading in radians */
  angle: number;
  /** Desired heading in radians */
  targetAngle: number;
  /** Movement speed in world pixels per second */
  speed: number;
  alive: boolean;
  inTerritory: boolean;
  /** Ordered unique consecutive grid cell indices (y * width + x) */
  trailCells: number[];
  /** Number of playable cells stamped as this entity's starting base at spawn */
  startingBaseCells: number;
  ownedCells: number;
  /** Raw map ownership percentage (ownedCells / totalPlayableCells * 100) */
  percent: number;
  /** Live attempt conquest percentage: ((ownedCells - startingBaseCells) / (totalPlayableCells - startingBaseCells)) * 100 */
  attemptPercent: number;
  /** Match-scoped banked conquest percentage (0..100). Mirrors initialBankedPercent in 1P; independent per player in 2P. */
  bankedPercent: number;
  /** Match-scoped elimination/respawn attempt count in 2P (0 in 1P). */
  attempts: number;
  eliminations: number;
  /** All conquered pin IDs for this arena (pre-conquered + newly conquered in this attempt) */
  conqueredPinIds: string[];
  /** Only pins newly conquered during THIS attempt */
  attemptNewPinIds: string[];
  invulnerableTimer: number;
  botState: BotRuntimeState | null;
}

export interface CaptureEvent {
  type: 'CAPTURE';
  entityId: number;
  cellsGained: number;
  percentGained: number;
  x: number;
  y: number;
}

export interface PinConqueredEvent {
  type: 'PIN_CONQUERED';
  entityId: number;
  pinId: string;
  nameAr: string;
  kind: AdminUnitKind;
  x: number;
  y: number;
}

export interface EliminationEvent {
  type: 'ELIMINATION';
  victimId: number;
  killerId: number | null;
  reason: EliminationReason;
  x: number;
  y: number;
}

export interface PlayerRespawnEvent {
  type: 'PLAYER_RESPAWN';
  entityId: number;
  playerSlot?: PlayerSlot;
  x: number;
  y: number;
  /** Pre-clear live attempt percentage banked on this elimination (0..100) */
  bankedDelta?: number;
  /** Player's updated match-scoped bankedPercent after banking (0..100) */
  newBankedPercent?: number;
  /** Player's updated match-scoped attempts/deaths count */
  attempts?: number;
  /** Reason the human was eliminated & respawned */
  reason?: EliminationReason;
}

export interface PlayerRoundScore {
  slot: PlayerSlot;
  entityId: number;
  name: string;
  alive: boolean;
  percent: number;
  ownedCells: number;
  bankedPercent: number;
  totalProgress: number;
  attempts: number;
  eliminations: number;
  conqueredPinIds: string[];
}

export interface RoundOverEvent {
  type: 'ROUND_OVER';
  winnerSlot: PlayerSlot | null;
  isDraw: boolean;
  scores: PlayerRoundScore[];
}

export type VictoryType = 'single_attempt_full' | 'deferred_cumulative';

export interface VictoryEvent {
  type: 'VICTORY';
  stars: 1 | 2 | 3;
  percent: number;
  conqueredPinIds: string[];
  victoryType?: VictoryType;
  attemptPeakPercent?: number;
}

export type GameEvent =
  | CaptureEvent
  | PinConqueredEvent
  | EliminationEvent
  | PlayerRespawnEvent
  | RoundOverEvent
  | VictoryEvent;

export interface VictoryThresholds {
  governoratePercent?: number;
  fullEgyptPercent?: number;
}

export interface GameConfig {
  arenaMask: ArenaMask;
  mode: GameMode;
  difficulty: Difficulty;
  humans: HumanPlayerSetup[];
  seed?: number;
  humanAutopilot?: boolean;
  victoryThresholds?: VictoryThresholds;
  /** 1P banked conquest credit carried into this attempt (0..100). Ignored in 2P. */
  initialBankedPercent?: number;
  /** 1P prior attempts count before this attempt (used for victory star calculation). */
  priorAttempts?: number;
  /** 1P previously conquered pin IDs for this arena (shown gold ✓, never re-fire PIN_CONQUERED). */
  initialConqueredPinIds?: readonly string[];
  /** 1P flag indicating whether this arena was already conquered before this attempt started. */
  wasAlreadyConquered?: boolean;
  /** Optional spawn shield duration (seconds) applied to human entities at match start. */
  initialSpawnShieldSec?: number;
}

export interface SpawnOverride {
  gridX: number;
  gridY: number;
  angle?: number;
}

export interface StampBaseFixture {
  entityId: number;
  gridX: number;
  gridY: number;
  radiusCells?: number;
}

export interface InitialPlayerStateOverride {
  bankedPercent?: number;
  conqueredPinIds?: readonly string[];
}

export interface EngineTestFixtures {
  /** Override initial spawn position/heading keyed by entityId (1 = P1, 2 = P2 or Bot1, etc.) */
  spawnOverrides?: Record<number, SpawnOverride>;
  /** Extra territory stamps applied at engine creation before tick 0 */
  stampBaseAt?: StampBaseFixture[];
  /** Override adaptive bot count for isolated deterministic tests */
  botCountOverride?: number;
  /** Test-only initial per-slot match-scoped bankedPercent / conqueredPinIds (2P deterministic tests) */
  initialPlayerStateOverrides?: Partial<Record<PlayerSlot, InitialPlayerStateOverride>>;
  /** Test-only initial invulnerableTimer overrides keyed by entityId */
  initialInvulnerableSec?: Record<number, number>;
}

export interface EngineSnapshot {
  phase: MatchPhase;
  tick: number;
  elapsedSec: number;
  phaseDelayRemaining: number;
  winnerId: number | null;
  winnerSlot: PlayerSlot | null;
  isDraw: boolean;
  victoryStars: 1 | 2 | 3 | null;
  botRespawnsPaused: boolean;
  initialBankedPercent: number;
  priorAttempts: number;
  preDeathAttemptPercent: number | null;
  lastEliminationReason: EliminationReason | null;
  preConqueredPinIds: readonly string[];
  wasAlreadyConquered: boolean;
  attemptPeakPercent: number;
  cumulativeCreditSecured: boolean;
  conquestReadyInAttempt: boolean;
  victoryType: VictoryType | null;
  finalBankedPercent: number;
  entities: readonly Entity[];
  grid: Uint8Array;
  trailGrid: Uint8Array;
  dirty: boolean;
}
