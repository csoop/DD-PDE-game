export type DirKey = 'up' | 'down' | 'left' | 'right';

export interface GridPos {
  x: number;
  y: number;
}

export interface SokobanGoalDef {
  x: number;
  y: number;
  /** Optional color tag for color-matched levels (Lv. 31–40). */
  color?: string;
}

export interface SokobanCrateDef {
  id: string;
  x: number;
  y: number;
  color: string;
  /** When true, this crate must land on a goal matching its exact `color`. */
  colorMatched?: boolean;
}

export interface SokobanLevelDef {
  levelId: number;
  name: string;
  width: number;
  height: number;
  /** True when crates must match goal colors (Lv. 31–40 & selected daily challenges). */
  colorMatched: boolean;
  /** Walkable room cells (walls are implicitly everything outside, or listed in `walls`). */
  floors: GridPos[];
  /** Solid obstacle wall cells drawn as raised beveled matte-gray blocks. */
  walls: GridPos[];
  playerStart: GridPos;
  goals: SokobanGoalDef[];
  crates: SokobanCrateDef[];
  /** Optimal push/step count verified by generator (used for metadata/debugging). */
  minMoves?: number;
  isDaily?: boolean;
  dateKey?: string;
}

export interface SokobanSnapshot {
  player: GridPos;
  facing: DirKey;
  crates: Array<{ id: string; x: number; y: number }>;
  moves: number;
}

export interface SokobanHintResult {
  deadlocked: boolean;
  dir?: DirKey;
  crateId?: string;
  pushPos?: GridPos;
}
