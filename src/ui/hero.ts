import type { OrbitCamera } from '../render/camera';

function hexToRgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mixRgb(a: [number, number, number], b: [number, number, number], t: number): [number, number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** Faceted icosahedron hero illustration rendered as vector art. */
export function buildHeroArt(): string {
  const phi = (1 + Math.sqrt(5)) / 2;
  const verts: [number, number, number][] = [
    [-1, phi, 0], [1, phi, 0], [-1, -phi, 0], [1, -phi, 0],
    [0, -1, phi], [0, 1, phi], [0, -1, -phi], [0, 1, -phi],
    [phi, 0, -1], [phi, 0, 1], [-phi, 0, -1], [-phi, 0, 1],
  ];
  const faces = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
    [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
    [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];
  const yaw = 0.52;
  const tilt = 0.33;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  const rotated = verts.map(([x, y, z]) => {
    const x1 = x * cy - y * sy;
    const y1 = x * sy + y * cy;
    const z1 = z;
    return [x1, y1 * ct - z1 * st, y1 * st + z1 * ct] as [number, number, number];
  });
  const scale = 64;
  const project = (v: [number, number, number]): [number, number, number] => {
    const persp = 1 / (1 - v[1] * 0.115);
    return [128 + v[0] * scale * persp, 96 - v[2] * scale * persp, v[1]];
  };
  const light: [number, number, number] = [-0.42, -0.68, 0.6];
  const ll = Math.hypot(light[0], light[1], light[2]);
  const l: [number, number, number] = [light[0] / ll, light[1] / ll, light[2] / ll];
  const darkCol = hexToRgb('#142834');
  const midCol = hexToRgb('#316273');
  const hiCol = hexToRgb('#a6dfdb');
  const rendered = faces
    .map(([a, b, c]) => {
      const va = rotated[a];
      const vb = rotated[b];
      const vc = rotated[c];
      const ab = [vb[0] - va[0], vb[1] - va[1], vb[2] - va[2]];
      const ac = [vc[0] - va[0], vc[1] - va[1], vc[2] - va[2]];
      let nx = ab[1] * ac[2] - ab[2] * ac[1];
      let ny = ab[2] * ac[0] - ab[0] * ac[2];
      let nz = ab[0] * ac[1] - ab[1] * ac[0];
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl;
      ny /= nl;
      nz /= nl;
      const facing = ny < 0 ? ny : -ny;
      const lightAmt = Math.max(0, nx * l[0] + ny * l[1] + nz * l[2]);
      const rim = Math.max(0, nx * 0.35 + nz * 0.5 - ny * 0.15);
      const shade = Math.min(1, 0.18 + lightAmt * 0.72 + rim * 0.22 + facing * 0.1);
      const col = shade < 0.5 ? mixRgb(darkCol, midCol, shade * 2) : mixRgb(midCol, hiCol, (shade - 0.5) * 2);
      const pa = project(va);
      const pb = project(vb);
      const pc = project(vc);
      return {
        depth: (va[1] + vb[1] + vc[1]) / 3,
        svg:
          `<polygon points="${pa[0].toFixed(2)},${pa[1].toFixed(2)} ${pb[0].toFixed(2)},${pb[1].toFixed(2)} ${pc[0].toFixed(2)},${pc[1].toFixed(2)}" ` +
          `fill="rgb(${col.map((v) => Math.round(v)).join(',')})" stroke="#b7ebe5" stroke-opacity=".35" stroke-width=".85" stroke-linejoin="round"/>`,
      };
    })
    .filter((f) => f.depth < 0.42)
    .sort((a, b) => b.depth - a.depth);

  const glow = [
    '<defs>',
    '<radialGradient id="heroGlowGrad" cx="50%" cy="50%" r="50%">',
    '<stop offset="0%" stop-color="#7ad7ce" stop-opacity=".22"/>',
    '<stop offset="55%" stop-color="#4e96a6" stop-opacity=".08"/>',
    '<stop offset="100%" stop-color="#2d536d" stop-opacity="0"/>',
    '</radialGradient>',
    '<linearGradient id="heroTopGrad" x1="0" y1="0" x2="1" y2="1">',
    '<stop offset="0" stop-color="#e9fffb" stop-opacity=".78"/>',
    '<stop offset="1" stop-color="#7ad7ce" stop-opacity="0"/>',
    '</linearGradient>',
    '</defs>',
    '<ellipse cx="128" cy="99" rx="112" ry="90" fill="url(#heroGlowGrad)"/>',
    '<ellipse cx="128" cy="169" rx="78" ry="13" fill="#03090f" opacity=".5"/>',
  ];
  return (
    '<svg viewBox="0 0 256 198" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
    glow.join('') +
    rendered.map((f) => f.svg).join('') +
    '<circle cx="128" cy="96" r="77" fill="none" stroke="#9cd9d7" stroke-opacity=".14" stroke-dasharray="1.5 6"/>' +
    '<path d="M52 157 C88 183 164 183 204 150" fill="none" stroke="#8bd4d0" stroke-opacity=".3" stroke-width="1"/>' +
    '<circle cx="52" cy="157" r="2.2" fill="#a5e8e1"/>' +
    '<circle cx="204" cy="150" r="1.8" fill="#ffb35c" fill-opacity=".9"/>' +
    '</svg>'
  );
}

/** Small camera-oriented axis indicator. */
export function renderAxisGizmo(svg: SVGSVGElement, camera: OrbitCamera): void {
  const b = camera.basis();
  const axes: { label: string; vec: [number, number, number]; color: string; text: string }[] = [
    { label: 'X', vec: [1, 0, 0], color: '#ee837c', text: '#241213' },
    { label: 'Y', vec: [0, 1, 0], color: '#83cc8d', text: '#0c2212' },
    { label: 'Z', vec: [0, 0, 1], color: '#7baff5', text: '#0d1a2a' },
  ];
  const projected = axes.map((axis) => {
    const v = axis.vec;
    const x = v[0] * b.right[0] + v[1] * b.right[1] + v[2] * b.right[2];
    const y = v[0] * b.up[0] + v[1] * b.up[1] + v[2] * b.up[2];
    // Depth toward camera: axes pointing at the viewer are drawn last.
    const toward = -(v[0] * b.forward[0] + v[1] * b.forward[1] + v[2] * b.forward[2]);
    return { ...axis, x, y, toward };
  });
  projected.sort((a, c) => a.toward - c.toward);
  const parts: string[] = ['<circle class="axis-hub" cx="50" cy="50" r="4.2"/>'];
  for (const a of projected) {
    const opacity = 0.62 + 0.38 * Math.max(0, a.toward);
    const tx = 50 + a.x * 32;
    const ty = 50 - a.y * 32;
    parts.push(
      `<line class="axis-line" x1="50" y1="50" x2="${tx.toFixed(2)}" y2="${ty.toFixed(2)}" stroke="${a.color}" stroke-opacity="${opacity.toFixed(2)}"/>`,
      `<circle cx="${tx.toFixed(2)}" cy="${ty.toFixed(2)}" r="7.6" fill="${a.color}" fill-opacity="${opacity.toFixed(2)}"/>`,
      `<text class="axis-tip" x="${tx.toFixed(2)}" y="${(ty + 0.4).toFixed(2)}" fill="${a.text}">${a.label}</text>`,
    );
  }
  svg.innerHTML = parts.join('');
}
