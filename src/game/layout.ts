import { getCellsWorldBounds } from '../core/triGrid';
import type { LevelDef } from '../core/types';

export interface TraySlot {
  pieceId: string;
  /** World XZ position for the piece group's origin when resting in the tray at trayScale. */
  x: number;
  z: number;
  /** Fixed visual center (world XZ) of this piece's tray slot for in-place 60° rotation. */
  slotCenterX: number;
  slotCenterZ: number;
  scale: number;
  /** Local visual center offset (unscaled) of the piece geometry relative to group origin. */
  localCenterX: number;
  localCenterZ: number;
}

export interface StageLayout {
  boardCenterX: number;
  boardCenterZ: number;
  /** World-space target center the camera looks at. */
  cameraTargetX: number;
  cameraTargetZ: number;
  /** Camera position in world space (angled miniature top-down view). */
  cameraX: number;
  cameraY: number;
  cameraZ: number;
  traySlots: Map<string, TraySlot>;
  trayScale: number;
}

/**
 * Dynamically computes both the compact tray piece positions (scaled down ~0.52–0.65x)
 * and the perspective camera framing so BOTH the board and all tray pieces fit comfortably
 * inside any portrait phone (9:16 to 9:21) or desktop landscape viewport without clipping.
 */
export function computeStageLayout(
  level: LevelDef,
  aspect: number,
  fovDeg: number
): StageLayout {
  const boardBounds = getCellsWorldBounds(level.boardCells);
  const boardPad = 0.24; // raised outer rim clearance
  const boardW = boardBounds.width + boardPad * 2;
  const boardD = boardBounds.depth + boardPad * 2;

  const piecesInfo = level.pieces.map((p) => {
    const b = getCellsWorldBounds(p.cells);
    return {
      id: p.id,
      w: b.width,
      d: b.depth,
      cx: b.centerX,
      cz: b.centerZ
    };
  });

  // Choose tray scale compactly so the board stays the unmistakable hero
  const pieceCount = level.pieces.length;
  const trayScale = pieceCount <= 2 ? 0.68 : pieceCount <= 4 ? 0.6 : pieceCount <= 6 ? 0.52 : 0.45;

  // Choose number of tray columns based on viewport orientation & piece count
  const isPortrait = aspect < 0.9;
  let cols = pieceCount <= 2 ? 2 : pieceCount <= 4 ? 2 : pieceCount <= 6 ? 3 : 4;
  if (!isPortrait && pieceCount >= 4 && pieceCount <= 6) cols = 3;
  if (!isPortrait && pieceCount >= 7) cols = 4;

  const rows = Math.ceil(pieceCount / cols);
  const gapX = level.allowRotation ? 0.68 : 0.55;
  const gapZ = level.allowRotation ? 0.62 : 0.5;

  // Compute per-row widths & heights so incomplete last rows (e.g. 5 pieces in 3 cols) center symmetrically
  const rowCounts: number[] = [];
  let remaining = pieceCount;
  for (let r = 0; r < rows; r++) {
    const count = Math.min(cols, remaining);
    rowCounts.push(count);
    remaining -= count;
  }

  const rowTotalWidths = new Array<number>(rows).fill(0);
  const rowDepths = new Array<number>(rows).fill(0);
  let cursor = 0;
  for (let r = 0; r < rows; r++) {
    const count = rowCounts[r];
    let wSum = 0;
    for (let c = 0; c < count; c++) {
      const info = piecesInfo[cursor + c];
      wSum += info.w * trayScale;
      rowDepths[r] = Math.max(rowDepths[r], info.d * trayScale);
    }
    rowTotalWidths[r] = wSum + gapX * Math.max(0, count - 1);
    cursor += count;
  }

  const trayTotalW = Math.max(...rowTotalWidths);
  const trayTotalD = rowDepths.reduce((s, d) => s + d, 0) + gapZ * (rows - 1);

  // Place tray cleanly below (+Z) the board
  const boardToTrayGap = isPortrait ? 0.9 : 0.78;
  const trayStartZ = boardBounds.maxZ + boardPad + boardToTrayGap;
  const trayStartX = boardBounds.centerX - trayTotalW / 2;

  const traySlots = new Map<string, TraySlot>();
  let rowZ = trayStartZ;
  cursor = 0;
  for (let r = 0; r < rows; r++) {
    const count = rowCounts[r];
    let colX = boardBounds.centerX - rowTotalWidths[r] / 2;
    for (let c = 0; c < count; c++) {
      const info = piecesInfo[cursor + c];
      const pw = info.w * trayScale;
      const cellCenterX = colX + pw / 2;
      const cellCenterZ = rowZ + rowDepths[r] / 2;

      traySlots.set(info.id, {
        pieceId: info.id,
        x: cellCenterX - info.cx * trayScale,
        z: cellCenterZ - info.cz * trayScale,
        slotCenterX: cellCenterX,
        slotCenterZ: cellCenterZ,
        scale: trayScale,
        localCenterX: info.cx,
        localCenterZ: info.cz
      });
      colX += pw + gapX;
    }
    cursor += count;
    rowZ += rowDepths[r] + gapZ;
  }

  // Combined world bounding box of board + tray
  const minX = Math.min(boardBounds.minX - boardPad, trayStartX);
  const maxX = Math.max(boardBounds.maxX + boardPad, trayStartX + trayTotalW);
  const minZ = boardBounds.minZ - boardPad;
  const maxZ = trayStartZ + trayTotalD;

  const totalW = maxX - minX;
  const totalD = maxZ - minZ;
  const centerX = (minX + maxX) / 2;
  const centerZ = (minZ + maxZ) / 2;

  // Perspective camera elevation angle (~60° pitch above XZ plane for crisp toy-box depth)
  const pitchRad = (61 * Math.PI) / 180;
  const sinP = Math.sin(pitchRad);
  const cosP = Math.cos(pitchRad);

  const vFovRad = (fovDeg * Math.PI) / 180;
  const tanHalfV = Math.tan(vFovRad / 2);
  const tanHalfH = tanHalfV * aspect;

  // Extra margin keeps content away from top HUD (~12%), bottom action bar (~13%), and iOS side-swipe edges (~9%)
  const widthFactor = isPortrait ? 1.24 : 1.28;
  const depthFactor = isPortrait ? 1.38 : 1.38;

  const distForW = (totalW * widthFactor) / 2 / tanHalfH;
  // Project totalD onto camera vertical plane via sin(pitch)
  const distForD = ((totalD * depthFactor * sinP) / 2) / tanHalfV + (totalD * cosP) / 2;

  // Also ensure the board itself isn't cropped tightly if tray is narrow
  const boardDistW = (boardW * 1.22) / 2 / tanHalfH;
  const boardDistD = ((boardD * 1.75 * sinP) / 2) / tanHalfV;

  const dist = Math.max(distForW, distForD, boardDistW, boardDistD, 7.5);

  // Subtle shift so board visually centers cleanly between top bar and bottom bar
  const lookZ = centerZ - (isPortrait ? 0.08 : 0.0);

  return {
    boardCenterX: boardBounds.centerX,
    boardCenterZ: boardBounds.centerZ,
    cameraTargetX: centerX,
    cameraTargetZ: lookZ,
    cameraX: centerX,
    cameraY: dist * sinP,
    cameraZ: lookZ + dist * cosP,
    traySlots,
    trayScale
  };
}
