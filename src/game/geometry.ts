import * as THREE from 'three';
import {
  CELL_HEIGHT,
  CELL_SIDE,
  cellKey,
  cellToWorldXZ,
  edgeKey,
  getCellEdgesXZ,
  getLocalTriangleVerticesXZ,
  isUpTriangle
} from '../core/triGrid';
import type { CellCoord, PieceDef } from '../core/types';

export const PIECE_HEIGHT = 0.336;
export const BOARD_FLOOR_Y = 0;
export const BOARD_BASE_BOTTOM_Y = -0.24;
export const BOARD_RIM_TOP_Y = 0.19;

/** Create a 2D equilateral triangle THREE.Shape centered at origin, CCW wound after rotateX(-PI/2). */
function createTriangleShape(up: boolean, scale: number): THREE.Shape {
  const verts = getLocalTriangleVerticesXZ(up, scale);
  const shape = new THREE.Shape();
  shape.moveTo(verts[0].x, -verts[0].z);
  shape.lineTo(verts[1].x, -verts[1].z);
  shape.lineTo(verts[2].x, -verts[2].z);
  shape.closePath();
  return shape;
}

/**
 * Shared unit geometries cached to keep draw prep instant and memory tiny.
 */
export interface SharedGeometries {
  blockUp: THREE.BufferGeometry;
  blockDown: THREE.BufferGeometry;
  flatUp: THREE.BufferGeometry;
  flatDown: THREE.BufferGeometry;
  hitUp: THREE.BufferGeometry;
  hitDown: THREE.BufferGeometry;
  ghostUp: THREE.BufferGeometry;
  ghostDown: THREE.BufferGeometry;
  dispose: () => void;
}

export function createSharedGeometries(): SharedGeometries {
  const bevelSize = 0.042;
  const bevelThickness = 0.048;
  const depth = PIECE_HEIGHT - bevelThickness * 2; // 0.24
  const targetOuterScale = 0.965;
  const inradius = CELL_HEIGHT / 3;
  const insetScale = Math.max(0.2, (inradius * targetOuterScale - bevelSize) / inradius);

  const extrudeOpts: THREE.ExtrudeGeometryOptions = {
    depth,
    bevelEnabled: true,
    bevelThickness,
    bevelSize,
    bevelSegments: 4,
    curveSegments: 1
  };

  const makeBlock = (up: boolean): THREE.BufferGeometry => {
    const geom = new THREE.ExtrudeGeometry(createTriangleShape(up, insetScale), extrudeOpts);
    geom.rotateX(-Math.PI / 2);
    geom.translate(0, bevelThickness, 0);
    geom.computeVertexNormals();
    return geom;
  };

  const makeFlat = (up: boolean, scale: number): THREE.BufferGeometry => {
    const geom = new THREE.ShapeGeometry(createTriangleShape(up, scale));
    geom.rotateX(-Math.PI / 2);
    return geom;
  };

  const makeHit = (up: boolean): THREE.BufferGeometry => {
    const geom = new THREE.ExtrudeGeometry(createTriangleShape(up, 1.15), {
      depth: PIECE_HEIGHT + 0.18,
      bevelEnabled: false
    });
    geom.rotateX(-Math.PI / 2);
    geom.translate(0, -0.04, 0);
    return geom;
  };

  const makeGhost = (up: boolean): THREE.BufferGeometry => {
    const geom = new THREE.ExtrudeGeometry(createTriangleShape(up, 0.9), {
      depth: 0.06,
      bevelEnabled: true,
      bevelThickness: 0.015,
      bevelSize: 0.018,
      bevelSegments: 2
    });
    geom.rotateX(-Math.PI / 2);
    geom.translate(0, 0.018, 0);
    return geom;
  };

  const blockUp = makeBlock(true);
  const blockDown = makeBlock(false);
  const flatUp = makeFlat(true, 1.0);
  const flatDown = makeFlat(false, 1.0);
  const hitUp = makeHit(true);
  const hitDown = makeHit(false);
  const ghostUp = makeGhost(true);
  const ghostDown = makeGhost(false);

  return {
    blockUp,
    blockDown,
    flatUp,
    flatDown,
    hitUp,
    hitDown,
    ghostUp,
    ghostDown,
    dispose: () => {
      blockUp.dispose();
      blockDown.dispose();
      flatUp.dispose();
      flatDown.dispose();
      hitUp.dispose();
      hitDown.dispose();
      ghostUp.dispose();
      ghostDown.dispose();
    }
  };
}

interface Pt2D {
  x: number;
  y: number;
}

const pt2Key = (p: Pt2D): string => `${Math.round(p.x * 1000)},${Math.round(p.y * 1000)}`;

function signedArea2D(loop: Pt2D[]): number {
  let sum = 0;
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % loop.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum * 0.5;
}

/**
 * Trace closed manifold boundary loops directly in 2D Shape space (sx = x, sy = -z).
 * Outer loop(s) have positive signed area (CCW); inner hole loop(s) have negative area (CW).
 */
function extractBoundaryLoops2D(boardCells: readonly CellCoord[]): Pt2D[][] {
  const directed = new Map<string, { from: Pt2D; to: Pt2D }>();

  for (const [c, r] of boardCells) {
    const center = cellToWorldXZ(c, r);
    const vertsXZ = getLocalTriangleVerticesXZ(isUpTriangle(c, r));
    const p2: Pt2D[] = vertsXZ.map((v) => ({ x: center.x + v.x, y: -(center.z + v.z) }));
    for (let i = 0; i < 3; i++) {
      const a = p2[i];
      const b = p2[(i + 1) % 3];
      const revKey = `${pt2Key(b)}->${pt2Key(a)}`;
      if (directed.has(revKey)) {
        // Shared internal edge cancels out
        directed.delete(revKey);
      } else {
        directed.set(`${pt2Key(a)}->${pt2Key(b)}`, { from: a, to: b });
      }
    }
  }

  // Index outgoing edges by start vertex
  const byStart = new Map<string, Array<{ from: Pt2D; to: Pt2D; key: string }>>();
  for (const [k, edge] of directed.entries()) {
    const sk = pt2Key(edge.from);
    const list = byStart.get(sk) ?? [];
    list.push({ ...edge, key: k });
    byStart.set(sk, list);
  }

  const visited = new Set<string>();
  const loops: Pt2D[][] = [];

  for (const [k, edge] of directed.entries()) {
    if (visited.has(k)) continue;
    const loop: Pt2D[] = [];
    let curKey = k;
    let curEdge = edge;
    let guard = 0;

    while (!visited.has(curKey) && guard++ < 2000) {
      visited.add(curKey);
      loop.push(curEdge.from);
      const nextList = byStart.get(pt2Key(curEdge.to));
      const next = nextList?.find((e) => !visited.has(e.key));
      if (!next) break;
      curKey = next.key;
      curEdge = next;
    }

    if (loop.length >= 3) {
      loops.push(loop);
    }
  }

  return loops;
}

/**
 * Offset a directed boundary loop away from the filled cell interior (always to the RIGHT
 * of each directed edge because filled cells lie to the LEFT in 2D Shape space).
 */
function offsetLoopOutward2D(loop: Pt2D[], distance: number): Pt2D[] {
  const n = loop.length;
  const edgeNormals: Pt2D[] = [];
  for (let i = 0; i < n; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % n];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    // Right-hand outward normal for CCW filled region
    edgeNormals.push({ x: dy / len, y: -dx / len });
  }

  const out: Pt2D[] = [];
  for (let i = 0; i < n; i++) {
    const prevN = edgeNormals[(i - 1 + n) % n];
    const nextN = edgeNormals[i];
    let bx = prevN.x + nextN.x;
    let by = prevN.y + nextN.y;
    const bLen = Math.hypot(bx, by);
    if (bLen < 0.001) {
      out.push({ x: loop[i].x + nextN.x * distance, y: loop[i].y + nextN.y * distance });
      continue;
    }
    bx /= bLen;
    by /= bLen;
    const dot = Math.max(0.35, bx * prevN.x + by * prevN.y);
    const miter = Math.min(distance / dot, distance * 2.15);
    out.push({ x: loop[i].x + bx * miter, y: loop[i].y + by * miter });
  }
  return out;
}

function makeShapePath(pts: Pt2D[], reverse: boolean): THREE.Path {
  const path = new THREE.Path();
  const ordered = reverse ? [...pts].reverse() : pts;
  path.moveTo(ordered[0].x, ordered[0].y);
  for (let i = 1; i < ordered.length; i++) {
    path.lineTo(ordered[i].x, ordered[i].y);
  }
  path.closePath();
  return path;
}

function makeShapeContour(pts: Pt2D[], reverse: boolean): THREE.Shape {
  const shape = new THREE.Shape();
  const ordered = reverse ? [...pts].reverse() : pts;
  shape.moveTo(ordered[0].x, ordered[0].y);
  for (let i = 1; i < ordered.length; i++) {
    shape.lineTo(ordered[i].x, ordered[i].y);
  }
  shape.closePath();
  return shape;
}

/**
 * Build the recessed matte-gray board mesh from arbitrary edge-connected manifold cells.
 * Uses continuous closed-loop extruded rim geometry so outer walls AND inner hollow ring
 * cutouts are completely seamless with zero corner overlap lines or z-fighting.
 */
export function buildBoardGroup(
  boardCells: readonly CellCoord[],
  shared: SharedGeometries
): { group: THREE.Group; dispose: () => void } {
  const group = new THREE.Group();
  const ownedGeoms: THREE.BufferGeometry[] = [];
  const ownedMats: THREE.Material[] = [];

  const floorMat = new THREE.MeshStandardMaterial({
    color: 0x6f7989,
    roughness: 0.92,
    metalness: 0.0,
    envMapIntensity: 0.25
  });
  const floorAltMat = new THREE.MeshStandardMaterial({
    color: 0x667080,
    roughness: 0.92,
    metalness: 0.0,
    envMapIntensity: 0.25
  });
  const grooveMat = new THREE.LineBasicMaterial({
    color: 0x4c5563,
    transparent: true,
    opacity: 0.55
  });
  const slabMat = new THREE.MeshStandardMaterial({
    color: 0x8f98a8,
    roughness: 0.8,
    metalness: 0.02,
    envMapIntensity: 0.3
  });
  const rimMat = new THREE.MeshStandardMaterial({
    color: 0xa2abb9,
    roughness: 0.68,
    metalness: 0.02,
    envMapIntensity: 0.38
  });
  ownedMats.push(floorMat, floorAltMat, grooveMat, slabMat, rimMat);

  // Track internal shared edges for crisp grid groove lines
  const edgeMap = new Map<string, { a: { x: number; z: number }; b: { x: number; z: number }; count: number }>();

  // Base backing extrusions for each cell (from BOARD_BASE_BOTTOM_Y to BOARD_FLOOR_Y)
  const makeSlab = (up: boolean): THREE.BufferGeometry => {
    const geom = new THREE.ExtrudeGeometry(createTriangleShape(up, 1.005), {
      depth: Math.abs(BOARD_BASE_BOTTOM_Y),
      bevelEnabled: false
    });
    geom.rotateX(-Math.PI / 2);
    geom.translate(0, BOARD_BASE_BOTTOM_Y, 0);
    return geom;
  };
  const slabUp = makeSlab(true);
  const slabDown = makeSlab(false);
  ownedGeoms.push(slabUp, slabDown);

  for (const [c, r] of boardCells) {
    const up = isUpTriangle(c, r);
    const pos = cellToWorldXZ(c, r);

    const slab = new THREE.Mesh(up ? slabUp : slabDown, slabMat);
    slab.position.set(pos.x, 0, pos.z);
    slab.castShadow = true;
    slab.receiveShadow = true;
    group.add(slab);

    const floor = new THREE.Mesh(up ? shared.flatUp : shared.flatDown, up ? floorMat : floorAltMat);
    floor.position.set(pos.x, BOARD_FLOOR_Y + 0.002, pos.z);
    floor.receiveShadow = true;
    group.add(floor);

    for (const [a, b] of getCellEdgesXZ(c, r)) {
      const k = edgeKey(a, b);
      const existing = edgeMap.get(k);
      if (existing) existing.count += 1;
      else edgeMap.set(k, { a, b, count: 1 });
    }
  }

  // Interior recessed grid groove lines
  const groovePoints: THREE.Vector3[] = [];
  for (const entry of edgeMap.values()) {
    if (entry.count >= 2) {
      groovePoints.push(
        new THREE.Vector3(entry.a.x, BOARD_FLOOR_Y + 0.006, entry.a.z),
        new THREE.Vector3(entry.b.x, BOARD_FLOOR_Y + 0.006, entry.b.z)
      );
    }
  }
  if (groovePoints.length > 0) {
    const lineGeom = new THREE.BufferGeometry().setFromPoints(groovePoints);
    ownedGeoms.push(lineGeom);
    group.add(new THREE.LineSegments(lineGeom, grooveMat));
  }

  // Seamless continuous beveled rim extrusion for outer loop(s) and inner hole loop(s)
  const rimWidth = 0.16;
  const bevelSize = 0.012;
  const bevelThickness = 0.022;
  const rimDepth = BOARD_RIM_TOP_Y - BOARD_BASE_BOTTOM_Y - bevelThickness * 2;
  const rimExtrudeOpts: THREE.ExtrudeGeometryOptions = {
    depth: rimDepth,
    bevelEnabled: true,
    bevelThickness,
    bevelSize,
    bevelSegments: 3,
    curveSegments: 1
  };

  const loops = extractBoundaryLoops2D(boardCells);
  for (const rawLoop of loops) {
    const area = signedArea2D(rawLoop);
    // Offset loop outward away from filled triangular slots
    const outerOffset = offsetLoopOutward2D(rawLoop, rimWidth);
    let shape: THREE.Shape;

    if (area > 0) {
      // Outer perimeter loop (raw is CCW): band spans rawLoop (hole, CW) -> outerOffset (CCW)
      shape = makeShapeContour(outerOffset, false);
      shape.holes.push(makeShapePath(rawLoop, true));
    } else {
      // Inner hollow cutout loop (raw is CW): band spans outerOffset (into hole, hole CW) -> rawLoop (CCW)
      shape = makeShapeContour(rawLoop, true);
      shape.holes.push(makeShapePath(outerOffset, false));
    }

    const rimGeom = new THREE.ExtrudeGeometry(shape, rimExtrudeOpts);
    rimGeom.rotateX(-Math.PI / 2);
    rimGeom.translate(0, BOARD_BASE_BOTTOM_Y + bevelThickness, 0);
    rimGeom.computeVertexNormals();
    ownedGeoms.push(rimGeom);

    const rimMesh = new THREE.Mesh(rimGeom, rimMat);
    rimMesh.castShadow = true;
    rimMesh.receiveShadow = true;
    group.add(rimMesh);
  }

  return {
    group,
    dispose: () => {
      for (const g of ownedGeoms) g.dispose();
      for (const m of ownedMats) m.dispose();
    }
  };
}

/**
 * Build one glossy injection-molded polyiamond piece mesh group.
 * Its local origin matches the grid lattice origin so placing the group at
 * anchorToWorldOffsetXZ(dc, dr) aligns every child triangle with its exact board cell.
 */
export function buildPieceGroup(
  def: PieceDef,
  shared: SharedGeometries
): {
  group: THREE.Group;
  visualGroup: THREE.Group;
  material: THREE.MeshStandardMaterial;
  hitMeshes: THREE.Mesh[];
  dispose: () => void;
} {
  const group = new THREE.Group();
  const visualGroup = new THREE.Group();
  group.add(visualGroup);

  const ownedGeoms: THREE.BufferGeometry[] = [];
  const baseColor = new THREE.Color(def.color);

  // Glossy injection-molded ABS plastic (rich color, crisp specular bevel highlights)
  const material = new THREE.MeshStandardMaterial({
    color: baseColor,
    roughness: 0.16,
    metalness: 0.04,
    envMapIntensity: 0.72
  });

  // Slightly deeper inner connector bridges so adjacent cells read as ONE solid piece
  const bridgeColor = baseColor.clone().multiplyScalar(0.84);
  const bridgeMat = new THREE.MeshStandardMaterial({
    color: bridgeColor,
    roughness: 0.32,
    metalness: 0.04
  });

  const hitMat = new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 0,
    depthWrite: false,
    colorWrite: false
  });

  const hitMeshes: THREE.Mesh[] = [];
  const cellSet = new Set(def.cells.map(([c, r]) => cellKey(c, r)));

  // Edge connector bridges between adjacent cells in this piece
  const edgeSeen = new Set<string>();

  for (const [c, r] of def.cells) {
    const up = isUpTriangle(c, r);
    const pos = cellToWorldXZ(c, r);

    const mesh = new THREE.Mesh(up ? shared.blockUp : shared.blockDown, material);
    mesh.position.set(pos.x, 0, pos.z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    visualGroup.add(mesh);

    // Padded invisible hitbox for effortless thumb picking
    const hit = new THREE.Mesh(up ? shared.hitUp : shared.hitDown, hitMat);
    hit.position.set(pos.x, 0, pos.z);
    hit.userData.pieceId = def.id;
    group.add(hit);
    hitMeshes.push(hit);

    // Add tiny internal seam bridges across shared edges
    const edges = getCellEdgesXZ(c, r);
    for (const [a, b] of edges) {
      const k = edgeKey(a, b);
      if (edgeSeen.has(k)) {
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const len = Math.hypot(dx, dz) * 0.72;
        const bridgeGeom = new THREE.BoxGeometry(len, PIECE_HEIGHT * 0.56, 0.14);
        ownedGeoms.push(bridgeGeom);
        const bridge = new THREE.Mesh(bridgeGeom, bridgeMat);
        bridge.position.set((a.x + b.x) / 2, PIECE_HEIGHT * 0.34, (a.z + b.z) / 2);
        bridge.rotation.y = -Math.atan2(dz, dx);
        visualGroup.add(bridge);
      } else {
        edgeSeen.add(k);
      }
    }
  }

  // Silence unused variable if single-cell piece
  void cellSet;

  // Store piece local bounding center for smooth tray placement & pivot scaling
  return {
    group,
    visualGroup,
    material,
    hitMeshes,
    dispose: () => {
      material.dispose();
      bridgeMat.dispose();
      hitMat.dispose();
      for (const g of ownedGeoms) g.dispose();
    }
  };
}

/** Build a translucent ghost/hint preview group for a piece placed at an anchor. */
export function buildPreviewGroup(
  cells: readonly CellCoord[],
  colorHex: string,
  shared: SharedGeometries,
  opacity: number
): { group: THREE.Group; fillMat: THREE.MeshBasicMaterial; lineMat: THREE.LineBasicMaterial; dispose: () => void } {
  const group = new THREE.Group();
  const fillMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(colorHex),
    transparent: true,
    opacity,
    depthWrite: false
  });
  const lineMat = new THREE.LineBasicMaterial({
    color: new THREE.Color(colorHex).lerp(new THREE.Color(0xffffff), 0.3),
    transparent: true,
    opacity: Math.min(1, opacity + 0.45),
    depthWrite: false
  });

  const edgeCounts = new Map<string, { a: { x: number; z: number }; b: { x: number; z: number }; count: number }>();

  for (const [c, r] of cells) {
    const up = isUpTriangle(c, r);
    const pos = cellToWorldXZ(c, r);
    const mesh = new THREE.Mesh(up ? shared.ghostUp : shared.ghostDown, fillMat);
    mesh.position.set(pos.x, 0.005, pos.z);
    mesh.renderOrder = 2;
    group.add(mesh);

    for (const [a, b] of getCellEdgesXZ(c, r)) {
      const k = edgeKey(a, b);
      const ex = edgeCounts.get(k);
      if (ex) ex.count += 1;
      else edgeCounts.set(k, { a, b, count: 1 });
    }
  }

  const outlinePts: THREE.Vector3[] = [];
  for (const entry of edgeCounts.values()) {
    if (entry.count === 1) {
      outlinePts.push(
        new THREE.Vector3(entry.a.x, 0.095, entry.a.z),
        new THREE.Vector3(entry.b.x, 0.095, entry.b.z)
      );
    }
  }
  const lineGeom = new THREE.BufferGeometry().setFromPoints(outlinePts);
  const lines = new THREE.LineSegments(lineGeom, lineMat);
  lines.renderOrder = 3;
  group.add(lines);

  return {
    group,
    fillMat,
    lineMat,
    dispose: () => {
      fillMat.dispose();
      lineMat.dispose();
      lineGeom.dispose();
    }
  };
}

/** Tiny edge-safe helper to avoid unused import warning for CELL_SIDE in strict builds. */
export const _GEO_REF = CELL_SIDE;
