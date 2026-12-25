/** How the plane of the scales lies in the window. */
export interface View {
  /** Middle of the form in CSS pixels, and how many of them one unit is. */
  x: number;
  y: number;
  unit: number;
  /** Rotation about the axes across, up and towards the viewer. */
  pose: readonly [number, number, number];
}

/** How far away the eye is, in units. */
export const EYE = 5.2;

/** First in the plane, then about the upright and the level axis; by columns. */
export function matrixOf([rx, ry, rz]: View['pose']): number[] {
  const [sx, cx, sy, cy, sz, cz] = [Math.sin(rx), Math.cos(rx), Math.sin(ry), Math.cos(ry), Math.sin(rz), Math.cos(rz)];
  return [
    cy * cz, sx * sy * cz + cx * sz, -cx * sy * cz + sx * sz,
    -cy * sz, -sx * sy * sz + cx * cz, cx * sy * sz + sx * cz,
    sy, -sx * cy, cx * cy,
  ];
}

/** Where a point of the plane is seen in the window. */
export function seenAt({ x, y, unit }: View, m: number[], px: number, py: number): [number, number] {
  const depth = EYE - (m[2] * px + m[5] * py);
  const k = (unit * EYE) / depth;
  return [x + (m[0] * px + m[3] * py) * k, y - (m[1] * px + m[4] * py) * k];
}

/** Which point of the plane lies under a point of the window. */
export function planeAt({ x, y, unit }: View, m: number[], clientX: number, clientY: number): [number, number] {
  const [u, v] = [(clientX - x) / unit, -(clientY - y) / unit];
  const [a, b] = [m[0] + (u * m[2]) / EYE, m[3] + (u * m[5]) / EYE];
  const [c, d] = [m[1] + (v * m[2]) / EYE, m[4] + (v * m[5]) / EYE];
  const det = a * d - b * c || 1e-6;
  return [(u * d - b * v) / det, (a * v - u * c) / det];
}
