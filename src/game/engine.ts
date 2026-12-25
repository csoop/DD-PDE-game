import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { SoundFX } from '../core/audio';
import {
  SNAP_THRESHOLD,
  anchorToWorldOffsetXZ,
  cellKey,
  getCellsWorldBounds,
  getRotatedCellsBounds,
  normalizeRotation,
  rotateCellsCW60,
  translateCells,
  worldOffsetToNearestAnchor
} from '../core/triGrid';
import type { CellCoord, LevelDef, PieceDef, PiecePlacementSnapshot } from '../core/types';
import {
  BOARD_BASE_BOTTOM_Y,
  buildBoardGroup,
  buildPieceGroup,
  buildPreviewGroup,
  createSharedGeometries,
  type SharedGeometries
} from './geometry';
import { computeHintPlan } from './hint';
import { computeStageLayout, type StageLayout } from './layout';

export type QualityMode = 'standard' | 'eco';

export interface WinStats {
  elapsedSec: number;
  moves: number;
  undoCount: number;
  hintsUsed: number;
}

export interface EngineCallbacks {
  onLevelLoaded: (level: LevelDef, totalCells: number) => void;
  onProgressChange: (filled: number, total: number, undoCount: number) => void;
  onSnapshotChange: (levelId: number, snapshot: PiecePlacementSnapshot[]) => void;
  onDragStateChange: (dragging: boolean) => void;
  onHintChange: (remaining: number) => void;
  onWin: (level: LevelDef, stats: WinStats) => void;
  onFirstMove: () => void;
  onSoundChange: (enabled: boolean) => void;
  onContextLost?: (lost: boolean) => void;
}

interface RippleEffect {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  elapsed: number;
  duration: number;
  maxScale: number;
}

interface ParticleEffect {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  vx: number;
  vy: number;
  vz: number;
  rotSpeedX: number;
  rotSpeedZ: number;
  elapsed: number;
  duration: number;
}

interface TweenState {
  startX: number;
  startY: number;
  startZ: number;
  startScale: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  targetScale: number;
  elapsed: number;
  duration: number;
  ease: 'outCubic' | 'outBack';
}

interface PieceRuntime {
  def: PieceDef;
  group: THREE.Group;
  visualGroup: THREE.Group;
  material: THREE.MeshStandardMaterial;
  hitMeshes: THREE.Mesh[];
  placedAnchor: CellCoord | null;
  rotationSteps: number;
  targetRotationY: number;
  scale: number;
  tween: TweenState | null;
  flashTime: number;
  winWaveDelay: number;
  dispose: () => void;
}

type UndoBatch = Array<{ pieceId: string; prevAnchor: CellCoord | null; prevRotationSteps: number }>;

const FOV_DEG = 34;
const DRAG_HEIGHT_Y = 0.78;
const MAX_UNDO_STEPS = 20;
const FREE_HINTS_PER_LEVEL = 3;
const ROTATE_TAP_DIST_PX = 8;
const ROTATE_TAP_MS = 220;

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function easeOutBack(t: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}

export class PolyTriEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly callbacks: EngineCallbacks;
  public readonly audio = new SoundFX();

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly pmrem: THREE.PMREMGenerator;
  private readonly sharedGeoms: SharedGeometries;
  private readonly shadowLight: THREE.DirectionalLight;
  private readonly tableMesh: THREE.Mesh;
  private readonly fxRoot = new THREE.Group();
  private readonly rippleGeom: THREE.RingGeometry;
  private readonly particleGeom: THREE.BoxGeometry;
  private ripples: RippleEffect[] = [];
  private particles: ParticleEffect[] = [];
  private qualityMode: QualityMode = 'standard';

  private readonly stageRoot = new THREE.Group();
  private boardCleanup: (() => void) | null = null;
  private ghostCleanup: (() => void) | null = null;
  private hintCleanup: (() => void) | null = null;

  private currentLevel: LevelDef | null = null;
  private boardSet = new Set<string>();
  private occupiedBy = new Map<string, string>();
  private pieces = new Map<string, PieceRuntime>();
  private allHitMeshes: THREE.Mesh[] = [];
  private layout: StageLayout | null = null;

  private ghostGroup: THREE.Group | null = null;
  private ghostPieceId: string | null = null;
  private validDropAnchor: CellCoord | null = null;

  private hintGroup: THREE.Group | null = null;
  private hintFillMat: THREE.MeshBasicMaterial | null = null;
  private hintLineMat: THREE.LineBasicMaterial | null = null;
  private hintPieceId: string | null = null;
  private hintAnchor: CellCoord | null = null;
  private hintsRemaining = FREE_HINTS_PER_LEVEL;
  private hintClock = 0;

  private undoStack: UndoBatch[] = [];
  private moves = 0;
  private undoCountUsed = 0;
  private hintsUsed = 0;
  private levelStartMs = 0;
  private won = false;
  private winWaveTimer = -1;
  private hasMovedOnce = false;

  // Pointer drag state
  private activePointerId: number | null = null;
  private draggingPiece: PieceRuntime | null = null;
  private dragStartAnchor: CellCoord | null = null;
  private dragStartRotation = 0;
  private dragPointerType = 'mouse';
  private dragElapsed = 0;
  private pointerDownClientX = 0;
  private pointerDownClientY = 0;
  private pointerDownMs = 0;
  private pendingTapPiece: PieceRuntime | null = null;
  private lastClientX = 0;
  private lastClientY = 0;
  private grabOffsetX = 0;
  private grabOffsetZ = 0;
  private targetDragX = 0;
  private targetDragZ = 0;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNDC = new THREE.Vector2();
  private readonly dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -DRAG_HEIGHT_Y);
  private readonly tempHit = new THREE.Vector3();

  private rafId: number | null = null;
  private lastFrameMs = 0;
  private active = true;
  private disposed = false;

  constructor(canvas: HTMLCanvasElement, callbacks: EngineCallbacks) {
    this.canvas = canvas;
    this.callbacks = callbacks;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance'
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.9;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xe6ebf2);
    this.scene.fog = new THREE.Fog(0xe6ebf2, 22, 42);

    this.camera = new THREE.PerspectiveCamera(FOV_DEG, 1, 0.5, 60);

    // Lightweight procedural studio reflections for crisp plastic bevel highlights
    this.pmrem = new THREE.PMREMGenerator(this.renderer);
    const envTex = this.pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = envTex;

    // Balanced studio lighting so colored molded blocks stay juicy and saturated
    const hemi = new THREE.HemisphereLight(0xffffff, 0xbec8da, 0.56);
    this.scene.add(hemi);

    this.shadowLight = new THREE.DirectionalLight(0xfffaf2, 1.38);
    this.shadowLight.position.set(5.5, 11.5, 6.2);
    this.shadowLight.castShadow = true;
    this.shadowLight.shadow.mapSize.set(1024, 1024);
    this.shadowLight.shadow.camera.near = 2;
    this.shadowLight.shadow.camera.far = 30;
    this.shadowLight.shadow.camera.left = -8;
    this.shadowLight.shadow.camera.right = 8;
    this.shadowLight.shadow.camera.top = 8;
    this.shadowLight.shadow.camera.bottom = -8;
    this.shadowLight.shadow.bias = -0.0005;
    this.shadowLight.shadow.normalBias = 0.025;
    this.scene.add(this.shadowLight);
    this.scene.add(this.shadowLight.target);

    const rimLight = new THREE.DirectionalLight(0xdceaff, 0.28);
    rimLight.position.set(-6, 5.5, -5.5);
    this.scene.add(rimLight);

    // Soft matte table surface receiving crisp contact shadows
    const tableGeom = new THREE.PlaneGeometry(60, 60);
    tableGeom.rotateX(-Math.PI / 2);
    const tableMat = new THREE.MeshStandardMaterial({
      color: 0xe6ebf2,
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.15
    });
    this.tableMesh = new THREE.Mesh(tableGeom, tableMat);
    this.tableMesh.position.y = BOARD_BASE_BOTTOM_Y;
    this.tableMesh.receiveShadow = true;
    this.scene.add(this.tableMesh);

    this.sharedGeoms = createSharedGeometries();
    this.rippleGeom = new THREE.RingGeometry(0.45, 0.62, 28);
    this.rippleGeom.rotateX(-Math.PI / 2);
    this.particleGeom = new THREE.BoxGeometry(0.11, 0.04, 0.11);

    this.scene.add(this.stageRoot);
    this.scene.add(this.fxRoot);

    this.bindEvents();
    this.handleResize();
    this.startLoop();
  }

  public loadLevel(level: LevelDef, initialSnapshot?: PiecePlacementSnapshot[]): void {
    this.clearStage();
    this.clearEffects();

    this.currentLevel = level;
    this.won = false;
    this.winWaveTimer = -1;
    this.moves = 0;
    this.undoCountUsed = 0;
    this.hintsUsed = 0;
    this.undoStack = [];
    this.hintsRemaining = FREE_HINTS_PER_LEVEL;
    this.levelStartMs = performance.now();
    this.boardSet = new Set(level.boardCells.map(([c, r]) => cellKey(c, r)));
    this.occupiedBy.clear();

    // Build recessed matte-gray board
    const builtBoard = buildBoardGroup(level.boardCells, this.sharedGeoms);
    this.boardCleanup = builtBoard.dispose;
    this.stageRoot.add(builtBoard.group);

    // Build glossy polyiamond pieces
    const boardBounds = getCellsWorldBounds(level.boardCells);
    this.allHitMeshes = [];

    for (const def of level.pieces) {
      const built = buildPieceGroup(def, this.sharedGeoms);
      const pBounds = getCellsWorldBounds(translateCells(def.cells, def.solution.anchor[0], def.solution.anchor[1]));
      const normWave = boardBounds.width > 0 ? (pBounds.centerX - boardBounds.minX) / boardBounds.width : 0.5;

      const initRot = normalizeRotation(level.allowRotation ? (def.initialRotation ?? 0) : 0);
      const initRotY = -(initRot * Math.PI) / 3;
      built.group.rotation.y = initRotY;

      const rt: PieceRuntime = {
        def,
        group: built.group,
        visualGroup: built.visualGroup,
        material: built.material,
        hitMeshes: built.hitMeshes,
        placedAnchor: null,
        rotationSteps: initRot,
        targetRotationY: initRotY,
        scale: 1,
        tween: null,
        flashTime: 0,
        winWaveDelay: Math.max(0, Math.min(1, normWave)) * 0.42,
        dispose: built.dispose
      };

      this.pieces.set(def.id, rt);
      this.allHitMeshes.push(...built.hitMeshes);
      this.stageRoot.add(built.group);
    }

    // Restore valid saved piece placements & rotations when refreshing mid-level
    if (initialSnapshot && initialSnapshot.length > 0) {
      for (const item of initialSnapshot) {
        const piece = this.pieces.get(item.pieceId);
        if (!piece) continue;
        if (this.currentLevel.allowRotation && typeof item.rotationSteps === 'number') {
          const rot = normalizeRotation(item.rotationSteps);
          piece.rotationSteps = rot;
          piece.targetRotationY = -(rot * Math.PI) / 3;
          piece.group.rotation.y = piece.targetRotationY;
        }
        if (item.anchor && this.canPlaceAt(piece, item.anchor, piece.rotationSteps)) {
          piece.placedAnchor = item.anchor;
          this.occupyPieceCells(piece, item.anchor);
        }
      }
    }

    this.recomputeLayout(true);
    this.updateShadowFrustum();

    this.callbacks.onLevelLoaded(level, this.boardSet.size);
    this.callbacks.onHintChange(this.hintsRemaining);
    this.emitProgress(false);
  }

  public setQualityMode(mode: QualityMode): void {
    this.qualityMode = mode;
    const targetDpr = mode === 'eco' ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(targetDpr);
    this.renderer.shadowMap.enabled = mode === 'standard';
    this.shadowLight.castShadow = mode === 'standard';
    this.handleResize();
  }

  public getQualityMode(): QualityMode {
    return this.qualityMode;
  }

  private getSnapshot(): PiecePlacementSnapshot[] {
    const out: PiecePlacementSnapshot[] = [];
    for (const p of this.pieces.values()) {
      out.push({ pieceId: p.def.id, anchor: p.placedAnchor, rotationSteps: p.rotationSteps });
    }
    return out;
  }

  private getPieceRotatedCenter(piece: PieceRuntime, rotSteps = piece.rotationSteps): { x: number; z: number } {
    const b = getRotatedCellsBounds(piece.def.cells, rotSteps);
    return { x: b.centerX, z: b.centerZ };
  }

  private getTrayTargetPos(piece: PieceRuntime, rotSteps = piece.rotationSteps): { x: number; z: number; scale: number } | null {
    const slot = this.layout?.traySlots.get(piece.def.id);
    if (!slot) return null;
    const rc = this.getPieceRotatedCenter(piece, rotSteps);
    return {
      x: slot.slotCenterX - rc.x * slot.scale,
      z: slot.slotCenterZ - rc.z * slot.scale,
      scale: slot.scale
    };
  }

  private spawnSnapRipple(x: number, z: number, colorHex: string): void {
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(colorHex),
      transparent: true,
      opacity: 0.62,
      depthWrite: false
    });
    const mesh = new THREE.Mesh(this.rippleGeom, mat);
    mesh.position.set(x, 0.04, z);
    mesh.scale.setScalar(0.6);
    mesh.renderOrder = 4;
    this.fxRoot.add(mesh);
    this.ripples.push({ mesh, mat, elapsed: 0, duration: 0.36, maxScale: 2.35 });

    // Subtle tiny plastic pop sparks
    const count = this.qualityMode === 'eco' ? 3 : 6;
    for (let i = 0; i < count; i++) {
      const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
      const spd = 1.4 + Math.random() * 1.1;
      const pMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(colorHex).lerp(new THREE.Color(0xffffff), Math.random() * 0.35),
        transparent: true,
        opacity: 0.95
      });
      const pm = new THREE.Mesh(this.particleGeom, pMat);
      pm.position.set(x, 0.25, z);
      this.fxRoot.add(pm);
      this.particles.push({
        mesh: pm,
        mat: pMat,
        vx: Math.cos(ang) * spd,
        vy: 1.9 + Math.random() * 1.1,
        vz: Math.sin(ang) * spd,
        rotSpeedX: (Math.random() - 0.5) * 10,
        rotSpeedZ: (Math.random() - 0.5) * 10,
        elapsed: 0,
        duration: 0.42
      });
    }
  }

  private spawnWinBurst(): void {
    if (!this.layout) return;
    const colors = ['#2563EB', '#F59E0B', '#16A34A', '#E11D48', '#7C3AED', '#0891B2', '#F97316'];
    const cx = this.layout.boardCenterX;
    const cz = this.layout.boardCenterZ;
    const count = this.qualityMode === 'eco' ? 14 : 28;
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 1.8 + Math.random() * 3.0;
      const pMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(colors[i % colors.length]),
        transparent: true,
        opacity: 1
      });
      const pm = new THREE.Mesh(this.particleGeom, pMat);
      pm.position.set(cx + (Math.random() - 0.5) * 1.2, 0.45, cz + (Math.random() - 0.5) * 1.0);
      pm.scale.setScalar(0.9 + Math.random() * 0.8);
      this.fxRoot.add(pm);
      this.particles.push({
        mesh: pm,
        mat: pMat,
        vx: Math.cos(ang) * spd,
        vy: 3.4 + Math.random() * 2.4,
        vz: Math.sin(ang) * spd,
        rotSpeedX: (Math.random() - 0.5) * 14,
        rotSpeedZ: (Math.random() - 0.5) * 14,
        elapsed: 0,
        duration: 0.95 + Math.random() * 0.3
      });
    }
  }

  private clearEffects(): void {
    for (const r of this.ripples) {
      this.fxRoot.remove(r.mesh);
      r.mat.dispose();
    }
    this.ripples = [];
    for (const p of this.particles) {
      this.fxRoot.remove(p.mesh);
      p.mat.dispose();
    }
    this.particles = [];
  }

  public resetLevel(): void {
    if (!this.currentLevel) return;
    this.audio.unlock();
    this.clearHint();
    this.clearGhost();
    this.won = false;
    this.winWaveTimer = -1;
    this.occupiedBy.clear();
    this.undoStack = [];
    this.moves = 0;
    this.undoCountUsed = 0;
    this.hintsUsed = 0;
    this.levelStartMs = performance.now();

    for (const piece of this.pieces.values()) {
      piece.placedAnchor = null;
      const initRot = normalizeRotation(this.currentLevel.allowRotation ? (piece.def.initialRotation ?? 0) : 0);
      this.setPieceRotationInstant(piece, initRot);
      this.animateToTray(piece, 0.22);
    }
    this.audio.playRevert();
    this.emitProgress();
  }

  private setPieceRotationInstant(piece: PieceRuntime, steps: number): void {
    const norm = normalizeRotation(steps);
    piece.rotationSteps = norm;
    piece.targetRotationY = -(norm * Math.PI) / 3;
    piece.group.rotation.y = piece.targetRotationY;
  }

  private rotatePieceInTrayCW60(piece: PieceRuntime): void {
    const prevRot = piece.rotationSteps;
    const nextRot = (prevRot + 1) % 6;
    piece.rotationSteps = nextRot;
    // Always step monotonically CW (-60°) so 5 -> 0 spins forward instead of whipping back 300°
    piece.targetRotationY -= Math.PI / 3;
    this.pushUndo([{ pieceId: piece.def.id, prevAnchor: null, prevRotationSteps: prevRot }]);
    this.animateToTray(piece, 0.14);
    this.audio.playRotate();
    this.emitProgress();
  }

  public undo(): void {
    if (this.won || this.draggingPiece || this.undoStack.length === 0) return;
    this.audio.unlock();
    const batch = this.undoStack.pop()!;
    this.clearHint();

    for (const entry of batch) {
      const piece = this.pieces.get(entry.pieceId);
      if (!piece) continue;
      this.releasePieceCells(piece);
      if (piece.rotationSteps !== entry.prevRotationSteps) {
        const diff = normalizeRotation(entry.prevRotationSteps - piece.rotationSteps);
        const signedStep = diff <= 3 ? diff : diff - 6;
        piece.rotationSteps = entry.prevRotationSteps;
        piece.targetRotationY -= (signedStep * Math.PI) / 3;
      }
      if (entry.prevAnchor) {
        piece.placedAnchor = entry.prevAnchor;
        this.occupyPieceCells(piece, entry.prevAnchor);
        const world = anchorToWorldOffsetXZ(entry.prevAnchor[0], entry.prevAnchor[1]);
        this.startTween(piece, world.x, 0, world.z, 1.0, 0.16, 'outBack');
      } else {
        piece.placedAnchor = null;
        this.animateToTray(piece, 0.18);
      }
    }

    this.undoCountUsed += 1;
    this.audio.playPickup();
    this.emitProgress();
  }

  public grantHints(count: number): void {
    this.hintsRemaining += Math.max(0, Math.floor(count));
    this.callbacks.onHintChange(this.hintsRemaining);
  }

  public getHintsRemaining(): number {
    return this.hintsRemaining;
  }

  public getLevelElapsedSec(): number {
    return Math.max(0, Math.round((performance.now() - this.levelStartMs) / 1000));
  }

  public getRenderer(): THREE.WebGLRenderer {
    return this.renderer;
  }

  public getEnvTexture(): THREE.Texture | null {
    return this.scene.environment;
  }

  public setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    if (active) {
      this.bindEvents();
      this.handleResize();
      this.startLoop();
    } else {
      this.unbindEvents();
      this.stopLoop();
      this.activePointerId = null;
      this.pendingTapPiece = null;
      this.draggingPiece = null;
      this.clearGhost();
    }
  }

  public getRendererInfo(): { webglVersion: string; dpr: number } {
    const gl = this.renderer.getContext();
    const version = gl ? String(gl.getParameter(gl.VERSION) ?? 'unknown') : 'unknown';
    return {
      webglVersion: version,
      dpr: this.renderer.getPixelRatio()
    };
  }

  public triggerHint(): boolean {
    if (this.won || this.draggingPiece || !this.currentLevel) return true;
    this.audio.unlock();
    if (this.hintsRemaining <= 0) return false;

    const placements = new Map<string, { anchor: CellCoord | null; rotationSteps: number }>();
    for (const p of this.pieces.values()) {
      placements.set(p.def.id, { anchor: p.placedAnchor, rotationSteps: p.rotationSteps });
    }

    const plan = computeHintPlan(this.currentLevel, placements);
    if (!plan) return true;

    // Only decrement hint charge when showing a new hint
    if (
      this.hintPieceId !== plan.pieceId ||
      !this.hintAnchor ||
      this.hintAnchor[0] !== plan.targetAnchor[0] ||
      this.hintAnchor[1] !== plan.targetAnchor[1]
    ) {
      this.hintsRemaining = Math.max(0, this.hintsRemaining - 1);
      this.hintsUsed += 1;
      this.callbacks.onHintChange(this.hintsRemaining);
    }

    // Conflict-free clearing: move blocking pieces (and misplaced target piece) back to tray
    const undoBatch: UndoBatch = [];
    const toClear = [...plan.blockingPieceIds];
    if (plan.shouldReturnHintedPiece) {
      toClear.push(plan.pieceId);
    }

    for (const id of toClear) {
      const p = this.pieces.get(id);
      if (!p || !p.placedAnchor) continue;
      undoBatch.push({ pieceId: id, prevAnchor: p.placedAnchor, prevRotationSteps: p.rotationSteps });
      this.releasePieceCells(p);
      p.placedAnchor = null;
      this.animateToTray(p, 0.22);
    }

    if (undoBatch.length > 0) {
      this.pushUndo(undoBatch);
      this.emitProgress();
    }

    this.showHint(plan.pieceId, plan.targetAnchor, plan.targetRotationSteps);
    this.audio.playHint();
    return true;
  }

  public toggleSound(): boolean {
    const next = !this.audio.isEnabled();
    this.audio.setEnabled(next);
    if (next) this.audio.unlock();
    this.callbacks.onSoundChange(next);
    return next;
  }

  /** Project the first unplaced piece and its target slot into viewport CSS coordinates for onboarding. */
  public getGuideScreenPoints(): { from: { x: number; y: number }; to: { x: number; y: number } } | null {
    if (!this.currentLevel || !this.layout || this.won) return null;
    const targetPiece = this.pieces.get(this.currentLevel.pieces[0]?.id ?? '');
    if (!targetPiece || targetPiece.placedAnchor !== null) return null;

    const slot = this.layout.traySlots.get(targetPiece.def.id);
    if (!slot) return null;

    const fromWorld = new THREE.Vector3(
      slot.x + slot.localCenterX * slot.scale,
      0.2,
      slot.z + slot.localCenterZ * slot.scale
    );

    const sol = targetPiece.def.solution.anchor;
    const solWorldXZ = anchorToWorldOffsetXZ(sol[0], sol[1]);
    const toWorld = new THREE.Vector3(
      solWorldXZ.x + slot.localCenterX,
      0.08,
      solWorldXZ.z + slot.localCenterZ
    );

    return {
      from: this.projectToScreen(fromWorld),
      to: this.projectToScreen(toWorld)
    };
  }

  private projectToScreen(point: THREE.Vector3): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    const p = point.clone().project(this.camera);
    return {
      x: rect.left + (p.x * 0.5 + 0.5) * rect.width,
      y: rect.top + (-p.y * 0.5 + 0.5) * rect.height
    };
  }

  private clearStage(): void {
    this.clearGhost();
    this.clearHint();
    this.draggingPiece = null;
    this.activePointerId = null;

    for (const p of this.pieces.values()) {
      this.stageRoot.remove(p.group);
      p.dispose();
    }
    this.pieces.clear();
    this.allHitMeshes = [];

    if (this.boardCleanup) {
      this.boardCleanup();
      this.boardCleanup = null;
    }
    this.stageRoot.clear();
  }

  private recomputeLayout(snapImmediately: boolean): void {
    if (!this.currentLevel) return;
    const rect = this.canvas.getBoundingClientRect();
    const aspect = Math.max(0.4, rect.width / Math.max(1, rect.height));
    this.layout = computeStageLayout(this.currentLevel, aspect, FOV_DEG);

    this.camera.aspect = aspect;
    this.camera.position.set(this.layout.cameraX, this.layout.cameraY, this.layout.cameraZ);
    this.camera.lookAt(this.layout.cameraTargetX, 0, this.layout.cameraTargetZ);
    this.camera.updateProjectionMatrix();

    if (snapImmediately) {
      for (const piece of this.pieces.values()) {
        if (piece === this.draggingPiece) continue;
        if (piece.placedAnchor) {
          const w = anchorToWorldOffsetXZ(piece.placedAnchor[0], piece.placedAnchor[1]);
          piece.group.position.set(w.x, 0, w.z);
          this.setPieceScale(piece, 1.0);
        } else {
          const target = this.getTrayTargetPos(piece);
          if (target) {
            piece.group.position.set(target.x, 0, target.z);
            this.setPieceScale(piece, target.scale);
          }
        }
        piece.tween = null;
      }
    }
  }

  private updateShadowFrustum(): void {
    if (!this.layout) return;
    const cx = this.layout.cameraTargetX;
    const cz = this.layout.cameraTargetZ;
    this.shadowLight.position.set(cx + 5.2, 11.5, cz + 5.8);
    this.shadowLight.target.position.set(cx, 0, cz);
    this.shadowLight.target.updateMatrixWorld();
    const half = 8.5;
    this.shadowLight.shadow.camera.left = -half;
    this.shadowLight.shadow.camera.right = half;
    this.shadowLight.shadow.camera.top = half;
    this.shadowLight.shadow.camera.bottom = -half;
    this.shadowLight.shadow.camera.updateProjectionMatrix();
  }

  private setPieceScale(piece: PieceRuntime, scale: number): void {
    piece.scale = scale;
    piece.group.scale.setScalar(scale);
  }

  private animateToTray(piece: PieceRuntime, duration: number): void {
    const target = this.getTrayTargetPos(piece);
    if (!target) return;
    this.startTween(piece, target.x, 0, target.z, target.scale, duration, 'outCubic');
  }

  private startTween(
    piece: PieceRuntime,
    targetX: number,
    targetY: number,
    targetZ: number,
    targetScale: number,
    duration: number,
    ease: 'outCubic' | 'outBack'
  ): void {
    piece.tween = {
      startX: piece.group.position.x,
      startY: piece.group.position.y,
      startZ: piece.group.position.z,
      startScale: piece.scale,
      targetX,
      targetY,
      targetZ,
      targetScale,
      elapsed: 0,
      duration,
      ease
    };
  }

  private releasePieceCells(piece: PieceRuntime): void {
    if (!piece.placedAnchor) return;
    const rotCells = rotateCellsCW60(piece.def.cells, piece.rotationSteps);
    for (const [c, r] of translateCells(rotCells, piece.placedAnchor[0], piece.placedAnchor[1])) {
      const k = cellKey(c, r);
      if (this.occupiedBy.get(k) === piece.def.id) {
        this.occupiedBy.delete(k);
      }
    }
  }

  private occupyPieceCells(piece: PieceRuntime, anchor: CellCoord): void {
    const rotCells = rotateCellsCW60(piece.def.cells, piece.rotationSteps);
    for (const [c, r] of translateCells(rotCells, anchor[0], anchor[1])) {
      this.occupiedBy.set(cellKey(c, r), piece.def.id);
    }
  }

  private canPlaceAt(piece: PieceRuntime, anchor: CellCoord, rotSteps = piece.rotationSteps): boolean {
    const rotCells = rotateCellsCW60(piece.def.cells, rotSteps);
    for (const [c, r] of translateCells(rotCells, anchor[0], anchor[1])) {
      const k = cellKey(c, r);
      if (!this.boardSet.has(k)) return false;
      const owner = this.occupiedBy.get(k);
      if (owner && owner !== piece.def.id) return false;
    }
    return true;
  }

  private pushUndo(batch: UndoBatch): void {
    if (batch.length === 0) return;
    this.undoStack.push(batch);
    if (this.undoStack.length > MAX_UNDO_STEPS) {
      this.undoStack.shift();
    }
  }

  private emitProgress(persistSnapshot = true): void {
    this.callbacks.onProgressChange(this.occupiedBy.size, this.boardSet.size, this.undoStack.length);
    if (persistSnapshot && this.currentLevel) {
      this.callbacks.onSnapshotChange(this.currentLevel.levelId, this.won ? [] : this.getSnapshot());
    }
  }

  private showGhost(piece: PieceRuntime, anchor: CellCoord): void {
    const world = anchorToWorldOffsetXZ(anchor[0], anchor[1]);
    const ghostKey = `${piece.def.id}_${piece.rotationSteps}`;
    if (this.ghostPieceId !== ghostKey) {
      this.clearGhost();
      const rotCells = rotateCellsCW60(piece.def.cells, piece.rotationSteps);
      const built = buildPreviewGroup(rotCells, piece.def.color, this.sharedGeoms, 0.34);
      this.ghostGroup = built.group;
      this.ghostCleanup = built.dispose;
      this.ghostPieceId = ghostKey;
      this.stageRoot.add(this.ghostGroup);
    }
    this.ghostGroup!.visible = true;
    this.ghostGroup!.position.set(world.x, 0, world.z);
  }

  private clearGhost(): void {
    if (this.ghostGroup) {
      this.stageRoot.remove(this.ghostGroup);
      this.ghostGroup = null;
    }
    if (this.ghostCleanup) {
      this.ghostCleanup();
      this.ghostCleanup = null;
    }
    this.ghostPieceId = null;
    this.validDropAnchor = null;
  }

  private showHint(pieceId: string, anchor: CellCoord, rotationSteps = 0): void {
    const piece = this.pieces.get(pieceId);
    if (!piece) return;
    this.clearHint();

    const rotCells = rotateCellsCW60(piece.def.cells, rotationSteps);
    const built = buildPreviewGroup(rotCells, piece.def.color, this.sharedGeoms, 0.28);
    this.hintGroup = built.group;
    this.hintFillMat = built.fillMat;
    this.hintLineMat = built.lineMat;
    this.hintCleanup = built.dispose;
    this.hintPieceId = pieceId;
    this.hintAnchor = anchor;
    this.hintClock = 0;

    const world = anchorToWorldOffsetXZ(anchor[0], anchor[1]);
    this.hintGroup.position.set(world.x, 0.015, world.z);
    this.stageRoot.add(this.hintGroup);
  }

  private clearHint(): void {
    if (this.hintGroup) {
      this.stageRoot.remove(this.hintGroup);
      this.hintGroup = null;
    }
    if (this.hintCleanup) {
      this.hintCleanup();
      this.hintCleanup = null;
    }
    this.hintFillMat = null;
    this.hintLineMat = null;
    this.hintPieceId = null;
    this.hintAnchor = null;
  }

  private getAntiOcclusionPx(): number {
    if (this.dragPointerType !== 'touch') return 0;
    const h = this.canvas.getBoundingClientRect().height;
    const full = Math.min(62, Math.max(46, h * 0.075));
    // Smoothly ramp in over the first ~90ms so touch pickup never visually teleports
    const t = Math.min(1, this.dragElapsed / 0.09);
    return full * easeOutCubic(t);
  }

  private projectPointerToDragPlane(clientX: number, clientY: number, offsetY: number): THREE.Vector3 | null {
    const rect = this.canvas.getBoundingClientRect();
    this.pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNDC.y = -((clientY - offsetY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointerNDC, this.camera);
    const hit = this.raycaster.ray.intersectPlane(this.dragPlane, this.tempHit);
    return hit ? hit.clone() : null;
  }

  private updateGhostForCurrentDrag(): void {
    const piece = this.draggingPiece;
    if (!piece) return;

    const candidate = worldOffsetToNearestAnchor(this.targetDragX, this.targetDragZ);
    const world = anchorToWorldOffsetXZ(candidate[0], candidate[1]);
    const dist = Math.hypot(world.x - this.targetDragX, world.z - this.targetDragZ);

    if (dist <= SNAP_THRESHOLD && this.canPlaceAt(piece, candidate)) {
      this.validDropAnchor = candidate;
      this.showGhost(piece, candidate);
    } else {
      this.validDropAnchor = null;
      if (this.ghostGroup) this.ghostGroup.visible = false;
    }
  }

  private beginDraggingPiece(piece: PieceRuntime): void {
    this.draggingPiece = piece;
    this.dragElapsed = 0;
    this.dragStartAnchor = piece.placedAnchor;
    this.dragStartRotation = piece.rotationSteps;
    piece.tween = null;

    if (piece.placedAnchor) {
      this.releasePieceCells(piece);
      piece.placedAnchor = null;
      this.emitProgress();
    }

    const hitPt = this.projectPointerToDragPlane(this.lastClientX, this.lastClientY, 0);
    const rc = this.getPieceRotatedCenter(piece);
    if (hitPt) {
      this.grabOffsetX = Math.max(-0.55, Math.min(0.55, piece.group.position.x + rc.x * piece.scale - hitPt.x));
      this.grabOffsetZ = Math.max(-0.55, Math.min(0.55, piece.group.position.z + rc.z * piece.scale - hitPt.z));
      this.targetDragX = hitPt.x + this.grabOffsetX - rc.x;
      this.targetDragZ = hitPt.z + this.grabOffsetZ - rc.z;
    } else {
      this.grabOffsetX = 0;
      this.grabOffsetZ = 0;
      this.targetDragX = piece.group.position.x;
      this.targetDragZ = piece.group.position.z;
    }

    this.audio.playPickup();
    this.callbacks.onDragStateChange(true);
    this.updateGhostForCurrentDrag();
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (this.won || this.activePointerId !== null) return;
    this.audio.unlock();

    const rect = this.canvas.getBoundingClientRect();
    this.pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointerNDC, this.camera);

    const hits = this.raycaster.intersectObjects(this.allHitMeshes, false);
    if (hits.length === 0) return;

    const pieceId = hits[0].object.userData.pieceId as string | undefined;
    if (!pieceId) return;
    const piece = this.pieces.get(pieceId);
    if (!piece) return;

    e.preventDefault();
    this.canvas.setPointerCapture(e.pointerId);
    this.activePointerId = e.pointerId;
    this.dragPointerType = e.pointerType || 'mouse';
    this.pointerDownClientX = e.clientX;
    this.pointerDownClientY = e.clientY;
    this.lastClientX = e.clientX;
    this.lastClientY = e.clientY;
    this.pointerDownMs = performance.now();

    // On rotation levels, defer lifting tray pieces until drag threshold is crossed so taps spin cleanly in place
    if (this.currentLevel?.allowRotation && piece.placedAnchor === null) {
      this.pendingTapPiece = piece;
      return;
    }

    this.pendingTapPiece = null;
    this.beginDraggingPiece(piece);
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (this.activePointerId !== e.pointerId) return;
    this.lastClientX = e.clientX;
    this.lastClientY = e.clientY;

    if (this.pendingTapPiece) {
      const dist = Math.hypot(e.clientX - this.pointerDownClientX, e.clientY - this.pointerDownClientY);
      if (dist > ROTATE_TAP_DIST_PX) {
        const p = this.pendingTapPiece;
        this.pendingTapPiece = null;
        this.beginDraggingPiece(p);
      }
      return;
    }

    if (!this.draggingPiece) return;
    e.preventDefault();
    this.refreshDragTarget();
  };

  private refreshDragTarget(): void {
    if (!this.draggingPiece) return;
    const rc = this.getPieceRotatedCenter(this.draggingPiece);
    const pt = this.projectPointerToDragPlane(this.lastClientX, this.lastClientY, this.getAntiOcclusionPx());
    if (!pt) return;

    this.targetDragX = pt.x + this.grabOffsetX - rc.x;
    this.targetDragZ = pt.z + this.grabOffsetZ - rc.z;
    this.updateGhostForCurrentDrag();
  }

  private readonly onPointerUpOrCancel = (e: PointerEvent): void => {
    if (this.activePointerId !== e.pointerId) return;

    // Quick tap on a tray piece in a rotation level -> rotate 60° clockwise in place!
    if (this.pendingTapPiece) {
      const piece = this.pendingTapPiece;
      this.pendingTapPiece = null;
      this.activePointerId = null;
      const elapsedMs = performance.now() - this.pointerDownMs;
      if (e.type === 'pointerup' && elapsedMs < 500) {
        this.rotatePieceInTrayCW60(piece);
      }
      return;
    }

    if (!this.draggingPiece) return;

    const piece = this.draggingPiece;
    const prevAnchor = this.dragStartAnchor;
    const prevRot = this.dragStartRotation;
    const dropAnchor = this.validDropAnchor;

    this.activePointerId = null;
    this.draggingPiece = null;
    this.dragStartAnchor = null;
    this.clearGhost();
    this.callbacks.onDragStateChange(false);

    if (dropAnchor) {
      piece.placedAnchor = dropAnchor;
      this.occupyPieceCells(piece, dropAnchor);
      const world = anchorToWorldOffsetXZ(dropAnchor[0], dropAnchor[1]);
      this.startTween(piece, world.x, 0, world.z, 1.0, 0.12, 'outBack');
      piece.flashTime = 0.26;
      this.audio.playSnap();

      const rc = this.getPieceRotatedCenter(piece);
      this.spawnSnapRipple(world.x + rc.x, world.z + rc.z, piece.def.color);

      const changed = !prevAnchor || prevAnchor[0] !== dropAnchor[0] || prevAnchor[1] !== dropAnchor[1];
      if (changed) {
        this.moves += 1;
        this.pushUndo([{ pieceId: piece.def.id, prevAnchor, prevRotationSteps: prevRot }]);
      }

      if (!this.hasMovedOnce) {
        this.hasMovedOnce = true;
        this.callbacks.onFirstMove();
      }

      if (
        this.hintPieceId === piece.def.id &&
        this.hintAnchor &&
        this.hintAnchor[0] === dropAnchor[0] &&
        this.hintAnchor[1] === dropAnchor[1]
      ) {
        this.clearHint();
      }

      this.emitProgress();
      this.checkWinCondition();
    } else {
      piece.placedAnchor = null;
      this.animateToTray(piece, 0.18);
      this.audio.playRevert();
      if (prevAnchor) {
        this.pushUndo([{ pieceId: piece.def.id, prevAnchor, prevRotationSteps: prevRot }]);
        this.emitProgress();
      }
    }
  };

  private checkWinCondition(): void {
    if (!this.currentLevel || this.won) return;
    if (this.occupiedBy.size !== this.boardSet.size) return;

    this.won = true;
    this.winWaveTimer = 0;
    this.clearHint();
    this.audio.playWin();
    this.spawnWinBurst();
    if (this.currentLevel) {
      this.callbacks.onSnapshotChange(this.currentLevel.levelId, []);
    }

    const elapsedSec = Math.max(1, Math.round((performance.now() - this.levelStartMs) / 1000));
    const level = this.currentLevel;
    const stats: WinStats = {
      elapsedSec,
      moves: this.moves,
      undoCount: this.undoCountUsed,
      hintsUsed: this.hintsUsed
    };
    window.setTimeout(() => {
      if (this.won && this.currentLevel?.levelId === level.levelId) {
        this.callbacks.onWin(level, stats);
      }
    }, 860);
  }

  private readonly handleResize = (): void => {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const w = parent.clientWidth || window.innerWidth;
    const h = parent.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.recomputeLayout(true);
    this.updateShadowFrustum();
  };

  private readonly handleVisibility = (): void => {
    if (!this.active) return;
    if (document.hidden) {
      this.stopLoop();
    } else {
      this.lastFrameMs = performance.now();
      this.startLoop();
    }
  };

  private readonly handleContextLost = (e: Event): void => {
    e.preventDefault();
    this.stopLoop();
    this.callbacks.onContextLost?.(true);
  };

  private readonly handleContextRestored = (): void => {
    this.callbacks.onContextLost?.(false);
    this.handleResize();
    this.startLoop();
  };

  private readonly preventDefaultEvent = (e: Event): void => {
    e.preventDefault();
  };

  private bindEvents(): void {
    this.canvas.addEventListener('pointerdown', this.onPointerDown, { passive: false });
    this.canvas.addEventListener('contextmenu', this.preventDefaultEvent);
    this.canvas.addEventListener('webglcontextlost', this.handleContextLost, false);
    this.canvas.addEventListener('webglcontextrestored', this.handleContextRestored, false);
    document.addEventListener('gesturestart', this.preventDefaultEvent, { passive: false });
    window.addEventListener('pointermove', this.onPointerMove, { passive: false });
    window.addEventListener('pointerup', this.onPointerUpOrCancel);
    window.addEventListener('pointercancel', this.onPointerUpOrCancel);
    window.addEventListener('resize', this.handleResize);
    window.visualViewport?.addEventListener('resize', this.handleResize);
    document.addEventListener('visibilitychange', this.handleVisibility);
  }

  private unbindEvents(): void {
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('contextmenu', this.preventDefaultEvent);
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);
    document.removeEventListener('gesturestart', this.preventDefaultEvent);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUpOrCancel);
    window.removeEventListener('pointercancel', this.onPointerUpOrCancel);
    window.removeEventListener('resize', this.handleResize);
    window.visualViewport?.removeEventListener('resize', this.handleResize);
    document.removeEventListener('visibilitychange', this.handleVisibility);
  }

  private startLoop(): void {
    if (this.rafId !== null || this.disposed || !this.active) return;
    this.lastFrameMs = performance.now();
    const tick = (now: number) => {
      if (this.disposed || !this.active) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameMs) / 1000));
      this.lastFrameMs = now;
      this.update(dt);
      this.renderer.render(this.scene, this.camera);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private update(dt: number): void {
    // Promote a long-held tap on a rotation level into drag mode smoothly
    if (this.pendingTapPiece && performance.now() - this.pointerDownMs > ROTATE_TAP_MS) {
      const p = this.pendingTapPiece;
      this.pendingTapPiece = null;
      this.beginDraggingPiece(p);
    }

    // Active drag smooth follow + lift + scale up to 1.05x
    if (this.draggingPiece) {
      const prevElapsed = this.dragElapsed;
      this.dragElapsed += dt;
      if (this.dragPointerType === 'touch' && prevElapsed < 0.12) {
        this.refreshDragTarget();
      }
      const p = this.draggingPiece;
      const follow = 1 - Math.exp(-28 * dt);
      p.group.position.x += (this.targetDragX - p.group.position.x) * follow;
      p.group.position.z += (this.targetDragZ - p.group.position.z) * follow;
      p.group.position.y += (DRAG_HEIGHT_Y - p.group.position.y) * (1 - Math.exp(-24 * dt));
      const nextScale = p.scale + (1.05 - p.scale) * (1 - Math.exp(-24 * dt));
      this.setPieceScale(p, nextScale);
    }

    // Piece tweens, smooth 60° rotation spin & emissive snap flashes
    for (const p of this.pieces.values()) {
      const rotDiff = p.targetRotationY - p.group.rotation.y;
      if (Math.abs(rotDiff) > 0.001) {
        p.group.rotation.y += rotDiff * (1 - Math.exp(-22 * dt));
      } else {
        p.group.rotation.y = p.targetRotationY;
      }

      if (p.tween) {
        p.tween.elapsed += dt;
        const t = Math.min(1, p.tween.elapsed / p.tween.duration);
        const k = p.tween.ease === 'outBack' ? easeOutBack(t) : easeOutCubic(t);
        p.group.position.x = p.tween.startX + (p.tween.targetX - p.tween.startX) * k;
        p.group.position.y = p.tween.startY + (p.tween.targetY - p.tween.startY) * k;
        p.group.position.z = p.tween.startZ + (p.tween.targetZ - p.tween.startZ) * k;
        this.setPieceScale(p, p.tween.startScale + (p.tween.targetScale - p.tween.startScale) * k);
        if (t >= 1) {
          p.group.position.set(p.tween.targetX, p.tween.targetY, p.tween.targetZ);
          this.setPieceScale(p, p.tween.targetScale);
          p.tween = null;
        }
      }

      if (p.flashTime > 0) {
        p.flashTime = Math.max(0, p.flashTime - dt);
        const intensity = (p.flashTime / 0.26) * 0.42;
        p.material.emissive.setRGB(1, 1, 1);
        p.material.emissiveIntensity = intensity;
      } else if (p.material.emissiveIntensity > 0 && this.winWaveTimer < 0) {
        p.material.emissiveIntensity = 0;
      }
    }

    // Pulsing hint indicator
    if (this.hintFillMat && this.hintLineMat) {
      this.hintClock += dt;
      const pulse = 0.5 + 0.5 * Math.sin(this.hintClock * 5.2);
      this.hintFillMat.opacity = 0.16 + pulse * 0.24;
      this.hintLineMat.opacity = 0.52 + pulse * 0.48;
    }

    // Win celebration wave across all placed pieces (left -> right)
    if (this.winWaveTimer >= 0) {
      this.winWaveTimer += dt;
      for (const p of this.pieces.values()) {
        const local = this.winWaveTimer - p.winWaveDelay;
        if (local > 0 && local < 0.44) {
          const phase = local / 0.44;
          const hop = Math.sin(phase * Math.PI);
          p.visualGroup.position.y = hop * 0.46;
          p.material.emissive.setRGB(1, 0.96, 0.86);
          p.material.emissiveIntensity = hop * 0.35;
        } else {
          p.visualGroup.position.y = 0;
          if (local >= 0.44) {
            p.material.emissiveIntensity = 0;
          }
        }
      }
    }

    // Update snap ripple rings
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const r = this.ripples[i];
      r.elapsed += dt;
      const t = Math.min(1, r.elapsed / r.duration);
      const ease = easeOutCubic(t);
      r.mesh.scale.setScalar(0.55 + ease * (r.maxScale - 0.55));
      r.mat.opacity = (1 - t) * 0.58;
      if (t >= 1) {
        this.fxRoot.remove(r.mesh);
        r.mat.dispose();
        this.ripples.splice(i, 1);
      }
    }

    // Update snap sparks & win confetti particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const pt = this.particles[i];
      pt.elapsed += dt;
      const t = Math.min(1, pt.elapsed / pt.duration);
      pt.vy -= 9.5 * dt;
      pt.mesh.position.x += pt.vx * dt;
      pt.mesh.position.y += pt.vy * dt;
      pt.mesh.position.z += pt.vz * dt;
      pt.mesh.rotation.x += pt.rotSpeedX * dt;
      pt.mesh.rotation.z += pt.rotSpeedZ * dt;
      pt.mat.opacity = t < 0.65 ? 1 : 1 - (t - 0.65) / 0.35;
      if (t >= 1 || pt.mesh.position.y < -0.3) {
        this.fxRoot.remove(pt.mesh);
        pt.mat.dispose();
        this.particles.splice(i, 1);
      }
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.stopLoop();
    this.clearStage();
    this.clearEffects();
    this.rippleGeom.dispose();
    this.particleGeom.dispose();
    this.sharedGeoms.dispose();
    this.tableMesh.geometry.dispose();
    (this.tableMesh.material as THREE.Material).dispose();
    this.pmrem.dispose();
    this.renderer.dispose();

    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('contextmenu', this.preventDefaultEvent);
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);
    document.removeEventListener('gesturestart', this.preventDefaultEvent);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUpOrCancel);
    window.removeEventListener('pointercancel', this.onPointerUpOrCancel);
    window.removeEventListener('resize', this.handleResize);
    window.visualViewport?.removeEventListener('resize', this.handleResize);
    document.removeEventListener('visibilitychange', this.handleVisibility);
  }
}
