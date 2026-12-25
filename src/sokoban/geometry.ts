import * as THREE from 'three';
import type { SokobanGoalDef } from './types';

export const TILE_SIZE = 1.0;
export const BOARD_BOTTOM_Y = -0.24;
export const WALL_HEIGHT = 0.48;
export const CRATE_HEIGHT = 0.6;

function roundedSquareShape(size: number, radius: number): THREE.Shape {
  const half = size / 2;
  const r = Math.min(radius, half * 0.45);
  const s = new THREE.Shape();
  s.moveTo(-half + r, -half);
  s.lineTo(half - r, -half);
  s.quadraticCurveTo(half, -half, half, -half + r);
  s.lineTo(half, half - r);
  s.quadraticCurveTo(half, half, half - r, half);
  s.lineTo(-half + r, half);
  s.quadraticCurveTo(-half, half, -half, half - r);
  s.lineTo(-half, -half + r);
  s.quadraticCurveTo(-half, -half, -half + r, -half);
  return s;
}

export interface SokobanSharedGeometries {
  floorTile: THREE.BufferGeometry;
  floorSlab: THREE.BufferGeometry;
  wallBlock: THREE.BufferGeometry;
  crateBody: THREE.BufferGeometry;
  crateCap: THREE.BufferGeometry;
  goalPad: THREE.BufferGeometry;
  goalRing: THREE.BufferGeometry;
  hitTile: THREE.BufferGeometry;
  hitCrate: THREE.BufferGeometry;
  dispose: () => void;
}

export function createSokobanGeometries(): SokobanSharedGeometries {
  const floorTile = new THREE.PlaneGeometry(TILE_SIZE * 0.96, TILE_SIZE * 0.96);
  floorTile.rotateX(-Math.PI / 2);

  const floorSlab = new THREE.BoxGeometry(TILE_SIZE * 1.01, Math.abs(BOARD_BOTTOM_Y), TILE_SIZE * 1.01);
  floorSlab.translate(0, BOARD_BOTTOM_Y / 2, 0);

  // Beveled matte-gray ABS wall block
  const wallBevel = 0.032;
  const wallBlock = new THREE.ExtrudeGeometry(roundedSquareShape(TILE_SIZE * 0.94, 0.12), {
    depth: WALL_HEIGHT - BOARD_BOTTOM_Y - wallBevel * 2,
    bevelEnabled: true,
    bevelThickness: wallBevel,
    bevelSize: wallBevel,
    bevelSegments: 3
  });
  wallBlock.rotateX(-Math.PI / 2);
  wallBlock.translate(0, BOARD_BOTTOM_Y + wallBevel, 0);
  wallBlock.computeVertexNormals();

  // Glossy injection-molded toy crate
  const crateBevel = 0.052;
  const crateBody = new THREE.ExtrudeGeometry(roundedSquareShape(0.76, 0.11), {
    depth: CRATE_HEIGHT - crateBevel * 2,
    bevelEnabled: true,
    bevelThickness: crateBevel,
    bevelSize: crateBevel,
    bevelSegments: 4
  });
  crateBody.rotateX(-Math.PI / 2);
  crateBody.translate(0, crateBevel, 0);
  crateBody.computeVertexNormals();

  // Subtle top recessed highlight emblem (lights up when seated on a valid goal)
  const crateCap = new THREE.CylinderGeometry(0.18, 0.21, 0.04, 8);
  crateCap.translate(0, CRATE_HEIGHT + 0.005, 0);

  const goalPad = new THREE.ExtrudeGeometry(roundedSquareShape(0.56, 0.08), {
    depth: 0.025,
    bevelEnabled: false
  });
  goalPad.rotateX(-Math.PI / 2);
  goalPad.translate(0, 0.005, 0);

  const ringShape = roundedSquareShape(0.74, 0.1);
  const ringHole = roundedSquareShape(0.56, 0.08);
  ringShape.holes.push(ringHole);
  const goalRing = new THREE.ExtrudeGeometry(ringShape, { depth: 0.032, bevelEnabled: false });
  goalRing.rotateX(-Math.PI / 2);
  goalRing.translate(0, 0.008, 0);

  const hitTile = new THREE.PlaneGeometry(TILE_SIZE, TILE_SIZE);
  hitTile.rotateX(-Math.PI / 2);

  const hitCrate = new THREE.BoxGeometry(0.92, CRATE_HEIGHT + 0.15, 0.92);
  hitCrate.translate(0, CRATE_HEIGHT / 2, 0);

  return {
    floorTile,
    floorSlab,
    wallBlock,
    crateBody,
    crateCap,
    goalPad,
    goalRing,
    hitTile,
    hitCrate,
    dispose: () => {
      floorTile.dispose();
      floorSlab.dispose();
      wallBlock.dispose();
      crateBody.dispose();
      crateCap.dispose();
      goalPad.dispose();
      goalRing.dispose();
      hitTile.dispose();
      hitCrate.dispose();
    }
  };
}

export interface PawnRig {
  group: THREE.Group;
  body: THREE.Group;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  dispose: () => void;
}

function createPeonShirtTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  // Soft sky/slate-blue short-sleeve T-shirt matching the reference figurine
  ctx.fillStyle = '#6EA8CE';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Subtle fabric shading gradient
  const grad = ctx.createLinearGradient(0, 0, 0, canvas.height);
  grad.addColorStop(0, 'rgba(255,255,255,0.16)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0)');
  grad.addColorStop(1, 'rgba(15,23,42,0.14)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Front of CylinderGeometry(uv x=0.5 faces +Z when rotated cleanly)
  ctx.save();
  ctx.translate(128, 66);

  // Small bold yellow "LV" text at upper-left
  ctx.font = '900 28px "Arial Rounded MT Bold", "Helvetica Neue", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 4;
  ctx.strokeStyle = 'rgba(146, 64, 14, 0.35)';
  ctx.strokeText('LV', -38, -14);
  ctx.fillStyle = '#FACC15';
  ctx.fillText('LV', -38, -14);

  // Yellow ring + "15" badge on chest
  ctx.beginPath();
  ctx.arc(10, 6, 30, 0, Math.PI * 2);
  ctx.lineWidth = 8;
  ctx.strokeStyle = 'rgba(146, 64, 14, 0.28)';
  ctx.stroke();
  ctx.lineWidth = 6.5;
  ctx.strokeStyle = '#FACC15';
  ctx.stroke();

  ctx.font = '900 32px "Arial Rounded MT Bold", "Helvetica Neue", sans-serif';
  ctx.fillStyle = '#FACC15';
  ctx.fillText('15', 10, 8);
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Create a crisp white cartoon oval eye texture with bold black outline & tiny dot pupil. */
function createCartoonEyeTexture(side: -1 | 1): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 96;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 96);

  // Goofy bean/half-oval cartoon shape matching the reference figurine
  ctx.save();
  ctx.translate(64, 48);
  if (side === 1) ctx.scale(-1, 1);

  ctx.beginPath();
  ctx.ellipse(0, 4, 52, 34, -0.22, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.lineWidth = 8;
  ctx.strokeStyle = '#111827';
  ctx.stroke();

  // Tiny goofy black dot pupil near upper-inner area
  ctx.beginPath();
  ctx.arc(18, -6, 6.5, 0, Math.PI * 2);
  ctx.fillStyle = '#111827';
  ctx.fill();
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Build the glossy cartoon Orc Peon figurine modeled closely after the user's reference photo:
 * - Glossy bright lime-green egg-dome head + HUGE wide plump protruding underbite lower jaw (closed mouth)
 * - Slanted black-outlined big white oval eyes with tiny dot pupils + tiny nostril & freckle dots
 * - Two larger pointed outer tusks + two tiny inner rounded tusk nubs peeking over the jaw ridge
 * - Sky-blue short-sleeve T-shirt with yellow "LV (15)" emblem + black shorts base
 * - Articulated stubby green arms that reach straight forward to push crates
 * Front faces +Z.
 */
export function buildPawnGroup(): PawnRig {
  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);

  const geoms: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];

  const trackG = <T extends THREE.BufferGeometry>(g: T): T => {
    geoms.push(g);
    return g;
  };
  const trackM = <T extends THREE.Material>(m: T): T => {
    mats.push(m);
    return m;
  };

  // Glossy vinyl-toy lime-green skin matching reference figurine
  const skinMat = trackM(
    new THREE.MeshStandardMaterial({ color: 0x3eb82c, roughness: 0.24, metalness: 0.02, envMapIntensity: 0.65 })
  );
  const tuskMat = trackM(
    new THREE.MeshStandardMaterial({ color: 0xd9b99b, roughness: 0.34, metalness: 0.0, envMapIntensity: 0.45 })
  );
  const shirtTex = createPeonShirtTexture();
  textures.push(shirtTex);
  const shirtMat = trackM(
    new THREE.MeshStandardMaterial({
      map: shirtTex,
      roughness: 0.38,
      metalness: 0.02,
      envMapIntensity: 0.4
    })
  );
  const shirtPlainMat = trackM(
    new THREE.MeshStandardMaterial({ color: 0x6ea8ce, roughness: 0.38, metalness: 0.02, envMapIntensity: 0.4 })
  );
  const pantsMat = trackM(
    new THREE.MeshStandardMaterial({ color: 0x18181b, roughness: 0.32, metalness: 0.05, envMapIntensity: 0.45 })
  );
  const dotMat = trackM(new THREE.MeshBasicMaterial({ color: 0x111827 }));

  const add = (
    parent: THREE.Object3D,
    geom: THREE.BufferGeometry,
    mat: THREE.Material,
    x = 0,
    y = 0,
    z = 0,
    rx = 0,
    ry = 0,
    rz = 0
  ): THREE.Mesh => {
    const m = new THREE.Mesh(trackG(geom), mat);
    m.position.set(x, y, z);
    if (rx || ry || rz) m.rotation.set(rx, ry, rz);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  };

  // === Compact dark rounded bottom base/shorts ===
  const shorts = add(body, new THREE.SphereGeometry(0.18, 16, 12), pantsMat, 0, 0.1, 0);
  shorts.scale.set(1.05, 0.72, 0.92);

  // === Sky-blue short-sleeve T-shirt with yellow "LV (15)" badge ===
  // Cylinder default UV center (u=0.5) faces +Z; verify side alignment
  const torso = add(body, new THREE.CylinderGeometry(0.195, 0.215, 0.26, 24, 1, false), shirtMat, 0, 0.24, 0, 0, Math.PI / 2, 0);
  // Wait: CylinderGeometry seam (u=0) starts at +Z, u=0.5 faces -Z -> rotateY(Math.PI) puts u=0.5 straight on +Z!
  torso.rotation.y = Math.PI;
  torso.scale.set(1.08, 1.0, 0.88);

  // Tiny short sleeve nubs on sides
  for (const side of [-1, 1]) {
    const sleeve = add(body, new THREE.CylinderGeometry(0.068, 0.082, 0.09, 12), shirtPlainMat, side * 0.225, 0.295, 0.01, 0, 0, -side * 1.12);
    sleeve.scale.set(1.0, 1.0, 0.95);
  }

  // === Articulated stubby glossy-green pushing arms ===
  const makeArm = (side: -1 | 1): THREE.Group => {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.245, 0.275, 0.01);
    add(pivot, new THREE.CapsuleGeometry(0.048, 0.145, 6, 10), skinMat, side * 0.01, -0.01, 0.1, Math.PI / 2, 0, 0);
    // Cute stubby rounded pushing palm facing forward (+Z)
    const palm = add(pivot, new THREE.SphereGeometry(0.064, 10, 10), skinMat, side * 0.005, -0.01, 0.21);
    palm.scale.set(0.95, 1.05, 0.65);
    body.add(pivot);
    return pivot;
  };
  const leftArm = makeArm(-1);
  const rightArm = makeArm(1);

  // === Iconic Egg-Dome Head + Huge Plump Underbite Lower Jaw (tilted gently up to 59° camera!) ===
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.6, 0.01);
  headGroup.rotation.x = -0.22;
  body.add(headGroup);

  // Tall smooth glossy egg-shaped upper head
  const dome = add(headGroup, new THREE.SphereGeometry(0.245, 24, 20), skinMat, 0, 0.075, -0.01);
  dome.scale.set(0.96, 1.12, 0.96);

  // Huge, plump, wide, protruding closed LOWER JAW ("地包天" sausage lip from reference photo!)
  const jawMain = add(headGroup, new THREE.CapsuleGeometry(0.118, 0.28, 12, 20), skinMat, 0, -0.105, 0.125, 0, 0, Math.PI / 2);
  jawMain.scale.set(1.06, 1.0, 1.18);
  // Smooth chin fill connecting jaw back to head base cleanly
  const chinFill = add(headGroup, new THREE.SphereGeometry(0.22, 18, 14), skinMat, 0, -0.11, 0.04);
  chinFill.scale.set(1.16, 0.68, 0.9);

  // Subtle horizontal closed mouth crease sitting right behind the plump upper ridge of the jaw
  const crease = new THREE.Mesh(trackG(new THREE.CapsuleGeometry(0.01, 0.28, 4, 10)), dotMat);
  crease.position.set(0, -0.015, 0.215);
  crease.rotation.z = Math.PI / 2;
  headGroup.add(crease);

  // 2 bigger curved outer tusks + 2 tiny rounded inner tusk nubs (matching reference photo!)
  for (const side of [-1, 1]) {
    // Larger outer pointed tan-ivory tusk sitting at the corner of the huge jaw
    add(headGroup, new THREE.ConeGeometry(0.036, 0.125, 10), tuskMat, side * 0.185, 0.025, 0.155, 0.12, 0, -side * 0.24);
    // Smaller inner rounded nub peeking up along the closed jaw ridge
    const nub = add(headGroup, new THREE.SphereGeometry(0.028, 10, 10), tuskMat, side * 0.085, 0.0, 0.215);
    nub.scale.set(1.05, 0.85, 0.85);
  }

  // Sharp flared pointed green ears sticking up & outward ~45° on sides of head
  for (const side of [-1, 1]) {
    const ear = add(
      headGroup,
      new THREE.ConeGeometry(0.068, 0.22, 10),
      skinMat,
      side * 0.265,
      0.08,
      -0.02,
      -0.12,
      0,
      -side * 0.92
    );
    ear.scale.set(0.82, 1.0, 0.56);
  }

  // Big black-outlined slanted white oval cartoon eyes + tiny dot pupils (decals curved cleanly on dome front)
  for (const side of [-1, 1] as const) {
    const eyeTex = createCartoonEyeTexture(side);
    textures.push(eyeTex);
    const eyeMat = trackM(
      new THREE.MeshBasicMaterial({
        map: eyeTex,
        transparent: true,
        depthWrite: false
      })
    );
    const eyePlane = new THREE.Mesh(trackG(new THREE.PlaneGeometry(0.215, 0.155)), eyeMat);
    eyePlane.position.set(side * 0.095, 0.17, 0.224);
    eyePlane.rotation.set(-0.28, side * 0.34, 0);
    eyePlane.renderOrder = 3;
    headGroup.add(eyePlane);
  }

  // Tiny black nostril dots & subtle cartoon pores right between the eyes
  const dots: Array<[number, number, number, number]> = [
    [-0.028, 0.075, 0.232, 0.012],
    [0.028, 0.075, 0.232, 0.012],
    [-0.048, 0.098, 0.226, 0.007],
    [0.052, 0.095, 0.226, 0.007],
    [0.0, 0.062, 0.236, 0.007]
  ];
  for (const [x, y, z, r] of dots) {
    const dot = new THREE.Mesh(trackG(new THREE.SphereGeometry(r, 8, 8)), dotMat);
    dot.position.set(x, y, z);
    headGroup.add(dot);
  }

  return {
    group,
    body,
    leftArm,
    rightArm,
    dispose: () => {
      for (const g of geoms) g.dispose();
      for (const m of mats) m.dispose();
      for (const t of textures) t.dispose();
    }
  };
}

/** Build one glowing recessed goal marker. */
export function buildGoalMarker(
  goal: SokobanGoalDef,
  colorMatched: boolean,
  shared: SokobanSharedGeometries
): {
  group: THREE.Group;
  ringMat: THREE.MeshBasicMaterial;
  padMat: THREE.MeshBasicMaterial;
  dispose: () => void;
} {
  const group = new THREE.Group();
  const col = new THREE.Color(colorMatched && goal.color ? goal.color : '#F59E0B');

  const padMat = new THREE.MeshBasicMaterial({
    color: col,
    transparent: true,
    opacity: colorMatched ? 0.34 : 0.22,
    depthWrite: false
  });
  const ringMat = new THREE.MeshBasicMaterial({
    color: col.clone().lerp(new THREE.Color(0xffffff), colorMatched ? 0.15 : 0.25),
    transparent: true,
    opacity: colorMatched ? 0.85 : 0.65,
    depthWrite: false
  });

  const pad = new THREE.Mesh(shared.goalPad, padMat);
  const ring = new THREE.Mesh(shared.goalRing, ringMat);
  pad.renderOrder = 1;
  ring.renderOrder = 2;
  group.add(pad, ring);

  return {
    group,
    ringMat,
    padMat,
    dispose: () => {
      padMat.dispose();
      ringMat.dispose();
    }
  };
}

/** Build one sleek floating 3D Hint chevron arrow pointing along local +Z. */
export function buildHintArrow(): { group: THREE.Group; mat: THREE.MeshBasicMaterial; dispose: () => void } {
  const group = new THREE.Group();
  const shape = new THREE.Shape();
  shape.moveTo(0, 0.38);
  shape.lineTo(-0.28, -0.14);
  shape.lineTo(-0.1, -0.06);
  shape.lineTo(-0.1, -0.34);
  shape.lineTo(0.1, -0.34);
  shape.lineTo(0.1, -0.06);
  shape.lineTo(0.28, -0.14);
  shape.closePath();

  const geom = new THREE.ExtrudeGeometry(shape, { depth: 0.08, bevelEnabled: false });
  geom.rotateX(Math.PI / 2); // Tip points +Z!
  geom.translate(0, 0.04, 0);

  const mat = new THREE.MeshBasicMaterial({
    color: 0xf59e0b,
    transparent: true,
    opacity: 0.92,
    depthWrite: false
  });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.renderOrder = 6;
  group.add(mesh);

  return {
    group,
    mat,
    dispose: () => {
      geom.dispose();
      mat.dispose();
    }
  };
}
