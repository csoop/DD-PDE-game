import { trackEvent } from './core/analytics';
import { PolyTriEngine } from './game/engine';
import { LEVELS } from './levels/levels';
import './styles.css';
import { HudController, loadProgress, saveProgress } from './ui/hud';

const bootStartMs = performance.now();
const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
const loadingScreen = document.getElementById('loading-screen')!;
const progress = loadProgress();

let hud: HudController;
let currentClearedInSession = false;

const reportAbandonIfStuck = (): void => {
  if (currentClearedInSession) return;
  const elapsed = engine.getLevelElapsedSec();
  if (elapsed >= 60) {
    trackEvent('level_abandon', {
      level_id: progress.currentLevelId,
      elapsed_sec: elapsed
    });
  }
};

const engine = new PolyTriEngine(canvas, {
  onLevelLoaded: (level, totalCells) => {
    currentClearedInSession = false;
    hud?.setLevelInfo(level, totalCells);
  },
  onProgressChange: (filled, total, undoCount) => hud?.setProgress(filled, total, undoCount),
  onSnapshotChange: (levelId, placements) => {
    const hasAny = placements.some((p) => p.anchor !== null);
    progress.snapshot = hasAny ? { levelId, placements } : undefined;
    saveProgress(progress);
  },
  onDragStateChange: (dragging) => hud?.setDragging(dragging),
  onHintChange: (remaining) => hud?.setHintRemaining(remaining),
  onFirstMove: () => hud?.dismissGuide(),
  onSoundChange: (enabled) => hud?.updateSoundIcon(enabled),
  onContextLost: (lost) => hud?.setWebGLLost(lost),
  onWin: (level, stats) => {
    currentClearedInSession = true;
    if (!progress.clearedLevelIds.includes(level.levelId)) {
      progress.clearedLevelIds.push(level.levelId);
    }
    progress.snapshot = undefined;
    saveProgress(progress);
    trackEvent('level_complete', {
      level_id: level.levelId,
      duration_sec: stats.elapsedSec,
      moves: stats.moves,
      undo_count: stats.undoCount,
      hints_used: stats.hintsUsed
    });
    hud?.showWin(level, stats.elapsedSec, stats.moves);
  }
});

engine.audio.setEnabled(progress.soundEnabled);
engine.audio.setHapticEnabled(progress.hapticEnabled);
if (progress.qualityMode === 'eco') {
  engine.setQualityMode('eco');
}

const selectLevel = (levelId: number, restoreSaved = false): void => {
  if (!restoreSaved) {
    reportAbandonIfStuck();
  }
  const level = LEVELS.find((l) => l.levelId === levelId) ?? LEVELS[0];
  const isReplay = progress.clearedLevelIds.includes(level.levelId);
  progress.currentLevelId = level.levelId;
  const snap = restoreSaved && progress.snapshot?.levelId === level.levelId ? progress.snapshot.placements : undefined;
  if (!restoreSaved) {
    progress.snapshot = undefined;
  }
  saveProgress(progress);
  engine.loadLevel(level, snap);
  trackEvent('level_start', {
    level_id: level.levelId,
    is_replay: isReplay,
    cell_count: level.boardCells.length
  });
};

hud = new HudController(
  LEVELS,
  engine,
  progress,
  (id) => selectLevel(id, false),
  () => trackEvent('hint_refill_click', { level_id: progress.currentLevelId })
);

// Load saved level (restoring any mid-level placements)
selectLevel(progress.currentLevelId, true);

// Abandon tracking when closing or hiding tab
window.addEventListener('pagehide', reportAbandonIfStuck);

// Fade out pure-CSS loader right after the first WebGL frame is painted
requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    const info = engine.getRendererInfo();
    trackEvent('game_load_complete', {
      load_ms: Math.round(performance.now() - bootStartMs),
      webgl_version: info.webglVersion,
      dpr: info.dpr,
      quality_mode: progress.qualityMode
    });
    loadingScreen.classList.add('fade-out');
    window.setTimeout(() => loadingScreen.remove(), 400);
  });
});

// Register lightweight offline Service Worker in production builds
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
