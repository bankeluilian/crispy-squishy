export interface Vec2 {
  x: number;
  y: number;
}

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function polygonArea(pts: Vec2[]): number {
  let sum = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) * 0.5;
}

export function signedPolygonArea(pts: Vec2[]): number {
  let sum = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum * 0.5;
}

export function polygonCentroid(pts: Vec2[]): Vec2 {
  const n = pts.length;
  if (n === 0) return { x: 0, y: 0 };
  let signedArea = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i++) {
    const p0 = pts[i];
    const p1 = pts[(i + 1) % n];
    const cross = p0.x * p1.y - p1.x * p0.y;
    signedArea += cross;
    cx += (p0.x + p1.x) * cross;
    cy += (p0.y + p1.y) * cross;
  }
  signedArea *= 0.5;
  if (Math.abs(signedArea) < 1e-5) {
    let sx = 0;
    let sy = 0;
    for (const p of pts) {
      sx += p.x;
      sy += p.y;
    }
    return { x: sx / n, y: sy / n };
  }
  return {
    x: cx / (6 * signedArea),
    y: cy / (6 * signedArea),
  };
}

export function pointInPolygon(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > p.y !== yj > p.y &&
      p.x < ((xj - xi) * (p.y - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Clips a subject polygon (may be non-convex) against a convex polygon
 * assumed to be ordered counter-clockwise (or normalized to CCW).
 */
export function clipPolygonByConvex(subject: Vec2[], convexClip: Vec2[]): Vec2[] {
  if (subject.length < 3 || convexClip.length < 3) return [];
  const clip =
    signedPolygonArea(convexClip) >= 0 ? convexClip : [...convexClip].reverse();
  let output = subject;

  for (let i = 0; i < clip.length; i++) {
    const edgeA = clip[i];
    const edgeB = clip[(i + 1) % clip.length];
    const input = output;
    output = [];
    if (input.length === 0) break;

    const isInside = (p: Vec2) =>
      (edgeB.x - edgeA.x) * (p.y - edgeA.y) - (edgeB.y - edgeA.y) * (p.x - edgeA.x) >=
      -1e-6;

    const intersect = (p1: Vec2, p2: Vec2): Vec2 => {
      const dx1 = p2.x - p1.x;
      const dy1 = p2.y - p1.y;
      const dx2 = edgeB.x - edgeA.x;
      const dy2 = edgeB.y - edgeA.y;
      const denom = dx1 * dy2 - dy1 * dx2;
      if (Math.abs(denom) < 1e-9) return { x: p1.x, y: p1.y };
      const t = ((edgeA.x - p1.x) * dy2 - (edgeA.y - p1.y) * dx2) / denom;
      return {
        x: p1.x + clamp(t, 0, 1) * dx1,
        y: p1.y + clamp(t, 0, 1) * dy1,
      };
    };

    let prev = input[input.length - 1];
    let prevInside = isInside(prev);
    for (const curr of input) {
      const currInside = isInside(curr);
      if (currInside) {
        if (!prevInside) output.push(intersect(prev, curr));
        output.push(curr);
      } else if (prevInside) {
        output.push(intersect(prev, curr));
      }
      prev = curr;
      prevInside = currInside;
    }
  }

  // Deduplicate near-identical consecutive points
  const cleaned: Vec2[] = [];
  for (const p of output) {
    const last = cleaned[cleaned.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 0.35) {
      cleaned.push(p);
    }
  }
  if (
    cleaned.length > 2 &&
    Math.hypot(cleaned[0].x - cleaned[cleaned.length - 1].x, cleaned[0].y - cleaned[cleaned.length - 1].y) <
      0.35
  ) {
    cleaned.pop();
  }
  return cleaned;
}

/**
 * Clips a subject polygon against a single half-plane: dot(n, p) <= offset.
 */
export function clipPolygonByHalfPlane(
  subject: Vec2[],
  nx: number,
  ny: number,
  offset: number
): Vec2[] {
  if (subject.length < 3) return [];
  const out: Vec2[] = [];
  const val = (p: Vec2) => nx * p.x + ny * p.y - offset;

  let prev = subject[subject.length - 1];
  let prevVal = val(prev);

  for (const curr of subject) {
    const currVal = val(curr);
    const prevIn = prevVal <= 1e-6;
    const currIn = currVal <= 1e-6;

    if (currIn) {
      if (!prevIn) {
        const t = prevVal / (prevVal - currVal + 1e-12);
        out.push({
          x: prev.x + (curr.x - prev.x) * t,
          y: prev.y + (curr.y - prev.y) * t,
        });
      }
      out.push(curr);
    } else if (prevIn) {
      const t = prevVal / (prevVal - currVal + 1e-12);
      out.push({
        x: prev.x + (curr.x - prev.x) * t,
        y: prev.y + (curr.y - prev.y) * t,
      });
    }
    prev = curr;
    prevVal = currVal;
  }

  return out;
}

/**
 * Traces a smooth closed Catmull-Rom path onto a Canvas2D context.
 */
export function traceSmoothClosedPath(ctx: CanvasRenderingContext2D, pts: Vec2[]): void {
  const n = pts.length;
  if (n < 3) return;
  ctx.beginPath();
  const tension = 0.5;
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const p3 = pts[(i + 2) % n];
    const cp1x = p1.x + ((p2.x - p0.x) * tension) / 3;
    const cp1y = p1.y + ((p2.y - p0.y) * tension) / 3;
    const cp2x = p2.x - ((p3.x - p1.x) * tension) / 3;
    const cp2y = p2.y - ((p3.y - p1.y) * tension) / 3;
    ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2.x, p2.y);
  }
  ctx.closePath();
}
