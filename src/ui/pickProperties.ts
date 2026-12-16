import type { PickedInfo } from '../types';
import { formatCoordinate, formatNormal, formatSignedCompact } from '../geometry/format';

// Only numbers and fixed labels enter these rows. File names use textContent.
function row(label: string, value: string) {
  return `<div class="sub-row"><span>${label}</span><code>${value}</code></div>`;
}

function vector(label: string, values: number[], format: (x: number) => string) {
  const parts = values.map((v, i) => `<span><i>${'XYZ'[i]}</i>${format(v)}</span>`).join('');
  return `<div class="sub-row"><span>${label}</span><code class="components">${parts}</code></div>`;
}

export function pickProperties(info: PickedInfo, digits: number) {
  if (info.kind === 'vertex') return row('类型', info.standalonePoint ? '独立点' : '网格顶点');
  if (info.kind === 'face') {
    return row('面积', formatSignedCompact(info.area, 6))
      + vector('法向', info.faceNormal, formatNormal)
      + vector('质心', info.faceCentroid, x => formatCoordinate(x, digits))
      + row('拓扑', `${info.polygonSize} 边形 · 三角片 #${info.triangleIndex + 1}`)
      + row('重心坐标', '<span id="pick-barycentric"></span>');
  }
  const endpoints = row('端点', `v${info.endpoints[0] + 1} — v${info.endpoints[1] + 1}`)
    + row('长度', formatSignedCompact(info.length, 6));
  if (info.kind === 'line') return endpoints;
  const adjacent = info.adjacentFaces;
  const faces = adjacent.slice(0, 4).map(f => `面 #${f.faceIndex + 1}`).join('、');
  return endpoints + row('类型', info.boundary ? '面片边界' : '剖分对角线')
    + row('邻接', `${adjacent.length} 个邻接面片`)
    + (faces ? row('面编号', faces + (adjacent.length > 4 ? '…' : '')) : '');
}
