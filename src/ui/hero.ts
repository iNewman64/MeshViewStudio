import type { OrbitCamera } from '../render/camera';

const rotations = new WeakMap<SVGSVGElement, string>();

/** Small camera-oriented axis indicator. */
export function renderAxisGizmo(svg: SVGSVGElement, camera: OrbitCamera): void {
  const b = camera.basis();
  const signature = b.right.join(',') + '|' + b.up.join(',');
  if (rotations.get(svg) === signature) return;
  rotations.set(svg, signature);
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
