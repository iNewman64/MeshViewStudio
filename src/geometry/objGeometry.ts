export interface PolygonNormal {
  nx: number;
  ny: number;
  nz: number;
  edgeScale: number;
  weight: number;
  area: number;
  valid: boolean;
}

const INVALID_NORMAL: PolygonNormal = {
  nx: 0,
  ny: 0,
  nz: 1,
  edgeScale: 0,
  weight: 0,
  area: 0,
  valid: false,
};

export function makeNormalScratch(): PolygonNormal {
  return { ...INVALID_NORMAL };
}

/**
 * Area-weighted Newell-style normal. Computations are translated to the first corner and
 * normalized by the polygon extent, which keeps them stable for coordinates far from the
 * origin and for very large / very small models.
 *
 * `verts` is an index array; `offset` and `count` select a polygon.
 */
export function computePolygonNormal(
  positions: Float64Array,
  verts: ArrayLike<number>,
  offset: number,
  count: number,
  out: PolygonNormal = makeNormalScratch(),
): PolygonNormal {
  out.valid = false;
  out.nx = 0;
  out.ny = 0;
  out.nz = 1;
  out.edgeScale = 0;
  out.weight = 0;
  out.area = 0;
  if (count < 3) return out;

  const i0 = verts[offset] * 3;
  const x0 = positions[i0];
  const y0 = positions[i0 + 1];
  const z0 = positions[i0 + 2];
  let scale = 0;
  for (let k = 1; k < count; k++) {
    const i = verts[offset + k] * 3;
    const dx = positions[i] - x0;
    const dy = positions[i + 1] - y0;
    const dz = positions[i + 2] - z0;
    const a = Math.abs(dx);
    const b = Math.abs(dy);
    const c = Math.abs(dz);
    if (a > scale) scale = a;
    if (b > scale) scale = b;
    if (c > scale) scale = c;
  }
  if (!(scale > 0) || !Number.isFinite(scale)) return out;
  out.edgeScale = scale;
  const inv = 1 / scale;
  let nx = 0;
  let ny = 0;
  let nz = 0;
  // Sum of cross(p_i - p0, p_{i+1} - p0) is twice the vector area.
  const jFirst = verts[offset + 1] * 3;
  let ax = (positions[jFirst] - x0) * inv;
  let ay = (positions[jFirst + 1] - y0) * inv;
  let az = (positions[jFirst + 2] - z0) * inv;
  for (let k = 2; k < count; k++) {
    const i = verts[offset + k] * 3;
    const bx = (positions[i] - x0) * inv;
    const by = (positions[i + 1] - y0) * inv;
    const bz = (positions[i + 2] - z0) * inv;
    nx += ay * bz - az * by;
    ny += az * bx - ax * bz;
    nz += ax * by - ay * bx;
    ax = bx;
    ay = by;
    az = bz;
  }
  const len = Math.hypot(nx, ny, nz);
  if (!(len > 1e-15) || !Number.isFinite(len)) return out;
  out.nx = nx / len;
  out.ny = ny / len;
  out.nz = nz / len;
  const s2 = scale * scale;
  if (Number.isFinite(s2) && s2 > 0) {
    out.area = 0.5 * len * s2;
    out.weight = out.area;
  } else {
    // Avoid overflow / underflow for astronomically scaled coordinates. The scaled weight
    // remains proportional to the edge length and is sufficient to average normals.
    out.area = 0.5 * len * s2;
    out.weight = len * scale;
  }
  if (!(out.weight > 0) || !Number.isFinite(out.weight)) {
    out.weight = len * scale;
  }
  out.valid = Number.isFinite(out.nx) && Number.isFinite(out.ny) && Number.isFinite(out.nz);
  return out;
}
