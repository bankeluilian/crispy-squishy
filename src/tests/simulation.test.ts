import { describe, expect, it, vi } from 'vitest';
import { SQUISHY_PRESETS } from '../data/presets';
import { extractShapeContour, shapeSDF } from '../engine/shapes';
import { generateVoronoiShell } from '../engine/voronoiShell';
import { PointerInput, SquishySimulation } from '../engine/SquishySimulation';

function idleInput(): PointerInput {
  return {
    active: false,
    x: 0,
    y: 0,
    dx: 0,
    dy: 0,
    tool: 'knead',
    justPressed: false,
    justReleased: false,
    forceBoost: 0,
  };
}

describe('Crispy Squishy Geometry & Voronoi Shell', () => {
  it('generates valid contours and Voronoi fracture shards for all 6 dual-style presets', () => {
    expect(SQUISHY_PRESETS).toHaveLength(6);

    for (const preset of SQUISHY_PRESETS) {
      const contour = extractShapeContour(preset.shape, 76);
      expect(contour).toHaveLength(76);
      for (const p of contour) {
        expect(Number.isFinite(p.x)).toBe(true);
        expect(Number.isFinite(p.y)).toBe(true);
      }

      const shell = generateVoronoiShell(preset, preset.defaultThickness, 42);
      expect(shell.shards.length).toBeGreaterThanOrEqual(30);

      let linkedCount = 0;
      for (const shard of shell.shards) {
        expect(shard.area).toBeGreaterThan(18);
        expect(shard.polygon.length).toBeGreaterThanOrEqual(3);
        expect(Number.isFinite(shard.centroid.x)).toBe(true);
        expect(Number.isFinite(shard.centroid.y)).toBe(true);
        if (shard.neighborIds.length > 0) linkedCount++;
      }
      expect(linkedCount).toBeGreaterThan(shell.shards.length * 0.85);
    }
  });
});

describe('SquishySimulation Physical Laws & Fracture Mechanics', () => {
  it('conserves 3D volume: downward press spreads laterally and lateral pinch bulges center upward', () => {
    const puff = SQUISHY_PRESETS.find((p) => p.id === 'matcha-lava-puff')!;
    const sim = new SquishySimulation(puff, 'thin', 'bouncy-jelly');

    // Measure lateral rim position before pressing
    const restRimX = sim.deformPoint(44, 0).x;

    // Press center downward
    for (let i = 0; i < 25; i++) {
      sim.step(0.016, {
        active: true,
        x: 0,
        y: 0,
        dx: 0,
        dy: 0,
        tool: 'knead',
        justPressed: i === 0,
        justReleased: false,
        forceBoost: 0.7,
      });
    }
    const pressedCenterZ = sim.deformPoint(0, 0).z;
    const pressedRimX = sim.deformPoint(44, 0).x;
    expect(pressedCenterZ).toBeLessThan(-0.15);
    expect(pressedRimX).toBeGreaterThan(restRimX); // Lateral expansion from A * H = const

    // Reset and test lateral pinch -> center upward bulge
    sim.recoatShell(true);
    for (let i = 0; i < 24; i++) {
      sim.step(0.016, {
        active: true,
        x: 0,
        y: 0,
        dx: 0,
        dy: 0,
        tool: 'pinch',
        justPressed: i === 0,
        justReleased: false,
        forceBoost: 0.9,
      });
    }
    const pinchedCenterZ = sim.deformPoint(0, 0).z;
    expect(pinchedCenterZ).toBeGreaterThan(0.02); // Upward volumetric extrusion!
  });

  it('intact rigid shell resists indentation more than fractured shell (snap-through)', () => {
    const magnum = SQUISHY_PRESETS[0];
    const intactSim = new SquishySimulation(magnum, 'thick', 'bouncy-jelly');
    const brokenSim = new SquishySimulation(magnum, 'thick', 'bouncy-jelly');

    // Pre-fracture brokenSim shell manually
    for (const s of brokenSim.shards) {
      s.cracked = true;
      s.detached = true;
    }

    const lightPress: PointerInput = {
      active: true,
      x: 0,
      y: 0,
      dx: 0,
      dy: 0,
      tool: 'knead',
      justPressed: false,
      justReleased: false,
      forceBoost: 0,
    };

    for (let i = 0; i < 12; i++) {
      intactSim.step(0.016, lightPress);
      brokenSim.step(0.016, lightPress);
    }

    const intactDepth = -intactSim.deformPoint(0, 0).z;
    const brokenDepth = -brokenSim.deformPoint(0, 0).z;
    expect(brokenDepth).toBeGreaterThan(intactDepth * 1.15);
  });

  it('distinguishes slow-foam viscoelastic creep from bouncy-jelly elastic rebound', () => {
    const bear = SQUISHY_PRESETS.find((p) => p.id === 'seasalt-wax-bear')!;
    const slowSim = new SquishySimulation(bear, 'thin', 'slow-foam');
    const jellySim = new SquishySimulation(bear, 'thin', 'bouncy-jelly');

    for (let i = 0; i < 28; i++) {
      const p: PointerInput = {
        active: true,
        x: 0,
        y: 10,
        dx: 0,
        dy: 0,
        tool: 'poke',
        justPressed: i === 0,
        justReleased: false,
        forceBoost: 0.7,
      };
      slowSim.step(0.016, p);
      jellySim.step(0.016, p);
    }

    // Release and wait 40 frames (~0.64s)
    for (let i = 0; i < 40; i++) {
      slowSim.step(0.016, idleInput());
      jellySim.step(0.016, idleInput());
    }

    const slowIndent = -slowSim.deformPoint(0, 10).z;
    const jellyIndent = -jellySim.deformPoint(0, 10).z;
    expect(slowIndent).toBeGreaterThan(jellyIndent);
  });

  it('cracks shell, detaches crumbs, spawns flowing ooze, and supports interactive crumb brushing', () => {
    const lavaPreset = SQUISHY_PRESETS.find((p) => p.id === 'matcha-lava-puff')!;
    const onCrack = vi.fn();
    const sim = new SquishySimulation(lavaPreset, 'thin', 'lava-goo', {
      onCrack,
    });

    for (let frame = 0; frame < 110; frame++) {
      sim.step(0.016, {
        active: true,
        x: Math.sin(frame * 0.2) * 28,
        y: Math.cos(frame * 0.2) * 24,
        dx: 6,
        dy: -4,
        tool: frame < 55 ? 'poke' : 'pinch',
        justPressed: frame % 12 === 0,
        justReleased: false,
        forceBoost: 0.9,
      });
    }

    const stats = sim.getStats();
    expect(stats.crackEvents).toBeGreaterThan(0);
    expect(stats.crackPercent).toBeGreaterThan(10);
    expect(onCrack).toHaveBeenCalled();
    expect(sim.crumbs.length).toBeGreaterThan(0);
    expect(sim.oozeBlobs.length).toBeGreaterThan(0);

    // Let crumbs bounce & settle via Coulomb friction outside squishy dome
    for (let frame = 0; frame < 200; frame++) {
      sim.step(0.016, idleInput());
    }
    const settled = sim.crumbs.filter((c) => c.settled && c.wz === 0);
    expect(settled.length).toBeGreaterThan(0);
    for (const c of settled) {
      expect(shapeSDF(lavaPreset.shape, c.wx, c.wy)).toBeGreaterThanOrEqual(8);
    }

    // Interactive finger sweep physically pushes a resting crumb on the mat
    const targetCrumb = settled[0];
    const beforeX = targetCrumb.wx;
    const beforeY = targetCrumb.wy;
    sim.step(0.016, {
      active: false,
      x: beforeX,
      y: beforeY,
      dx: 14,
      dy: -10,
      tool: 'knead',
      justPressed: false,
      justReleased: false,
      forceBoost: 0,
    });
    for (let f = 0; f < 10; f++) {
      sim.step(0.016, idleInput());
    }
    expect(Math.hypot(targetCrumb.wx - beforeX, targetCrumb.wy - beforeY)).toBeGreaterThan(1);

    // Re-coat cleanly resets shell without post-reset auto-cracking
    sim.recoatShell(false);
    for (let i = 0; i < 60; i++) {
      sim.step(0.016, idleInput());
    }
    expect(sim.getStats().crackPercent).toBe(0);

    sim.sweepCrumbs();
    expect(sim.crumbs.length).toBe(0);
  });

  it('cracks immediately on a single instant poke click', () => {
    const tanghulu = SQUISHY_PRESETS.find((p) => p.id === 'tanghulu-strawberry')!;
    const sim = new SquishySimulation(tanghulu, 'thin', 'bouncy-jelly');

    sim.step(0.016, {
      active: true,
      x: 0,
      y: 2,
      dx: 0,
      dy: 0,
      tool: 'poke',
      justPressed: true,
      justReleased: false,
      forceBoost: 0,
    });
    expect(sim.getStats().crackEvents).toBeGreaterThan(0);
  });
});
