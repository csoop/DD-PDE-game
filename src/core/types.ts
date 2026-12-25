/** Odd/even grid coordinate (column c, row r) on the equilateral triangle lattice. */
export type CellCoord = readonly [number, number];

export interface PieceSolution {
  /** Lattice translation (dc, dr) applied to piece.cells. Must have even (dc + dr) for pure translation. */
  anchor: CellCoord;
  /** Reserved for V1.1 60° rotation support (0–5). */
  rotationSteps: number;
}

export interface PieceDef {
  id: string;
  color: string;
  /** Relative grid coordinates of this piece's triangles in its canonical orientation (rotationSteps = 0). */
  cells: CellCoord[];
  /** Starting rotation steps (0–5, clockwise 60° increments) for rotation levels. */
  initialRotation?: number;
  solution: PieceSolution;
}

export interface LevelDef {
  levelId: number;
  name: string;
  allowRotation: boolean;
  boardCells: CellCoord[];
  pieces: PieceDef[];
  /** Optional metadata for Daily Challenge mode. */
  isDaily?: boolean;
  dateKey?: string;
}

export interface UndoEntry {
  pieceId: string;
  prevAnchor: CellCoord | null;
  prevRotationSteps?: number;
}

export interface PiecePlacementSnapshot {
  pieceId: string;
  anchor: CellCoord | null;
  rotationSteps?: number;
}
