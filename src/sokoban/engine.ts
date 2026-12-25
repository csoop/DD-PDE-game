import * as THREE from 'three';
import type { SoundFX } from '../core/audio';
import type { QualityMode, WinStats } from '../game/engine';
import {
  TILE_SIZE,
  BOARD_BOTTOM_Y,
  buildGoalMarker,
  buildHintArrow,
  buildPawnGroup,
  createSokobanGeometries,
  type SokobanSharedGeometries
} from './geometry';
import {
  DIR_DELTA,
  buildFloorSet,
  buildGoalMap,
  countSeatedCrates,
  deltaToDir,
  findHintMoveBFS,
  findWalkPathBFS,
  isCrateCornerDeadlocked,
  isCrateOnValidGoal,
  isSokobanSolved,
  tryStep,
  type CratePosState
} from './grid';
import type { DirKey, GridPos, SokobanGoalDef, SokobanLevelDef, SokobanSnapshot } from './types';

export interface SokobanCallbacks {
  onLevelLoaded: (level: SokobanLevelDef, totalGoals: number) => void;
  onProgressChange: (seated: number, total: number, undoCount: number, moves: number) => void;
  onSnapshotChange: (levelId: number, snapshot: SokobanSnapshot | null) => void;
  onHintChange: (remaining: number) => void;
  onDeadlockNotice: (message: string) => void;
  onWin: (level: SokobanLevelDef, stats: WinStats) => void;
}

interface CrateRuntime {
  def: CratePosState;
  group: THREE.Group;
  bodyMat: THREE.MeshStandardMaterial;
  capMesh: THREE.Mesh;
  capMat: THREE.MeshBasicMaterial;
  baseColor: THREE.Color;
  hitMesh: THREE.Mesh;
  winWaveDelay: number;
  flashTime: number;
  seated: boolean;
  deadlocked: boolean;
  visualX: number;
  visualZ: number;
}

interface RippleFx {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  elapsed: number;
  duration: number;
}

interface ParticleFx {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  rz: number;
  elapsed: number;
  duration: number;
}

interface UndoEntry {
  player: GridPos;
  facing: DirKey;
  crates: CratePosState[];
  moves: number;
}

const FOV_DEG = 35;
const MAX_UNDO_STEPS = 50;
const FREE_HINTS_PER_LEVEL = 3;
const SWIPE_THRESHOLD_PX = 26;
const AUTO_WALK_STEP_SEC = 0.24;

function dirToRotY(dir: DirKey): number {
  switch (dir) {
    case 'down':
      return 0;
    case 'right':
      return Math.PI / 2;
    case 'up':
      return Math.PI;
    case 'left':
      return -Math.PI / 2;
  }
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

export class SokobanEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  public readonly audio: SoundFX;
  private readonly callbacks: SokobanCallbacks;

  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(FOV_DEG, 1, 0.5, 60);
  private readonly shadowLight: THREE.DirectionalLight;
  private readonly tableMesh: THREE.Mesh;
  private readonly stageRoot = new THREE.Group();
  private readonly fxRoot = new THREE.Group();

  private readonly sharedGeoms: SokobanSharedGeometries;
  private readonly rippleGeom: THREE.RingGeometry;
  private readonly particleGeom: THREE.BoxGeometry;

  private boardCleanups: Array<() => void> = [];
  private floorHitMeshes: THREE.Mesh[] = [];
  private crateHitMeshes: THREE.Mesh[] = [];
  private goalMarkers: Array<{ ringMat: THREE.MeshBasicMaterial; padMat: THREE.MeshBasicMaterial; colorMatched: boolean }> = [];

  private currentLevel: SokobanLevelDef | null = null;
  private floorSet = new Set<string>();
  private goalMap = new Map<string, SokobanGoalDef>();
  private player: GridPos = { x: 0, y: 0 };
  private facing: DirKey = 'down';
  private pawnVisualX = 0;
  private pawnVisualZ = 0;
  private pawnRotY = 0;
  private pawnTargetRotY = 0;
  private pawnHopTime = 0;
  private pawnHopDuration = 0.16;
  private pawnPushLean = 0;
  private pawnArmPush = 0;
  private pawnObj: ReturnType<typeof buildPawnGroup> | null = null;

  private crates: CrateRuntime[] = [];
  private centerOffsetX = 0;
  private centerOffsetZ = 0;

  private hintArrow: ReturnType<typeof buildHintArrow> | null = null;
  private hintCrateId: string | null = null;
  private hintDir: DirKey | null = null;
  private hintClock = 0;
  private hintsRemaining = FREE_HINTS_PER_LEVEL;

  private walkQueue: DirKey[] = [];
  private walkCooldown = 0;

  private undoStack: UndoEntry[] = [];
  private moves = 0;
  private undoCountUsed = 0;
  private hintsUsed = 0;
  private levelStartMs = 0;
  private won = false;
  private winWaveTimer = -1;
  private qualityMode: QualityMode = 'standard';

  private ripples: RippleFx[] = [];
  private particles: ParticleFx[] = [];
  private active = false;
  private disposed = false;
  private rafId: number | null = null;
  private lastFrameMs = 0;

  // Input state
  private pointerId: number | null = null;
  private downX = 0;
  private downY = 0;
  private lastStepAnchorX = 0;
  private lastStepAnchorY = 0;
  private didSwipe = false;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNDC = new THREE.Vector2();

  constructor(
    canvas: HTMLCanvasElement,
    renderer: THREE.WebGLRenderer,
    envTexture: THREE.Texture | null,
    audio: SoundFX,
    callbacks: SokobanCallbacks
  ) {
    this.canvas = canvas;
    this.renderer = renderer;
    this.audio = audio;
    this.callbacks = callbacks;

    this.scene.background = new THREE.Color(0xe6ebf2);
    this.scene.fog = new THREE.Fog(0xe6ebf2, 22, 42);
    if (envTexture) {
      this.scene.environment = envTexture;
    }

    const hemi = new THREE.HemisphereLight(0xffffff, 0xbec8da, 0.58);
    this.scene.add(hemi);

    this.shadowLight = new THREE.DirectionalLight(0xfffaf2, 1.38);
    this.shadowLight.position.set(5.2, 11.5, 5.8);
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

    const tableGeom = new THREE.PlaneGeometry(60, 60);
    tableGeom.rotateX(-Math.PI / 2);
    const tableMat = new THREE.MeshStandardMaterial({
      color: 0xe6ebf2,
      roughness: 0.96,
      metalness: 0,
      envMapIntensity: 0.15
    });
    this.tableMesh = new THREE.Mesh(tableGeom, tableMat);
    this.tableMesh.position.y = BOARD_BOTTOM_Y;
    this.tableMesh.receiveShadow = true;
    this.scene.add(this.tableMesh);

    this.sharedGeoms = createSokobanGeometries();
    this.rippleGeom = new THREE.RingGeometry(0.32, 0.48, 24);
    this.rippleGeom.rotateX(-Math.PI / 2);
    this.particleGeom = new THREE.BoxGeometry(0.11, 0.04, 0.11);

    this.scene.add(this.stageRoot);
    this.scene.add(this.fxRoot);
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
      this.pointerId = null;
      this.walkQueue = [];
    }
  }

  public setQualityMode(mode: QualityMode): void {
    this.qualityMode = mode;
    this.shadowLight.castShadow = mode === 'standard';
    if (this.active) this.handleResize();
  }

  public getLevelElapsedSec(): number {
    return Math.max(0, Math.round((performance.now() - this.levelStartMs) / 1000));
  }

  private gridToWorld(x: number, y: number): { x: number; z: number } {
    return {
      x: (x - this.centerOffsetX) * TILE_SIZE,
      z: (y - this.centerOffsetZ) * TILE_SIZE
    };
  }

  public loadLevel(level: SokobanLevelDef, snapshot?: SokobanSnapshot | null): void {
    this.clearStage();
    this.clearEffects();

    this.currentLevel = level;
    this.floorSet = buildFloorSet(level);
    this.goalMap = buildGoalMap(level.goals);
    this.centerOffsetX = (level.width - 1) / 2;
    this.centerOffsetZ = (level.height - 1) / 2;

    this.won = false;
    this.winWaveTimer = -1;
    this.walkQueue = [];
    this.undoStack = [];
    this.moves = snapshot?.moves ?? 0;
    this.undoCountUsed = 0;
    this.hintsUsed = 0;
    this.hintsRemaining = FREE_HINTS_PER_LEVEL;
    this.levelStartMs = performance.now();

    // Shared board materials matching PolyTri's exact matte-gray ABS palette
    const floorMatA = new THREE.MeshStandardMaterial({ color: 0x7c8596, roughness: 0.92, envMapIntensity: 0.25 });
    const floorMatB = new THREE.MeshStandardMaterial({ color: 0x737c8d, roughness: 0.92, envMapIntensity: 0.25 });
    const slabMat = new THREE.MeshStandardMaterial({ color: 0x8f98a8, roughness: 0.8, envMapIntensity: 0.3 });
    const wallMat = new THREE.MeshStandardMaterial({ color: 0xa7b0bf, roughness: 0.68, envMapIntensity: 0.36 });
    const hitMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false });
    this.boardCleanups.push(() => {
      floorMatA.dispose();
      floorMatB.dispose();
      slabMat.dispose();
      wallMat.dispose();
      hitMat.dispose();
    });

    // Floor tiles + tap-to-walk hit planes
    this.floorHitMeshes = [];
    for (const f of level.floors) {
      const wp = this.gridToWorld(f.x, f.y);
      const slab = new THREE.Mesh(this.sharedGeoms.floorSlab, slabMat);
      slab.position.set(wp.x, 0, wp.z);
      slab.receiveShadow = true;
      slab.castShadow = true;
      this.stageRoot.add(slab);

      const tile = new THREE.Mesh(this.sharedGeoms.floorTile, (f.x + f.y) % 2 === 0 ? floorMatA : floorMatB);
      tile.position.set(wp.x, 0.002, wp.z);
      tile.receiveShadow = true;
      this.stageRoot.add(tile);

      const hit = new THREE.Mesh(this.sharedGeoms.hitTile, hitMat);
      hit.position.set(wp.x, 0.02, wp.z);
      hit.userData = { kind: 'floor', gx: f.x, gy: f.y };
      this.stageRoot.add(hit);
      this.floorHitMeshes.push(hit);
    }

    // Raised beveled walls
    for (const w of level.walls) {
      const wp = this.gridToWorld(w.x, w.y);
      const mesh = new THREE.Mesh(this.sharedGeoms.wallBlock, wallMat);
      mesh.position.set(wp.x, 0, wp.z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.stageRoot.add(mesh);
    }

    // Goal markers
    this.goalMarkers = [];
    for (const g of level.goals) {
      const wp = this.gridToWorld(g.x, g.y);
      const marker = buildGoalMarker(g, level.colorMatched, this.sharedGeoms);
      marker.group.position.set(wp.x, 0, wp.z);
      this.stageRoot.add(marker.group);
      this.boardCleanups.push(marker.dispose);
      this.goalMarkers.push({ ringMat: marker.ringMat, padMat: marker.padMat, colorMatched: level.colorMatched });
    }

    // Crates
    this.crates = [];
    this.crateHitMeshes = [];
    for (const def of level.crates) {
      const savedPos = snapshot?.crates.find((c) => c.id === def.id);
      const cx = savedPos ? savedPos.x : def.x;
      const cy = savedPos ? savedPos.y : def.y;
      const baseColor = new THREE.Color(def.color);
      const bodyMat = new THREE.MeshStandardMaterial({
        color: baseColor,
        roughness: 0.18,
        metalness: 0.04,
        envMapIntensity: 0.72
      });
      const capMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.18
      });

      const group = new THREE.Group();
      const bodyMesh = new THREE.Mesh(this.sharedGeoms.crateBody, bodyMat);
      bodyMesh.castShadow = true;
      bodyMesh.receiveShadow = true;
      const capMesh = new THREE.Mesh(this.sharedGeoms.crateCap, capMat);
      const hitMesh = new THREE.Mesh(this.sharedGeoms.hitCrate, hitMat);
      hitMesh.userData = { kind: 'crate', crateId: def.id };
      group.add(bodyMesh, capMesh, hitMesh);

      const wp = this.gridToWorld(cx, cy);
      group.position.set(wp.x, 0, wp.z);
      this.stageRoot.add(group);
      this.crateHitMeshes.push(hitMesh);

      const rt: CrateRuntime = {
        def: { id: def.id, x: cx, y: cy, color: def.color },
        group,
        bodyMat,
        capMesh,
        capMat,
        baseColor,
        hitMesh,
        winWaveDelay: level.width > 0 ? (cx / level.width) * 0.4 : 0.2,
        flashTime: 0,
        seated: false,
        deadlocked: false,
        visualX: wp.x,
        visualZ: wp.z
      };
      this.crates.push(rt);
      this.boardCleanups.push(() => {
        bodyMat.dispose();
        capMat.dispose();
      });
    }

    // Player pusher pawn
    this.player = snapshot ? { ...snapshot.player } : { ...level.playerStart };
    this.facing = snapshot?.facing ?? 'down';
    const pw = this.gridToWorld(this.player.x, this.player.y);
    this.pawnVisualX = pw.x;
    this.pawnVisualZ = pw.z;
    this.pawnRotY = dirToRotY(this.facing);
    this.pawnTargetRotY = this.pawnRotY;
    this.pawnObj = buildPawnGroup();
    this.pawnObj.group.position.set(pw.x, 0, pw.z);
    this.pawnObj.group.rotation.y = this.pawnRotY;
    this.stageRoot.add(this.pawnObj.group);
    this.boardCleanups.push(this.pawnObj.dispose);

    // Floating hint arrow (hidden initially)
    this.hintArrow = buildHintArrow();
    this.hintArrow.group.visible = false;
    this.stageRoot.add(this.hintArrow.group);
    this.boardCleanups.push(this.hintArrow.dispose);

    this.refreshCrateVisualStates();
    this.fitCamera();
    this.callbacks.onLevelLoaded(level, level.goals.length);
    this.callbacks.onHintChange(this.hintsRemaining);
    this.emitProgress(false);
  }

  public resetLevel(): void {
    if (!this.currentLevel) return;
    this.audio.unlock();
    this.loadLevel(this.currentLevel, null);
    this.audio.playRevert();
    this.callbacks.onSnapshotChange(this.currentLevel.levelId, null);
  }

  public undo(): void {
    if (this.won || this.undoStack.length === 0 || !this.currentLevel) return;
    this.audio.unlock();
    this.walkQueue = [];
    this.clearHint();
    const prev = this.undoStack.pop()!;
    this.player = { ...prev.player };
    this.facing = prev.facing;
    this.setFacing(prev.facing);
    this.moves = prev.moves;
    for (const c of this.crates) {
      const saved = prev.crates.find((s) => s.id === c.def.id);
      if (saved) {
        c.def.x = saved.x;
        c.def.y = saved.y;
      }
    }
    this.undoCountUsed += 1;
    this.refreshCrateVisualStates();
    this.audio.playPickup();
    this.emitProgress();
  }

  public grantHints(count: number): void {
    this.hintsRemaining += Math.max(0, Math.floor(count));
    this.callbacks.onHintChange(this.hintsRemaining);
  }

  public triggerHint(): boolean {
    if (this.won || !this.currentLevel) return true;
    this.audio.unlock();
    if (this.hintsRemaining <= 0) return false;

    const crateStates = this.crates.map((c) => ({ ...c.def }));
    const res = findHintMoveBFS(this.currentLevel, this.floorSet, this.goalMap, this.player, crateStates, 22000);

    if (!res || res.deadlocked) {
      this.audio.playDeadlock();
      this.callbacks.onDeadlockNotice('当前局面已无解，点「撤销」或「重置」重试');
      return true;
    }

    if (res.dir) {
      this.hintsRemaining = Math.max(0, this.hintsRemaining - 1);
      this.hintsUsed += 1;
      this.callbacks.onHintChange(this.hintsRemaining);

      this.hintCrateId = res.crateId ?? null;
      this.hintDir = res.dir;
      this.hintClock = 0;

      if (this.hintArrow) {
        const target = res.pushPos
          ? res.pushPos
          : { x: this.player.x + DIR_DELTA[res.dir].x, y: this.player.y + DIR_DELTA[res.dir].y };
        const wp = this.gridToWorld(target.x, target.y);
        this.hintArrow.group.visible = true;
        this.hintArrow.group.position.set(wp.x, 0.96, wp.z);
        this.hintArrow.group.rotation.y = dirToRotY(res.dir);
      }

      this.audio.playHint();
    }
    return true;
  }

  private clearHint(): void {
    this.hintCrateId = null;
    this.hintDir = null;
    if (this.hintArrow) this.hintArrow.group.visible = false;
  }

  private setFacing(dir: DirKey): void {
    this.facing = dir;
    const target = dirToRotY(dir);
    let diff = target - this.pawnTargetRotY;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    this.pawnTargetRotY += diff;
  }

  private executeStep(dir: DirKey): boolean {
    if (this.won || !this.currentLevel) return false;
    this.audio.unlock();
    this.setFacing(dir);

    const crateStates = this.crates.map((c) => ({ ...c.def }));
    const res = tryStep(this.floorSet, this.goalMap, this.currentLevel.colorMatched, this.player, crateStates, dir);
    if (!res.moved) return false;

    // Push undo snapshot
    this.undoStack.push({
      player: { ...this.player },
      facing: this.facing,
      crates: crateStates,
      moves: this.moves
    });
    if (this.undoStack.length > MAX_UNDO_STEPS) {
      this.undoStack.shift();
    }

    this.player = res.nextPlayer;
    this.moves += 1;
    this.pawnHopDuration = this.walkQueue.length > 0 ? 0.22 : 0.16;
    this.pawnHopTime = this.pawnHopDuration;
    this.clearHint();

    let newlyDeadlocked = false;
    if (res.pushedCrateId) {
      this.pawnPushLean = 0.18;
      const movedState = res.nextCrates.find((c) => c.id === res.pushedCrateId)!;
      const rt = this.crates.find((c) => c.def.id === res.pushedCrateId)!;
      const wasSeated = rt.seated;
      rt.def.x = movedState.x;
      rt.def.y = movedState.y;

      const wp = this.gridToWorld(rt.def.x, rt.def.y);
      if (res.seatedGoal && !wasSeated) {
        rt.flashTime = 0.28;
        this.audio.playGoalSeat();
        this.spawnRipple(wp.x, wp.z, rt.def.color);
      } else {
        this.audio.playPush();
      }

      if (isCrateCornerDeadlocked(rt.def, this.floorSet, this.goalMap, this.currentLevel.colorMatched)) {
        newlyDeadlocked = true;
      }
    } else {
      this.audio.playStep();
    }

    this.refreshCrateVisualStates();
    this.emitProgress();

    if (newlyDeadlocked && !isSokobanSolved(this.crates.map((c) => c.def), this.goalMap, this.currentLevel.colorMatched)) {
      this.audio.playDeadlock();
      this.callbacks.onDeadlockNotice('有箱子卡进死角了，可点「撤销」回退');
    }

    this.checkWin();
    return true;
  }

  private refreshCrateVisualStates(): void {
    if (!this.currentLevel) return;
    for (const c of this.crates) {
      const seated = isCrateOnValidGoal(c.def, this.goalMap, this.currentLevel.colorMatched);
      const deadlocked = isCrateCornerDeadlocked(c.def, this.floorSet, this.goalMap, this.currentLevel.colorMatched);
      c.seated = seated;
      c.deadlocked = deadlocked;

      if (seated) {
        c.bodyMat.color.copy(c.baseColor).lerp(new THREE.Color(0xffffff), 0.12);
        c.capMat.color.setHex(0xffffff);
        c.capMat.opacity = 0.92;
      } else if (deadlocked) {
        c.bodyMat.color.copy(c.baseColor).multiplyScalar(0.55);
        c.capMat.opacity = 0.08;
      } else {
        c.bodyMat.color.copy(c.baseColor);
        c.capMat.opacity = 0.2;
      }
    }
  }

  private emitProgress(persist = true): void {
    if (!this.currentLevel) return;
    const seated = countSeatedCrates(this.crates.map((c) => c.def), this.goalMap, this.currentLevel.colorMatched);
    this.callbacks.onProgressChange(seated, this.currentLevel.goals.length, this.undoStack.length, this.moves);

    if (persist) {
      if (this.won || this.moves === 0) {
        this.callbacks.onSnapshotChange(this.currentLevel.levelId, null);
      } else {
        this.callbacks.onSnapshotChange(this.currentLevel.levelId, {
          player: { ...this.player },
          facing: this.facing,
          crates: this.crates.map((c) => ({ id: c.def.id, x: c.def.x, y: c.def.y })),
          moves: this.moves
        });
      }
    }
  }

  private checkWin(): void {
    if (!this.currentLevel || this.won) return;
    if (!isSokobanSolved(this.crates.map((c) => c.def), this.goalMap, this.currentLevel.colorMatched)) return;

    this.won = true;
    this.walkQueue = [];
    this.winWaveTimer = 0;
    this.clearHint();
    this.audio.playWin();
    this.spawnWinBurst();
    this.callbacks.onSnapshotChange(this.currentLevel.levelId, null);

    const level = this.currentLevel;
    const stats: WinStats = {
      elapsedSec: Math.max(1, Math.round((performance.now() - this.levelStartMs) / 1000)),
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

  private spawnRipple(x: number, z: number, colorHex: string): void {
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(colorHex),
      transparent: true,
      opacity: 0.65,
      depthWrite: false
    });
    const mesh = new THREE.Mesh(this.rippleGeom, mat);
    mesh.position.set(x, 0.05, z);
    mesh.renderOrder = 4;
    this.fxRoot.add(mesh);
    this.ripples.push({ mesh, mat, elapsed: 0, duration: 0.36 });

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
      pm.position.set(x, 0.6, z);
      this.fxRoot.add(pm);
      this.particles.push({
        mesh: pm,
        mat: pMat,
        vx: Math.cos(ang) * spd,
        vy: 1.8 + Math.random() * 1.2,
        vz: Math.sin(ang) * spd,
        rx: (Math.random() - 0.5) * 10,
        rz: (Math.random() - 0.5) * 10,
        elapsed: 0,
        duration: 0.42
      });
    }
  }

  private spawnWinBurst(): void {
    const colors = ['#2563EB', '#F59E0B', '#16A34A', '#E11D48', '#7C3AED', '#0891B2', '#F97316'];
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
      pm.position.set((Math.random() - 0.5) * 1.4, 0.7, (Math.random() - 0.5) * 1.2);
      pm.scale.setScalar(0.9 + Math.random() * 0.8);
      this.fxRoot.add(pm);
      this.particles.push({
        mesh: pm,
        mat: pMat,
        vx: Math.cos(ang) * spd,
        vy: 3.2 + Math.random() * 2.2,
        vz: Math.sin(ang) * spd,
        rx: (Math.random() - 0.5) * 14,
        rz: (Math.random() - 0.5) * 14,
        elapsed: 0,
        duration: 0.95 + Math.random() * 0.25
      });
    }
  }

  private fitCamera(): void {
    if (!this.currentLevel) return;
    const rect = this.canvas.getBoundingClientRect();
    const aspect = Math.max(0.4, rect.width / Math.max(1, rect.height));
    this.camera.aspect = aspect;

    const totalW = this.currentLevel.width * TILE_SIZE;
    const totalD = this.currentLevel.height * TILE_SIZE;
    const pitchRad = (59 * Math.PI) / 180;
    const sinP = Math.sin(pitchRad);
    const cosP = Math.cos(pitchRad);
    const tanV = Math.tan(((FOV_DEG * Math.PI) / 180) / 2);
    const tanH = tanV * aspect;

    const isPortrait = aspect < 0.9;
    const distW = (totalW * (isPortrait ? 1.26 : 1.32)) / 2 / tanH;
    const distD = ((totalD * (isPortrait ? 1.46 : 1.48) * sinP) / 2) / tanV + (totalD * cosP) / 2;
    const dist = Math.max(distW, distD, 8.2);

    this.camera.position.set(0, dist * sinP, dist * cosP);
    this.camera.lookAt(0, 0.1, 0.1);
    this.camera.updateProjectionMatrix();

    const half = Math.max(totalW, totalD) * 0.8 + 2;
    this.shadowLight.shadow.camera.left = -half;
    this.shadowLight.shadow.camera.right = half;
    this.shadowLight.shadow.camera.top = half;
    this.shadowLight.shadow.camera.bottom = -half;
    this.shadowLight.shadow.camera.updateProjectionMatrix();
  }

  private clearStage(): void {
    for (const fn of this.boardCleanups) fn();
    this.boardCleanups = [];
    this.floorHitMeshes = [];
    this.crateHitMeshes = [];
    this.goalMarkers = [];
    this.crates = [];
    this.pawnObj = null;
    this.hintArrow = null;
    this.hintCrateId = null;
    this.stageRoot.clear();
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

  private readonly handleResize = (): void => {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const w = parent.clientWidth || window.innerWidth;
    const h = parent.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.fitCamera();
  };

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (!this.active || this.won || this.pointerId !== null) return;
    this.audio.unlock();
    this.pointerId = e.pointerId;
    this.downX = e.clientX;
    this.downY = e.clientY;
    this.lastStepAnchorX = e.clientX;
    this.lastStepAnchorY = e.clientY;
    this.didSwipe = false;
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (!this.active || this.won || this.pointerId !== e.pointerId) return;
    const dx = e.clientX - this.lastStepAnchorX;
    const dy = e.clientY - this.lastStepAnchorY;
    if (Math.hypot(dx, dy) < SWIPE_THRESHOLD_PX) return;

    e.preventDefault();
    this.didSwipe = true;
    this.walkQueue = [];

    const dir: DirKey = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';
    this.executeStep(dir);
    this.lastStepAnchorX = e.clientX;
    this.lastStepAnchorY = e.clientY;
  };

  private readonly onPointerUpOrCancel = (e: PointerEvent): void => {
    if (!this.active || this.pointerId !== e.pointerId) return;
    this.pointerId = null;
    if (this.didSwipe || this.won) return;

    // Short tap: check if user tapped an adjacent crate (push directly!) or reachable floor (BFS walk!)
    const rect = this.canvas.getBoundingClientRect();
    this.pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointerNDC, this.camera);

    const crateHits = this.raycaster.intersectObjects(this.crateHitMeshes, false);
    if (crateHits.length > 0) {
      const id = crateHits[0].object.userData.crateId as string;
      const crate = this.crates.find((c) => c.def.id === id);
      if (crate) {
        const dir = deltaToDir(crate.def.x - this.player.x, crate.def.y - this.player.y);
        if (dir) {
          this.walkQueue = [];
          this.executeStep(dir);
          return;
        }
      }
    }

    const floorHits = this.raycaster.intersectObjects(this.floorHitMeshes, false);
    if (floorHits.length > 0) {
      const gx = floorHits[0].object.userData.gx as number;
      const gy = floorHits[0].object.userData.gy as number;
      const path = findWalkPathBFS(this.floorSet, this.crates.map((c) => c.def), this.player, { x: gx, y: gy });
      if (path && path.length > 0) {
        this.walkQueue = path;
        this.walkCooldown = 0;
      }
    }
  };

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (!this.active || this.won) return;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;

    switch (e.key) {
      case 'ArrowUp':
      case 'w':
      case 'W':
        e.preventDefault();
        this.walkQueue = [];
        this.executeStep('up');
        break;
      case 'ArrowDown':
      case 's':
      case 'S':
        e.preventDefault();
        this.walkQueue = [];
        this.executeStep('down');
        break;
      case 'ArrowLeft':
      case 'a':
      case 'A':
        e.preventDefault();
        this.walkQueue = [];
        this.executeStep('left');
        break;
      case 'ArrowRight':
      case 'd':
      case 'D':
        e.preventDefault();
        this.walkQueue = [];
        this.executeStep('right');
        break;
      case 'z':
      case 'Z':
        this.undo();
        break;
      case 'r':
      case 'R':
        this.resetLevel();
        break;
    }
  };

  private readonly handleVisibility = (): void => {
    if (!this.active) return;
    if (document.hidden) this.stopLoop();
    else {
      this.lastFrameMs = performance.now();
      this.startLoop();
    }
  };

  private bindEvents(): void {
    this.canvas.addEventListener('pointerdown', this.onPointerDown, { passive: false });
    window.addEventListener('pointermove', this.onPointerMove, { passive: false });
    window.addEventListener('pointerup', this.onPointerUpOrCancel);
    window.addEventListener('pointercancel', this.onPointerUpOrCancel);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('resize', this.handleResize);
    window.visualViewport?.addEventListener('resize', this.handleResize);
    document.addEventListener('visibilitychange', this.handleVisibility);
  }

  private unbindEvents(): void {
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUpOrCancel);
    window.removeEventListener('pointercancel', this.onPointerUpOrCancel);
    window.removeEventListener('keydown', this.onKeyDown);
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
    // Auto-walk BFS path at a comfortable, readable waddle pace
    if (this.walkQueue.length > 0 && !this.won) {
      this.walkCooldown -= dt;
      if (this.walkCooldown <= 0) {
        const nextDir = this.walkQueue.shift()!;
        const ok = this.executeStep(nextDir);
        if (!ok) this.walkQueue = [];
        this.walkCooldown = AUTO_WALK_STEP_SEC;
      }
    }

    // Smooth pawn slide + facing + hop + push lean
    if (this.pawnObj) {
      const pw = this.gridToWorld(this.player.x, this.player.y);
      const isAutoWalking = this.walkQueue.length > 0;
      const follow = 1 - Math.exp(-(isAutoWalking ? 12 : 18) * dt);
      this.pawnVisualX += (pw.x - this.pawnVisualX) * follow;
      this.pawnVisualZ += (pw.z - this.pawnVisualZ) * follow;
      this.pawnRotY += (this.pawnTargetRotY - this.pawnRotY) * (1 - Math.exp(-16 * dt));

      this.pawnObj.group.position.x = this.pawnVisualX;
      this.pawnObj.group.position.z = this.pawnVisualZ;
      this.pawnObj.group.rotation.y = this.pawnRotY;

      if (this.pawnHopTime > 0) {
        this.pawnHopTime = Math.max(0, this.pawnHopTime - dt);
        const phase = 1 - this.pawnHopTime / this.pawnHopDuration;
        this.pawnObj.body.position.y = Math.sin(phase * Math.PI) * 0.18;
      } else {
        this.pawnObj.body.position.y = 0;
      }

      if (this.pawnPushLean > 0) {
        this.pawnPushLean = Math.max(0, this.pawnPushLean - dt);
        const phase = this.pawnPushLean / 0.18;
        const thrust = Math.sin(phase * Math.PI);
        this.pawnObj.body.rotation.x = thrust * 0.28;
      } else {
        this.pawnObj.body.rotation.x = 0;
      }

      // Expressive pushing-hands animation: arms raise and reach straight forward when facing or pushing a crate!
      const frontDelta = DIR_DELTA[this.facing];
      const crateInFront = this.crates.some(
        (c) => c.def.x === this.player.x + frontDelta.x && c.def.y === this.player.y + frontDelta.y
      );
      const pushPulse = this.pawnPushLean > 0 ? Math.sin((this.pawnPushLean / 0.18) * Math.PI) : 0;
      const targetArmPush = Math.max(crateInFront ? 0.65 : 0, pushPulse * 1.15);
      this.pawnArmPush += (targetArmPush - this.pawnArmPush) * (1 - Math.exp(-18 * dt));

      // Rest pose: hands angled slightly down/relaxed; Push pose: arms thrust level & extended forward onto crate!
      const armPitch = (1 - Math.min(1, this.pawnArmPush)) * 0.42 - pushPulse * 0.12;
      const armReachZ = 0.02 + this.pawnArmPush * 0.14;
      const armLiftY = 0.3 + this.pawnArmPush * 0.04;
      // Subtle alternating walk swing when walking without pushing
      const walkSwing =
        this.pawnHopTime > 0 && !crateInFront
          ? Math.sin((this.pawnHopTime / this.pawnHopDuration) * Math.PI) * 0.28
          : 0;

      this.pawnObj.leftArm.position.set(-0.205, armLiftY, armReachZ);
      this.pawnObj.rightArm.position.set(0.205, armLiftY, armReachZ);
      this.pawnObj.leftArm.rotation.set(armPitch + walkSwing, 0.12 * this.pawnArmPush, 0);
      this.pawnObj.rightArm.rotation.set(armPitch - walkSwing, -0.12 * this.pawnArmPush, 0);
    }

    // Smooth crate sliding + emissive flash + win hop wave
    const crateFollow = 1 - Math.exp(-20 * dt);
    for (const c of this.crates) {
      const wp = this.gridToWorld(c.def.x, c.def.y);
      c.visualX += (wp.x - c.visualX) * crateFollow;
      c.visualZ += (wp.z - c.visualZ) * crateFollow;
      c.group.position.x = c.visualX;
      c.group.position.z = c.visualZ;

      if (c.flashTime > 0) {
        c.flashTime = Math.max(0, c.flashTime - dt);
        c.bodyMat.emissive.setRGB(1, 0.96, 0.84);
        c.bodyMat.emissiveIntensity = (c.flashTime / 0.28) * 0.42;
      } else if (this.winWaveTimer < 0) {
        c.bodyMat.emissiveIntensity = 0;
      }

      if (this.winWaveTimer >= 0) {
        const local = this.winWaveTimer - c.winWaveDelay;
        if (local > 0 && local < 0.44) {
          const hop = Math.sin((local / 0.44) * Math.PI);
          c.group.position.y = hop * 0.42;
          c.bodyMat.emissive.setRGB(1, 0.96, 0.84);
          c.bodyMat.emissiveIntensity = hop * 0.35;
        } else {
          c.group.position.y = 0;
          if (local >= 0.44) c.bodyMat.emissiveIntensity = 0;
        }
      }
    }

    if (this.winWaveTimer >= 0) {
      this.winWaveTimer += dt;
    }

    // Subtle pulsing goal rings
    this.hintClock += dt;
    const gPulse = 0.5 + 0.5 * Math.sin(this.hintClock * 3.4);
    for (const gm of this.goalMarkers) {
      gm.ringMat.opacity = (gm.colorMatched ? 0.68 : 0.48) + gPulse * 0.28;
    }

    // Floating hint arrow bounce
    if (this.hintArrow && this.hintArrow.group.visible && this.hintDir) {
      const bob = Math.sin(this.hintClock * 6.0) * 0.08;
      this.hintArrow.group.position.y = 0.98 + bob;
    }

    // Silence unused pointer anchor warnings
    void this.downX;
    void this.downY;
    void this.hintCrateId;

    // Ripples & particles
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const r = this.ripples[i];
      r.elapsed += dt;
      const t = Math.min(1, r.elapsed / r.duration);
      r.mesh.scale.setScalar(0.6 + easeOutCubic(t) * 1.9);
      r.mat.opacity = (1 - t) * 0.62;
      if (t >= 1) {
        this.fxRoot.remove(r.mesh);
        r.mat.dispose();
        this.ripples.splice(i, 1);
      }
    }

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const pt = this.particles[i];
      pt.elapsed += dt;
      const t = Math.min(1, pt.elapsed / pt.duration);
      pt.vy -= 9.5 * dt;
      pt.mesh.position.x += pt.vx * dt;
      pt.mesh.position.y += pt.vy * dt;
      pt.mesh.position.z += pt.vz * dt;
      pt.mesh.rotation.x += pt.rx * dt;
      pt.mesh.rotation.z += pt.rz * dt;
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
    this.setActive(false);
    this.clearStage();
    this.clearEffects();
    this.sharedGeoms.dispose();
    this.rippleGeom.dispose();
    this.particleGeom.dispose();
    this.tableMesh.geometry.dispose();
    (this.tableMesh.material as THREE.Material).dispose();
  }
}
