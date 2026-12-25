import type { CellCoord, LevelDef } from './types';

/** Side length of one equilateral triangle cell in world units. */
export const CELL_SIDE = 1.0;

/** Altitude h = (sqrt(3)/2) * a of one equilateral triangle cell. */
export const CELL_HEIGHT = (Math.sqrt(3) / 2) * CELL_SIDE;

/** Snap distance threshold from piece world anchor to closest valid board anchor. */
export const SNAP_THRESHOLD = 0.62 * CELL_SIDE;

/** Canonical string key for a grid cell. */
export function cellKey(c: number, r: number): string {
  return `${c},${r}`;
}

export function parseCellKey(key: string): CellCoord {
  const [c, r] = key.split(',').map(Number);
  return [c, r];
}

/** True when (c, r) is an upward-pointing triangle ▲ (apex toward -Z, base toward +Z). */
export function isUpTriangle(c: number, r: number): boolean {
  return (((c + r) % 2) + 2) % 2 === 0;
}

/** Pure translation preserves triangle orientation iff (dc + dr) is even. */
export function isValidTranslationParity(dc: number, dr: number): boolean {
  return (((dc + dr) % 2) + 2) % 2 === 0;
}

/** World-space centroid (x, z) of triangle cell (c, r). */
export function cellToWorldXZ(c: number, r: number): { x: number; z: number } {
  const x = c * (CELL_SIDE / 2);
  const z = r * CELL_HEIGHT + (isUpTriangle(c, r) ? (2 / 3) * CELL_HEIGHT : (1 / 3) * CELL_HEIGHT);
  return { x, z };
}

/** World-space XZ offset corresponding to a lattice translation (dc, dr). */
export function anchorToWorldOffsetXZ(dc: number, dr: number): { x: number; z: number } {
  return {
    x: dc * (CELL_SIDE / 2),
    z: dr * CELL_HEIGHT
  };
}

/**
 * Inverse mapping: given a desired world XZ offset for a piece's local origin,
 * find the nearest lattice translation (dc, dr) that satisfies even parity.
 */
export function worldOffsetToNearestAnchor(x: number, z: number): CellCoord {
  const baseC = Math.round(x / (CELL_SIDE / 2));
  const baseR = Math.round(z / CELL_HEIGHT);

  let bestC = baseC;
  let bestR = baseR;
  let bestDistSq = Infinity;

  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      const c = baseC + dc;
      const r = baseR + dr;
      if (!isValidTranslationParity(c, r)) continue;
      const world = anchorToWorldOffsetXZ(c, r);
      const dx = world.x - x;
      const dz = world.z - z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestC = c;
        bestR = r;
      }
    }
  }
  return [bestC, bestR];
}

/**
 * The 3 vertices of triangle cell (c, r) in world XZ relative to the cell's own centroid,
 * ordered so that mapping (x, z) -> (x, -z) into a 2D THREE.Shape produces CCW winding.
 */
export function getLocalTriangleVerticesXZ(up: boolean, scale = 1): Array<{ x: number; z: number }> {
  const a = CELL_SIDE * scale;
  const h = CELL_HEIGHT * scale;
  if (up) {
    // World XZ: apex -> bottom-left -> bottom-right (CCW in 2D after y=-z)
    return [
      { x: 0, z: -(2 / 3) * h },
      { x: -a / 2, z: (1 / 3) * h },
      { x: a / 2, z: (1 / 3) * h }
    ];
  }
  // World XZ: top-left -> apex -> top-right (CCW in 2D after y=-z)
  return [
    { x: -a / 2, z: -(1 / 3) * h },
    { x: 0, z: (2 / 3) * h },
    { x: a / 2, z: -(1 / 3) * h }
  ];
}

/** The 3 edge-adjacent neighbors of triangle cell (c, r). */
export function getEdgeNeighbors(c: number, r: number): CellCoord[] {
  if (isUpTriangle(c, r)) {
    return [
      [c - 1, r],
      [c + 1, r],
      [c, r + 1]
    ];
  }
  return [
    [c - 1, r],
    [c + 1, r],
    [c, r - 1]
  ];
}

/** Returns true if all cells form a single edge-connected component. */
export function isEdgeConnected(cells: readonly CellCoord[]): boolean {
  if (cells.length === 0) return false;
  const set = new Set(cells.map(([c, r]) => cellKey(c, r)));
  const visited = new Set<string>();
  const start = cells[0];
  const stack: CellCoord[] = [start];
  visited.add(cellKey(start[0], start[1]));

  while (stack.length > 0) {
    const [c, r] = stack.pop()!;
    for (const [nc, nr] of getEdgeNeighbors(c, r)) {
      const k = cellKey(nc, nr);
      if (set.has(k) && !visited.has(k)) {
        visited.add(k);
        stack.push([nc, nr]);
      }
    }
  }
  return visited.size === set.size;
}

/** World XZ bounding box of a list of cells. */
export function getCellsWorldBounds(cells: readonly CellCoord[]): {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  centerX: number;
  centerZ: number;
  width: number;
  depth: number;
} {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (const [c, r] of cells) {
    const center = cellToWorldXZ(c, r);
    const verts = getLocalTriangleVerticesXZ(isUpTriangle(c, r));
    for (const v of verts) {
      const vx = center.x + v.x;
      const vz = center.z + v.z;
      if (vx < minX) minX = vx;
      if (vx > maxX) maxX = vx;
      if (vz < minZ) minZ = vz;
      if (vz > maxZ) maxZ = vz;
    }
  }

  return {
    minX,
    maxX,
    minZ,
    maxZ,
    centerX: (minX + maxX) / 2,
    centerZ: (minZ + maxZ) / 2,
    width: maxX - minX,
    depth: maxZ - minZ
  };
}

/** Translate cells by (dc, dr). */
export function translateCells(cells: readonly CellCoord[], dc: number, dr: number): CellCoord[] {
  return cells.map(([c, r]) => [c + dc, r + dr]);
}

/** Normalize rotation steps into integer range [0, 5]. */
export function normalizeRotation(steps: number): number {
  return ((Math.round(steps) % 6) + 6) % 6;
}

/**
 * Rotate a single cell around the lattice vertex origin (0, 0) by `steps * 60°` clockwise
 * in world XZ plane (matches Three.js `group.rotation.y = -steps * Math.PI / 3`).
 */
export function rotateCellCW60(cell: CellCoord, steps: number): CellCoord {
  const k = normalizeRotation(steps);
  if (k === 0) return [cell[0], cell[1]];
  const { x, z } = cellToWorldXZ(cell[0], cell[1]);
  const angle = (k * Math.PI) / 3;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const rx = x * cos - z * sin;
  const rz = x * sin + z * cos;
  const r = Math.floor(rz / CELL_HEIGHT);
  const c = Math.round(rx / (CELL_SIDE / 2));
  return [c, r];
}

/** Rotate a list of piece cells clockwise by `steps * 60°` around lattice origin (0, 0). */
export function rotateCellsCW60(cells: readonly CellCoord[], steps: number): CellCoord[] {
  const k = normalizeRotation(steps);
  if (k === 0) return cells.map(([c, r]) => [c, r]);
  return cells.map((cell) => rotateCellCW60(cell, k));
}

/** World-space bounds center for a piece rotated by `rotationSteps`. */
export function getRotatedCellsBounds(cells: readonly CellCoord[], rotationSteps: number) {
  return getCellsWorldBounds(rotateCellsCW60(cells, rotationSteps));
}

/**
 * Validate a level definition:
 * - Board cells are unique and edge-connected
 * - Each piece's cells are unique and edge-connected
 * - Each piece solution anchor has valid parity
 * - All piece solutions exactly tile boardCells (no overlap, no gap)
 */
export function validateLevel(level: LevelDef): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  const boardSet = new Set<string>();
  for (const [c, r] of level.boardCells) {
    const k = cellKey(c, r);
    if (boardSet.has(k)) errors.push(`Duplicate board cell: ${k}`);
    boardSet.add(k);
  }
  if (!isEdgeConnected(level.boardCells)) {
    errors.push('Board cells are not edge-connected');
  }

  const covered = new Set<string>();
  for (const piece of level.pieces) {
    const pSet = new Set<string>();
    for (const [c, r] of piece.cells) {
      const k = cellKey(c, r);
      if (pSet.has(k)) errors.push(`Piece ${piece.id} has duplicate cell ${k}`);
      pSet.add(k);
    }
    if (!isEdgeConnected(piece.cells)) {
      errors.push(`Piece ${piece.id} is not edge-connected`);
    }
    const [dc, dr] = piece.solution.anchor;
    const rotSteps = normalizeRotation(piece.solution.rotationSteps || 0);
    if (!isValidTranslationParity(dc, dr)) {
      errors.push(`Piece ${piece.id} solution anchor [${dc},${dr}] has odd parity`);
    }
    const rotCells = rotateCellsCW60(piece.cells, rotSteps);
    for (const [c, r] of rotCells) {
      const tc = c + dc;
      const tr = r + dr;
      const tk = cellKey(tc, tr);
      if (!boardSet.has(tk)) {
        errors.push(`Piece ${piece.id} solution cell ${tk} outside board (rot=${rotSteps})`);
      }
      if (covered.has(tk)) {
        errors.push(`Piece ${piece.id} overlaps at ${tk}`);
      }
      covered.add(tk);
    }
  }

  if (covered.size !== boardSet.size) {
    errors.push(`Coverage mismatch: ${covered.size}/${boardSet.size}`);
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Helper to build a single world-space triangular edge key for identifying
 * internal seams vs outer perimeter edges.
 */
export function getCellEdgesXZ(c: number, r: number): Array<[{ x: number; z: number }, { x: number; z: number }]> {
  const center = cellToWorldXZ(c, r);
  const v = getLocalTriangleVerticesXZ(isUpTriangle(c, r));
  const p = v.map((pt) => ({ x: center.x + pt.x, z: center.z + pt.z }));
  return [
    [p[0], p[1]],
    [p[1], p[2]],
    [p[2], p[0]]
  ];
}

export function edgeKey(a: { x: number; z: number }, b: { x: number; z: number }): string {
  const ka = `${Math.round(a.x * 1000)},${Math.round(a.z * 1000)}`;
  const kb = `${Math.round(b.x * 1000)},${Math.round(b.z * 1000)}`;
  return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
}
