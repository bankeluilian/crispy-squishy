import {
  SHELL_THICKNESS_PARAMS,
} from '../data/presets';
import { AudioMaterialProfile, ToolMode } from '../types/squishy';
import { Vec2, clamp, lerp, mulberry32, traceSmoothClosedPath } from './math';
import {
  FlyingCrumb,
  GRID_SIZE,
  PointerInput,
  SquishySimulation,
} from './SquishySimulation';
import { ShellShard, ToppingItem } from './voronoiShell';

const LIGHTMAP_RES = 160;
const LIGHTMAP_MIN = -205;
const LIGHTMAP_SPAN = 410;

const OOZE_RES = 256;
const OOZE_MIN = -175;
const OOZE_SPAN = 350;

/**
 * 2.5D elevated camera projection: pressed-in dents sink downward (+Y) while puffed rims rise (-Y).
 */
function project25D(p: { x: number; y: number; z: number }): Vec2 {
  const zScale = p.z < 0 ? 20 : 11;
  return { x: p.x, y: p.y - p.z * zScale };
}

interface LightmapCache {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  img: ImageData;
  nx: Float32Array;
  ny: Float32Array;
  nz: Float32Array;
  heights: Float32Array;
  mapX: Float32Array;
  mapY: Float32Array;
}

interface OozeCache {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  img: ImageData;
  phi: Float32Array;
  gx: Float32Array;
  gy: Float32Array;
}

let lightmapCache: LightmapCache | null = null;
let oozeCache: OozeCache | null = null;
const grainPatternCache: Partial<Record<AudioMaterialProfile, CanvasPattern | null>> = {};

function getLightmapCache(): LightmapCache | null {
  if (typeof document === 'undefined') return null;
  if (!lightmapCache) {
    const canvas = document.createElement('canvas');
    canvas.width = LIGHTMAP_RES;
    canvas.height = LIGHTMAP_RES;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const nCount = GRID_SIZE * GRID_SIZE;
    lightmapCache = {
      canvas,
      ctx,
      img: ctx.createImageData(LIGHTMAP_RES, LIGHTMAP_RES),
      nx: new Float32Array(nCount),
      ny: new Float32Array(nCount),
      nz: new Float32Array(nCount),
      heights: new Float32Array(nCount),
      mapX: new Float32Array(nCount),
      mapY: new Float32Array(nCount),
    };
  }
  return lightmapCache;
}

function getOozeCache(): OozeCache | null {
  if (typeof document === 'undefined') return null;
  if (!oozeCache) {
    const canvas = document.createElement('canvas');
    canvas.width = OOZE_RES;
    canvas.height = OOZE_RES;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const total = OOZE_RES * OOZE_RES;
    oozeCache = {
      canvas,
      ctx,
      img: ctx.createImageData(OOZE_RES, OOZE_RES),
      phi: new Float32Array(total),
      gx: new Float32Array(total),
      gy: new Float32Array(total),
    };
  }
  return oozeCache;
}

function getGrainPattern(
  targetCtx: CanvasRenderingContext2D,
  profile: AudioMaterialProfile
): CanvasPattern | null {
  if (typeof document === 'undefined') return null;
  if (profile in grainPatternCache) {
    return grainPatternCache[profile] ?? null;
  }
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const gctx = c.getContext('2d');
  if (!gctx) return null;

  const rng = mulberry32(
    profile === 'chocolate'
      ? 111
      : profile === 'cookie-crust'
      ? 222
      : profile === 'crystal-sugar'
      ? 333
      : 444
  );

  if (profile === 'cookie-crust') {
    for (let i = 0; i < 420; i++) {
      const x = rng() * 128;
      const y = rng() * 128;
      const r = 0.7 + rng() * 1.9;
      gctx.fillStyle =
        rng() > 0.45 ? 'rgba(38, 62, 22, 0.14)' : 'rgba(235, 245, 210, 0.14)';
      gctx.beginPath();
      gctx.arc(x, y, r, 0, Math.PI * 2);
      gctx.fill();
    }
  } else if (profile === 'chocolate') {
    for (let i = 0; i < 300; i++) {
      const x = rng() * 128;
      const y = rng() * 128;
      const r = 0.6 + rng() * 1.4;
      gctx.fillStyle =
        rng() > 0.5 ? 'rgba(255, 225, 195, 0.045)' : 'rgba(24, 10, 4, 0.075)';
      gctx.beginPath();
      gctx.arc(x, y, r, 0, Math.PI * 2);
      gctx.fill();
    }
  } else if (profile === 'crystal-sugar') {
    for (let i = 0; i < 190; i++) {
      const x = rng() * 128;
      const y = rng() * 128;
      gctx.fillStyle =
        rng() > 0.35 ? 'rgba(255, 255, 255, 0.14)' : 'rgba(255, 205, 180, 0.08)';
      gctx.fillRect(x, y, 1.5 + rng() * 2, 1 + rng() * 1.5);
    }
  } else {
    // pastel-wax silky mottled dispersion
    for (let i = 0; i < 220; i++) {
      const x = rng() * 128;
      const y = rng() * 128;
      gctx.fillStyle =
        rng() > 0.5 ? 'rgba(255, 255, 255, 0.06)' : 'rgba(120, 80, 110, 0.035)';
      gctx.beginPath();
      gctx.arc(x, y, 1 + rng() * 2.4, 0, Math.PI * 2);
      gctx.fill();
    }
  }

  const pat = targetCtx.createPattern(c, 'repeat');
  grainPatternCache[profile] = pat;
  return pat;
}

function parseHex(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgba(hex: string, alpha: number): string {
  const [r, g, b] = parseHex(hex);
  return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1).toFixed(3)})`;
}

function shadeHex(hex: string, delta: number): string {
  const [r, g, b] = parseHex(hex);
  const shift = Math.round(delta * 255);
  const nr = clamp(r + shift, 0, 255);
  const ng = clamp(g + shift, 0, 255);
  const nb = clamp(b + shift, 0, 255);
  return `#${[nr, ng, nb].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

export function computeStageScale(width: number, height: number): number {
  const isPortraitMobile = width < 560 && height > width * 0.92;
  if (isPortraitMobile) {
    return Math.min(width / 425, height / 465) || 1;
  }
  return Math.min(width / 640, height / 530) || 1;
}

export function renderSquishyScene(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  sim: SquishySimulation,
  input: PointerInput,
  timeSec: number
): void {
  const { preset } = sim;
  const { matTheme } = preset;

  ctx.save();
  ctx.clearRect(0, 0, width, height);

  // 1. Cozy studio desk background with subtle overhead radial falloff
  const bgGrad = ctx.createRadialGradient(
    width * (0.38 + (input.tiltX ?? 0) * 0.08),
    height * (0.3 + (input.tiltY ?? 0) * 0.08),
    40,
    width * 0.5,
    height * 0.5,
    Math.max(width, height) * 0.78
  );
  bgGrad.addColorStop(0, matTheme.bgFrom);
  bgGrad.addColorStop(0.7, matTheme.bgTo);
  bgGrad.addColorStop(1, shadeHex(matTheme.bgTo, -0.05));
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  // Center & responsive scale (zooms comfortably closer on portrait phones)
  const scale = computeStageScale(width, height);
  const shakeX = sim.shakeAmount > 0.05 ? Math.sin(timeSec * 65) * sim.shakeAmount : 0;
  const shakeY = sim.shakeAmount > 0.05 ? Math.cos(timeSec * 52) * sim.shakeAmount * 0.7 : 0;

  ctx.translate(width * 0.5 + shakeX, height * 0.5 + shakeY);
  ctx.scale(scale, scale);

  // 2. Silicone desk mat (adapts aspect cleanly for portrait phones)
  drawDeskMat(ctx, sim, width, height);

  // 3. Settled crumbs (z = 0) resting on the mat
  const settledCrumbs: FlyingCrumb[] = [];
  const airborneCrumbs: FlyingCrumb[] = [];
  for (const c of sim.crumbs) {
    if (c.wz <= 2) settledCrumbs.push(c);
    else airborneCrumbs.push(c);
  }
  for (const c of settledCrumbs) {
    drawCrumb(ctx, c, sim.preset.shell.audioProfile);
  }

  // Whole-body mat rocking compliance offset
  ctx.save();
  ctx.translate(sim.bodyOffsetX, sim.bodyOffsetY);

  // 4. Deformed contour of squishy (projected in 2.5D depth)
  const deformedContour = sim.contour.map((p) => project25D(sim.deformPoint(p.x, p.y)));

  // Compute average z for shadow expansion
  let avgZ = 0;
  for (const n of sim.nodes) avgZ += n.z;
  avgZ /= sim.nodes.length || 1;

  // 5. Accessories underneath (wooden stick / bamboo skewer / puff doily)
  drawAccessoryUnder(ctx, sim);

  // 6. Multi-layered soft penumbra + grounded contact ambient occlusion
  if (deformedContour.length >= 3) {
    ctx.save();
    const shadowSpread = 1 + Math.max(0, -avgZ) * 0.08;
    ctx.translate(10, 18 - avgZ * 3);
    ctx.scale(shadowSpread, shadowSpread);
    traceSmoothClosedPath(ctx, deformedContour);
    ctx.fillStyle = 'rgba(62, 36, 24, 0.11)';
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.translate(4, 9);
    traceSmoothClosedPath(ctx, deformedContour);
    ctx.fillStyle = 'rgba(48, 26, 16, 0.16)';
    ctx.fill();
    ctx.restore();

    // Tight contact AO rim directly where squishy rests on silicone mat
    ctx.save();
    ctx.translate(1.5, 3.5);
    traceSmoothClosedPath(ctx, deformedContour);
    ctx.fillStyle = 'rgba(42, 20, 12, 0.18)';
    ctx.fill();
    ctx.restore();
  }

  // 7. Inner soft squishy core
  drawInnerCore(ctx, sim, deformedContour, timeSec);

  // 8. Voronoi crispy shell layer (with 3D dome lightmap across intact crust)
  drawCrispyShell(ctx, sim, deformedContour);

  // 9. Top accessories (tanghulu leaves & bear mini tangerine)
  drawAccessoryOver(ctx, sim);

  // 10. Freeze re-coat shimmer wave
  if (sim.freezeFlash > 0.01 && deformedContour.length >= 3) {
    ctx.save();
    traceSmoothClosedPath(ctx, deformedContour);
    ctx.clip();
    const sweepY = lerp(180, -180, 1 - sim.freezeFlash);
    const frostGrad = ctx.createLinearGradient(0, sweepY - 60, 0, sweepY + 60);
    frostGrad.addColorStop(0, 'rgba(220, 246, 255, 0)');
    frostGrad.addColorStop(0.5, `rgba(235, 250, 255, ${(sim.freezeFlash * 0.72).toFixed(2)})`);
    frostGrad.addColorStop(1, 'rgba(220, 246, 255, 0)');
    ctx.fillStyle = frostGrad;
    ctx.fillRect(-200, -200, 400, 400);
    ctx.restore();
  }

  ctx.restore(); // end bodyOffset transform

  // 11. Airborne flying crumbs (sorted by altitude)
  airborneCrumbs.sort((a, b) => a.wz - b.wz);
  for (const c of airborneCrumbs) {
    drawCrumb(ctx, c, sim.preset.shell.audioProfile);
  }

  // 12. Micro fracture dust particles
  drawDust(ctx, sim);

  // 13. Tactile soft fingertip contact overlay
  drawToolOverlay(ctx, sim, input);

  ctx.restore();
}

function drawDeskMat(
  ctx: CanvasRenderingContext2D,
  sim: SquishySimulation,
  viewWidth: number,
  viewHeight: number
): void {
  const { matTheme } = sim.preset;
  const isPortraitMobile = viewWidth < 560 && viewHeight > viewWidth * 0.92;
  const w = isPortraitMobile ? 392 : 576;
  const h = isPortraitMobile ? 436 : 446;
  const r = isPortraitMobile ? 42 : 48;

  // 1. Cozy room spotlight glow behind the display tray (crunchy-squishy-world inspired)
  ctx.save();
  const roomGlow = ctx.createRadialGradient(0, -18, 25, 0, 12, Math.max(w, h) * 0.68);
  roomGlow.addColorStop(0, 'rgba(255, 255, 255, 0.72)');
  roomGlow.addColorStop(0.65, 'rgba(255, 255, 255, 0.16)');
  roomGlow.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = roomGlow;
  ctx.fillRect(-450, -450, 900, 900);

  // 2. Ceramic / porcelain tray cast shadow
  ctx.beginPath();
  ctx.roundRect(-w / 2 + 4, -h / 2 + 14, w, h, r);
  ctx.fillStyle = 'rgba(64, 36, 26, 0.14)';
  ctx.fill();

  // 3. Soft porcelain studio tray body with subtle curved inner bevel
  const matGrad = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
  matGrad.addColorStop(0, '#FFFFFF');
  matGrad.addColorStop(0.55, matTheme.matColor);
  matGrad.addColorStop(1, shadeHex(matTheme.matColor, -0.045));

  ctx.beginPath();
  ctx.roundRect(-w / 2, -h / 2, w, h, r);
  ctx.fillStyle = matGrad;
  ctx.fill();

  // Soft outer rim + glossy upper highlight
  ctx.lineWidth = 3;
  ctx.strokeStyle = rgba(matTheme.matBorder, 0.85);
  ctx.stroke();

  // Inner subtle recessed dish well
  ctx.beginPath();
  ctx.roundRect(-w / 2 + 16, -h / 2 + 16, w - 32, h - 32, r - 12);
  const dishGrad = ctx.createRadialGradient(0, -16, 40, 0, 10, w * 0.56);
  dishGrad.addColorStop(0, '#FFFFFF');
  dishGrad.addColorStop(0.78, rgba(matTheme.matColor, 0.94));
  dishGrad.addColorStop(1, rgba(matTheme.matBorder, 0.25));
  ctx.fillStyle = dishGrad;
  ctx.fill();
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.stroke();

  // Soft porcelain stand ellipse beneath the toy center
  ctx.beginPath();
  ctx.ellipse(0, 74, w * 0.29, 34, 0, 0, Math.PI * 2);
  const standGrad = ctx.createLinearGradient(0, 40, 0, 108);
  standGrad.addColorStop(0, rgba(matTheme.matBorder, 0.14));
  standGrad.addColorStop(0.6, rgba(matTheme.matBorder, 0.26));
  standGrad.addColorStop(1, rgba(matTheme.matBorder, 0.06));
  ctx.fillStyle = standGrad;
  ctx.fill();
  ctx.restore();
}

function drawAccessoryUnder(ctx: CanvasRenderingContext2D, sim: SquishySimulation): void {
  const shape = sim.preset.shape;
  if (shape === 'magnum') {
    const topAnchor = sim.deformPoint(0, 92);
    const botAnchor = sim.deformPoint(0, 128);
    const angle = Math.atan2(botAnchor.y - topAnchor.y, botAnchor.x - topAnchor.x) - Math.PI / 2;

    ctx.save();
    ctx.translate(topAnchor.x, topAnchor.y);
    ctx.rotate(angle * 0.45);

    // Shadow
    ctx.beginPath();
    ctx.roundRect(-16, 4, 36, 98, 16);
    ctx.fillStyle = 'rgba(72, 42, 24, 0.14)';
    ctx.fill();

    // Wooden stick
    const stickGrad = ctx.createLinearGradient(-17, 0, 17, 0);
    stickGrad.addColorStop(0, '#DFB484');
    stickGrad.addColorStop(0.35, '#F6D9B2');
    stickGrad.addColorStop(1, '#C99664');
    ctx.beginPath();
    ctx.roundRect(-17, 0, 34, 96, 16);
    ctx.fillStyle = stickGrad;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#B7814F';
    ctx.stroke();

    // Wood grain lines
    ctx.strokeStyle = 'rgba(164, 112, 65, 0.25)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-6, 12);
    ctx.lineTo(-5, 82);
    ctx.moveTo(5, 18);
    ctx.lineTo(6, 78);
    ctx.stroke();

    ctx.restore();
  } else if (shape === 'tanghulu') {
    const topPt = sim.deformPoint(0, -142);
    const botPt = sim.deformPoint(0, 134);
    const angle = Math.atan2(botPt.y - topPt.y, botPt.x - topPt.x) - Math.PI / 2;

    ctx.save();
    // Top bamboo tip
    ctx.beginPath();
    ctx.moveTo(topPt.x - 3, topPt.y + 12);
    ctx.lineTo(topPt.x, topPt.y - 22);
    ctx.lineTo(topPt.x + 3, topPt.y + 12);
    ctx.closePath();
    ctx.fillStyle = '#E8C58E';
    ctx.fill();

    // Bottom skewer handle
    ctx.translate(botPt.x, botPt.y);
    ctx.rotate(angle * 0.35);
    ctx.beginPath();
    ctx.roundRect(-4.5, -10, 9, 86, 4.5);
    ctx.fillStyle = '#E2BC84';
    ctx.fill();
    ctx.strokeStyle = '#BD9056';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();
  } else if (shape === 'puff') {
    const baseCenter = sim.deformPoint(0, 56);
    ctx.save();
    ctx.translate(baseCenter.x, baseCenter.y);
    ctx.beginPath();
    ctx.ellipse(0, 44, 114, 34, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(248, 240, 224, 0.9)';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(202, 184, 152, 0.65)';
    ctx.stroke();
    ctx.restore();
  }
}

function drawAccessoryOver(ctx: CanvasRenderingContext2D, sim: SquishySimulation): void {
  if (sim.preset.shape === 'tanghulu') {
    const crown = project25D(sim.deformPoint(0, -124));
    ctx.save();
    ctx.translate(crown.x, crown.y);
    const leaves = [-0.92, -0.4, 0.25, 0.88];
    for (let i = 0; i < leaves.length; i++) {
      ctx.save();
      ctx.rotate(leaves[i]);
      ctx.beginPath();
      ctx.ellipse(0, -11, 8.5, 18, 0, 0, Math.PI * 2);
      const leafGrad = ctx.createLinearGradient(-6, -24, 6, 4);
      leafGrad.addColorStop(0, '#6BC076');
      leafGrad.addColorStop(1, '#368745');
      ctx.fillStyle = leafGrad;
      ctx.fill();
      ctx.strokeStyle = '#2B6E38';
      ctx.lineWidth = 1;
      ctx.stroke();
      // Leaf center vein
      ctx.beginPath();
      ctx.moveTo(0, -3);
      ctx.lineTo(0, -23);
      ctx.strokeStyle = 'rgba(220, 255, 220, 0.45)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
    return;
  }

  if (sim.preset.shape === 'bear') {
    // Cute mini tangerine on bear's head (inspired by crunchy-squishy-world's bear!)
    const topHead = project25D(sim.deformPoint(0, -104));
    ctx.save();
    ctx.translate(topHead.x, topHead.y);
    // Contact shadow
    ctx.beginPath();
    ctx.ellipse(0, 4, 15, 6, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(85, 45, 25, 0.2)';
    ctx.fill();
    // Tangerine dome
    const orangeGrad = ctx.createRadialGradient(-5, -9, 2, 0, -4, 17);
    orangeGrad.addColorStop(0, '#FFD49A');
    orangeGrad.addColorStop(0.5, '#F9A95E');
    orangeGrad.addColorStop(1, '#DC7C34');
    ctx.beginPath();
    ctx.ellipse(0, -5, 16, 12.5, 0, 0, Math.PI * 2);
    ctx.fillStyle = orangeGrad;
    ctx.fill();
    // Specular catchlight
    ctx.beginPath();
    ctx.ellipse(-5, -10, 4.5, 2.2, -0.35, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
    ctx.fill();
    // Tiny green leaf
    ctx.save();
    ctx.translate(3, -17);
    ctx.rotate(0.45);
    ctx.beginPath();
    ctx.ellipse(3, -3, 7, 3.6, -0.3, 0, Math.PI * 2);
    ctx.fillStyle = '#7DC184';
    ctx.fill();
    ctx.restore();
    ctx.restore();
  }
}

function drawInnerCore(
  ctx: CanvasRenderingContext2D,
  sim: SquishySimulation,
  deformedContour: Vec2[],
  timeSec: number
): void {
  if (deformedContour.length < 3) return;
  const { core } = sim.preset;

  ctx.save();
  traceSmoothClosedPath(ctx, deformedContour);
  ctx.clip();

  // Base 3D shading gradient
  const coreGrad = ctx.createRadialGradient(-44, -56, 16, 8, 12, 210);
  coreGrad.addColorStop(0, core.subsurfaceColor);
  coreGrad.addColorStop(0.55, core.primaryColor);
  coreGrad.addColorStop(1, core.secondaryColor);
  ctx.fillStyle = coreGrad;
  ctx.fillRect(-240, -240, 480, 480);

  // Jelly translucent inner glow
  if (core.translucency > 0.35) {
    const jellyGlow = ctx.createRadialGradient(-18, -22, 10, 0, 12, 155);
    jellyGlow.addColorStop(0, rgba('#FFFFFF', core.translucency * 0.42));
    jellyGlow.addColorStop(0.55, rgba(core.subsurfaceColor, core.translucency * 0.22));
    jellyGlow.addColorStop(1, rgba(core.secondaryColor, 0.18));
    ctx.fillStyle = jellyGlow;
    ctx.fillRect(-240, -240, 480, 480);
  }

  // Inner motifs deformed with the soft body
  drawInnerMotifs(ctx, sim, timeSec);

  // Real-time 2.5D Blinn-Phong heightfield normal shading (concave dimples + 3D multi-lobe volume)
  drawHeightfieldLightmap(ctx, sim, 1.0);

  // Soft interior rim shadow for plumpness
  traceSmoothClosedPath(ctx, deformedContour);
  ctx.lineWidth = 14;
  ctx.strokeStyle = rgba(core.secondaryColor, 0.42);
  ctx.stroke();

  // True 2D Metaball Liquid Ooze Pool (continuous custard/syrup surface tension!)
  if (core.oozeColor && sim.oozeBlobs.length > 0) {
    drawMetaballOoze(ctx, sim);
  }

  ctx.restore();
}

function drawMetaballOoze(
  ctx: CanvasRenderingContext2D,
  sim: SquishySimulation
): void {
  const cache = getOozeCache();
  if (!cache) return;
  const { core } = sim.preset;
  if (!core.oozeColor) return;

  const { img, phi, gx, gy } = cache;
  const data = img.data;
  phi.fill(0);
  gx.fill(0);
  gy.fill(0);
  data.fill(0);

  const scaleToTex = (OOZE_RES - 1) / OOZE_SPAN;
  const invScale = OOZE_SPAN / (OOZE_RES - 1);

  let gMinPx = OOZE_RES;
  let gMaxPx = -1;
  let gMinPy = OOZE_RES;
  let gMaxPy = -1;

  for (const blob of sim.oozeBlobs) {
    const pos = project25D(sim.deformPoint(blob.anchor.x + blob.dx, blob.anchor.y + blob.dy));
    const wobble = blob.wobbleAmp > 0 ? 1 + Math.sin(blob.wobblePhase) * blob.wobbleAmp : 1;
    // Broad Wyvill influence radius blends individual droplets into a single unified sauce puddle
    const reach = blob.radius * 2.15 * wobble;
    const reach2 = reach * reach;

    const minPx = Math.max(0, Math.floor((pos.x - reach - OOZE_MIN) * scaleToTex));
    const maxPx = Math.min(OOZE_RES - 1, Math.ceil((pos.x + reach - OOZE_MIN) * scaleToTex));
    const minPy = Math.max(0, Math.floor((pos.y - reach - OOZE_MIN) * scaleToTex));
    const maxPy = Math.min(OOZE_RES - 1, Math.ceil((pos.y + reach - OOZE_MIN) * scaleToTex));
    if (minPx > maxPx || minPy > maxPy) continue;

    if (minPx < gMinPx) gMinPx = minPx;
    if (maxPx > gMaxPx) gMaxPx = maxPx;
    if (minPy < gMinPy) gMinPy = minPy;
    if (maxPy > gMaxPy) gMaxPy = maxPy;

    for (let py = minPy; py <= maxPy; py++) {
      const wy = OOZE_MIN + py * invScale;
      const dy = wy - pos.y;
      const dy2 = dy * dy;
      for (let px = minPx; px <= maxPx; px++) {
        const wx = OOZE_MIN + px * invScale;
        const dx = wx - pos.x;
        const d2 = dx * dx + dy2;
        if (d2 >= reach2) continue;
        const u = 1 - d2 / reach2;
        const idx = py * OOZE_RES + px;
        phi[idx] += u * u;
        const gradFactor = (-4 * u) / reach2;
        gx[idx] += dx * gradFactor;
        gy[idx] += dy * gradFactor;
      }
    }
  }

  if (gMaxPx < gMinPx || gMaxPy < gMinPy) return;

  const [baseR, baseG, baseB] = parseHex(core.oozeColor);
  const [hiR, hiG, hiB] = parseHex(core.oozeHighlightColor);
  const [rimR, rimG, rimB] = parseHex(shadeHex(core.oozeColor, -0.32));

  // Studio light direction (top-left)
  const Lx = -0.422;
  const Ly = -0.523;
  const Lz = 0.74;
  const Hx = -0.226;
  const Hy = -0.28;
  const Hz = 0.933;

  const threshold = 0.32;
  const shadowMargin = 0.09;

  for (let py = gMinPy; py <= gMaxPy; py++) {
    const wy = OOZE_MIN + py * invScale;
    const macroNyBase = clamp(-wy / 260, -0.22, 0.22);
    for (let px = gMinPx; px <= gMaxPx; px++) {
      const i = py * OOZE_RES + px;
      const v = phi[i];
      const excess = v - threshold;
      if (excess < -shadowMargin) continue;

      const pIdx = i * 4;
      // Soft contact shadow along outer sauce perimeter
      if (excess < 0) {
        const shadowT = clamp((excess + shadowMargin) / shadowMargin, 0, 1);
        data[pIdx] = rimR;
        data[pIdx + 1] = rimG;
        data[pIdx + 2] = rimB;
        data[pIdx + 3] = Math.round(shadowT * shadowT * 68);
        continue;
      }

      const wx = OOZE_MIN + px * invScale;
      const edgeAlpha = clamp(excess / 0.085, 0, 1);
      // Pool surface tension levels off smoothly inside the puddle so merged blobs form one flat glossy glaze
      const poolT = 1 - Math.exp(-excess * 6.5);
      const rimSlopeWeight = Math.exp(-excess * 4.6);

      const macroNx = clamp(-wx / 260, -0.22, 0.22);
      const nxRaw = -gx[i] * 26 * rimSlopeWeight + macroNx;
      const nyRaw = -gy[i] * 26 * rimSlopeWeight + macroNyBase;
      const nzRaw = 1.0;
      const nLen = Math.hypot(nxRaw, nyRaw, nzRaw) || 1;
      const nx = nxRaw / nLen;
      const ny = nyRaw / nLen;
      const nz = nzRaw / nLen;

      const ndotl = clamp(nx * Lx + ny * Ly + nz * Lz, 0.42, 1);
      const ndoth = Math.max(0, nx * Hx + ny * Hy + nz * Hz);
      // Subtle glossy meniscus sheen only along curved upper-left rim; never bright saddle spots between blobs
      const rimSpec =
        ndoth > 0.89 ? Math.pow((ndoth - 0.89) / 0.11, 2) * 0.48 * rimSlopeWeight : 0;
      const glazeSheen =
        ndoth > 0.94 ? Math.pow((ndoth - 0.94) / 0.06, 2) * 0.14 * poolT : 0;
      const spec = rimSpec + glazeSheen;

      const edgeWarmth = (1 - poolT) * 0.42;
      const litScale = 0.84 + ndotl * 0.24;
      let r = lerp(baseR, hiR, edgeWarmth) * litScale;
      let g = lerp(baseG, hiG, edgeWarmth) * litScale;
      let b = lerp(baseB, hiB, edgeWarmth) * litScale;

      if (excess < 0.09) {
        const outerDark = 1 - excess / 0.09;
        r = lerp(r, rimR, outerDark * 0.28);
        g = lerp(g, rimG, outerDark * 0.28);
        b = lerp(b, rimB, outerDark * 0.28);
      }

      const specTargetR = lerp(hiR, 255, 0.55);
      const specTargetG = lerp(hiG, 255, 0.55);
      const specTargetB = lerp(hiB, 255, 0.55);
      r = clamp(lerp(r, specTargetR, spec), 0, 255);
      g = clamp(lerp(g, specTargetG, spec), 0, 255);
      b = clamp(lerp(b, specTargetB, spec), 0, 255);

      data[pIdx] = Math.round(r);
      data[pIdx + 1] = Math.round(g);
      data[pIdx + 2] = Math.round(b);
      data[pIdx + 3] = Math.round(edgeAlpha * (192 + poolT * 38));
    }
  }

  cache.ctx.putImageData(img, 0, 0);
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(cache.canvas, OOZE_MIN, OOZE_MIN, OOZE_SPAN, OOZE_SPAN);
  ctx.restore();
}

function drawHeightfieldLightmap(
  ctx: CanvasRenderingContext2D,
  sim: SquishySimulation,
  intensity = 1.0
): void {
  const cache = getLightmapCache();
  if (!cache) return;

  const { nodes, activeQuads, preset } = sim;
  const { img, nx, ny, nz, heights, mapX, mapY } = cache;
  const data = img.data;
  data.fill(0);

  const scaleToTex = (LIGHTMAP_RES - 1) / LIGHTMAP_SPAN;

  // 1. Compute deformed total height & central-difference surface normals
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    heights[i] = n.restDomeH + n.z * 1.85;
    const p25 = project25D(n);
    mapX[i] = (p25.x - LIGHTMAP_MIN) * scaleToTex;
    mapY[i] = (p25.y - LIGHTMAP_MIN) * scaleToTex;
  }

  for (let j = 0; j < GRID_SIZE; j++) {
    for (let i = 0; i < GRID_SIZE; i++) {
      const idx = j * GRID_SIZE + i;
      const iL = Math.max(0, i - 1);
      const iR = Math.min(GRID_SIZE - 1, i + 1);
      const jU = Math.max(0, j - 1);
      const jD = Math.min(GRID_SIZE - 1, j + 1);

      const nL = nodes[j * GRID_SIZE + iL];
      const nR = nodes[j * GRID_SIZE + iR];
      const nU = nodes[jU * GRID_SIZE + i];
      const nD = nodes[jD * GRID_SIZE + i];

      const dx = Math.max(8, nR.x - nL.x);
      const dy = Math.max(8, nD.y - nU.y);
      const dhdx = ((heights[j * GRID_SIZE + iR] - heights[j * GRID_SIZE + iL]) / dx) * 78;
      const dhdy = ((heights[jD * GRID_SIZE + i] - heights[jU * GRID_SIZE + i]) / dy) * 78;

      const rx = -dhdx;
      const ry = -dhdy;
      const rz = 1.0;
      const len = Math.hypot(rx, ry, rz) || 1;
      nx[idx] = rx / len;
      ny[idx] = ry / len;
      nz[idx] = rz / len;
    }
  }

  // Overhead-left studio light & Blinn-Phong half vector
  const Lx = -0.422;
  const Ly = -0.523;
  const Lz = 0.74;
  const Hx = -0.226;
  const Hy = -0.28;
  const Hz = 0.933;

  const [sr, sg, sb] = parseHex(shadeHex(preset.core.secondaryColor, -0.28));
  const specPower = 18;
  const specBoost = (0.36 + preset.core.translucency * 0.46) * intensity;

  const rasterTri = (i0: number, i1: number, i2: number) => {
    const x0 = mapX[i0];
    const y0 = mapY[i0];
    const x1 = mapX[i1];
    const y1 = mapY[i1];
    const x2 = mapX[i2];
    const y2 = mapY[i2];

    const denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
    if (Math.abs(denom) < 1e-4) return;
    const invDenom = 1 / denom;

    const minPx = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
    const maxPx = Math.min(LIGHTMAP_RES - 1, Math.ceil(Math.max(x0, x1, x2)));
    const minPy = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
    const maxPy = Math.min(LIGHTMAP_RES - 1, Math.ceil(Math.max(y0, y1, y2)));

    for (let py = minPy; py <= maxPy; py++) {
      for (let px = minPx; px <= maxPx; px++) {
        const cx = px + 0.5;
        const cy = py + 0.5;
        const w0 = ((y1 - y2) * (cx - x2) + (x2 - x1) * (cy - y2)) * invDenom;
        const w1 = ((y2 - y0) * (cx - x2) + (x0 - x2) * (cy - y2)) * invDenom;
        const w2 = 1 - w0 - w1;
        if (w0 < -0.02 || w1 < -0.02 || w2 < -0.02) continue;

        const ix = nx[i0] * w0 + nx[i1] * w1 + nx[i2] * w2;
        const iy = ny[i0] * w0 + ny[i1] * w1 + ny[i2] * w2;
        const iz = nz[i0] * w0 + nz[i1] * w1 + nz[i2] * w2;
        const ilen = Math.hypot(ix, iy, iz) || 1;
        const pnx = ix / ilen;
        const pny = iy / ilen;
        const pnz = iz / ilen;

        const ndotl = pnx * Lx + pny * Ly + pnz * Lz;
        const izVal = nodes[i0].z * w0 + nodes[i1].z * w1 + nodes[i2].z * w2;
        const pitDepth = izVal < -0.02 ? -izVal - 0.02 : 0;
        const pitAO = pitDepth > 0 ? clamp(Math.pow(pitDepth, 0.9) * 0.46 * intensity, 0, 0.36) : 0;
        const slopeShadow = ndotl < 0.74 ? clamp((0.74 - ndotl) * 0.64 * intensity, 0, 0.38) : 0;
        // Overhanging upper pit lip casts gentle directional crescent inside deep depressions
        const undercut = pitDepth > 0.04 && ndotl < 0.76 ? clamp((0.76 - ndotl) * pitDepth * 0.85, 0, 0.22) : 0;
        const shadowA = clamp(Math.max(slopeShadow, pitAO) + undercut, 0, 0.46);
        const pIdx = (py * LIGHTMAP_RES + px) * 4;

        if (shadowA > 0.015) {
          data[pIdx] = sr;
          data[pIdx + 1] = sg;
          data[pIdx + 2] = sb;
          data[pIdx + 3] = Math.round(shadowA * 255);
        } else {
          const ndoth = Math.max(0, pnx * Hx + pny * Hy + pnz * Hz);
          const rimGlow = izVal > 0.02 ? clamp((izVal - 0.02) * 0.68 * intensity, 0, 0.36) : 0;
          const specA =
            ndoth > 0.8 ? clamp(Math.pow(ndoth, specPower) * specBoost, 0, 0.54) : 0;
          const lightA = clamp(specA + rimGlow, 0, 0.65);
          if (lightA > 0.01) {
            data[pIdx] = 255;
            data[pIdx + 1] = 252;
            data[pIdx + 2] = 246;
            data[pIdx + 3] = Math.round(lightA * 255);
          }
        }
      }
    }
  };

  for (let j = 0; j < GRID_SIZE - 1; j++) {
    for (let i = 0; i < GRID_SIZE - 1; i++) {
      if (!activeQuads[j * (GRID_SIZE - 1) + i]) continue;
      const i00 = j * GRID_SIZE + i;
      const i10 = i00 + 1;
      const i01 = i00 + GRID_SIZE;
      const i11 = i01 + 1;
      rasterTri(i00, i10, i11);
      rasterTri(i00, i11, i01);
    }
  }

  cache.ctx.putImageData(img, 0, 0);
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(
    cache.canvas,
    LIGHTMAP_MIN,
    LIGHTMAP_MIN,
    LIGHTMAP_SPAN,
    LIGHTMAP_SPAN
  );
  ctx.restore();
}

function drawInnerMotifs(
  ctx: CanvasRenderingContext2D,
  sim: SquishySimulation,
  timeSec: number
): void {
  const { innerMotif, motifColors } = sim.preset.core;
  const shape = sim.preset.shape;

  if (innerMotif === 'paw-pads') {
    // Plump 3D raised jelly toe beans + chubby heart-like palm pad
    const pads = [
      { x: 0, y: 36, rx: 46, ry: 34, tilt: 0 },
      { x: -84, y: -52, rx: 18, ry: 21, tilt: -0.25 },
      { x: -31, y: -82, rx: 19, ry: 22, tilt: -0.08 },
      { x: 31, y: -82, rx: 19, ry: 22, tilt: 0.08 },
      { x: 84, y: -52, rx: 18, ry: 21, tilt: 0.25 },
    ];
    for (const pad of pads) {
      const pRaw = sim.deformPoint(pad.x, pad.y);
      const p = project25D(pRaw);
      const sinkSquash = pRaw.z < -0.05 ? clamp(1 + pRaw.z * 0.14, 0.84, 1) : 1;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(pad.tilt);
      ctx.scale(1, sinkSquash);

      // Soft contact shadow around raised jelly bean
      ctx.beginPath();
      ctx.ellipse(1.5, 3, pad.rx * 1.04, pad.ry * 1.04, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(135, 18, 62, 0.2)';
      ctx.fill();

      // 3D plump jelly pad fill
      const padGrad = ctx.createRadialGradient(
        -pad.rx * 0.28,
        -pad.ry * 0.3,
        pad.rx * 0.12,
        0,
        0,
        Math.max(pad.rx, pad.ry) * 1.15
      );
      padGrad.addColorStop(0, '#FFA3C4');
      padGrad.addColorStop(0.5, motifColors[0]);
      padGrad.addColorStop(1, '#B8144E');
      ctx.beginPath();
      ctx.ellipse(0, 0, pad.rx, pad.ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = padGrad;
      ctx.fill();

      // Crisp glossy catchlight
      ctx.beginPath();
      ctx.ellipse(-pad.rx * 0.26, -pad.ry * 0.3, pad.rx * 0.38, pad.ry * 0.22, -0.3, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.62)';
      ctx.fill();
      ctx.restore();
    }
  } else if (shape === 'bear') {
    // Sculpted adorable cream bear details inspired by bear.webp!
    const earL = project25D(sim.deformPoint(-53, -90));
    const earR = project25D(sim.deformPoint(53, -90));
    for (const ear of [earL, earR]) {
      ctx.beginPath();
      ctx.ellipse(ear.x, ear.y, 15, 14, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(244, 178, 184, 0.85)';
      ctx.fill();
    }

    // Cream belly patch
    const belly = project25D(sim.deformPoint(0, 52));
    const bellyGrad = ctx.createRadialGradient(belly.x - 8, belly.y - 12, 8, belly.x, belly.y, 50);
    bellyGrad.addColorStop(0, '#FFFDF9');
    bellyGrad.addColorStop(1, '#F6EAD8');
    ctx.beginPath();
    ctx.ellipse(belly.x, belly.y, 44, 42, 0, 0, Math.PI * 2);
    ctx.fillStyle = bellyGrad;
    ctx.fill();

    // Rosy cheeks
    const cheekL = project25D(sim.deformPoint(-38, -32));
    const cheekR = project25D(sim.deformPoint(38, -32));
    for (const ch of [cheekL, cheekR]) {
      ctx.beginPath();
      ctx.ellipse(ch.x, ch.y, 13, 7.5, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(242, 152, 162, 0.72)';
      ctx.fill();
    }

    // Plump cream snout + cocoa nose + cute w smile
    const snout = project25D(sim.deformPoint(0, -30));
    ctx.beginPath();
    ctx.ellipse(snout.x, snout.y, 24, 17, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#FFF9F0';
    ctx.fill();

    ctx.beginPath();
    ctx.ellipse(snout.x, snout.y - 5, 7.2, 5.2, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#5C3C36';
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(snout.x - 2, snout.y - 6.8, 2.2, 1.2, -0.3, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.75)';
    ctx.fill();

    ctx.strokeStyle = '#6A463E';
    ctx.lineWidth = 2.1;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(snout.x - 4.5, snout.y + 3, 4.5, 0, Math.PI * 0.92);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(snout.x + 4.5, snout.y + 3, 4.5, Math.PI * 0.08, Math.PI);
    ctx.stroke();

    // Shiny eyes with twin catchlights
    const eyeL = project25D(sim.deformPoint(-24, -48));
    const eyeR = project25D(sim.deformPoint(24, -48));
    for (const eye of [eyeL, eyeR]) {
      ctx.beginPath();
      ctx.ellipse(eye.x, eye.y, 6.2, 7.2, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#3E2925';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(eye.x - 2, eye.y - 2.3, 2.2, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(eye.x + 1.8, eye.y + 2, 1.1, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.fill();
    }

    // Little paw pad dots on feet
    const footL = project25D(sim.deformPoint(-46, 108));
    const footR = project25D(sim.deformPoint(46, 108));
    for (const ft of [footL, footR]) {
      ctx.beginPath();
      ctx.ellipse(ft.x, ft.y + 2, 12, 8, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 245, 234, 0.75)';
      ctx.fill();
    }
  } else if (shape === 'tanghulu') {
    // Valley crease shading between the 3 stacked strawberries so each berry reads as a 3D sphere
    for (const creaseY of [-38, 44]) {
      const cPt = project25D(sim.deformPoint(0, creaseY));
      const creaseGrad = ctx.createRadialGradient(cPt.x, cPt.y, 4, cPt.x, cPt.y, 64);
      creaseGrad.addColorStop(0, 'rgba(90, 4, 18, 0.34)');
      creaseGrad.addColorStop(1, 'rgba(90, 4, 18, 0)');
      ctx.fillStyle = creaseGrad;
      ctx.beginPath();
      ctx.ellipse(cPt.x, cPt.y, 66, 14, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (innerMotif === 'vanilla-swirl' || innerMotif === 'matcha-cream') {
    ctx.save();
    ctx.lineCap = 'round';
    for (let s = -1; s <= 1; s++) {
      ctx.beginPath();
      for (let t = -90; t <= 90; t += 15) {
        const rx = s * 32 + Math.sin(t * 0.045 + s) * 22;
        const ry = t;
        const dp = project25D(sim.deformPoint(rx, ry));
        if (t === -90) ctx.moveTo(dp.x, dp.y);
        else ctx.lineTo(dp.x, dp.y);
      }
      ctx.lineWidth = 12;
      ctx.strokeStyle = rgba(motifColors[0], 0.34);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Suspended glitter / seeds / bubbles / vanilla bean specks
  for (const item of sim.innerGlitter) {
    const dp = project25D(sim.deformPoint(item.pos.x, item.pos.y));
    ctx.save();
    ctx.translate(dp.x, dp.y);
    ctx.rotate(item.angle);
    if (innerMotif === 'strawberry-seeds') {
      // Sunken berry dimple + golden seed + tiny specular dot
      ctx.beginPath();
      ctx.ellipse(0.5, 0.8, item.size * 0.72, item.size * 1.15, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(105, 6, 22, 0.35)';
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(0, 0, item.size * 0.52, item.size * 0.92, 0, 0, Math.PI * 2);
      ctx.fillStyle = item.color;
      ctx.fill();
    } else if (innerMotif === 'vanilla-swirl') {
      ctx.beginPath();
      ctx.arc(0, 0, 1.35, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(72, 44, 28, 0.45)';
      ctx.fill();
    } else if (innerMotif === 'grape-bubbles') {
      ctx.beginPath();
      ctx.arc(0, 0, item.size * 1.15, 0, Math.PI * 2);
      ctx.fillStyle = rgba(item.color, 0.35);
      ctx.fill();
      ctx.strokeStyle = rgba('#FFFFFF', 0.55);
      ctx.lineWidth = 1;
      ctx.stroke();
    } else {
      const shimmer = 0.55 + 0.45 * Math.sin(timeSec * 3.5 + item.sparklePhase);
      ctx.fillStyle = rgba(item.color, shimmer * 0.85);
      drawFourPointStar(ctx, 0, 0, item.size * 1.15);
      ctx.fill();
    }
    ctx.restore();
  }
}

function drawFourPointStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number
): void {
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const rad = i % 2 === 0 ? r : r * 0.34;
    const a = (i * Math.PI) / 4;
    const x = cx + Math.cos(a) * rad;
    const y = cy + Math.sin(a) * rad;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function drawCrispyShell(
  ctx: CanvasRenderingContext2D,
  sim: SquishySimulation,
  deformedContour: Vec2[]
): void {
  const { shell } = sim.preset;
  const thicknessCfg = SHELL_THICKNESS_PARAMS[sim.thickness];
  const bevel = thicknessCfg.bevelDepth;
  const baseThreshold = thicknessCfg.crackThresholdScale / shell.brittleness;
  const grainPat = getGrainPattern(ctx, shell.audioProfile);
  const isGlassy = shell.audioProfile === 'crystal-sugar';

  // Sort intact shards first, then cracked lifted shards on top
  const intact: ShellShard[] = [];
  const cracked: ShellShard[] = [];
  for (const s of sim.shards) {
    if (s.detached) continue;
    if (s.cracked) cracked.push(s);
    else intact.push(s);
  }
  cracked.sort((a, b) => a.liftZ - b.liftZ);

  const renderShardGroup = (group: ShellShard[]) => {
    for (const shard of group) {
      const defCenter = sim.deformPoint(shard.centroid.x, shard.centroid.y);
      const defCenter25 = project25D(defCenter);
      const gapShrink = shard.cracked ? 0.04 + shard.crackAmount * 0.075 : 0;

      const pts: Vec2[] = [];
      const vertLifts: number[] = [];
      let maxVertLift = -99;
      for (const v of shard.polygon) {
        const dv25 = project25D(sim.deformPoint(v.x, v.y));
        let vertLift = 0;
        let projX = dv25.x;
        let projY = dv25.y;
        if (shard.cracked) {
          const relX = dv25.x - defCenter25.x;
          const relY = dv25.y - defCenter25.y;
          vertLift = clamp(
            shard.liftZ + shard.tiltX * relX * 0.36 + shard.tiltY * relY * 0.36,
            -6.5,
            11
          );
          projX = lerp(dv25.x, defCenter25.x, gapShrink) + shard.tiltX * vertLift * 0.22;
          projY = lerp(dv25.y, defCenter25.y, gapShrink) - vertLift * 0.88;
        }
        pts.push({ x: projX, y: projY });
        vertLifts.push(vertLift);
        if (vertLift > maxVertLift) maxVertLift = vertLift;
      }
      if (pts.length < 3) continue;

      // Per-shard 3D dome, local indentation slope & concave crater shading
      const zL = sim.deformPoint(shard.centroid.x - 12, shard.centroid.y).z;
      const zR = sim.deformPoint(shard.centroid.x + 12, shard.centroid.y).z;
      const zU = sim.deformPoint(shard.centroid.x, shard.centroid.y - 12).z;
      const zD = sim.deformPoint(shard.centroid.x, shard.centroid.y + 12).z;
      const dzdx = (zR - zL) * 1.1;
      const dzdy = (zD - zU) * 1.1;

      const domeNx = -defCenter.x / 175 - dzdx + (shard.cracked ? shard.tiltX * 1.15 : 0);
      const domeNy = -defCenter.y / 175 - dzdy + (shard.cracked ? shard.tiltY * 1.15 : 0);
      const nLen = Math.hypot(domeNx, domeNy, 1.15) || 1;
      const ndotl = (domeNx * -0.422 + domeNy * -0.523 + 1.15 * 0.74) / nLen;
      const lightDelta = clamp((ndotl - 0.62) * 0.28 + defCenter.z * 0.14, -0.14, 0.14);

      // 1. Deep crevice cast shadow under levered/lifted cracked plate
      if (shard.cracked && maxVertLift > 0.5) {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(pts[0].x + 2.4, pts[0].y + vertLifts[0] + 2.8);
        for (let i = 1; i < pts.length; i++) {
          ctx.lineTo(pts[i].x + 2.4, pts[i].y + vertLifts[i] + 2.8);
        }
        ctx.closePath();
        ctx.fillStyle = `rgba(28, 12, 8, ${clamp(maxVertLift * 0.052, 0.12, 0.42).toFixed(2)})`;
        ctx.fill();
        ctx.restore();
      }

      // 2. Extruded shell cross-section thickness edge (natural crust color, no cartoon outline!)
      if (shard.cracked) {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(pts[0].x + 0.8, pts[0].y + bevel + Math.max(0, vertLifts[0]) * 0.26);
        for (let i = 1; i < pts.length; i++) {
          ctx.lineTo(pts[i].x + 0.8, pts[i].y + bevel + Math.max(0, vertLifts[i]) * 0.26);
        }
        ctx.closePath();
        ctx.fillStyle = rgba(shell.edgeColor, Math.min(1, shell.opacity + 0.35));
        ctx.fill();
        ctx.restore();
      }

      // 3. Top crispy plate face with 3D directional dome shade + material micro-grain
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(pts[i].x, pts[i].y);
      }
      ctx.closePath();

      const plateGrad = ctx.createRadialGradient(-48, -58, 18, 22, 32, 225);
      const tintedBase = shadeHex(
        shell.baseColor,
        shard.shadeBias * (shard.cracked ? 0.85 : 0.14) + lightDelta
      );
      const tintedSec = shadeHex(shell.secondaryColor, lightDelta * 0.8);
      plateGrad.addColorStop(0, rgba(shell.highlightColor, shell.opacity * 0.94));
      plateGrad.addColorStop(0.32, rgba(tintedBase, shell.opacity));
      plateGrad.addColorStop(1, rgba(tintedSec, shell.opacity));
      ctx.fillStyle = plateGrad;
      ctx.fill();

      // Subtle material grain texture overlay
      if (grainPat) {
        ctx.save();
        ctx.clip();
        ctx.fillStyle = grainPat;
        ctx.fillRect(-190, -190, 380, 380);
        ctx.restore();
      }

      // Concave pit ambient occlusion on shards resting inside a sunken finger indent
      if (defCenter.z < -0.03) {
        const pitAO = clamp((-defCenter.z - 0.03) * 0.44, 0, 0.34) * Math.max(0.45, shell.opacity);
        ctx.fillStyle = rgba(shadeHex(shell.secondaryColor, -0.3), pitAO);
        ctx.fill();
      }

      // Pre-crack stress whitening / natural fractured edge bevel (no bright white wireframe on opaque shells!)
      if (!shard.cracked) {
        const stressRatio = shard.stress / (shard.threshold * baseThreshold);
        if (stressRatio > 0.52) {
          const haze = clamp((stressRatio - 0.52) * 0.35, 0, 0.22);
          ctx.fillStyle = rgba(shell.crackLineColor, haze);
          ctx.fill();
        }
        ctx.lineWidth = 0.7;
        ctx.strokeStyle = rgba(tintedBase, shell.opacity * 0.68);
        ctx.stroke();
      } else {
        ctx.lineWidth = isGlassy ? 1.25 : 0.9;
        ctx.strokeStyle = isGlassy
          ? 'rgba(255, 255, 255, 0.84)'
          : rgba(shadeHex(shell.edgeColor, 0.1), 0.58);
        ctx.stroke();
      }

      // 4. Curved studio softbox reflection mapped onto plate (breaks along cracks!)
      const centerLiftY = shard.cracked ? -shard.liftZ * 0.88 : 0;
      if (shell.glossiness > 0.45) {
        ctx.save();
        ctx.clip();
        const glossCenter = project25D(sim.deformPoint(-54, -64));
        ctx.translate(
          glossCenter.x + (shard.cracked ? shard.tiltX * 14 : 0),
          glossCenter.y + centerLiftY + (shard.cracked ? shard.tiltY * 14 : 0)
        );
        ctx.rotate(-0.52);

        ctx.beginPath();
        ctx.roundRect(-44, -13, 88, 22, 11);
        ctx.fillStyle = `rgba(255, 255, 255, ${(shell.glossiness * 0.34).toFixed(2)})`;
        ctx.fill();

        ctx.beginPath();
        ctx.ellipse(86, 134, 34, 7, 0.22, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255, 255, 255, ${(shell.glossiness * 0.16).toFixed(2)})`;
        ctx.fill();
        ctx.restore();
      }

      // 5. Baked toppings anchored to this plate (tracking 2.5D sink & levered lift)
      for (const t of shard.toppings) {
        const tp25 = project25D(sim.deformPoint(t.offset.x, t.offset.y));
        let tx = tp25.x;
        let ty = tp25.y;
        if (shard.cracked) {
          const relX = tp25.x - defCenter25.x;
          const relY = tp25.y - defCenter25.y;
          const tLift = clamp(
            shard.liftZ + shard.tiltX * relX * 0.36 + shard.tiltY * relY * 0.36,
            -6.5,
            11
          );
          tx = lerp(tp25.x, defCenter25.x, gapShrink) + shard.tiltX * tLift * 0.22;
          ty = lerp(tp25.y, defCenter25.y, gapShrink) - tLift * 0.88;
        }
        drawTopping(ctx, t, tx, ty);
      }

      ctx.restore();
    }
  };

  // Render intact shell base plates, then overlay real 3D multi-lobe dome heightfield shading across the intact shell!
  renderShardGroup(intact);
  if (intact.length > 0 && deformedContour.length >= 3) {
    ctx.save();
    traceSmoothClosedPath(ctx, deformedContour);
    ctx.clip();
    drawHeightfieldLightmap(ctx, sim, isGlassy ? 0.35 : 0.78);
    ctx.restore();
  }

  // Render lifted cracked plates above intact shell
  renderShardGroup(cracked);

  // 6. Jagged shared hairline stress fractures BEFORE full plate detachment
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const shard of sim.shards) {
    if (shard.detached) continue;
    for (const nId of shard.neighborIds) {
      if (nId <= shard.id) continue;
      const frac = shard.edgeFractures[nId] ?? 0;
      if (frac < 0.2) continue;
      const neighbor = sim.shards[nId];
      if (!neighbor || neighbor.detached) continue;

      // Collect all shared jagged vertices in polygon edge order
      const shared: Vec2[] = [];
      for (const va of shard.polygon) {
        for (const vb of neighbor.polygon) {
          if (Math.hypot(va.x - vb.x, va.y - vb.y) < 1.8) {
            shared.push(project25D(sim.deformPoint(va.x, va.y)));
            break;
          }
        }
      }
      if (shared.length >= 2) {
        ctx.beginPath();
        ctx.moveTo(shared[0].x, shared[0].y);
        for (let k = 1; k < shared.length; k++) {
          ctx.lineTo(shared[k].x, shared[k].y);
        }
        ctx.lineWidth = clamp(frac * 1.85, 0.75, 2.3);
        ctx.strokeStyle = rgba(shell.crackLineColor, clamp(frac * 0.88, 0.25, 0.94));
        ctx.stroke();
      }
    }
  }
  ctx.restore();
}

function drawTopping(
  ctx: CanvasRenderingContext2D,
  t: ToppingItem,
  x: number,
  y: number
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(t.angle);
  ctx.fillStyle = t.color;

  switch (t.kind) {
    case 'almond-nibs': {
      ctx.beginPath();
      ctx.moveTo(-t.size * 0.8 + 1, -t.size * 0.4 + 1.4);
      ctx.lineTo(t.size * 0.85 + 1, -t.size * 0.15 + 1.4);
      ctx.lineTo(t.size * 0.45 + 1, t.size * 0.6 + 1.4);
      ctx.lineTo(-t.size * 0.6 + 1, t.size * 0.45 + 1.4);
      ctx.closePath();
      ctx.fillStyle = 'rgba(25, 10, 4, 0.35)';
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(-t.size * 0.8, -t.size * 0.4);
      ctx.lineTo(t.size * 0.85, -t.size * 0.15);
      ctx.lineTo(t.size * 0.45, t.size * 0.6);
      ctx.lineTo(-t.size * 0.6, t.size * 0.45);
      ctx.closePath();
      ctx.fillStyle = t.color;
      ctx.fill();
      break;
    }
    case 'sugar-crystals': {
      ctx.fillStyle = rgba(t.color, 0.72);
      ctx.fillRect(-t.size * 0.5, -t.size * 0.5, t.size, t.size * 0.85);
      break;
    }
    case 'matcha-drizzle': {
      ctx.beginPath();
      ctx.roundRect(-t.size * t.stretch, -t.size * 0.32, t.size * t.stretch * 2, t.size * 0.64, t.size * 0.3);
      ctx.fill();
      break;
    }
    case 'star-glitter': {
      drawFourPointStar(ctx, 0, 0, t.size * 1.05);
      ctx.fill();
      break;
    }
    case 'pearl-sprinkles': {
      ctx.beginPath();
      ctx.arc(0, 0, t.size * 0.62, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(-t.size * 0.18, -t.size * 0.18, t.size * 0.2, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.fill();
      break;
    }
    case 'berry-flakes': {
      ctx.beginPath();
      ctx.ellipse(0, 0, t.size * 0.85, t.size * 0.5, 0, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
  }
  ctx.restore();
}

function drawCrumb(
  ctx: CanvasRenderingContext2D,
  c: FlyingCrumb,
  profile: AudioMaterialProfile
): void {
  if (c.polygon.length < 3) return;
  const depthScale = 1 + c.wz * 0.0028;
  const flipCos = Math.cos(c.tiltAngle);
  const foreshortenY = c.wz > 1 ? Math.max(0.28, Math.abs(flipCos)) : 1;
  const upsideDown = c.wz > 1 && flipCos < 0;
  const grainPat = getGrainPattern(ctx, profile);

  // Shadow on silicone mat
  ctx.save();
  ctx.translate(c.wx + c.wz * 0.28 + 2, c.wy + c.wz * 0.48 + 3);
  ctx.rotate(c.angle);
  ctx.scale(0.95, 0.95 * foreshortenY);
  ctx.beginPath();
  ctx.moveTo(c.polygon[0].x, c.polygon[0].y);
  for (let i = 1; i < c.polygon.length; i++) {
    ctx.lineTo(c.polygon[i].x, c.polygon[i].y);
  }
  ctx.closePath();
  ctx.fillStyle = `rgba(60, 32, 20, ${clamp(0.2 - c.wz * 0.0012, 0.05, 0.2).toFixed(2)})`;
  ctx.fill();
  ctx.restore();

  // Crumb 3D thickness & tumbling face
  ctx.save();
  ctx.translate(c.wx, c.wy - c.wz * 0.72);
  ctx.rotate(c.angle);
  ctx.scale(depthScale, depthScale * foreshortenY);

  // Bevel edge
  ctx.beginPath();
  ctx.moveTo(c.polygon[0].x, c.polygon[0].y + c.bevelDepth * 0.78);
  for (let i = 1; i < c.polygon.length; i++) {
    ctx.lineTo(c.polygon[i].x, c.polygon[i].y + c.bevelDepth * 0.78);
  }
  ctx.closePath();
  ctx.fillStyle = rgba(c.edgeColor, Math.min(1, c.opacity + 0.22));
  ctx.fill();

  // Face (front vs underside when tumbling mid-air)
  ctx.beginPath();
  ctx.moveTo(c.polygon[0].x, c.polygon[0].y);
  for (let i = 1; i < c.polygon.length; i++) {
    ctx.lineTo(c.polygon[i].x, c.polygon[i].y);
  }
  ctx.closePath();
  ctx.fillStyle = upsideDown
    ? rgba(c.secondaryColor, Math.min(1, c.opacity + 0.08))
    : rgba(c.baseColor, c.opacity);
  ctx.fill();

  if (!upsideDown && grainPat) {
    ctx.save();
    ctx.clip();
    ctx.fillStyle = grainPat;
    ctx.fillRect(-90, -90, 180, 180);
    ctx.restore();
  }

  ctx.lineWidth = 0.7;
  ctx.strokeStyle = rgba(shadeHex(c.edgeColor, 0.08), upsideDown ? 0.25 : 0.45);
  ctx.stroke();

  if (!upsideDown) {
    for (const t of c.toppings) {
      drawTopping(ctx, t, t.offset.x, t.offset.y);
    }
  }
  ctx.restore();
}

function drawDust(ctx: CanvasRenderingContext2D, sim: SquishySimulation): void {
  for (const p of sim.dust) {
    ctx.save();
    ctx.translate(p.x, p.y - p.z * 0.7);
    ctx.rotate(p.rotation);
    ctx.fillStyle = rgba(p.color, p.alpha);
    ctx.fillRect(-p.size * 0.5, -p.size * 0.5, p.size, p.size * 0.8);
    ctx.restore();
  }
}

function drawSoftFingertipPad(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  active: boolean,
  accent: string,
  dashed = false
): void {
  ctx.save();
  ctx.translate(x, y);
  if (active) {
    ctx.scale(1.08, 0.88);
  }

  // Subtle contact cast shadow when pressing deeply into squishy
  if (active) {
    const contact = ctx.createRadialGradient(0, 2, 2, 0, 2, r * 1.28);
    contact.addColorStop(0, 'rgba(46, 20, 12, 0.26)');
    contact.addColorStop(0.55, 'rgba(54, 28, 18, 0.12)');
    contact.addColorStop(1, 'rgba(54, 28, 18, 0)');
    ctx.fillStyle = contact;
    ctx.beginPath();
    ctx.arc(0, 2, r * 1.28, 0, Math.PI * 2);
    ctx.fill();
  }

  // Translucent frosted fingertip lens
  const padGrad = ctx.createRadialGradient(-r * 0.22, -r * 0.22, r * 0.1, 0, 0, r);
  padGrad.addColorStop(0, active ? 'rgba(255, 245, 238, 0.34)' : 'rgba(255, 250, 246, 0.16)');
  padGrad.addColorStop(0.75, rgba(accent, active ? 0.12 : 0.05));
  padGrad.addColorStop(1, rgba(accent, 0));

  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fillStyle = padGrad;
  ctx.fill();

  ctx.lineWidth = active ? 1.4 : 1.1;
  ctx.setLineDash(dashed ? [4, 4] : []);
  ctx.strokeStyle = rgba(accent, active ? 0.52 : 0.28);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
}

function drawToolOverlay(
  ctx: CanvasRenderingContext2D,
  sim: SquishySimulation,
  input: PointerInput
): void {
  const accent = sim.preset.matTheme.accentColor;

  // Multi-touch real fingers take precedence!
  if (input.touches && input.touches.length >= 2) {
    ctx.save();
    for (const f of input.touches) {
      const r = 20 + f.pressure * 8;
      drawSoftFingertipPad(ctx, f.x, f.y, r, true, accent);
    }
    ctx.restore();
    return;
  }

  // Check if single pointer is roughly near the mat
  if (Math.abs(input.x) > 290 || Math.abs(input.y) > 230) return;

  const tool: ToolMode = input.tool;

  ctx.save();
  if (tool === 'pinch') {
    const sep = input.active
      ? lerp(86, 46, clamp(sim.holdDuration * 1.4, 0, 1))
      : 86;
    const cosA = Math.cos(sim.pinchAngle);
    const sinA = Math.sin(sim.pinchAngle);
    const pts = [
      { x: input.x + cosA * sep, y: input.y + sinA * sep },
      { x: input.x - cosA * sep, y: input.y - sinA * sep },
    ];
    for (const pt of pts) {
      drawSoftFingertipPad(ctx, pt.x, pt.y, input.active ? 20 : 18, input.active, accent);
    }
    if (input.active) {
      ctx.strokeStyle = rgba(accent, 0.36);
      ctx.lineWidth = 1.6;
      ctx.lineCap = 'round';
      for (const dir of [-1, 1]) {
        const ax = input.x + cosA * dir * (sep - 26);
        const ay = input.y + sinA * dir * (sep - 26);
        const perpX = -sinA * 6;
        const perpY = cosA * 6;
        ctx.beginPath();
        ctx.moveTo(ax + cosA * dir * 5 + perpX, ay + sinA * dir * 5 + perpY);
        ctx.lineTo(ax, ay);
        ctx.lineTo(ax + cosA * dir * 5 - perpX, ay + sinA * dir * 5 - perpY);
        ctx.stroke();
      }
    }
  } else {
    const baseR = tool === 'poke' ? 16 : tool === 'peel' ? 23 : 26;
    const r = input.active ? baseR * (tool === 'poke' ? 0.82 : 1.08) : baseR;
    drawSoftFingertipPad(ctx, input.x, input.y, r, input.active, accent, tool === 'peel');
  }
  ctx.restore();
}
