import { trackEvent } from './core/analytics';
import { PolyTriEngine } from './game/engine';
import { buildDailyChallenge, getTodayDateKey } from './levels/daily';
import { LEVELS } from './levels/levels';
import { buildDailySokobanChallenge } from './sokoban/daily';
import { SokobanEngine } from './sokoban/engine';
import { SOKOBAN_LEVELS } from './sokoban/levels';
import './styles.css';
import { HudController, isLevelUnlocked, loadProgress, saveProgress, type GameMode } from './ui/hud';

const bootStartMs = performance.now();
const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
const loadingScreen = document.getElementById('loading-screen')!;
const progress = loadProgress();

let hud: HudController;
let activeMode: GameMode = progress.lastMode;
let currentClearedInSession = false;
let activeIsDaily = false;
let activeLevelId = activeMode === 'sokoban' ? progress.sokoban.currentLevelId : progress.currentLevelId;

const reportAbandonIfStuck = (): void => {
  if (currentClearedInSession) return;
  const elapsed =
    activeMode === 'sokoban' ? sokobanEngine.getLevelElapsedSec() : puzzleEngine.getLevelElapsedSec();
  if (elapsed >= 60) {
    trackEvent('level_abandon', {
      mode: activeMode,
      level_id: activeIsDaily ? 0 : activeLevelId,
      is_daily: activeIsDaily,
      elapsed_sec: elapsed
    });
  }
};

const puzzleEngine = new PolyTriEngine(canvas, {
  onLevelLoaded: (level, totalCells) => {
    currentClearedInSession = false;
    activeIsDaily = Boolean(level.isDaily);
    activeLevelId = level.levelId;
    hud?.setPuzzleLevelInfo(level, totalCells);
  },
  onProgressChange: (filled, total, undoCount) => {
    if (activeMode === 'puzzle') hud?.setProgress(filled, total, undoCount);
  },
  onSnapshotChange: (levelId, placements) => {
    if (activeIsDaily || activeMode !== 'puzzle') return;
    const hasAny = placements.some((p) => p.anchor !== null || (p.rotationSteps ?? 0) !== 0);
    progress.snapshot = hasAny ? { levelId, placements } : undefined;
    saveProgress(progress);
  },
  onDragStateChange: (dragging) => hud?.setDragging(dragging),
  onHintChange: (remaining) => {
    if (activeMode === 'puzzle') hud?.setHintRemaining(remaining);
  },
  onFirstMove: () => hud?.dismissGuide(),
  onSoundChange: (enabled) => hud?.updateSoundIcon(enabled),
  onContextLost: (lost) => hud?.setWebGLLost(lost),
  onWin: (level, stats) => {
    currentClearedInSession = true;
    if (level.isDaily && level.dateKey) {
      if (!progress.dailyClearedDates.includes(level.dateKey)) {
        progress.dailyClearedDates.push(level.dateKey);
      }
      saveProgress(progress);
    } else {
      if (!progress.clearedLevelIds.includes(level.levelId)) {
        progress.clearedLevelIds.push(level.levelId);
      }
      progress.snapshot = undefined;
      saveProgress(progress);
    }
    trackEvent('level_complete', {
      mode: 'puzzle',
      level_id: level.isDaily ? 0 : level.levelId,
      is_daily: Boolean(level.isDaily),
      duration_sec: stats.elapsedSec,
      moves: stats.moves,
      undo_count: stats.undoCount,
      hints_used: stats.hintsUsed
    });
    hud?.showWin(Boolean(level.isDaily), level.levelId, level.dateKey, stats);
  }
});

// Reuse the exact same WebGLRenderer, RoomEnvironment texture & SoundFX for zero-overhead mode switching!
const sokobanEngine = new SokobanEngine(
  canvas,
  puzzleEngine.getRenderer(),
  puzzleEngine.getEnvTexture(),
  puzzleEngine.audio,
  {
    onLevelLoaded: (level, totalGoals) => {
      currentClearedInSession = false;
      activeIsDaily = Boolean(level.isDaily);
      activeLevelId = level.levelId;
      hud?.setSokobanLevelInfo(level, totalGoals);
    },
    onProgressChange: (seated, total, undoCount) => {
      if (activeMode === 'sokoban') hud?.setProgress(seated, total, undoCount);
    },
    onSnapshotChange: (levelId, snap) => {
      if (activeIsDaily || activeMode !== 'sokoban') return;
      progress.sokoban.snapshot = snap ? { levelId, data: snap } : undefined;
      saveProgress(progress);
    },
    onHintChange: (remaining) => {
      if (activeMode === 'sokoban') hud?.setHintRemaining(remaining);
    },
    onDeadlockNotice: (msg) => hud?.showToast(msg),
    onWin: (level, stats) => {
      currentClearedInSession = true;
      if (level.isDaily && level.dateKey) {
        if (!progress.sokoban.dailyClearedDates.includes(level.dateKey)) {
          progress.sokoban.dailyClearedDates.push(level.dateKey);
        }
        saveProgress(progress);
      } else {
        if (!progress.sokoban.clearedLevelIds.includes(level.levelId)) {
          progress.sokoban.clearedLevelIds.push(level.levelId);
        }
        progress.sokoban.snapshot = undefined;
        saveProgress(progress);
      }
      trackEvent('level_complete', {
        mode: 'sokoban',
        level_id: level.isDaily ? 0 : level.levelId,
        is_daily: Boolean(level.isDaily),
        duration_sec: stats.elapsedSec,
        moves: stats.moves,
        undo_count: stats.undoCount,
        hints_used: stats.hintsUsed
      });
      hud?.showWin(Boolean(level.isDaily), level.levelId, level.dateKey, stats);
    }
  }
);

puzzleEngine.audio.setEnabled(progress.soundEnabled);
puzzleEngine.audio.setHapticEnabled(progress.hapticEnabled);
if (progress.qualityMode === 'eco') {
  puzzleEngine.setQualityMode('eco');
  sokobanEngine.setQualityMode('eco');
}

const activateMode = (mode: GameMode): void => {
  activeMode = mode;
  progress.lastMode = mode;
  saveProgress(progress);
  hud?.setActiveMode(mode);
  if (mode === 'sokoban') {
    puzzleEngine.setActive(false);
    sokobanEngine.setActive(true);
  } else {
    sokobanEngine.setActive(false);
    puzzleEngine.setActive(true);
  }
};

const selectPuzzleLevel = (levelId: number, restoreSaved = false): void => {
  if (!restoreSaved) reportAbandonIfStuck();
  activateMode('puzzle');
  const requested = LEVELS.find((l) => l.levelId === levelId) ?? LEVELS[0];
  const level = isLevelUnlocked(requested.levelId, progress.clearedLevelIds, progress.unlockAll)
    ? requested
    : LEVELS.find((l) => l.levelId === 10) ?? LEVELS[0];

  const isReplay = progress.clearedLevelIds.includes(level.levelId);
  progress.currentLevelId = level.levelId;
  const snap = restoreSaved && progress.snapshot?.levelId === level.levelId ? progress.snapshot.placements : undefined;
  if (!restoreSaved) progress.snapshot = undefined;
  saveProgress(progress);
  puzzleEngine.loadLevel(level, snap);
  trackEvent('level_start', {
    mode: 'puzzle',
    level_id: level.levelId,
    is_daily: false,
    is_replay: isReplay
  });
};

const selectSokobanLevel = (levelId: number, restoreSaved = false): void => {
  if (!restoreSaved) reportAbandonIfStuck();
  activateMode('sokoban');
  const requested = SOKOBAN_LEVELS.find((l) => l.levelId === levelId) ?? SOKOBAN_LEVELS[0];
  const level = isLevelUnlocked(requested.levelId, progress.sokoban.clearedLevelIds, progress.unlockAll)
    ? requested
    : SOKOBAN_LEVELS.find((l) => l.levelId === 10) ?? SOKOBAN_LEVELS[0];

  const isReplay = progress.sokoban.clearedLevelIds.includes(level.levelId);
  progress.sokoban.currentLevelId = level.levelId;
  const snap =
    restoreSaved && progress.sokoban.snapshot?.levelId === level.levelId ? progress.sokoban.snapshot.data : null;
  if (!restoreSaved) progress.sokoban.snapshot = undefined;
  saveProgress(progress);
  sokobanEngine.loadLevel(level, snap);
  trackEvent('level_start', {
    mode: 'sokoban',
    level_id: level.levelId,
    is_daily: false,
    is_replay: isReplay
  });
};

const startDaily = (mode: GameMode): void => {
  reportAbandonIfStuck();
  activateMode(mode);
  const today = getTodayDateKey();
  if (mode === 'sokoban') {
    const level = buildDailySokobanChallenge(today);
    sokobanEngine.loadLevel(level, null);
    trackEvent('level_start', {
      mode: 'sokoban',
      level_id: 0,
      is_daily: true,
      date_key: today,
      is_replay: progress.sokoban.dailyClearedDates.includes(today)
    });
  } else {
    const level = buildDailyChallenge(today);
    puzzleEngine.loadLevel(level);
    trackEvent('level_start', {
      mode: 'puzzle',
      level_id: 0,
      is_daily: true,
      date_key: today,
      is_replay: progress.dailyClearedDates.includes(today)
    });
  }
};

hud = new HudController(LEVELS, SOKOBAN_LEVELS, puzzleEngine, progress, {
  onSwitchMode: (mode) => {
    if (mode === 'sokoban') selectSokobanLevel(progress.sokoban.currentLevelId, true);
    else selectPuzzleLevel(progress.currentLevelId, true);
  },
  onSelectPuzzleLevel: (id) => selectPuzzleLevel(id, false),
  onSelectSokobanLevel: (id) => selectSokobanLevel(id, false),
  onStartDaily: startDaily,
  onReset: () => {
    if (activeMode === 'sokoban') sokobanEngine.resetLevel();
    else puzzleEngine.resetLevel();
  },
  onUndo: () => {
    if (activeMode === 'sokoban') sokobanEngine.undo();
    else puzzleEngine.undo();
  },
  onHint: () => (activeMode === 'sokoban' ? sokobanEngine.triggerHint() : puzzleEngine.triggerHint()),
  onGrantHints: (count) => {
    if (activeMode === 'sokoban') sokobanEngine.grantHints(count);
    else puzzleEngine.grantHints(count);
    trackEvent('hint_refill_click', {
      mode: activeMode,
      level_id: activeIsDaily ? 0 : activeLevelId,
      is_daily: activeIsDaily
    });
  },
  onQualityChange: (mode) => {
    puzzleEngine.setQualityMode(mode);
    sokobanEngine.setQualityMode(mode);
  }
});

// Boot directly into the last played mode
if (progress.lastMode === 'sokoban') {
  selectSokobanLevel(progress.sokoban.currentLevelId, true);
} else {
  selectPuzzleLevel(progress.currentLevelId, true);
}

window.addEventListener('pagehide', reportAbandonIfStuck);

requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    const info = puzzleEngine.getRendererInfo();
    trackEvent('game_load_complete', {
      mode: activeMode,
      load_ms: Math.round(performance.now() - bootStartMs),
      webgl_version: info.webglVersion,
      dpr: info.dpr,
      quality_mode: progress.qualityMode
    });
    loadingScreen.classList.add('fade-out');
    window.setTimeout(() => loadingScreen.remove(), 400);
  });
});

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
