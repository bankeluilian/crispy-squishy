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

  it('supports true multi-touch two-finger pinch compression and shake impulse on crumbs', () => {
    const bear = SQUISHY_PRESETS.find((p) => p.id === 'seasalt-wax-bear')!;
    const sim = new SquishySimulation(bear, 'thin', 'bouncy-jelly');

    for (let f = 0; f < 30; f++) {
      const sep = 74 - f * 1.1;
      sim.step(0.016, {
        active: true,
        x: 0,
        y: 0,
        dx: 0,
        dy: 0,
        tool: 'knead',
        justPressed: f === 0,
        justReleased: false,
        forceBoost: 0.4,
        touches: [
          { id: 1, x: -sep, y: 0, dx: 2.2, dy: 0, pressure: 0.85, justPressed: f === 0 },
          { id: 2, x: sep, y: 0, dx: -2.2, dy: 0, pressure: 0.85, justPressed: f === 0 },
        ],
      });
    }

    expect(sim.getStats().crackEvents).toBeGreaterThan(0);

    // Let any detached crumbs settle, then test phone shake impulse
    for (let f = 0; f < 140; f++) sim.step(0.016, idleInput());
    if (sim.crumbs.length > 0) {
      sim.applyShakeImpulse(1.4);
      sim.step(0.016, idleInput());
      const airborne = sim.crumbs.filter((c) => !c.settled && c.wz > 0);
      expect(airborne.length).toBeGreaterThan(0);
    }
  });

  it('settles completely still after release with zero autonomous wriggling or ooze pulsing', () => {
    const lava = SQUISHY_PRESETS.find((p) => p.id === 'matcha-lava-puff')!;
    const sim = new SquishySimulation(lava, 'thin', 'lava-goo');

    for (let f = 0; f < 45; f++) {
      sim.step(0.016, {
        active: true,
        x: Math.sin(f * 0.25) * 20,
        y: Math.cos(f * 0.25) * 18,
        dx: 4,
        dy: -3,
        tool: f < 25 ? 'poke' : 'knead',
        justPressed: f === 0,
        justReleased: false,
        forceBoost: 0.7,
      });
    }
    expect(sim.oozeBlobs.length).toBeGreaterThan(0);

    for (let f = 0; f < 480; f++) {
      sim.step(0.016, idleInput());
    }

    const snapNodes = sim.nodes.map((n) => ({ x: n.x, y: n.y, z: n.z }));
    const snapOoze = sim.oozeBlobs.map((b) => ({
      dx: b.dx,
      dy: b.dy,
      r: b.radius,
      wobbleAmp: b.wobbleAmp,
    }));

    for (let f = 0; f < 30; f++) {
      sim.step(0.016, idleInput());
    }

    let maxDeltaPos = 0;
    let maxSpeed = 0;
    for (let i = 0; i < sim.nodes.length; i++) {
      const n = sim.nodes[i];
      const prev = snapNodes[i];
      maxDeltaPos = Math.max(
        maxDeltaPos,
        Math.abs(n.x - prev.x),
        Math.abs(n.y - prev.y),
        Math.abs(n.z - prev.z)
      );
      maxSpeed = Math.max(maxSpeed, Math.abs(n.vx), Math.abs(n.vy), Math.abs(n.vz));
    }
    expect(maxDeltaPos).toBeLessThan(1e-4);
    expect(maxSpeed).toBeLessThan(1e-2);
    expect(sim.bodyOffsetX).toBe(0);
    expect(sim.bodyOffsetY).toBe(0);

    for (let i = 0; i < sim.oozeBlobs.length; i++) {
      const b = sim.oozeBlobs[i];
      const prev = snapOoze[i];
      expect(b.wobbleAmp).toBe(0);
      expect(Math.abs(b.dx - prev.dx)).toBeLessThan(1e-4);
      expect(Math.abs(b.dy - prev.dy)).toBeLessThan(1e-4);
      expect(Math.abs(b.radius - prev.r)).toBeLessThan(1e-4);
    }

    // Slow-foam must recover smoothly & monotonically without oscillating/wriggling
    const magnum = SQUISHY_PRESETS.find((p) => p.id === 'magnum-almond')!;
    const slowSim = new SquishySimulation(magnum, 'medium', 'slow-foam');
    for (let f = 0; f < 16; f++) {
      slowSim.step(0.016, {
        active: true,
        x: 0,
        y: 0,
        dx: 0,
        dy: 0,
        tool: 'knead',
        justPressed: f === 0,
        justReleased: false,
        forceBoost: 0.4,
      });
    }
    for (let f = 0; f < 6; f++) slowSim.step(0.016, idleInput());
    let prevZ = slowSim.deformPoint(0, 0).z;
    for (let f = 0; f < 80; f++) {
      slowSim.step(0.016, idleInput());
      const curZ = slowSim.deformPoint(0, 0).z;
      expect(curZ - prevZ).toBeGreaterThanOrEqual(-5e-4);
      prevZ = curZ;
    }

    // Slow-foam ooze must also lock still right after release even while indent slowly recovers
    const magnumOozeSim = new SquishySimulation(magnum, 'thin', 'slow-foam');
    for (let f = 0; f < 30; f++) {
      magnumOozeSim.step(0.016, {
        active: true,
        x: 0,
        y: 0,
        dx: 4,
        dy: -3,
        tool: 'poke',
        justPressed: f === 0,
        justReleased: false,
        forceBoost: 0.9,
      });
    }
    expect(magnumOozeSim.oozeBlobs.length).toBeGreaterThan(0);
    for (let f = 0; f < 50; f++) magnumOozeSim.step(0.016, idleInput());
    const slowOozeSnap = magnumOozeSim.oozeBlobs.map((b) => ({
      dx: b.dx,
      dy: b.dy,
      r: b.radius,
    }));
    for (let f = 0; f < 30; f++) magnumOozeSim.step(0.016, idleInput());
    for (let i = 0; i < magnumOozeSim.oozeBlobs.length; i++) {
      const b = magnumOozeSim.oozeBlobs[i];
      const prev = slowOozeSnap[i];
      expect(b.wobbleAmp).toBe(0);
      expect(b.dx).toBe(prev.dx);
      expect(b.dy).toBe(prev.dy);
      expect(Math.abs(b.radius - prev.r)).toBeLessThan(1e-3);
    }
  });

  it('sinks deeply with puffy surrounding rim and leaves visible indent memory on slow-foam', () => {
    const bear = SQUISHY_PRESETS.find((p) => p.id === 'seasalt-wax-bear')!;
    const sim = new SquishySimulation(bear, 'medium', 'slow-foam');

    for (let f = 0; f < 24; f++) {
      sim.step(0.016, {
        active: true,
        x: 0,
        y: 12,
        dx: 0,
        dy: 0,
        tool: 'knead',
        justPressed: f === 0,
        justReleased: false,
        forceBoost: 0.2,
      });
    }

    const pitCenterZ = sim.deformPoint(0, 12).z;
    const rimSwellZ = sim.deformPoint(0, 88).z;
    expect(pitCenterZ).toBeLessThan(-0.35);
    expect(rimSwellZ).toBeGreaterThan(0.01);

    // After releasing for 30 frames (~0.5s), a clear concave slow-foam finger crater remains
    for (let f = 0; f < 30; f++) {
      sim.step(0.016, idleInput());
    }
    expect(sim.deformPoint(0, 12).z).toBeLessThan(-0.18);
  });

  it('visibly deforms outer silhouette: bulges on press, squeezes on pinch, and stretches on grab-drag', () => {
    const paw = SQUISHY_PRESETS.find((p) => p.id === 'sakura-wax-paw')!;

    // 1. Pressing center bulges perimeter outline outward visibly
    const pressSim = new SquishySimulation(paw, 'thin', 'bouncy-jelly');
    const restLeftX = pressSim.deformPoint(-95, 20).x;
    const restRightX = pressSim.deformPoint(95, 20).x;
    for (let f = 0; f < 24; f++) {
      pressSim.step(0.016, {
        active: true,
        x: 0,
        y: 20,
        dx: 0,
        dy: 0,
        tool: 'knead',
        justPressed: f === 0,
        justReleased: false,
        forceBoost: 0.4,
      });
    }
    const bulgedSpan =
      pressSim.deformPoint(95, 20).x - pressSim.deformPoint(-95, 20).x;
    expect(bulgedSpan - (restRightX - restLeftX)).toBeGreaterThan(12);

    // 2. Pinching visibly squishes width inward & pops vertical height/Z
    const pinchSim = new SquishySimulation(paw, 'thin', 'bouncy-jelly');
    for (let f = 0; f < 28; f++) {
      pinchSim.step(0.016, {
        active: true,
        x: 0,
        y: 0,
        dx: 0,
        dy: 0,
        tool: 'pinch',
        justPressed: f === 0,
        justReleased: false,
        forceBoost: 0.4,
      });
    }
    const pinchedSpan =
      pinchSim.deformPoint(90, 0).x - pinchSim.deformPoint(-90, 0).x;
    expect(180 - pinchedSpan).toBeGreaterThan(22);

    // Releasing pinched paw recovers cleanly back to original rest shape
    for (let f = 0; f < 75; f++) pinchSim.step(0.016, idleInput());
    for (const n of pinchSim.nodes) {
      expect(Math.hypot(n.x - n.rx, n.y - n.ry)).toBeLessThan(0.5);
      expect(Math.abs(n.z)).toBeLessThan(0.03);
    }

    // 3. Grab-and-drag stretches a lobe sideways and holds it deformed while pressed, then snaps right back
    const dragSim = new SquishySimulation(paw, 'thin', 'bouncy-jelly');
    const startX = -70;
    for (let f = 0; f < 22; f++) {
      const targetX = startX - Math.min(48, f * 4);
      const prevX = f === 0 ? startX : startX - Math.min(48, (f - 1) * 4);
      dragSim.step(0.016, {
        active: true,
        x: targetX,
        y: -45,
        dx: targetX - prevX,
        dy: 0,
        tool: 'knead',
        justPressed: f === 0,
        justReleased: false,
        forceBoost: 0.2,
      });
    }
    const stretchedX = dragSim.deformPoint(-84, -52).x;
    expect(-84 - stretchedX).toBeGreaterThan(18);

    // Full elastic recovery after releasing drag
    for (let f = 0; f < 75; f++) dragSim.step(0.016, idleInput());
    for (const n of dragSim.nodes) {
      expect(Math.hypot(n.x - n.rx, n.y - n.ry)).toBeLessThan(0.5);
    }

    // Slow-foam must also recover outer shape & indent cleanly (not stay permanently stuck deformed!)
    const bear = SQUISHY_PRESETS.find((p) => p.id === 'seasalt-wax-bear')!;
    const slowRecoverSim = new SquishySimulation(bear, 'medium', 'slow-foam');
    for (let f = 0; f < 22; f++) {
      slowRecoverSim.step(0.016, {
        active: true,
        x: -45 - f * 2,
        y: -60,
        dx: -2,
        dy: 0,
        tool: 'knead',
        justPressed: f === 0,
        justReleased: false,
        forceBoost: 0.3,
      });
    }
    for (let f = 0; f < 210; f++) slowRecoverSim.step(0.016, idleInput());
    for (const n of slowRecoverSim.nodes) {
      expect(Math.hypot(n.x - n.rx, n.y - n.ry)).toBeLessThan(0.6);
      expect(Math.abs(n.z)).toBeLessThan(0.06);
    }
  });
});
