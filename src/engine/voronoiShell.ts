import {
  ShellThickness,
  SquishyPreset,
  SquishyShapeKind,
  ToppingKind,
} from '../types/squishy';
import { SHELL_THICKNESS_PARAMS } from '../data/presets';
import {
  Vec2,
  clipPolygonByConvex,
  clipPolygonByHalfPlane,
  mulberry32,
  pointInPolygon,
  polygonArea,
  polygonCentroid,
} from './math';
import { extractShapeContour, shapeSDF } from './shapes';

export interface ToppingItem {
  offset: Vec2;
  size: number;
  angle: number;
  color: string;
  kind: ToppingKind;
  stretch: number;
}

export interface ShellShard {
  id: number;
  site: Vec2;
  centroid: Vec2;
  polygon: Vec2[];
  area: number;
  neighborIds: number[];
  /** Edge fracture progress keyed by neighborId (0 = intact, >=1 = cracked open) */
  edgeFractures: Record<number, number>;
  stress: number;
  threshold: number;
  cracked: boolean;
  detached: boolean;
  crackAmount: number;
  tiltX: number;
  tiltY: number;
  liftZ: number;
  shadeBias: number;
  toppings: ToppingItem[];
}

export interface GeneratedShell {
  contour: Vec2[];
  shards: ShellShard[];
}

function getAnchorSeeds(shape: SquishyShapeKind): Vec2[] {
  switch (shape) {
    case 'cat-paw':
      return [
        { x: -84, y: -52 },
        { x: -32, y: -82 },
        { x: 32, y: -82 },
        { x: 84, y: -52 },
        { x: 0, y: 32 },
      ];
    case 'bear':
      return [
        { x: -54, y: -90 },
        { x: 54, y: -90 },
        { x: -75, y: 14 },
        { x: 75, y: 14 },
        { x: -45, y: 104 },
        { x: 45, y: 104 },
        { x: 0, y: -40 },
        { x: 0, y: 40 },
      ];
    case 'tanghulu':
      return [
        { x: 0, y: -82 },
        { x: 0, y: 2 },
        { x: 0, y: 86 },
      ];
    case 'star-orb':
      return [
        { x: 0, y: -96 },
        { x: 92, y: -30 },
        { x: 58, y: 78 },
        { x: -58, y: 78 },
        { x: -92, y: -30 },
        { x: 0, y: 0 },
      ];
    default:
      return [{ x: 0, y: 0 }];
  }
}

function computeVoronoiPolygon(siteIndex: number, sites: Vec2[], bound = 185): Vec2[] {
  let poly: Vec2[] = [
    { x: -bound, y: -bound },
    { x: bound, y: -bound },
    { x: bound, y: bound },
    { x: -bound, y: bound },
  ];
  const s = sites[siteIndex];
  for (let j = 0; j < sites.length; j++) {
    if (j === siteIndex) continue;
    const o = sites[j];
    const dx = o.x - s.x;
    const dy = o.y - s.y;
    const d = Math.hypot(dx, dy);
    if (d < 1e-5) continue;
    const nx = dx / d;
    const ny = dy / d;
    const midX = (s.x + o.x) * 0.5;
    const midY = (s.y + o.y) * 0.5;
    const offset = nx * midX + ny * midY;
    poly = clipPolygonByHalfPlane(poly, nx, ny, offset);
    if (poly.length < 3) break;
  }
  return poly;
}

function createToppingsForShard(
  polygon: Vec2[],
  centroid: Vec2,
  preset: SquishyPreset,
  rng: () => number
): ToppingItem[] {
  const area = polygonArea(polygon);
  const density =
    preset.shell.toppingType === 'star-glitter' ||
    preset.shell.toppingType === 'sugar-crystals'
      ? 0.0024
      : 0.0017;
  const expected = area * density;
  const count = Math.floor(expected) + (rng() < expected % 1 ? 1 : 0);
  const items: ToppingItem[] = [];
  const colors = preset.shell.toppingColors;

  // Bounding box of shard
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const v of polygon) {
    if (v.x < minX) minX = v.x;
    if (v.x > maxX) maxX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.y > maxY) maxY = v.y;
  }

  for (let i = 0; i < count; i++) {
    for (let attempt = 0; attempt < 10; attempt++) {
      const x = minX + rng() * (maxX - minX);
      const y = minY + rng() * (maxY - minY);
      if (pointInPolygon({ x, y }, polygon)) {
        // Keep slightly away from extreme edge if possible
        const towardCenterX = x + (centroid.x - x) * 0.18;
        const towardCenterY = y + (centroid.y - y) * 0.18;
        if (pointInPolygon({ x: towardCenterX, y: towardCenterY }, polygon)) {
          items.push({
            offset: { x: towardCenterX, y: towardCenterY },
            size: 2.8 + rng() * 3.8,
            angle: rng() * Math.PI * 2,
            color: colors[Math.floor(rng() * colors.length)],
            kind: preset.shell.toppingType,
            stretch: 1.2 + rng() * 0.9,
          });
          break;
        }
      }
    }
  }
  return items;
}

function hashEdgePair(a: Vec2, b: Vec2, seed: number): number {
  const ax = Math.round(a.x * 10);
  const ay = Math.round(a.y * 10);
  const bx = Math.round(b.x * 10);
  const by = Math.round(b.y * 10);
  let h = seed ^ 0x9e3779b9;
  h = Math.imul(h ^ ax, 0x85ebca6b);
  h = Math.imul(h ^ ay, 0xc2b2ae35);
  h = Math.imul(h ^ bx, 0x27d4eb2f);
  h = Math.imul(h ^ by, 0x165667b1);
  return (h ^ (h >>> 15)) >>> 0;
}

function subdivideJaggedEdges(
  poly: Vec2[],
  shape: SquishyShapeKind,
  seed: number,
  jaggedness: number
): Vec2[] {
  const out: Vec2[] = [];
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const pA = poly[i];
    const pB = poly[(i + 1) % n];
    out.push(pA);

    const len = Math.hypot(pB.x - pA.x, pB.y - pA.y);
    if (len < 10) continue;

    // Keep outer silhouette edges smooth; only fracture interior seams jaggedly
    const midX = (pA.x + pB.x) * 0.5;
    const midY = (pA.y + pB.y) * 0.5;
    if (shapeSDF(shape, midX, midY) > -4.2) continue;

    // Canonical direction so adjacent polygons produce identical shared vertices
    const ordered =
      pA.x < pB.x - 1e-4 || (Math.abs(pA.x - pB.x) <= 1e-4 && pA.y <= pB.y);
    const first = ordered ? pA : pB;
    const second = ordered ? pB : pA;

    const edgeSeed = hashEdgePair(first, second, seed);
    const rng = mulberry32(edgeSeed);
    const dx = second.x - first.x;
    const dy = second.y - first.y;
    const nx = -dy / len;
    const ny = dx / len;

    const amp = Math.min(4.2, len * 0.14 * jaggedness);
    const o1 = (rng() - 0.5) * 2 * amp;
    const o2 = (rng() - 0.5) * 2 * amp;

    const m1 = {
      x: first.x + dx * 0.34 + nx * o1,
      y: first.y + dy * 0.34 + ny * o1,
    };
    const m2 = {
      x: first.x + dx * 0.67 + nx * o2,
      y: first.y + dy * 0.67 + ny * o2,
    };

    if (ordered) {
      out.push(m1, m2);
    } else {
      out.push(m2, m1);
    }
  }
  return out;
}

export function generateVoronoiShell(
  preset: SquishyPreset,
  thickness: ShellThickness,
  seed = 1337
): GeneratedShell {
  const rng = mulberry32(seed);
  const contour = extractShapeContour(preset.shape, 76);
  const thicknessCfg = SHELL_THICKNESS_PARAMS[thickness];
  const targetCount = Math.max(
    36,
    Math.round(preset.shell.shardCount * thicknessCfg.shardCountScale)
  );

  // 1. Seed initial sites inside shape
  const sites: Vec2[] = [];
  for (const anchor of getAnchorSeeds(preset.shape)) {
    if (shapeSDF(preset.shape, anchor.x, anchor.y) < -4) {
      sites.push({
        x: anchor.x + (rng() - 0.5) * 4,
        y: anchor.y + (rng() - 0.5) * 4,
      });
    }
  }

  let attempts = 0;
  const minSpacing = Math.max(12, 165 / Math.sqrt(targetCount));
  while (sites.length < targetCount && attempts < targetCount * 40) {
    attempts++;
    const x = (rng() * 2 - 1) * 145;
    const y = (rng() * 2 - 1) * 145;
    if (shapeSDF(preset.shape, x, y) > -5) continue;
    let tooClose = false;
    for (const s of sites) {
      if (Math.hypot(s.x - x, s.y - y) < minSpacing) {
        tooClose = true;
        break;
      }
    }
    if (!tooClose) sites.push({ x, y });
  }

  // 2. Lloyd relaxation using discrete shape sample points (fast & non-convex safe)
  const samplePoints: Vec2[] = [];
  for (let y = -148; y <= 148; y += 8) {
    for (let x = -148; x <= 148; x += 8) {
      if (shapeSDF(preset.shape, x, y) < -2) {
        samplePoints.push({ x, y });
      }
    }
  }

  for (let iter = 0; iter < 3; iter++) {
    const sumX = new Float64Array(sites.length);
    const sumY = new Float64Array(sites.length);
    const counts = new Int32Array(sites.length);

    for (const p of samplePoints) {
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < sites.length; i++) {
        const dx = p.x - sites[i].x;
        const dy = p.y - sites[i].y;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDist) {
          bestDist = d2;
          bestIdx = i;
        }
      }
      sumX[bestIdx] += p.x;
      sumY[bestIdx] += p.y;
      counts[bestIdx]++;
    }

    for (let i = 0; i < sites.length; i++) {
      if (counts[i] > 0) {
        const nx = sumX[i] / counts[i];
        const ny = sumY[i] / counts[i];
        if (shapeSDF(preset.shape, nx, ny) < -3) {
          sites[i] = {
            x: sites[i].x + (nx - sites[i].x) * 0.72,
            y: sites[i].y + (ny - sites[i].y) * 0.72,
          };
        }
      }
    }
  }

  // 3. Build clipped Voronoi shards + neighbor graph
  const rawCells: Vec2[][] = [];
  const shards: ShellShard[] = [];

  const jaggedness =
    preset.shell.audioProfile === 'cookie-crust'
      ? 1.25
      : preset.shell.audioProfile === 'crystal-sugar'
      ? 1.1
      : 0.9;

  for (let i = 0; i < sites.length; i++) {
    const convexCell = computeVoronoiPolygon(i, sites, 185);
    rawCells.push(convexCell);
    const clipped = clipPolygonByConvex(contour, convexCell);
    if (clipped.length < 3) continue;
    const jaggedPoly = subdivideJaggedEdges(clipped, preset.shape, seed, jaggedness);
    const area = polygonArea(jaggedPoly);
    if (area < 18) continue;

    const centroid = polygonCentroid(jaggedPoly);
    shards.push({
      id: shards.length,
      site: sites[i],
      centroid,
      polygon: jaggedPoly,
      area,
      neighborIds: [],
      edgeFractures: {},
      stress: 0,
      threshold: 0.78 + rng() * 0.48,
      cracked: false,
      detached: false,
      crackAmount: 0,
      tiltX: (rng() - 0.5) * 0.3,
      tiltY: (rng() - 0.5) * 0.3,
      liftZ: 0,
      shadeBias: (rng() - 0.5) * 0.14,
      toppings: createToppingsForShard(jaggedPoly, centroid, preset, rng),
    });
  }

  // Build spatial neighbor links based on shard polygon vertex/edge proximity
  for (let i = 0; i < shards.length; i++) {
    for (let j = i + 1; j < shards.length; j++) {
      const a = shards[i];
      const b = shards[j];
      const maxReach = Math.sqrt(a.area) + Math.sqrt(b.area) + 18;
      if (Math.hypot(a.centroid.x - b.centroid.x, a.centroid.y - b.centroid.y) > maxReach) {
        continue;
      }
      // Count shared near-vertices
      let sharedVerts = 0;
      for (const va of a.polygon) {
        for (const vb of b.polygon) {
          if (Math.hypot(va.x - vb.x, va.y - vb.y) < 3.2) {
            sharedVerts++;
            break;
          }
        }
        if (sharedVerts >= 2) break;
      }
      if (sharedVerts >= 2) {
        a.neighborIds.push(b.id);
        b.neighborIds.push(a.id);
        a.edgeFractures[b.id] = 0;
        b.edgeFractures[a.id] = 0;
      }
    }
  }

  return { contour, shards };
}
