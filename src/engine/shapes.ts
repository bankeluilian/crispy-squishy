import { SquishyShapeKind } from '../types/squishy';
import { Vec2 } from './math';

function sdCircle(px: number, py: number, cx: number, cy: number, r: number): number {
  return Math.hypot(px - cx, py - cy) - r;
}

function sdRoundedBox(
  px: number,
  py: number,
  cx: number,
  cy: number,
  hx: number,
  hy: number,
  r: number
): number {
  const qx = Math.abs(px - cx) - hx + r;
  const qy = Math.abs(py - cy) - hy + r;
  return (
    Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
    Math.min(Math.max(qx, qy), 0) -
    r
  );
}

function smin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

function sdEllipseApprox(
  px: number,
  py: number,
  cx: number,
  cy: number,
  rx: number,
  ry: number
): number {
  const nx = (px - cx) / rx;
  const ny = (py - cy) / ry;
  const d = Math.hypot(nx, ny);
  return (d - 1) * Math.min(rx, ry);
}

/**
 * Signed distance field in local squishy space (approx [-150, 150]).
 * Negative = inside, 0 = boundary, positive = outside.
 */
export function shapeSDF(shape: SquishyShapeKind, x: number, y: number): number {
  switch (shape) {
    case 'magnum': {
      // Slightly tapered rounded popsicle silhouette (stick sits below y=105)
      const taper = 1 - Math.max(-1, Math.min(1, y / 145)) * 0.09;
      const dx = x / taper;
      const body = sdRoundedBox(dx, y + 14, 0, 0, 82, 118, 56);
      return body;
    }
    case 'tanghulu': {
      // 3 stacked plump strawberries
      const top = sdEllipseApprox(x, y, 0, -82, 62, 54);
      const mid = sdEllipseApprox(x, y, 0, 2, 74, 58);
      const bot = sdEllipseApprox(x, y, 0, 86, 66, 54);
      return smin(smin(top, mid, 14), bot, 14);
    }
    case 'puff': {
      // Plump domed choux puff with gentle scalloped waist
      const dome = sdEllipseApprox(x, y, 0, -8, 124, 108);
      const skirt = sdEllipseApprox(x, y, 0, 38, 128, 72);
      const scallop = Math.cos(Math.atan2(y, x) * 10) * 3.5;
      return smin(dome, skirt, 22) + scallop;
    }
    case 'cat-paw': {
      // Chubby palm + 4 cute toe beans on top
      const palm = sdEllipseApprox(x, y, 0, 34, 106, 86);
      const t1 = sdCircle(x, y, -86, -54, 34);
      const t2 = sdCircle(x, y, -32, -84, 36);
      const t3 = sdCircle(x, y, 32, -84, 36);
      const t4 = sdCircle(x, y, 86, -54, 34);
      let d = smin(palm, t1, 18);
      d = smin(d, t2, 18);
      d = smin(d, t3, 18);
      d = smin(d, t4, 18);
      return d;
    }
    case 'bear': {
      // Plump gummy bear silhouette
      const head = sdEllipseApprox(x, y, 0, -44, 72, 62);
      const earL = sdCircle(x, y, -54, -92, 29);
      const earR = sdCircle(x, y, 54, -92, 29);
      const belly = sdEllipseApprox(x, y, 0, 44, 86, 76);
      const armL = sdEllipseApprox(x, y, -78, 14, 30, 24);
      const armR = sdEllipseApprox(x, y, 78, 14, 30, 24);
      const legL = sdEllipseApprox(x, y, -46, 108, 34, 28);
      const legR = sdEllipseApprox(x, y, 46, 108, 34, 28);
      let d = smin(head, earL, 10);
      d = smin(d, earR, 10);
      d = smin(d, belly, 20);
      d = smin(d, armL, 14);
      d = smin(d, armR, 14);
      d = smin(d, legL, 12);
      d = smin(d, legR, 12);
      return d;
    }
    case 'star-orb': {
      // Chubby 5-lobed puff star
      const angle = Math.atan2(y, x) + Math.PI / 2;
      const r = Math.hypot(x, y);
      const lobe = 104 + 26 * Math.cos(5 * angle);
      return r - lobe;
    }
  }
}

function ellipsoidDome(
  px: number,
  py: number,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  peak = 1.0
): number {
  const nx = (px - cx) / rx;
  const ny = (py - cy) / ry;
  const r2 = nx * nx + ny * ny;
  if (r2 >= 1) return 0;
  return Math.sqrt(1 - r2) * peak;
}

/**
 * True continuous 3D dome height profile in [0, 1.1] for realistic normal shading.
 */
export function shapeDomeHeight(shape: SquishyShapeKind, x: number, y: number): number {
  const sdf = shapeSDF(shape, x, y);
  if (sdf >= 2) return 0;

  switch (shape) {
    case 'magnum': {
      const t = Math.min(1, Math.max(0, -sdf / 82));
      return Math.sqrt(1 - (1 - t) * (1 - t)) * 1.02;
    }
    case 'tanghulu': {
      return Math.max(
        ellipsoidDome(x, y, 0, -82, 63, 55, 0.98),
        ellipsoidDome(x, y, 0, 2, 75, 59, 1.06),
        ellipsoidDome(x, y, 0, 86, 67, 55, 0.98)
      );
    }
    case 'puff': {
      return ellipsoidDome(x, y, 0, 4, 128, 114, 1.08);
    }
    case 'cat-paw': {
      return Math.max(
        ellipsoidDome(x, y, 0, 34, 108, 88, 1.05),
        ellipsoidDome(x, y, -86, -54, 36, 36, 0.8),
        ellipsoidDome(x, y, -32, -84, 38, 38, 0.84),
        ellipsoidDome(x, y, 32, -84, 38, 38, 0.84),
        ellipsoidDome(x, y, 86, -54, 36, 36, 0.8)
      );
    }
    case 'bear': {
      return Math.max(
        ellipsoidDome(x, y, 0, -44, 74, 64, 0.96),
        ellipsoidDome(x, y, 0, 44, 88, 78, 1.04),
        ellipsoidDome(x, y, -54, -92, 31, 31, 0.72),
        ellipsoidDome(x, y, 54, -92, 31, 31, 0.72),
        ellipsoidDome(x, y, -78, 14, 32, 26, 0.68),
        ellipsoidDome(x, y, 78, 14, 32, 26, 0.68),
        ellipsoidDome(x, y, -46, 108, 36, 30, 0.7),
        ellipsoidDome(x, y, 46, 108, 36, 30, 0.7)
      );
    }
    case 'star-orb': {
      const t = Math.min(1, Math.max(0, -sdf / 104));
      return Math.sqrt(1 - (1 - t) * (1 - t)) * 1.04;
    }
  }
}

/**
 * Extracts a smooth, evenly-spaced CCW contour polygon by marching radial rays
 * or contour projection from the shape SDF.
 * Wait: for shapes like tanghulu/bear/cat-paw, radial rays from (0,0) work great
 * because all 6 shapes are star-shaped around (0, 6) or (0, 0)!
 * Let's verify: Is every one of our 6 shapes star-shaped around center (0, 10)?
 * - magnum: convex!
 * - tanghulu: center (0, 0), rays hit single outer boundary? Let's check waist at y=-40:
 *   at y=-40, x goes out ~55px; from (0,0) ray angle goes cleanly outward! Wait: at top berry y=-82,
 *   the waist between top and mid is around y=-40, x=52. From (0,0), vector to (-52, -40) has slope 40/52,
 *   vector to (-62, -82) has slope 82/62 (steeper!). So ALL angles are strictly monotonic around (0, 0)!
 * - cat-paw: palm at y=34, toes at (-86,-54), (-32,-84), (32,-84), (86,-54).
 *   Around (0, 8), rays hit each toe cleanly!Wait: toe t1 center (-86,-54), radius 34. From (0,8),
 *   tangent rays to t1 vs palm edge? To be 100% immune to any subtle non-star overhang on ears/toes,
 *   we can use Marching Squares isoline extraction on a fine 128x128 grid and simplify to N evenly-spaced points!
 */
export function extractShapeContour(shape: SquishyShapeKind, targetCount = 72): Vec2[] {
  const minX = -165;
  const maxX = 165;
  const minY = -165;
  const maxY = 165;
  const res = 110;
  const stepX = (maxX - minX) / res;
  const stepY = (maxY - minY) / res;

  // Sample grid
  const field = new Float32Array((res + 1) * (res + 1));
  for (let j = 0; j <= res; j++) {
    const y = minY + j * stepY;
    for (let i = 0; i <= res; i++) {
      const x = minX + i * stepX;
      field[j * (res + 1) + i] = shapeSDF(shape, x, y);
    }
  }

  // Extract zero-crossing segments via Marching Squares
  interface Seg {
    ax: number;
    ay: number;
    bx: number;
    by: number;
  }
  const segs: Seg[] = [];

  const interp = (x1: number, y1: number, v1: number, x2: number, y2: number, v2: number): Vec2 => {
    const t = Math.abs(v1 - v2) < 1e-7 ? 0.5 : v1 / (v1 - v2);
    return { x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t };
  };

  for (let j = 0; j < res; j++) {
    const y0 = minY + j * stepY;
    const y1 = y0 + stepY;
    for (let i = 0; i < res; i++) {
      const x0 = minX + i * stepX;
      const x1 = x0 + stepX;
      const v0 = field[j * (res + 1) + i]; // top-left
      const v1 = field[j * (res + 1) + i + 1]; // top-right
      const v2 = field[(j + 1) * (res + 1) + i + 1]; // bottom-right
      const v3 = field[(j + 1) * (res + 1) + i]; // bottom-left

      const idx =
        (v0 < 0 ? 8 : 0) |
        (v1 < 0 ? 4 : 0) |
        (v2 < 0 ? 2 : 0) |
        (v3 < 0 ? 1 : 0);

      if (idx === 0 || idx === 15) continue;

      const top = () => interp(x0, y0, v0, x1, y0, v1);
      const right = () => interp(x1, y0, v1, x1, y1, v2);
      const bottom = () => interp(x1, y1, v2, x0, y1, v3);
      const left = () => interp(x0, y1, v3, x0, y0, v0);

      const add = (a: Vec2, b: Vec2) => segs.push({ ax: a.x, ay: a.y, bx: b.x, by: b.y });

      // Standard CCW winding around inside (<0)
      switch (idx) {
        case 1: add(left(), bottom()); break;
        case 2: add(bottom(), right()); break;
        case 3: add(left(), right()); break;
        case 4: add(right(), top()); break;
        case 5: add(left(), top()); add(bottom(), right()); break;
        case 6: add(bottom(), top()); break;
        case 7: add(left(), top()); break;
        case 8: add(top(), left()); break;
        case 9: add(top(), bottom()); break;
        case 10: add(top(), right()); add(left(), bottom()); break;
        case 11: add(top(), right()); break;
        case 12: add(right(), left()); break;
        case 13: add(right(), bottom()); break;
        case 14: add(bottom(), left()); break;
      }
    }
  }

  // Chain segments into closed loops, pick longest loop
  const used = new Uint8Array(segs.length);
  const loops: Vec2[][] = [];
  const keyEps = 1e-2;

  for (let start = 0; start < segs.length; start++) {
    if (used[start]) continue;
    used[start] = 1;
    const loop: Vec2[] = [
      { x: segs[start].ax, y: segs[start].ay },
      { x: segs[start].bx, y: segs[start].by },
    ];
    let closed = false;
    while (!closed) {
      const tail = loop[loop.length - 1];
      let found = -1;
      let bestD = keyEps;
      for (let k = 0; k < segs.length; k++) {
        if (used[k]) continue;
        const d = Math.hypot(segs[k].ax - tail.x, segs[k].ay - tail.y);
        if (d < bestD) {
          bestD = d;
          found = k;
        }
      }
      if (found === -1) break;
      used[found] = 1;
      const nextPt = { x: segs[found].bx, y: segs[found].by };
      if (Math.hypot(nextPt.x - loop[0].x, nextPt.y - loop[0].y) < keyEps && loop.length > 4) {
        closed = true;
      } else {
        loop.push(nextPt);
      }
    }
    if (loop.length > 10) loops.push(loop);
  }

  let bestLoop = loops[0] ?? [];
  for (const l of loops) {
    if (l.length > bestLoop.length) bestLoop = l;
  }

  if (bestLoop.length < 3) return [];

  // Resample by arc length to exact targetCount evenly-spaced points
  const cumLen = [0];
  let totalLen = 0;
  for (let i = 0; i < bestLoop.length; i++) {
    const a = bestLoop[i];
    const b = bestLoop[(i + 1) % bestLoop.length];
    totalLen += Math.hypot(b.x - a.x, b.y - a.y);
    cumLen.push(totalLen);
  }

  const resampled: Vec2[] = [];
  let segIdx = 0;
  for (let k = 0; k < targetCount; k++) {
    const targetD = (k / targetCount) * totalLen;
    while (segIdx < bestLoop.length - 1 && cumLen[segIdx + 1] < targetD) {
      segIdx++;
    }
    const segStart = cumLen[segIdx];
    const segEnd = cumLen[segIdx + 1];
    const t = segEnd > segStart ? (targetD - segStart) / (segEnd - segStart) : 0;
    const a = bestLoop[segIdx];
    const b = bestLoop[(segIdx + 1) % bestLoop.length];
    resampled.push({
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
    });
  }

  // Ensure CCW winding (positive signed area in screen Y-down? Wait:
  // in math, standard CCW has positive signedPolygonArea). Normalize to positive signedPolygonArea:
  let signed = 0;
  for (let i = 0; i < resampled.length; i++) {
    const a = resampled[i];
    const b = resampled[(i + 1) % resampled.length];
    signed += a.x * b.y - b.x * a.y;
  }
  if (signed < 0) resampled.reverse();

  return resampled;
}
