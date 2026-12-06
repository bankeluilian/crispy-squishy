import {
  AudioMaterialProfile,
  CoreFeel,
  ShellThickness,
  SimulationStats,
  SquishyPreset,
  ToolMode,
} from '../types/squishy';
import {
  CORE_FEEL_PARAMS,
  SHELL_THICKNESS_PARAMS,
} from '../data/presets';
import {
  Vec2,
  clamp,
  lerp,
  mulberry32,
  polygonArea,
} from './math';
import { shapeDomeHeight, shapeSDF } from './shapes';
import {
  ShellShard,
  ToppingItem,
  generateVoronoiShell,
} from './voronoiShell';

export interface LatticeNode {
  rx: number;
  ry: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  z: number;
  vz: number;
  memoryZ: number;
  memoryX: number;
  memoryY: number;
  restDomeH: number;
  anchorScale: number;
  insideShape: boolean;
  /** 1 = fully covered by intact rigid shell, 0 = shell cracked/detached */
  shellIntegrity: number;
}

export interface FlyingCrumb {
  polygon: Vec2[]; // centered around (0, 0)
  toppings: ToppingItem[];
  wx: number;
  wy: number;
  wz: number;
  vx: number;
  vy: number;
  vz: number;
  angle: number;
  vAngle: number;
  tiltAngle: number;
  vTilt: number;
  baseColor: string;
  secondaryColor: string;
  edgeColor: string;
  highlightColor: string;
  opacity: number;
  bevelDepth: number;
  bounces: number;
  settled: boolean;
}

export interface DustParticle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  size: number;
  color: string;
  alpha: number;
  life: number;
  maxLife: number;
  rotation: number;
  vRot: number;
}

export interface OozeBlob {
  /** Local rest anchor inside squishy */
  anchor: Vec2;
  /** Offset in local space (flows slowly down slope) */
  dx: number;
  dy: number;
  radius: number;
  targetRadius: number;
  wobblePhase: number;
  /** Transient surface ripple amplitude driven by squeeze/flow; decays to 0 at rest */
  wobbleAmp: number;
}

export interface CrackEventInfo {
  intensity: number;
  profile: AudioMaterialProfile;
  pitchShift: number;
  shardCount: number;
  detached: boolean;
}

export interface TouchPoint {
  id: number;
  x: number;
  y: number;
  dx: number;
  dy: number;
  pressure: number; // 0..1
  justPressed: boolean;
}

export interface PointerInput {
  active: boolean;
  x: number;
  y: number;
  dx: number;
  dy: number;
  tool: ToolMode;
  justPressed: boolean;
  justReleased: boolean;
  forceBoost: number; // extra squeeze e.g. 0..1
  /** Active multi-touch fingers (2+ fingers squeeze/pinch directly) */
  touches?: TouchPoint[];
  /** Device tilt [-1, 1] for subtle gravity & light shift */
  tiltX?: number;
  tiltY?: number;
}

export interface SimulationCallbacks {
  onCrack?: (event: CrackEventInfo) => void;
  onSquishSound?: (speed: number, depth: number, hasOoze: boolean) => void;
  onCrumbLand?: (intensity: number, profile: AudioMaterialProfile) => void;
  onRelease?: (coreFeel: CoreFeel, depth: number) => void;
}

export const GRID_SIZE = 17;
export const GRID_MIN = -176;
export const GRID_MAX = 176;
export const GRID_STEP = (GRID_MAX - GRID_MIN) / (GRID_SIZE - 1); // 22px
const QUAD_REST_AREA = GRID_STEP * GRID_STEP;

export class SquishySimulation {
  preset: SquishyPreset;
  thickness: ShellThickness;
  coreFeel: CoreFeel;

  nodes: LatticeNode[] = [];
  activeQuads: boolean[] = [];
  contour: Vec2[] = [];
  shards: ShellShard[] = [];
  crumbs: FlyingCrumb[] = [];
  dust: DustParticle[] = [];
  oozeBlobs: OozeBlob[] = [];

  crackEvents = 0;
  peakForce = 0;
  shakeAmount = 0;
  freezeFlash = 0;
  holdDuration = 0;
  pinchAngle = 0;
  bodyOffsetX = 0;
  bodyOffsetY = 0;
  private bodyVx = 0;
  private bodyVy = 0;
  private grabRestAnchor: Vec2 | null = null;
  private grabOrigin: Vec2 = { x: 0, y: 0 };
  private macroSquash = 0;
  private macroSquashV = 0;
  private macroPinch = 0;
  private macroPinchV = 0;
  private macroGrabX = 0;
  private macroGrabY = 0;
  private macroGrabVx = 0;
  private macroGrabVy = 0;
  private macroTargetX = new Float32Array(GRID_SIZE * GRID_SIZE);
  private macroTargetY = new Float32Array(GRID_SIZE * GRID_SIZE);

  private rng = mulberry32(20261202);
  private shellSeed = 101;
  private squishSoundCooldown = 0;
  private crumbSweepSoundCooldown = 0;
  private callbacks: SimulationCallbacks;

  // Inner suspended motifs (seeds / glitter / bubbles)
  innerGlitter: { pos: Vec2; size: number; color: string; angle: number; sparklePhase: number }[] = [];

  constructor(
    preset: SquishyPreset,
    thickness: ShellThickness,
    coreFeel: CoreFeel,
    callbacks: SimulationCallbacks = {}
  ) {
    this.preset = preset;
    this.thickness = thickness;
    this.coreFeel = coreFeel;
    this.callbacks = callbacks;
    this.initLattice();
    this.rebuildShell(true);
    this.generateInnerGlitter();
  }

  setCallbacks(callbacks: SimulationCallbacks): void {
    this.callbacks = callbacks;
  }

  setPreset(preset: SquishyPreset): void {
    this.preset = preset;
    this.thickness = preset.defaultThickness;
    this.coreFeel = preset.defaultCoreFeel;
    this.crumbs = [];
    this.dust = [];
    this.oozeBlobs = [];
    this.crackEvents = 0;
    this.peakForce = 0;
    this.holdDuration = 0;
    this.bodyOffsetX = 0;
    this.bodyOffsetY = 0;
    this.bodyVx = 0;
    this.bodyVy = 0;
    this.resetMacroDeformation();
    this.initLattice();
    this.rebuildShell(true);
    this.generateInnerGlitter();
  }

  setThickness(thickness: ShellThickness): void {
    this.thickness = thickness;
    this.holdDuration = 0;
    this.shakeAmount = 0;
    this.bodyOffsetX = 0;
    this.bodyOffsetY = 0;
    this.bodyVx = 0;
    this.bodyVy = 0;
    this.resetMacroDeformation();
    this.oozeBlobs = [];
    this.initLattice();
    this.rebuildShell(false);
  }

  setCoreFeel(coreFeel: CoreFeel): void {
    this.coreFeel = coreFeel;
  }

  recoatShell(sweepCrumbs = false): void {
    if (sweepCrumbs) this.crumbs = [];
    this.oozeBlobs = [];
    this.holdDuration = 0;
    this.shakeAmount = 0;
    this.bodyOffsetX = 0;
    this.bodyOffsetY = 0;
    this.bodyVx = 0;
    this.bodyVy = 0;
    this.resetMacroDeformation();
    this.freezeFlash = 1;
    this.initLattice();
    this.rebuildShell(false);
  }

  private resetMacroDeformation(): void {
    this.grabRestAnchor = null;
    this.grabOrigin = { x: 0, y: 0 };
    this.macroSquash = 0;
    this.macroSquashV = 0;
    this.macroPinch = 0;
    this.macroPinchV = 0;
    this.macroGrabX = 0;
    this.macroGrabY = 0;
    this.macroGrabVx = 0;
    this.macroGrabVy = 0;
  }

  sweepCrumbs(): void {
    this.crumbs = [];
    this.dust = [];
  }

  applyShakeImpulse(strength = 1): void {
    const s = clamp(strength, 0.2, 2);
    this.bodyVx += (this.rng() - 0.5) * 85 * s;
    this.bodyVy += (this.rng() - 0.5) * 85 * s;
    for (const n of this.nodes) {
      if (!n.insideShape) continue;
      n.vx += (this.rng() - 0.5) * 24 * s;
      n.vy += (this.rng() - 0.5) * 24 * s;
      n.vz += (this.rng() - 0.5) * 4.5 * s;
    }
    for (const c of this.crumbs) {
      if (c.wz <= 2) {
        c.settled = false;
        c.vx += (this.rng() - 0.5) * 140 * s;
        c.vy += (this.rng() - 0.5) * 140 * s;
        c.vz = 45 + this.rng() * 85 * s;
        c.vAngle += (this.rng() - 0.5) * 10 * s;
        c.vTilt += (this.rng() - 0.5) * 9 * s;
      }
    }
  }

  private initLattice(): void {
    this.nodes = [];
    for (let j = 0; j < GRID_SIZE; j++) {
      const ry = GRID_MIN + j * GRID_STEP;
      for (let i = 0; i < GRID_SIZE; i++) {
        const rx = GRID_MIN + i * GRID_STEP;
        const sdf = shapeSDF(this.preset.shape, rx, ry);
        const inside = sdf < 14;
        // True continuous 3D multi-lobe dome height profile
        const restDomeH = shapeDomeHeight(this.preset.shape, rx, ry);
        // Inner core anchors to mat while outer lobes still flex elastically and snap right back on release
        const anchorScale = inside
          ? clamp(0.62 + Math.max(0, -sdf - 8) / 85, 0.62, 1.0)
          : 0.55;
        this.nodes.push({
          rx,
          ry,
          x: rx,
          y: ry,
          vx: 0,
          vy: 0,
          z: 0,
          vz: 0,
          memoryZ: 0,
          memoryX: 0,
          memoryY: 0,
          restDomeH,
          anchorScale,
          insideShape: inside,
          shellIntegrity: inside ? 1 : 0,
        });
      }
    }

    this.activeQuads = [];
    for (let j = 0; j < GRID_SIZE - 1; j++) {
      for (let i = 0; i < GRID_SIZE - 1; i++) {
        const a = this.nodes[j * GRID_SIZE + i];
        const b = this.nodes[j * GRID_SIZE + i + 1];
        const c = this.nodes[(j + 1) * GRID_SIZE + i + 1];
        const d = this.nodes[(j + 1) * GRID_SIZE + i];
        const active =
          a.insideShape || b.insideShape || c.insideShape || d.insideShape;
        this.activeQuads.push(active);
      }
    }
  }

  private rebuildShell(resetCounter: boolean): void {
    this.shellSeed = (this.shellSeed * 1664525 + 1013904223) >>> 0;
    const generated = generateVoronoiShell(
      this.preset,
      this.thickness,
      this.shellSeed
    );
    this.contour = generated.contour;
    this.shards = generated.shards;
    this.updateNodeShellIntegrity();
    if (resetCounter) {
      this.crackEvents = 0;
      this.peakForce = 0;
    }
  }

  private updateNodeShellIntegrity(): void {
    for (const n of this.nodes) {
      n.shellIntegrity = 0;
    }
    const counts = new Float32Array(this.nodes.length);

    for (const shard of this.shards) {
      const intactWeight = shard.detached ? 0 : shard.cracked ? 0.14 : 1.0;
      const gx = clamp((shard.centroid.x - GRID_MIN) / GRID_STEP, 0, GRID_SIZE - 1.0001);
      const gy = clamp((shard.centroid.y - GRID_MIN) / GRID_STEP, 0, GRID_SIZE - 1.0001);
      const ix = Math.floor(gx);
      const iy = Math.floor(gy);
      const indices = [
        iy * GRID_SIZE + ix,
        iy * GRID_SIZE + ix + 1,
        (iy + 1) * GRID_SIZE + ix,
        (iy + 1) * GRID_SIZE + ix + 1,
      ];
      for (const idx of indices) {
        this.nodes[idx].shellIntegrity += intactWeight;
        counts[idx] += 1;
      }
    }

    for (let i = 0; i < this.nodes.length; i++) {
      if (counts[i] > 0) {
        this.nodes[i].shellIntegrity = clamp(
          this.nodes[i].shellIntegrity / counts[i],
          0,
          1
        );
      }
    }
  }

  private generateInnerGlitter(): void {
    this.innerGlitter = [];
    const rng = mulberry32(99123);
    const colors = this.preset.core.motifColors;
    const count =
      this.preset.core.innerMotif === 'gummy-glitter' ||
      this.preset.core.innerMotif === 'paw-pads' ||
      this.preset.core.innerMotif === 'grape-bubbles'
        ? 46
        : 24;

    for (let i = 0; i < count * 4 && this.innerGlitter.length < count; i++) {
      const x = (rng() * 2 - 1) * 135;
      const y = (rng() * 2 - 1) * 135;
      if (shapeSDF(this.preset.shape, x, y) < -14) {
        this.innerGlitter.push({
          pos: { x, y },
          size: 2.2 + rng() * 4.5,
          color: colors[Math.floor(rng() * colors.length)],
          angle: rng() * Math.PI * 2,
          sparklePhase: rng() * Math.PI * 2,
        });
      }
    }
  }

  /**
   * Bilinearly maps a rest-space point (rx, ry) to deformed (x, y, z).
   */
  deformPoint(rx: number, ry: number): { x: number; y: number; z: number } {
    const gx = clamp((rx - GRID_MIN) / GRID_STEP, 0, GRID_SIZE - 1.0001);
    const gy = clamp((ry - GRID_MIN) / GRID_STEP, 0, GRID_SIZE - 1.0001);
    const ix = Math.floor(gx);
    const iy = Math.floor(gy);
    const tx = gx - ix;
    const ty = gy - iy;

    const n00 = this.nodes[iy * GRID_SIZE + ix];
    const n10 = this.nodes[iy * GRID_SIZE + ix + 1];
    const n01 = this.nodes[(iy + 1) * GRID_SIZE + ix];
    const n11 = this.nodes[(iy + 1) * GRID_SIZE + ix + 1];

    const x0 = lerp(n00.x, n10.x, tx);
    const x1 = lerp(n01.x, n11.x, tx);
    const y0 = lerp(n00.y, n10.y, tx);
    const y1 = lerp(n01.y, n11.y, tx);
    const z0 = lerp(n00.z, n10.z, tx);
    const z1 = lerp(n01.z, n11.z, tx);

    return {
      x: lerp(x0, x1, ty),
      y: lerp(y0, y1, ty),
      z: lerp(z0, z1, ty),
    };
  }

  step(dtRaw: number, input: PointerInput): void {
    const dt = Math.min(dtRaw, 0.033);
    if (dt <= 0) return;

    this.freezeFlash = Math.max(0, this.freezeFlash - dt * 2.3);
    this.shakeAmount = Math.max(0, this.shakeAmount - dt * 18);
    this.squishSoundCooldown = Math.max(0, this.squishSoundCooldown - dt);
    this.crumbSweepSoundCooldown = Math.max(0, this.crumbSweepSoundCooldown - dt);

    if (input.active) {
      this.holdDuration += dt;
      if (input.tool === 'pinch' && Math.hypot(input.dx, input.dy) > 1.5) {
        const targetAngle = Math.atan2(input.dy, input.dx) + Math.PI / 2;
        this.pinchAngle = lerp(this.pinchAngle, targetAngle, 0.14);
      }
      if (!input.touches || input.touches.length < 2) {
        if (!this.grabRestAnchor && shapeSDF(this.preset.shape, input.x, input.y) < 42) {
          this.grabRestAnchor = { x: input.x, y: input.y };
          this.grabOrigin = { x: input.x, y: input.y };
        } else if (this.grabRestAnchor && (input.tool === 'knead' || input.tool === 'peel')) {
          // Keep grab point anchored cleanly so holding a drag keeps the toy stretched!
          // Only slide beyond an 84px elastic leash.
          const gdx = input.x - this.grabRestAnchor.x;
          const gdy = input.y - this.grabRestAnchor.y;
          const gDist = Math.hypot(gdx, gdy);
          if (gDist > 84) {
            const excess = (gDist - 84) / gDist;
            this.grabRestAnchor.x += gdx * excess;
            this.grabRestAnchor.y += gdy * excess;
          }
          this.grabOrigin = { x: this.grabRestAnchor.x, y: this.grabRestAnchor.y };
        }
      } else {
        this.grabRestAnchor = null;
      }
      // Subtle whole-body rocking/sliding compliance on the silicone mat
      if (shapeSDF(this.preset.shape, input.x, input.y) < 35) {
        this.bodyVx += input.dx * 15 * dt;
        this.bodyVy += input.dy * 15 * dt;
      }
    } else {
      if (input.justReleased && this.holdDuration > 0.05) {
        this.callbacks.onRelease?.(
          this.coreFeel,
          clamp(this.peakForce, 0.35, 1)
        );
      }
      this.holdDuration = 0;
      this.grabRestAnchor = null;
    }

    // Spring-back mat adhesion + subtle device tilt gravity for whole body
    const tiltX = clamp(input.tiltX ?? 0, -1, 1);
    const tiltY = clamp(input.tiltY ?? 0, -1, 1);
    this.bodyVx += (-this.bodyOffsetX * 140 + tiltX * 110) * dt;
    this.bodyVy += (-this.bodyOffsetY * 140 + tiltY * 110) * dt;
    const matDamp = Math.pow(0.66, dt * 60);
    this.bodyVx *= matDamp;
    this.bodyVy *= matDamp;
    this.bodyOffsetX = clamp(this.bodyOffsetX + this.bodyVx * dt, -9, 9);
    this.bodyOffsetY = clamp(this.bodyOffsetY + this.bodyVy * dt, -9, 9);
    if (
      !input.active &&
      tiltX === 0 &&
      tiltY === 0 &&
      Math.abs(this.bodyOffsetX) < 0.01 &&
      Math.abs(this.bodyOffsetY) < 0.01 &&
      Math.abs(this.bodyVx) < 0.1 &&
      Math.abs(this.bodyVy) < 0.1
    ) {
      this.bodyOffsetX = 0;
      this.bodyOffsetY = 0;
      this.bodyVx = 0;
      this.bodyVy = 0;
    }

    this.updateNodeShellIntegrity();
    this.stepMacroDeformation(dt, input);

    const substeps = 2;
    const subDt = dt / substeps;
    for (let s = 0; s < substeps; s++) {
      this.stepLattice(subDt, input, s === 0);
    }

    this.stepShellFractures(dt, input);
    this.stepCrumbs(dt, input);
    this.stepDust(dt);
    this.stepOoze(dt, input);
  }

  private stepMacroDeformation(dt: number, input: PointerInput): void {
    const thicknessCfg = SHELL_THICKNESS_PARAMS[this.thickness];
    let integritySum = 0;
    let insideCount = 0;
    for (const n of this.nodes) {
      if (n.insideShape) {
        integritySum += n.shellIntegrity;
        insideCount++;
      }
    }
    const avgIntegrity = insideCount > 0 ? integritySum / insideCount : 0;
    const macroCompliance = 1 / (1 + avgIntegrity * thicknessCfg.crustStiffness * 0.14);

    let targetSquash = 0;
    let targetPinch = 0;
    let targetGrabX = 0;
    let targetGrabY = 0;

    if (input.active) {
      const multiTouches = input.touches && input.touches.length >= 2;
      if (multiTouches) {
        targetSquash = 0.11 * macroCompliance;
        targetPinch = clamp(0.22 + input.forceBoost * 0.1, 0.2, 0.34) * macroCompliance;
      } else if (input.tool === 'knead') {
        targetSquash =
          clamp(
            0.14 + Math.min(this.holdDuration, 0.4) * 0.14 + input.forceBoost * 0.08,
            0.12,
            0.24
          ) * macroCompliance;
      } else if (input.tool === 'poke') {
        targetSquash =
          clamp(0.11 + (input.justPressed ? 0.09 : 0) + input.forceBoost * 0.06, 0.1, 0.22) *
          macroCompliance;
      } else if (input.tool === 'pinch') {
        targetPinch =
          clamp(
            0.25 + Math.min(this.holdDuration, 0.45) * 0.24 + input.forceBoost * 0.1,
            0.22,
            0.38
          ) * macroCompliance;
      }

      if (this.grabRestAnchor && (input.tool === 'knead' || input.tool === 'peel')) {
        const rawX = input.x - this.grabRestAnchor.x;
        const rawY = input.y - this.grabRestAnchor.y;
        const rawLen = Math.hypot(rawX, rawY);
        if (rawLen > 1) {
          const maxPull = (input.tool === 'peel' ? 68 : 60) * macroCompliance;
          const pulled = maxPull * Math.tanh(rawLen / 56);
          targetGrabX = (rawX / rawLen) * pulled;
          targetGrabY = (rawY / rawLen) * pulled;
        }
      }
    }

    if (input.active && input.justPressed) {
      if (input.tool === 'pinch' || (input.touches && input.touches.length >= 2)) {
        this.macroPinchV += 1.6 * macroCompliance;
      }
      if (input.tool === 'knead' || input.tool === 'poke') {
        this.macroSquashV += (input.tool === 'poke' ? 1.85 : 1.15) * macroCompliance;
      }
    }

    const isBouncy = this.coreFeel === 'bouncy-jelly';
    const baseK = isBouncy ? 340 : this.coreFeel === 'lava-goo' ? 245 : 225;
    const macroK = input.active ? baseK * 1.4 : baseK;
    const macroDampBase = isBouncy ? 0.86 : this.coreFeel === 'lava-goo' ? 0.77 : 0.75;

    const sub = 2;
    const sdt = dt / sub;
    const md = Math.pow(macroDampBase, sdt * 60);
    for (let s = 0; s < sub; s++) {
      this.macroSquashV = (this.macroSquashV + (targetSquash - this.macroSquash) * macroK * sdt) * md;
      this.macroSquash = clamp(this.macroSquash + this.macroSquashV * sdt, -0.08, 0.34);

      this.macroPinchV = (this.macroPinchV + (targetPinch - this.macroPinch) * macroK * sdt) * md;
      this.macroPinch = clamp(this.macroPinch + this.macroPinchV * sdt, -0.1, 0.42);

      this.macroGrabVx = (this.macroGrabVx + (targetGrabX - this.macroGrabX) * macroK * sdt) * md;
      this.macroGrabVy = (this.macroGrabVy + (targetGrabY - this.macroGrabY) * macroK * sdt) * md;
      this.macroGrabX += this.macroGrabVx * sdt;
      this.macroGrabY += this.macroGrabVy * sdt;
    }

    if (!input.active) {
      if (Math.abs(this.macroSquash) < 1e-4 && Math.abs(this.macroSquashV) < 1e-3) {
        this.macroSquash = 0;
        this.macroSquashV = 0;
      }
      if (Math.abs(this.macroPinch) < 1e-4 && Math.abs(this.macroPinchV) < 1e-3) {
        this.macroPinch = 0;
        this.macroPinchV = 0;
      }
      if (
        Math.hypot(this.macroGrabX, this.macroGrabY) < 0.01 &&
        Math.hypot(this.macroGrabVx, this.macroGrabVy) < 0.05
      ) {
        this.macroGrabX = 0;
        this.macroGrabY = 0;
        this.macroGrabVx = 0;
        this.macroGrabVy = 0;
      }
    }
  }

  private stepLattice(dt: number, input: PointerInput, isFirstSubstep: boolean): void {
    const feel = CORE_FEEL_PARAMS[this.coreFeel];
    const thicknessCfg = SHELL_THICKNESS_PARAMS[this.thickness];
    const springK = feel.stiffness * 0.92;
    const neighborK = feel.stiffness * 0.48 + 68;
    const diagK = neighborK * 0.46;
    const zBaseK = feel.stiffness * 0.62 + 56;
    const dashpotScaleXY = feel.damping < 0.7 ? 0.72 : 0.36;
    const dashpotScaleZ = feel.damping < 0.7 ? 1.15 : 0.45;

    // 0. Compute smooth continuum macro deformed target positions (squash + pinch + grab stretch)
    const pinchCos = Math.cos(this.pinchAngle);
    const pinchSin = Math.sin(this.pinchAngle);
    const grabMag = Math.hypot(this.macroGrabX, this.macroGrabY);
    const gOriginLen = Math.hypot(this.grabOrigin.x, this.grabOrigin.y);
    const inwardPush =
      gOriginLen > 12 && grabMag > 1
        ? Math.max(0, -(this.macroGrabX * this.grabOrigin.x + this.macroGrabY * this.grabOrigin.y) / gOriginLen)
        : 0;
    const perpX = gOriginLen > 1 ? -this.grabOrigin.y / gOriginLen : 0;
    const perpY = gOriginLen > 1 ? this.grabOrigin.x / gOriginLen : 1;

    for (let idx = 0; idx < this.nodes.length; idx++) {
      const n = this.nodes[idx];
      let mx = n.rx * (1 + this.macroSquash);
      let my = n.ry * (1 + this.macroSquash * 0.88);

      if (Math.abs(this.macroPinch) > 1e-4) {
        const u = mx * pinchCos + my * pinchSin;
        const v = -mx * pinchSin + my * pinchCos;
        const uDef = u * (1 - this.macroPinch);
        const vDef = v * (1 + this.macroPinch * 0.96);
        mx = uDef * pinchCos - vDef * pinchSin;
        my = uDef * pinchSin + vDef * pinchCos;
      }

      if (grabMag > 1e-3) {
        const gx = n.rx - this.grabOrigin.x;
        const gy = n.ry - this.grabOrigin.y;
        const wGrab = Math.exp(-(gx * gx + gy * gy) / (2 * 86 * 86));
        mx += this.macroGrabX * wGrab;
        my += this.macroGrabY * wGrab;

        if (inwardPush > 1) {
          const perpCoord = mx * perpX + my * perpY;
          const sideBulge = inwardPush * 0.0044 * (1 - wGrab * 0.35);
          mx += perpX * perpCoord * sideBulge;
          my += perpY * perpCoord * sideBulge;
        }
      }

      this.macroTargetX[idx] = mx;
      this.macroTargetY[idx] = my;
    }

    // 1. Apply physical contact forces (modulated by intact rigid shell resistance!)
    const multiTouches = input.touches && input.touches.length >= 2 ? input.touches : null;
    if (multiTouches) {
      const t0 = multiTouches[0];
      const t1 = multiTouches[1];
      const mx = (t0.x + t1.x) * 0.5;
      const my = (t0.y + t1.y) * 0.5;
      const ax = t1.x - t0.x;
      const ay = t1.y - t0.y;
      const sep = Math.hypot(ax, ay) || 1;
      const ux = ax / sep;
      const uy = ay / sep;
      const closingSpeed = -((t1.dx - t0.dx) * ux + (t1.dy - t0.dy) * uy);
      const pinchDrive = clamp(0.85 + closingSpeed * 0.14 + input.forceBoost * 0.7, 0.8, 2.3);

      // Each real finger indents, shears, and squeezes toward their midpoint
      for (let ti = 0; ti < Math.min(multiTouches.length, 4); ti++) {
        const finger = multiTouches[ti];
        const radius = 74;
        const rimOuter = 104;
        const pScale = clamp(0.75 + finger.pressure * 0.8 + input.forceBoost * 0.5, 0.65, 1.95);
        for (const n of this.nodes) {
          const dx = n.x - finger.x;
          const dy = n.y - finger.y;
          const d = Math.hypot(dx, dy);
          if (d < radius) {
            const w = Math.pow(1 - d / radius, 1.2);
            const crustCompliance =
              1 / (1 + n.shellIntegrity * (thicknessCfg.crustStiffness * 0.24));
            const xyCompliance =
              1 / (1 + n.shellIntegrity * (thicknessCfg.crustStiffness * 0.14));
            n.vz -= w * pScale * 340 * crustCompliance * dt;
            n.vx += finger.dx * w * 160 * dt;
            n.vy += finger.dy * w * 160 * dt;
            if (ti < 2) {
              // Opposing inward pinch traction toward midpoint between two thumbs
              n.vx += (mx - finger.x) * w * pinchDrive * 165 * xyCompliance * dt;
              n.vy += (my - finger.y) * w * pinchDrive * 165 * xyCompliance * dt;
            }
            if (n.z < -0.04) {
              const creep = feel.creepRate * w * (0.45 + 0.55 * (1 - n.shellIntegrity));
              n.memoryZ = lerp(n.memoryZ, clamp(n.z * 0.96, -0.88, 0.25), creep);
            }
          } else if (d < rimOuter) {
            const wRim = Math.sin(((d - radius) / (rimOuter - radius)) * Math.PI);
            const crustCompliance =
              1 / (1 + n.shellIntegrity * (thicknessCfg.crustStiffness * 0.2));
            n.vz += wRim * pScale * 64 * crustCompliance * dt;
          }
        }
      }
      this.peakForce = Math.max(this.peakForce, clamp(pinchDrive * 0.55, 0, 1));
      const maxTouchSpeed = Math.max(
        Math.hypot(t0.dx, t0.dy),
        Math.hypot(t1.dx, t1.dy)
      );
      if (isFirstSubstep && maxTouchSpeed > 3.5 && this.squishSoundCooldown <= 0) {
        this.squishSoundCooldown = 0.095;
        this.callbacks.onSquishSound?.(
          clamp(maxTouchSpeed / 22, 0.15, 1),
          clamp(pinchDrive * 0.5, 0.2, 1),
          this.preset.core.oozeColor !== null
        );
      }
    } else if (input.active) {
      // Realistic contact force ramps quickly to target pressure; wheel/poke boosts peak force
      const ramp = clamp(0.62 + Math.min(this.holdDuration, 0.42) * 1.45 + input.forceBoost * 0.85, 0.55, 1.95);
      const pointerSpeed = Math.hypot(input.dx, input.dy);

      if (input.tool === 'knead') {
        const radius = 64;
        const rimOuter = 132;
        for (const n of this.nodes) {
          const dx = n.x - input.x;
          const dy = n.y - input.y;
          const d = Math.hypot(dx, dy);
          const xyCompliance = 1 / (1 + n.shellIntegrity * (thicknessCfg.crustStiffness * 0.22));

          if (d < radius) {
            const w = Math.pow(1 - d / radius, 1.25);
            // Plump springy resistance that yields cleanly under deliberate pressure
            const crustCompliance = 1 / (1 + n.shellIntegrity * (thicknessCfg.crustStiffness * 0.42));
            n.vz -= w * ramp * 440 * crustCompliance * dt;

            n.vx += input.dx * w * (120 + 75 * (1 - n.shellIntegrity)) * dt;
            n.vy += input.dy * w * (120 + 75 * (1 - n.shellIntegrity)) * dt;

            // Vertical indent memory only (never leave XY silhouette permanently warped)
            if (n.z < -0.04) {
              const creep = feel.creepRate * w * (0.55 + 0.45 * (1 - n.shellIntegrity));
              n.memoryZ = lerp(n.memoryZ, clamp(n.z * 0.9, -0.78, 0.2), creep);
            }
          }

          // Displaced volume bulges outer silhouette smoothly outward & puffs rim upward
          if (d >= 16 && d < rimOuter) {
            const wSpread = Math.sin(((d - 16) / (rimOuter - 16)) * Math.PI);
            n.vx += (dx / d) * wSpread * ramp * 150 * xyCompliance * dt;
            n.vy += (dy / d) * wSpread * ramp * 150 * xyCompliance * dt;
          }
          if (d >= radius && d < 108) {
            const wRim = Math.sin(((d - radius) / (108 - radius)) * Math.PI);
            const crustCompliance = 1 / (1 + n.shellIntegrity * (thicknessCfg.crustStiffness * 0.24));
            n.vz += wRim * ramp * 205 * crustCompliance * dt;
          }
        }
        this.peakForce = Math.max(this.peakForce, clamp(ramp * 0.56, 0, 1));
      } else if (input.tool === 'poke') {
        const burst = input.justPressed && isFirstSubstep ? 2.75 : 1.12;
        const radius = 52;
        const rimOuter = 100;
        for (const n of this.nodes) {
          const dx = n.x - input.x;
          const dy = n.y - input.y;
          const d = Math.hypot(dx, dy);
          const xyCompliance = 1 / (1 + n.shellIntegrity * (thicknessCfg.crustStiffness * 0.22));
          if (d < radius) {
            const w = Math.pow(1 - d / radius, 1.15);
            const crustCompliance = 1 / (1 + n.shellIntegrity * (thicknessCfg.crustStiffness * 0.26));
            n.vz -= w * burst * 760 * crustCompliance * dt;
            n.memoryZ = lerp(n.memoryZ, -0.78, feel.creepRate * w * 1.15);
          }
          if (d >= 18 && d < rimOuter) {
            const wSpread = Math.sin(((d - 18) / (rimOuter - 18)) * Math.PI);
            n.vx += (dx / d) * wSpread * burst * 110 * xyCompliance * dt;
            n.vy += (dy / d) * wSpread * burst * 110 * xyCompliance * dt;
          }
          if (d >= radius && d < rimOuter) {
            const wRim = Math.sin(((d - radius) / (rimOuter - radius)) * Math.PI);
            const crustCompliance = 1 / (1 + n.shellIntegrity * (thicknessCfg.crustStiffness * 0.22));
            n.vz += wRim * burst * 78 * crustCompliance * dt;
          }
        }
        this.peakForce = Math.max(this.peakForce, clamp(burst * 0.45, 0, 1));
      } else if (input.tool === 'pinch') {
        const sep = lerp(90, 46, clamp(this.holdDuration * 1.5, 0, 1));
        const cosA = Math.cos(this.pinchAngle);
        const sinA = Math.sin(this.pinchAngle);
        const p1x = input.x + cosA * sep;
        const p1y = input.y + sinA * sep;
        const p2x = input.x - cosA * sep;
        const p2y = input.y - sinA * sep;
        const radius = 76;

        for (const n of this.nodes) {
          const d1 = Math.hypot(n.x - p1x, n.y - p1y);
          const d2 = Math.hypot(n.x - p2x, n.y - p2y);
          const crustCompliance = 1 / (1 + n.shellIntegrity * (thicknessCfg.crustStiffness * 0.26));
          const xyCompliance = 1 / (1 + n.shellIntegrity * (thicknessCfg.crustStiffness * 0.2));

          if (d1 < radius) {
            const w1 = Math.pow(1 - d1 / radius, 1.1);
            n.vx += (input.x - p1x) * w1 * ramp * 225 * xyCompliance * dt;
            n.vy += (input.y - p1y) * w1 * ramp * 225 * xyCompliance * dt;
            n.vz -= w1 * ramp * 65 * crustCompliance * dt;
          }
          if (d2 < radius) {
            const w2 = Math.pow(1 - d2 / radius, 1.1);
            n.vx += (input.x - p2x) * w2 * ramp * 225 * xyCompliance * dt;
            n.vy += (input.y - p2y) * w2 * ramp * 225 * xyCompliance * dt;
            n.vz -= w2 * ramp * 65 * crustCompliance * dt;
          }
        }
        this.peakForce = Math.max(this.peakForce, clamp(ramp * 0.65, 0, 1));
      } else if (input.tool === 'peel') {
        const radius = 82;
        for (const n of this.nodes) {
          const dx = n.x - input.x;
          const dy = n.y - input.y;
          const d = Math.hypot(dx, dy);
          if (d < radius) {
            const w = Math.pow(1 - d / radius, 1.1);
            const xyCompliance = 1 / (1 + n.shellIntegrity * (thicknessCfg.crustStiffness * 0.2));
            n.vx += input.dx * w * 180 * xyCompliance * dt;
            n.vy += input.dy * w * 180 * xyCompliance * dt;
            n.vz += w * 135 * dt;
          }
        }
        this.peakForce = Math.max(this.peakForce, clamp(pointerSpeed * 0.04 + 0.4, 0, 1));
      }

      if (isFirstSubstep && pointerSpeed > 4 && this.squishSoundCooldown <= 0) {
        this.squishSoundCooldown = 0.095;
        const depth = clamp(ramp * 0.55, 0.2, 1);
        this.callbacks.onSquishSound?.(
          clamp(pointerSpeed / 24, 0.1, 1),
          depth,
          this.preset.core.oozeColor !== null
        );
      }
    }

    // 2. True 3D Hydrostatic Volume Conservation (A * H = A0) on active quads!
    // Compressing Z shrinks H -> target 2D area A0/H grows -> pushes edges outward locally.
    // Pinching 2D area A < A0 -> target H = A0/A rises -> bulges upward locally.
    for (let j = 0; j < GRID_SIZE - 1; j++) {
      for (let i = 0; i < GRID_SIZE - 1; i++) {
        const qIdx = j * (GRID_SIZE - 1) + i;
        if (!this.activeQuads[qIdx]) continue;

        const a = this.nodes[j * GRID_SIZE + i];
        const b = this.nodes[j * GRID_SIZE + i + 1];
        const c = this.nodes[(j + 1) * GRID_SIZE + i + 1];
        const d = this.nodes[(j + 1) * GRID_SIZE + i];

        // Signed area in CW grid order (a -> b -> c -> d)
        const currentArea =
          0.5 * ((c.x - a.x) * (d.y - b.y) - (c.y - a.y) * (d.x - b.x));
        const safeArea = Math.max(QUAD_REST_AREA * 0.28, currentArea);

        const avgZ = (a.z + b.z + c.z + d.z) * 0.25;
        const currentH = clamp(1 + avgZ * 0.56, 0.38, 1.52);

        const targetArea = QUAD_REST_AREA / currentH;
        const areaError = clamp((targetArea - safeArea) / QUAD_REST_AREA, -0.9, 1.45);
        const pressure = areaError * feel.bulkModulus * dt;

        // Apply hydrostatic pressure along outward edge normals (CW -> outward normal is (dy, -dx))
        const pushEdge = (p: LatticeNode, q: LatticeNode) => {
          const ex = q.x - p.x;
          const ey = q.y - p.y;
          const nx = ey / GRID_STEP;
          const ny = -ex / GRID_STEP;
          const fx = nx * pressure * 0.96;
          const fy = ny * pressure * 0.96;
          p.vx += fx;
          p.vy += fy;
          q.vx += fx;
          q.vy += fy;
        };
        pushEdge(a, b);
        pushEdge(b, c);
        pushEdge(c, d);
        pushEdge(d, a);

        // Coupled vertical bulge when laterally squeezed (A < A0/H); softened during active press or open-cell foam recovery
        const targetH = clamp(QUAD_REST_AREA / safeArea, 0.65, 1.65);
        const isActiveDownTool =
          input.active &&
          (input.tool === 'knead' || input.tool === 'poke') &&
          Math.hypot(a.x - input.x, a.y - input.y) < 76;
        const pressRelief =
          targetH > currentH
            ? isActiveDownTool
              ? 0.26
              : this.coreFeel === 'slow-foam' && avgZ < -0.03
                ? 0.42
                : 1.0
            : 1.0;
        const zBulgeForce = (targetH - currentH) * feel.bulkModulus * 0.48 * pressRelief * dt;
        a.vz += zBulgeForce;
        b.vz += zBulgeForce;
        c.vz += zBulgeForce;
        d.vz += zBulgeForce;
      }
    }

    // 3. Structural, shear & shell-bending springs with relative-velocity dashpots (tracking macro-deformed rest shape)
    const applySpring = (idxA: number, idxB: number, restLen: number, k: number) => {
      const a = this.nodes[idxA];
      const b = this.nodes[idxB];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.hypot(dx, dy);
      if (d < 1e-4) return;

      const intactPair = (a.shellIntegrity + b.shellIntegrity) * 0.5;
      const effectiveK = k * (1 + intactPair * thicknessCfg.crustStiffness * 0.16);
      const ux = dx / d;
      const uy = dy / d;

      const macroLen = Math.hypot(
        this.macroTargetX[idxB] - this.macroTargetX[idxA],
        this.macroTargetY[idxB] - this.macroTargetY[idxA]
      );
      const targetRestLen = clamp(macroLen, restLen * 0.6, restLen * 1.5);

      const relVn = (b.vx - a.vx) * ux + (b.vy - a.vy) * uy;
      const dashpotXY = Math.min(Math.sqrt(effectiveK) * dashpotScaleXY * dt, 0.35);
      const fDt = (d - targetRestLen) * effectiveK * dt + relVn * dashpotXY;
      const fx = ux * fDt;
      const fy = uy * fDt;
      a.vx += fx;
      a.vy += fy;
      b.vx -= fx;
      b.vy -= fy;

      // Soft localized Z coupling lets a fingertip carve a crisp dimple while dashpot prevents checkerboard ripples
      const zBendK = k * 0.085 * (1 + intactPair * thicknessCfg.crustStiffness * 0.28);
      const relVz = b.vz - a.vz;
      const dashpotZ = Math.min(Math.sqrt(zBendK) * dashpotScaleZ * dt, 0.35);
      const fz = (b.z - a.z) * zBendK * dt + relVz * dashpotZ;
      a.vz += fz;
      b.vz -= fz;
    };

    const diagLen = GRID_STEP * Math.SQRT2;
    for (let j = 0; j < GRID_SIZE; j++) {
      for (let i = 0; i < GRID_SIZE; i++) {
        const idx = j * GRID_SIZE + i;
        if (i + 1 < GRID_SIZE) {
          applySpring(idx, idx + 1, GRID_STEP, neighborK);
        }
        if (j + 1 < GRID_SIZE) {
          applySpring(idx, idx + GRID_SIZE, GRID_STEP, neighborK);
        }
        if (i + 1 < GRID_SIZE && j + 1 < GRID_SIZE) {
          applySpring(idx, idx + GRID_SIZE + 1, diagLen, diagK);
        }
        if (i - 1 >= 0 && j + 1 < GRID_SIZE) {
          applySpring(idx, idx + GRID_SIZE - 1, diagLen, diagK);
        }
      }
    }

    // 4. Mat contact anchoring, shell resistance & viscoelastic creep integration
    const memDecay = Math.exp(-feel.reboundRate * 16 * dt);
    const xyDamp = Math.pow(Math.max(feel.damping, 0.75), dt * 60);
    const zDamp = Math.pow(feel.damping, dt * 60);
    for (let idx = 0; idx < this.nodes.length; idx++) {
      const n = this.nodes[idx];
      if (!input.active) {
        n.memoryZ *= memDecay;
        n.memoryX *= memDecay;
        n.memoryY *= memDecay;
        if (Math.abs(n.memoryZ) < 1e-4) n.memoryZ = 0;
        if (Math.abs(n.memoryX) < 1e-3) n.memoryX = 0;
        if (Math.abs(n.memoryY) < 1e-3) n.memoryY = 0;
      }

      const targetX = this.macroTargetX[idx];
      const targetY = this.macroTargetY[idx];
      const targetZ = n.memoryZ;

      const shellRigidBoost = 1 + n.shellIntegrity * thicknessCfg.crustStiffness * 0.44;

      n.vx += (targetX - n.x) * springK * n.anchorScale * dt;
      n.vy += (targetY - n.y) * springK * n.anchorScale * dt;
      n.vz += (targetZ - n.z) * zBaseK * shellRigidBoost * dt;

      n.vx *= xyDamp;
      n.vy *= xyDamp;
      n.vz *= zDamp;

      n.x += n.vx * dt;
      n.y += n.vy * dt;
      n.z = clamp(n.z + n.vz * dt, -0.95, 0.85);

      if (
        !input.active &&
        n.memoryZ === 0 &&
        n.memoryX === 0 &&
        n.memoryY === 0 &&
        Math.abs(n.vx) < 0.08 &&
        Math.abs(n.vy) < 0.08 &&
        Math.abs(n.vz) < 0.005 &&
        Math.abs(n.x - n.rx) < 0.008 &&
        Math.abs(n.y - n.ry) < 0.008 &&
        Math.abs(n.z) < 0.0005
      ) {
        n.x = n.rx;
        n.y = n.ry;
        n.z = 0;
        n.vx = 0;
        n.vy = 0;
        n.vz = 0;
      }
    }
  }

  private stepShellFractures(dt: number, input: PointerInput): void {
    const thicknessCfg = SHELL_THICKNESS_PARAMS[this.thickness];
    const brittleness = this.preset.shell.brittleness;
    const baseThreshold = thicknessCfg.crackThresholdScale / brittleness;

    let newlyCrackedCount = 0;
    let newlyDetachedCount = 0;
    let maxCrackIntensity = 0;

    // Stress concentration released into crack-tip neighbors when a plate breaks
    const stressPulse = new Float32Array(this.shards.length);

    for (let i = 0; i < this.shards.length; i++) {
      const shard = this.shards[i];
      if (shard.detached) continue;

      const defCenter = this.deformPoint(shard.centroid.x, shard.centroid.y);
      const deformedPoly: Vec2[] = [];
      let minZ = defCenter.z;
      let maxZ = defCenter.z;

      // Fit local planar slope (dz/dx, dz/dy) for physically realistic see-saw levering!
      let sumDzDx = 0;
      let sumDzDy = 0;
      let slopeWeight = 0;

      for (const v of shard.polygon) {
        const dv = this.deformPoint(v.x, v.y);
        deformedPoly.push({ x: dv.x, y: dv.y });
        if (dv.z < minZ) minZ = dv.z;
        if (dv.z > maxZ) maxZ = dv.z;

        const rx = dv.x - defCenter.x;
        const ry = dv.y - defCenter.y;
        const r2 = rx * rx + ry * ry;
        if (r2 > 4) {
          const dz = dv.z - defCenter.z;
          sumDzDx += (dz * rx) / r2;
          sumDzDy += (dz * ry) / r2;
          slopeWeight += 1;
        }
      }

      const dzdx = slopeWeight > 0 ? sumDzDx / slopeWeight : 0;
      const dzdy = slopeWeight > 0 ? sumDzDy / slopeWeight : 0;

      // 1. Membrane area/stretch strain + edge strain
      const defArea = polygonArea(deformedPoly);
      const areaStrain = Math.abs(defArea - shard.area) / (shard.area + 1e-4);

      // 2. Bending curvature strain across shard & across neighbor hinges
      let neighborZDiff = 0;
      for (const nId of shard.neighborIds) {
        const nb = this.shards[nId];
        if (!nb) continue;
        const nDef = this.deformPoint(nb.centroid.x, nb.centroid.y);
        neighborZDiff = Math.max(neighborZDiff, Math.abs(nDef.z - defCenter.z));
      }
      const bendingCurvature = (maxZ - minZ) * 2.2 + neighborZDiff * 1.45;
      const compressionStrain = Math.max(0, -defCenter.z) * 1.15;

      // 3. Contact tip concentration (supports multi-touch fingers or active single tool!)
      let contactPeakStress = 0;
      let impactImpulse = 0;
      if (input.touches && input.touches.length >= 2) {
        let bestProx = 0;
        let maxPressure = 0.6;
        let anyJustPressed = false;
        const reach = 74;
        for (const f of input.touches) {
          const d = Math.hypot(defCenter.x - f.x, defCenter.y - f.y);
          if (d < reach) {
            const prox = Math.pow(1 - d / reach, 1.3);
            if (prox > bestProx) {
              bestProx = prox;
              maxPressure = clamp(0.65 + f.pressure * 0.8 + input.forceBoost * 0.6, 0.6, 1.9);
              if (f.justPressed) anyJustPressed = true;
            }
          }
        }
        if (bestProx > 0) {
          contactPeakStress = bestProx * maxPressure * 1.15;
          if (anyJustPressed) impactImpulse = bestProx * 0.65;
        }
      } else if (input.active) {
        const distToTool = Math.hypot(defCenter.x - input.x, defCenter.y - input.y);
        const toolReach = input.tool === 'poke' ? 62 : input.tool === 'pinch' ? 88 : 72;
        if (distToTool < toolReach) {
          const prox = Math.pow(1 - distToTool / toolReach, 1.35);
          const loadScale = clamp(0.5 + Math.min(this.holdDuration, 0.4) * 1.4 + input.forceBoost * 0.8, 0.45, 1.85);
          const toolSharpness =
            input.tool === 'poke'
              ? 1.55
              : input.tool === 'pinch'
              ? 1.28
              : input.tool === 'peel'
              ? 1.18
              : 0.92;
          contactPeakStress = prox * loadScale * toolSharpness * 0.85;

          if (input.justPressed) {
            impactImpulse =
              input.tool === 'poke'
                ? prox * 1.38
                : input.tool === 'pinch'
                ? prox * 0.55
                : prox * 0.35;
          }
        }
      }

      // Instantaneous equivalent Griffith stress (localized fracture under finger load instead of global shatter)
      const instantEqStress =
        areaStrain * 1.15 +
        bendingCurvature * 1.65 +
        compressionStrain * 1.25 +
        contactPeakStress;

      // Elastic relaxation if uncracked & unloaded; retains micro-damage if near yield
      if (!shard.cracked) {
        if (instantEqStress + impactImpulse > shard.stress) {
          shard.stress = lerp(shard.stress, instantEqStress + impactImpulse, clamp(dt * 18 + (impactImpulse > 0 ? 0.85 : 0), 0, 1));
        } else {
          // Elastic unload when below 65% of fracture threshold
          const floorDamage = shard.stress > shard.threshold * baseThreshold * 0.72 ? shard.stress * 0.65 : 0;
          shard.stress = Math.max(floorDamage, shard.stress - dt * 2.4);
        }
      } else {
        // Cracked shards keep accrued damage and respond to additional mechanical strain
        shard.stress = Math.max(shard.stress, instantEqStress + impactImpulse);
        if (instantEqStress > shard.threshold * baseThreshold * 1.05) {
          shard.stress += (instantEqStress - shard.threshold * baseThreshold) * dt * 2.5;
        }
      }

      shard.stress += stressPulse[i];

      const normalizedStress = shard.stress / (shard.threshold * baseThreshold);

      if (normalizedStress > 0.55) {
        const prevCracked = shard.cracked;
        for (const nId of shard.neighborIds) {
          const neighbor = this.shards[nId];
          if (!neighbor) continue;
          const nDef = this.deformPoint(neighbor.centroid.x, neighbor.centroid.y);
          const edgeDist = Math.hypot(defCenter.x - nDef.x, defCenter.y - nDef.y);
          const restDist = Math.hypot(
            shard.centroid.x - neighbor.centroid.x,
            shard.centroid.y - neighbor.centroid.y
          );
          const separationStrain = Math.abs(edgeDist - restDist) / (restDist + 1e-4);
          const hingeAngle = Math.abs(defCenter.z - nDef.z);
          const edgeYield = separationStrain * 2.2 + hingeAngle * 1.65 + (normalizedStress - 0.55) * 0.65;

          const current = shard.edgeFractures[nId] ?? 0;
          const next = clamp(Math.max(current, edgeYield), 0, 1.4);
          shard.edgeFractures[nId] = next;
          neighbor.edgeFractures[shard.id] = Math.max(
            neighbor.edgeFractures[shard.id] ?? 0,
            next
          );
        }

        if (!prevCracked && normalizedStress >= 1.0) {
          shard.cracked = true;
          shard.crackAmount = clamp(0.42 + (normalizedStress - 1) * 0.42, 0.42, 1);
          newlyCrackedCount++;
          maxCrackIntensity = Math.max(maxCrackIntensity, clamp(normalizedStress * 0.55, 0.35, 1));

          // Crack-tip stress concentration K_t onto immediate neighbors
          for (const nId of shard.neighborIds) {
            stressPulse[nId] += 0.24 * brittleness;
          }

          this.spawnCrackDust(deformedPoly, defCenter, 4);

          if (this.preset.core.oozeColor && this.oozeBlobs.length < 16) {
            this.maybeSpawnOoze(shard.centroid);
          }
        }
      }

      if (shard.cracked) {
        // Kneading/rubbing over already-cracked plates grinds off micro-dust & loosens bonds
        if (
          input.active &&
          Math.hypot(input.dx, input.dy) > 2.2 &&
          Math.hypot(defCenter.x - input.x, defCenter.y - input.y) < 46 &&
          this.rng() < 0.24
        ) {
          this.spawnCrackDust(deformedPoly, defCenter, 2);
          shard.stress += 0.08 * brittleness;
        }

        shard.crackAmount = clamp(
          Math.max(shard.crackAmount, (normalizedStress - 0.55) * 0.68),
          0.35,
          1
        );

        // See-saw levering: plate tilts opposite to local surface slope!
        shard.tiltX = lerp(shard.tiltX, clamp(-dzdx * 28, -0.55, 0.55), 0.35);
        shard.tiltY = lerp(shard.tiltY, clamp(-dzdy * 28, -0.55, 0.55), 0.35);

        const slopeMag = Math.hypot(dzdx, dzdy);
        const dentSink = defCenter.z < -0.05 ? defCenter.z * 11 : 0;
        const targetLift = clamp(
          slopeMag * 185 + bendingCurvature * 2.0 + dentSink + Math.max(0, -defCenter.z) * 1.2,
          -6.5,
          10.0
        );
        shard.liftZ = lerp(shard.liftZ, targetLift, 0.28);

        let brokenEdges = 0;
        for (const nId of shard.neighborIds) {
          if ((shard.edgeFractures[nId] ?? 0) >= 0.92) brokenEdges++;
        }
        const totalNeighbors = Math.max(1, shard.neighborIds.length);
        const brokenRatio = brokenEdges / totalNeighbors;

        const peelBonus =
          input.active &&
          input.tool === 'peel' &&
          Math.hypot(defCenter.x - input.x, defCenter.y - input.y) < 52 &&
          Math.hypot(input.dx, input.dy) > 2.5
            ? 0.52
            : 0;
        const pokeBonus =
          input.active &&
          input.tool === 'poke' &&
          input.justPressed &&
          Math.hypot(defCenter.x - input.x, defCenter.y - input.y) < 42
            ? 0.48
            : 0;

        if (
          (brokenRatio >= 0.62 && normalizedStress > 1.55) ||
          normalizedStress + peelBonus + pokeBonus > 2.2
        ) {
          this.detachShard(shard, defCenter, input);
          newlyDetachedCount++;
        }
      }
    }

    if (newlyCrackedCount > 0 || newlyDetachedCount > 0) {
      this.crackEvents += newlyCrackedCount + newlyDetachedCount;
      this.shakeAmount = clamp(
        this.shakeAmount + newlyCrackedCount * 0.4 + newlyDetachedCount * 0.72,
        0,
        4.2
      );
      this.callbacks.onCrack?.({
        intensity: clamp(
          maxCrackIntensity + newlyDetachedCount * 0.22,
          0.3,
          1
        ),
        profile: this.preset.shell.audioProfile,
        pitchShift: thicknessCfg.pitchShift,
        shardCount: newlyCrackedCount + newlyDetachedCount,
        detached: newlyDetachedCount > 0,
      });
    }
  }

  private detachShard(
    shard: ShellShard,
    defCenter: { x: number; y: number; z: number },
    input: PointerInput
  ): void {
    shard.detached = true;
    const thicknessCfg = SHELL_THICKNESS_PARAMS[this.thickness];

    const localPoly = shard.polygon.map((p) => ({
      x: p.x - shard.centroid.x,
      y: p.y - shard.centroid.y,
    }));
    const localToppings = shard.toppings.map((t) => ({
      ...t,
      offset: {
        x: t.offset.x - shard.centroid.x,
        y: t.offset.y - shard.centroid.y,
      },
    }));

    const awayInputX = defCenter.x - (input.active ? input.x : 0);
    const awayInputY = defCenter.y - (input.active ? input.y : 0);
    const inputLen = Math.hypot(awayInputX, awayInputY);
    const centerLen = Math.hypot(defCenter.x, defCenter.y);

    let dirX = centerLen > 2 ? defCenter.x / centerLen : Math.cos(this.rng() * Math.PI * 2);
    let dirY = centerLen > 2 ? defCenter.y / centerLen : Math.sin(this.rng() * Math.PI * 2);
    if (inputLen > 4) {
      dirX = dirX * 0.58 + (awayInputX / inputLen) * 0.42;
      dirY = dirY * 0.58 + (awayInputY / inputLen) * 0.42;
      const dLen = Math.hypot(dirX, dirY) || 1;
      dirX /= dLen;
      dirY /= dLen;
    }

    const launchSpeed = 128 + this.rng() * 165;
    const leverSpin = (shard.tiltX - shard.tiltY) * 14;
    const crumb: FlyingCrumb = {
      polygon: localPoly,
      toppings: localToppings,
      wx: defCenter.x + dirX * 12,
      wy: defCenter.y + dirY * 12,
      wz: 14 + shard.liftZ,
      vx:
        dirX * launchSpeed +
        (this.rng() - 0.5) * 85 +
        (input.active ? input.dx * 3.5 : 0),
      vy:
        dirY * launchSpeed +
        (this.rng() - 0.5) * 85 +
        (input.active ? input.dy * 3.5 : 0),
      vz: 95 + this.rng() * 110,
      angle: 0,
      vAngle: leverSpin + (this.rng() - 0.5) * 10,
      tiltAngle: 0,
      vTilt: (this.rng() - 0.5) * 14,
      baseColor: this.preset.shell.baseColor,
      secondaryColor: this.preset.shell.secondaryColor,
      edgeColor: this.preset.shell.edgeColor,
      highlightColor: this.preset.shell.highlightColor,
      opacity: this.preset.shell.opacity,
      bevelDepth: thicknessCfg.bevelDepth,
      bounces: 0,
      settled: false,
    };

    this.crumbs.push(crumb);
    if (this.crumbs.length > 160) {
      this.crumbs.shift();
    }

    this.spawnCrackDust(
      shard.polygon.map((p) => this.deformPoint(p.x, p.y)),
      defCenter,
      7
    );
  }

  private spawnCrackDust(
    pts: Vec2[],
    center: { x: number; y: number; z: number },
    count: number
  ): void {
    const colors = [
      this.preset.shell.crackLineColor,
      this.preset.shell.highlightColor,
      this.preset.shell.baseColor,
      ...this.preset.shell.toppingColors,
    ];
    for (let i = 0; i < count; i++) {
      if (this.dust.length >= 180) this.dust.shift();
      const pt = pts[Math.floor(this.rng() * pts.length)] ?? center;
      const angle = this.rng() * Math.PI * 2;
      const spd = 45 + this.rng() * 115;
      this.dust.push({
        x: pt.x,
        y: pt.y,
        z: 8 + this.rng() * 8,
        vx: Math.cos(angle) * spd,
        vy: Math.sin(angle) * spd,
        vz: 70 + this.rng() * 90,
        size: 1.8 + this.rng() * 3.4,
        color: colors[Math.floor(this.rng() * colors.length)],
        alpha: 0.92,
        life: 0,
        maxLife: 0.45 + this.rng() * 0.45,
        rotation: this.rng() * Math.PI * 2,
        vRot: (this.rng() - 0.5) * 12,
      });
    }
  }

  private maybeSpawnOoze(anchor: Vec2): void {
    for (const b of this.oozeBlobs) {
      if (Math.hypot(b.anchor.x - anchor.x, b.anchor.y - anchor.y) < 22) {
        b.targetRadius = clamp(b.targetRadius + 3.2, 10, 26);
        return;
      }
    }
    const feelMult = CORE_FEEL_PARAMS[this.coreFeel].oozeMultiplier;
    this.oozeBlobs.push({
      anchor: { x: anchor.x, y: anchor.y },
      dx: (this.rng() - 0.5) * 5,
      dy: (this.rng() - 0.5) * 5,
      radius: 4.5,
      targetRadius: clamp((11 + this.rng() * 8) * (0.7 + feelMult * 0.35), 9, 24),
      wobblePhase: this.rng() * Math.PI * 2,
      wobbleAmp: 0,
    });
  }

  private stepCrumbs(dt: number, input: PointerInput): void {
    const gravity = 560;
    const matFrictionDecel = 310; // Coulomb kinetic friction (px/s^2) on silicone mat
    const pointerSpeed = Math.hypot(input.dx, input.dy);

    const tiltMag = Math.hypot(input.tiltX ?? 0, input.tiltY ?? 0);
    const tiltActive = tiltMag > 0.32;

    for (const c of this.crumbs) {
      if (tiltActive && c.settled && c.wz === 0) {
        c.settled = false;
      }
      if (tiltActive && c.wz <= 0) {
        c.vx += (input.tiltX ?? 0) * (tiltMag - 0.32) * 340 * dt;
        c.vy += (input.tiltY ?? 0) * (tiltMag - 0.32) * 340 * dt;
      }

      // Interactive finger/cursor contact with resting or low crumbs on the mat!
      if (c.wz < 8 && pointerSpeed > 1.2 && Math.abs(input.x) < 285 && Math.abs(input.y) < 225) {
        const dx = c.wx - input.x;
        const dy = c.wy - input.y;
        const d = Math.hypot(dx, dy);
        if (d < 28) {
          c.settled = false;
          const push = (1 - d / 28) * Math.min(pointerSpeed * 12, 160);
          const nx = d > 1 ? dx / d : input.dx / (pointerSpeed || 1);
          const ny = d > 1 ? dy / d : input.dy / (pointerSpeed || 1);
          c.vx += nx * push + input.dx * 4.5;
          c.vy += ny * push + input.dy * 4.5;
          c.vz = Math.max(c.vz, 25 + push * 0.35);
          c.vAngle += (this.rng() - 0.5) * 9;
          c.vTilt += (this.rng() - 0.5) * 8;
          if (this.crumbSweepSoundCooldown <= 0 && push > 28) {
            this.crumbSweepSoundCooldown = 0.085;
            this.callbacks.onCrumbLand?.(0.28, this.preset.shell.audioProfile);
          }
        }
      }

      if (c.settled) continue;

      c.wx += c.vx * dt;
      c.wy += c.vy * dt;
      c.vz -= gravity * dt;
      c.wz += c.vz * dt;
      c.angle += c.vAngle * dt;
      c.tiltAngle += c.vTilt * dt;

      // Subtle aerodynamic drag while airborne
      if (c.wz > 0) {
        const airDrag = Math.pow(0.975, dt * 60);
        c.vx *= airDrag;
        c.vy *= airDrag;
      }

      // Elastic collision against squishy dome boundary
      if (c.wz < 24) {
        const sdf = shapeSDF(this.preset.shape, c.wx, c.wy);
        if (sdf < 11) {
          const eps = 3;
          const gx =
            shapeSDF(this.preset.shape, c.wx + eps, c.wy) -
            shapeSDF(this.preset.shape, c.wx - eps, c.wy);
          const gy =
            shapeSDF(this.preset.shape, c.wx, c.wy + eps) -
            shapeSDF(this.preset.shape, c.wx, c.wy - eps);
          const gLen = Math.hypot(gx, gy);
          if (gLen > 1e-4) {
            const nx = gx / gLen;
            const ny = gy / gLen;
            // Push out of interior if overlapping
            if (sdf < 8) {
              c.wx += nx * (8 - sdf) * 0.45;
              c.wy += ny * (8 - sdf) * 0.45;
            }
            const vn = c.vx * nx + c.vy * ny;
            if (vn < 0) {
              // Momentum-conserving elastic rebound off squishy wall
              c.vx -= 1.45 * vn * nx;
              c.vy -= 1.45 * vn * ny;
            } else {
              c.vx += nx * (11 - sdf) * 16 * dt;
              c.vy += ny * (11 - sdf) * 16 * dt;
            }
          }
        }
      }

      // Silicone mat bounds with restitution
      if (c.wx < -270) {
        c.wx = -270;
        c.vx = Math.abs(c.vx) * 0.45;
      } else if (c.wx > 270) {
        c.wx = 270;
        c.vx = -Math.abs(c.vx) * 0.45;
      }
      if (c.wy < -215) {
        c.wy = -215;
        c.vy = Math.abs(c.vy) * 0.45;
      } else if (c.wy > 215) {
        c.wy = 215;
        c.vy = -Math.abs(c.vy) * 0.45;
      }

      // Mat contact, rebound & Coulomb friction
      if (c.wz <= 0) {
        c.wz = 0;
        if (Math.abs(c.vz) > 48 && c.bounces < 2) {
          c.vz = -c.vz * 0.34;
          c.vx *= 0.68;
          c.vy *= 0.68;
          c.vAngle *= 0.55;
          c.vTilt *= 0.5;
          c.bounces++;
          this.callbacks.onCrumbLand?.(
            clamp(Math.abs(c.vz) / 145, 0.15, 0.65),
            this.preset.shell.audioProfile
          );
        } else {
          c.vz = 0;
          // Settle flat onto the mat face
          c.tiltAngle = lerp(c.tiltAngle, Math.round(c.tiltAngle / Math.PI) * Math.PI, 0.45);
          c.vTilt = 0;
          c.vAngle *= 0.72;

          const speed = Math.hypot(c.vx, c.vy);
          const onDome = shapeSDF(this.preset.shape, c.wx, c.wy) < 10;
          if (!onDome) {
            const drop = matFrictionDecel * dt;
            if (speed <= drop) {
              c.vx = 0;
              c.vy = 0;
              c.vAngle = 0;
              c.settled = true;
            } else {
              const scale = (speed - drop) / speed;
              c.vx *= scale;
              c.vy *= scale;
            }
          }
        }
      }
    }
  }

  private stepDust(dt: number): void {
    const gravity = 380;
    for (let i = this.dust.length - 1; i >= 0; i--) {
      const p = this.dust[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        this.dust.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vz -= gravity * dt;
      p.z = Math.max(0, p.z + p.vz * dt);
      p.vx *= 0.94;
      p.vy *= 0.94;
      p.rotation += p.vRot * dt;
      p.alpha = 1 - p.life / p.maxLife;
    }
  }

  private stepOoze(dt: number, input: PointerInput): void {
    const feelMult = CORE_FEEL_PARAMS[this.coreFeel].oozeMultiplier;
    const wobbleDecay = Math.pow(0.7, dt * 60);
    const tiltMag = Math.hypot(input.tiltX ?? 0, input.tiltY ?? 0);
    const tiltActive = tiltMag > 0.35;

    for (const b of this.oozeBlobs) {
      const rx = b.anchor.x + b.dx;
      const ry = b.anchor.y + b.dy;
      const def = this.deformPoint(rx, ry);

      // Squeeze growth & viscous creeping ONLY happen while user is actively pressing or tilting strongly
      // (Prevents slow-foam memory indents from making ooze keep crawling for 5 seconds after release)
      const nearPointer = input.active && Math.hypot(def.x - input.x, def.y - input.y) < 84;
      const localPressure = input.active ? Math.max(0, -def.z - 0.08) : 0;
      if (localPressure > 0) {
        const toolBoost = nearPointer ? 1.35 : 0.4;
        b.targetRadius = clamp(
          b.targetRadius + localPressure * toolBoost * 10 * feelMult * dt,
          9,
          27
        );
      }

      if (input.active || tiltActive) {
        const eps = 8;
        const zx1 = this.deformPoint(rx + eps, ry).z;
        const zx0 = this.deformPoint(rx - eps, ry).z;
        const zy1 = this.deformPoint(rx, ry + eps).z;
        const zy0 = this.deformPoint(rx, ry - eps).z;
        const gradX = (zx1 - zx0) / (2 * eps) - (tiltActive ? (input.tiltX ?? 0) * 0.25 : 0);
        const gradY = (zy1 - zy0) / (2 * eps) - (tiltActive ? (input.tiltY ?? 0) * 0.25 : 0);
        const flowMag = Math.hypot(gradX, gradY);
        if (
          flowMag > 0.004 &&
          shapeSDF(this.preset.shape, rx - gradX * 40, ry - gradY * 40) < -8
        ) {
          b.dx = clamp(b.dx - gradX * 20 * feelMult * dt, -22, 22);
          b.dy = clamp(b.dy - gradY * 20 * feelMult * dt, -22, 22);
        }
      }

      b.radius = lerp(b.radius, b.targetRadius, clamp(dt * 8.5, 0, 1));
      if (Math.abs(b.targetRadius - b.radius) < 0.03) {
        b.radius = b.targetRadius;
      }

      if (nearPointer && Math.hypot(input.dx, input.dy) > 3.5) {
        b.wobbleAmp = clamp(Math.max(b.wobbleAmp, 0.012), 0, 0.015);
        b.wobblePhase += dt * 4.5;
      } else {
        b.wobbleAmp *= wobbleDecay;
        if (b.wobbleAmp > 0.001) {
          b.wobblePhase += dt * 4.5;
        } else {
          b.wobbleAmp = 0;
        }
      }
    }
  }

  getStats(): SimulationStats {
    const total = this.shards.length || 1;
    let crackedOrDetached = 0;
    let detached = 0;
    for (const s of this.shards) {
      if (s.detached) {
        detached++;
        crackedOrDetached += 1;
      } else if (s.cracked) {
        crackedOrDetached += 0.55 + s.crackAmount * 0.45;
      }
    }
    const oozeAmount = Math.min(100, Math.round((this.oozeBlobs.length / 18) * 100));
    return {
      crackPercent: Math.round((crackedOrDetached / total) * 100),
      detachedCount: detached,
      totalShards: this.shards.length,
      crackEvents: this.crackEvents,
      peakForce: Math.round(this.peakForce * 100),
      oozeAmount,
    };
  }
}
