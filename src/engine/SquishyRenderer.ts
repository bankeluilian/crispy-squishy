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

const LIGHTMAP_RES = 112;
const LIGHTMAP_MIN = -205;
const LIGHTMAP_SPAN = 410;

const OOZE_RES = 128;
const OOZE_MIN = -175;
const OOZE_SPAN = 350;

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
    width * 0.38,
    height * 0.3,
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

  // Center & responsive scale so [-300, 300] x [-250, 250] always fits cleanly
  const scale = Math.min(width / 640, height / 530);
  const shakeX = sim.shakeAmount > 0.05 ? Math.sin(timeSec * 65) * sim.shakeAmount : 0;
  const shakeY = sim.shakeAmount > 0.05 ? Math.cos(timeSec * 52) * sim.shakeAmount * 0.7 : 0;

  ctx.translate(width * 0.5 + shakeX, height * 0.5 + shakeY);
  ctx.scale(scale, scale);

  // 2. Silicone desk mat
  drawDeskMat(ctx, sim);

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

  // 4. Deformed contour of squishy
  const deformedContour = sim.contour.map((p) => {
    const d = sim.deformPoint(p.x, p.y);
    return { x: d.x, y: d.y };
  });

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

  // 8. Top accessories (tanghulu leaves)
  drawAccessoryOver(ctx, sim);

  // 9. Voronoi crispy shell layer
  drawCrispyShell(ctx, sim);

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

function drawDeskMat(ctx: CanvasRenderingContext2D, sim: SquishySimulation): void {
  const { matTheme } = sim.preset;
  const w = 576;
  const h = 446;
  const r = 34;

  // 1. Frosted silicone mat drop shadow & soft bevel
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(-w / 2 + 5, -h / 2 + 12, w, h, r);
  ctx.fillStyle = 'rgba(72, 44, 30, 0.14)';
  ctx.fill();

  const matGrad = ctx.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2);
  matGrad.addColorStop(0, matTheme.matColor);
  matGrad.addColorStop(1, shadeHex(matTheme.matColor, -0.025));

  ctx.beginPath();
  ctx.roundRect(-w / 2, -h / 2, w, h, r);
  ctx.fillStyle = matGrad;
  ctx.fill();

  // Soft silicone edge lip highlight + border
  ctx.lineWidth = 4;
  ctx.strokeStyle = matTheme.matBorder;
  ctx.stroke();
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.78)';
  ctx.stroke();

  // Subtle inner embossed baking mat frame
  ctx.beginPath();
  ctx.roundRect(-w / 2 + 12, -h / 2 + 12, w - 24, h - 24, r - 8);
  ctx.setLineDash([7, 7]);
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = rgba(matTheme.matBorder, 0.65);
  ctx.stroke();
  ctx.setLineDash([]);

  // Subtle grid dots on silicone mat
  ctx.fillStyle = rgba(matTheme.matBorder, 0.45);
  for (let y = -170; y <= 170; y += 34) {
    for (let x = -238; x <= 238; x += 34) {
      ctx.beginPath();
      ctx.arc(x, y, 1.3, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Subtle corner mark
  ctx.font = '600 11px "PingFang SC", system-ui, sans-serif';
  ctx.fillStyle = rgba(matTheme.accentColor, 0.34);
  ctx.textAlign = 'right';
  ctx.fillText('CRISPY SQUISHY LAB', w / 2 - 26, h / 2 - 22);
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
  if (sim.preset.shape !== 'tanghulu') return;
  const crown = sim.deformPoint(0, -124);
  ctx.save();
  ctx.translate(crown.x, crown.y - crown.z * 3);
  const leaves = [-0.85, -0.35, 0.25, 0.8];
  for (const ang of leaves) {
    ctx.save();
    ctx.rotate(ang);
    ctx.beginPath();
    ctx.ellipse(0, -10, 8, 17, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#47A358';
    ctx.fill();
    ctx.strokeStyle = '#337E41';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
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

  // Real-time 2.5D Blinn-Phong heightfield normal shading (concave dimples + convex rim highlights)
  drawHeightfieldLightmap(ctx, sim);

  // Soft interior rim shadow for plumpness
  traceSmoothClosedPath(ctx, deformedContour);
  ctx.lineWidth = 12;
  ctx.strokeStyle = rgba(core.secondaryColor, 0.34);
  ctx.stroke();

  // Subtle wet glossy sheen
  const topLeft = sim.deformPoint(-52, -64);
  ctx.save();
  ctx.translate(topLeft.x, topLeft.y);
  ctx.rotate(-0.48);
  ctx.beginPath();
  ctx.ellipse(0, 0, 42, 13, 0, 0, Math.PI * 2);
  ctx.fillStyle = `rgba(255, 255, 255, ${(0.22 + core.translucency * 0.28).toFixed(2)})`;
  ctx.fill();
  ctx.restore();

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

  for (const blob of sim.oozeBlobs) {
    const pos = sim.deformPoint(blob.anchor.x + blob.dx, blob.anchor.y + blob.dy);
    const wobble = 1 + Math.sin(blob.wobblePhase) * 0.04;
    const r = blob.radius * 1.15 * wobble;
    const r2 = r * r;
    const reach = r * 2.15;

    const minPx = Math.max(0, Math.floor((pos.x - reach - OOZE_MIN) * scaleToTex));
    const maxPx = Math.min(OOZE_RES - 1, Math.ceil((pos.x + reach - OOZE_MIN) * scaleToTex));
    const minPy = Math.max(0, Math.floor((pos.y - reach - OOZE_MIN) * scaleToTex));
    const maxPy = Math.min(OOZE_RES - 1, Math.ceil((pos.y + reach - OOZE_MIN) * scaleToTex));

    for (let py = minPy; py <= maxPy; py++) {
      const wy = OOZE_MIN + py * invScale;
      const dy = wy - pos.y;
      for (let px = minPx; px <= maxPx; px++) {
        const wx = OOZE_MIN + px * invScale;
        const dx = wx - pos.x;
        const d2 = dx * dx + dy * dy + r2 * 0.18;
        const contrib = r2 / d2;
        if (contrib > 0.04) {
          const idx = py * OOZE_RES + px;
          phi[idx] += contrib;
          const gradFactor = (-2 * r2) / (d2 * d2);
          gx[idx] += dx * gradFactor;
          gy[idx] += dy * gradFactor;
        }
      }
    }
  }

  const [baseR, baseG, baseB] = parseHex(core.oozeColor);
  const [hiR, hiG, hiB] = parseHex(core.oozeHighlightColor);
  const [rimR, rimG, rimB] = parseHex(shadeHex(core.oozeColor, -0.26));

  // Studio light direction
  const Lx = -0.422;
  const Ly = -0.523;
  const Lz = 0.74;
  const Hx = -0.226;
  const Hy = -0.28;
  const Hz = 0.933;

  const threshold = 0.88;
  for (let i = 0; i < phi.length; i++) {
    const v = phi[i];
    const pIdx = i * 4;
    if (v < threshold - 0.16) continue;

    // Soft exterior contact shadow right around puddle meniscus
    if (v < threshold) {
      const shadowT = clamp((v - (threshold - 0.16)) / 0.16, 0, 1);
      data[pIdx] = rimR;
      data[pIdx + 1] = rimG;
      data[pIdx + 2] = rimB;
      data[pIdx + 3] = Math.round(shadowT * 90);
      continue;
    }

    const edgeAlpha = clamp((v - threshold) / 0.18, 0, 1);
    const domeT = clamp((v - threshold) / 1.45, 0, 1);

    // Fluid meniscus normal from scalar potential gradient
    const nxRaw = -gx[i] * 14;
    const nyRaw = -gy[i] * 14;
    const nzRaw = 0.85 + domeT * 1.1;
    const nLen = Math.hypot(nxRaw, nyRaw, nzRaw) || 1;
    const nx = nxRaw / nLen;
    const ny = nyRaw / nLen;
    const nz = nzRaw / nLen;

    const ndotl = clamp(nx * Lx + ny * Ly + nz * Lz, 0.25, 1);
    const ndoth = Math.max(0, nx * Hx + ny * Hy + nz * Hz);
    const spec = ndoth > 0.86 ? Math.pow(ndoth, 34) * 0.85 : 0;

    // Blend thick inner highlight color subtly with base color & meniscus rim darkening
    const centerMix = domeT * 0.36;
    const litScale = 0.78 + ndotl * 0.34;
    let r = lerp(baseR, hiR, centerMix) * litScale;
    let g = lerp(baseG, hiG, centerMix) * litScale;
    let b = lerp(baseB, hiB, centerMix) * litScale;

    if (domeT < 0.18) {
      const rimMix = 1 - domeT / 0.18;
      r = lerp(r, rimR, rimMix * 0.32);
      g = lerp(g, rimG, rimMix * 0.32);
      b = lerp(b, rimB, rimMix * 0.32);
    }

    r = clamp(r + spec * 255, 0, 255);
    g = clamp(g + spec * 255, 0, 255);
    b = clamp(b + spec * 255, 0, 255);

    data[pIdx] = Math.round(r);
    data[pIdx + 1] = Math.round(g);
    data[pIdx + 2] = Math.round(b);
    data[pIdx + 3] = Math.round(edgeAlpha * 238);
  }

  cache.ctx.putImageData(img, 0, 0);
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(cache.canvas, OOZE_MIN, OOZE_MIN, OOZE_SPAN, OOZE_SPAN);
  ctx.restore();
}

function drawHeightfieldLightmap(
  ctx: CanvasRenderingContext2D,
  sim: SquishySimulation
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
    heights[i] = n.restDomeH + n.z * 0.88;
    mapX[i] = (n.x - LIGHTMAP_MIN) * scaleToTex;
    mapY[i] = (n.y - LIGHTMAP_MIN) * scaleToTex;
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
      const dhdx = ((heights[j * GRID_SIZE + iR] - heights[j * GRID_SIZE + iL]) / dx) * 34;
      const dhdy = ((heights[jD * GRID_SIZE + i] - heights[jU * GRID_SIZE + i]) / dy) * 34;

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

  const [sr, sg, sb] = parseHex(shadeHex(preset.core.secondaryColor, -0.22));
  const specPower = 22;
  const specBoost = 0.34 + preset.core.translucency * 0.42;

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
        const pIdx = (py * LIGHTMAP_RES + px) * 4;

        if (ndotl < 0.72) {
          const shadowA = clamp((0.72 - ndotl) * 0.48, 0, 0.36);
          data[pIdx] = sr;
          data[pIdx + 1] = sg;
          data[pIdx + 2] = sb;
          data[pIdx + 3] = Math.round(shadowA * 255);
        } else {
          const ndoth = Math.max(0, pnx * Hx + pny * Hy + pnz * Hz);
          if (ndoth > 0.85) {
            const specA = clamp(Math.pow(ndoth, specPower) * specBoost, 0, 0.45);
            data[pIdx] = 255;
            data[pIdx + 1] = 255;
            data[pIdx + 2] = 255;
            data[pIdx + 3] = Math.round(specA * 255);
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

  if (innerMotif === 'paw-pads') {
    const pads = [
      { x: 0, y: 38, rx: 46, ry: 36 },
      { x: -82, y: -50, rx: 17, ry: 15 },
      { x: -30, y: -79, rx: 18, ry: 16 },
      { x: 30, y: -79, rx: 18, ry: 16 },
      { x: 82, y: -50, rx: 17, ry: 15 },
    ];
    for (const pad of pads) {
      const p = sim.deformPoint(pad.x, pad.y);
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, pad.rx, pad.ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = rgba(motifColors[0], 0.56);
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(p.x - pad.rx * 0.2, p.y - pad.ry * 0.25, pad.rx * 0.45, pad.ry * 0.32, -0.2, 0, Math.PI * 2);
      ctx.fillStyle = rgba('#FFFFFF', 0.36);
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
        const dp = sim.deformPoint(rx, ry);
        if (t === -90) ctx.moveTo(dp.x, dp.y);
        else ctx.lineTo(dp.x, dp.y);
      }
      ctx.lineWidth = 12;
      ctx.strokeStyle = rgba(motifColors[0], 0.38);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Suspended glitter / seeds / bubbles
  for (const item of sim.innerGlitter) {
    const dp = sim.deformPoint(item.pos.x, item.pos.y);
    ctx.save();
    ctx.translate(dp.x, dp.y);
    ctx.rotate(item.angle);
    if (innerMotif === 'strawberry-seeds') {
      ctx.beginPath();
      ctx.ellipse(0, 0, item.size * 0.55, item.size * 0.95, 0, 0, Math.PI * 2);
      ctx.fillStyle = item.color;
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

function drawCrispyShell(ctx: CanvasRenderingContext2D, sim: SquishySimulation): void {
  const { shell } = sim.preset;
  const thicknessCfg = SHELL_THICKNESS_PARAMS[sim.thickness];
  const bevel = thicknessCfg.bevelDepth;
  const baseThreshold = thicknessCfg.crackThresholdScale / shell.brittleness;
  const grainPat = getGrainPattern(ctx, shell.audioProfile);

  // Sort intact shards first, then cracked lifted shards on top
  const intact: ShellShard[] = [];
  const cracked: ShellShard[] = [];
  for (const s of sim.shards) {
    if (s.detached) continue;
    if (s.cracked) cracked.push(s);
    else intact.push(s);
  }
  cracked.sort((a, b) => a.liftZ - b.liftZ);

  const ordered = [...intact, ...cracked];

  for (const shard of ordered) {
    const defCenter = sim.deformPoint(shard.centroid.x, shard.centroid.y);
    const gapShrink = shard.cracked ? 0.04 + shard.crackAmount * 0.075 : 0;

    const pts: Vec2[] = [];
    const vertLifts: number[] = [];
    let maxVertLift = 0;
    for (const v of shard.polygon) {
      const dv = sim.deformPoint(v.x, v.y);
      let vertLift = 0;
      let projX = dv.x;
      let projY = dv.y;
      if (shard.cracked) {
        const relX = dv.x - defCenter.x;
        const relY = dv.y - defCenter.y;
        vertLift = Math.max(
          0.4,
          shard.liftZ + shard.tiltX * relX * 0.36 + shard.tiltY * relY * 0.36
        );
        projX = lerp(dv.x, defCenter.x, gapShrink) + shard.tiltX * vertLift * 0.22;
        projY = lerp(dv.y, defCenter.y, gapShrink) - vertLift * 0.88;
      }
      pts.push({ x: projX, y: projY });
      vertLifts.push(vertLift);
      if (vertLift > maxVertLift) maxVertLift = vertLift;
    }
    if (pts.length < 3) continue;

    // Per-shard 3D dome & tilt normal lighting
    const domeNx = -defCenter.x / 175 + (shard.cracked ? shard.tiltX * 1.15 : 0);
    const domeNy = -defCenter.y / 175 + (shard.cracked ? shard.tiltY * 1.15 : 0);
    const nLen = Math.hypot(domeNx, domeNy, 1.15) || 1;
    const ndotl = (domeNx * -0.422 + domeNy * -0.523 + 1.15 * 0.74) / nLen;
    const lightDelta = clamp((ndotl - 0.62) * 0.24, -0.09, 0.11);

    // 1. Cast shadow under levered/lifted cracked plate
    if (shard.cracked && maxVertLift > 0.6) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(pts[0].x + 2.2, pts[0].y + vertLifts[0] + 2.4);
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(pts[i].x + 2.2, pts[i].y + vertLifts[i] + 2.4);
      }
      ctx.closePath();
      ctx.fillStyle = `rgba(38, 18, 12, ${clamp(maxVertLift * 0.044, 0.09, 0.34).toFixed(2)})`;
      ctx.fill();
      ctx.restore();
    }

    // 2. Extruded shell cross-section thickness edge (scales with lever tilt!)
    if (shard.cracked) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(pts[0].x + 0.8, pts[0].y + bevel + vertLifts[0] * 0.24);
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(pts[i].x + 0.8, pts[i].y + bevel + vertLifts[i] * 0.24);
      }
      ctx.closePath();
      ctx.fillStyle = rgba(shell.edgeColor, Math.min(1, shell.opacity + 0.24));
      ctx.fill();
      ctx.lineWidth = 0.75;
      ctx.strokeStyle = rgba(shell.crackLineColor, 0.35);
      ctx.stroke();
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

    // Subtle material grain texture overlay (cocoa, baked cookie, sugar sparkle, wax)
    if (grainPat) {
      ctx.save();
      ctx.clip();
      ctx.fillStyle = grainPat;
      ctx.fillRect(-190, -190, 380, 380);
      ctx.restore();
    }

    // Pre-crack stress whitening / crazing glow when intact plate nears yield
    if (!shard.cracked) {
      const stressRatio = shard.stress / (shard.threshold * baseThreshold);
      if (stressRatio > 0.52) {
        const haze = clamp((stressRatio - 0.52) * 0.35, 0, 0.22);
        ctx.fillStyle = rgba(shell.crackLineColor, haze);
        ctx.fill();
      }
      ctx.lineWidth = 0.85;
      ctx.strokeStyle = rgba(tintedBase, shell.opacity * 0.72);
      ctx.stroke();
    } else {
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = rgba(shell.crackLineColor, 0.78);
      ctx.stroke();
    }

    // 4. Curved studio softbox reflection mapped onto plate (breaks along cracks!)
    const centerLiftY = shard.cracked ? -shard.liftZ * 0.88 : 0;
    if (shell.glossiness > 0.45) {
      ctx.save();
      ctx.clip();
      const glossCenter = sim.deformPoint(-54, -64);
      ctx.translate(
        glossCenter.x + (shard.cracked ? shard.tiltX * 14 : 0),
        glossCenter.y + centerLiftY + (shard.cracked ? shard.tiltY * 14 : 0)
      );
      ctx.rotate(-0.52);

      // Soft studio window reflection arc
      ctx.beginPath();
      ctx.roundRect(-44, -13, 88, 22, 11);
      ctx.fillStyle = `rgba(255, 255, 255, ${(shell.glossiness * 0.32).toFixed(2)})`;
      ctx.fill();

      // Secondary crisp rim glint
      ctx.beginPath();
      ctx.ellipse(86, 134, 34, 7, 0.22, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255, 255, 255, ${(shell.glossiness * 0.16).toFixed(2)})`;
      ctx.fill();
      ctx.restore();
    }

    // 5. Baked toppings anchored to this plate (tracking levered plate lift)
    for (const t of shard.toppings) {
      const tp = sim.deformPoint(t.offset.x, t.offset.y);
      let tx = tp.x;
      let ty = tp.y;
      if (shard.cracked) {
        const relX = tp.x - defCenter.x;
        const relY = tp.y - defCenter.y;
        const tLift = Math.max(
          0.4,
          shard.liftZ + shard.tiltX * relX * 0.36 + shard.tiltY * relY * 0.36
        );
        tx = lerp(tp.x, defCenter.x, gapShrink) + shard.tiltX * tLift * 0.22;
        ty = lerp(tp.y, defCenter.y, gapShrink) - tLift * 0.88;
      }
      drawTopping(ctx, t, tx, ty);
    }

    ctx.restore();
  }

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
            const d = sim.deformPoint(va.x, va.y);
            shared.push({ x: d.x, y: d.y });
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
      ctx.moveTo(-t.size * 0.8, -t.size * 0.4);
      ctx.lineTo(t.size * 0.85, -t.size * 0.15);
      ctx.lineTo(t.size * 0.45, t.size * 0.6);
      ctx.lineTo(-t.size * 0.6, t.size * 0.45);
      ctx.closePath();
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

  ctx.lineWidth = 0.8;
  ctx.strokeStyle = rgba(c.highlightColor, upsideDown ? 0.22 : 0.45);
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
  // Subtle contact cast shadow when pressing
  if (active) {
    const contact = ctx.createRadialGradient(x, y, 2, x, y, r * 1.15);
    contact.addColorStop(0, 'rgba(54, 28, 18, 0.16)');
    contact.addColorStop(1, 'rgba(54, 28, 18, 0)');
    ctx.fillStyle = contact;
    ctx.beginPath();
    ctx.arc(x, y, r * 1.15, 0, Math.PI * 2);
    ctx.fill();
  }

  // Translucent frosted fingertip lens
  const padGrad = ctx.createRadialGradient(x - r * 0.22, y - r * 0.22, r * 0.1, x, y, r);
  padGrad.addColorStop(0, active ? 'rgba(255, 245, 238, 0.34)' : 'rgba(255, 250, 246, 0.16)');
  padGrad.addColorStop(0.75, rgba(accent, active ? 0.12 : 0.05));
  padGrad.addColorStop(1, rgba(accent, 0));

  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = padGrad;
  ctx.fill();

  ctx.lineWidth = active ? 1.4 : 1.1;
  ctx.setLineDash(dashed ? [4, 4] : []);
  ctx.strokeStyle = rgba(accent, active ? 0.52 : 0.28);
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawToolOverlay(
  ctx: CanvasRenderingContext2D,
  sim: SquishySimulation,
  input: PointerInput
): void {
  // Check if pointer is roughly near the mat
  if (Math.abs(input.x) > 290 || Math.abs(input.y) > 230) return;

  const tool: ToolMode = input.tool;
  const accent = sim.preset.matTheme.accentColor;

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
  } else {
    const baseR = tool === 'poke' ? 16 : tool === 'peel' ? 23 : 26;
    const r = input.active ? baseR * (tool === 'poke' ? 0.82 : 1.08) : baseR;
    drawSoftFingertipPad(ctx, input.x, input.y, r, input.active, accent, tool === 'peel');
  }
  ctx.restore();
}
