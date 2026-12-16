import './styles.css';
import type {
  ColorPreset,
  DesktopBridge,
  FacePick,
  LinePick,
  MeshBuffers,
  PickMode,
  PickedInfo,
  RenderStyle,
  SceneModel,
  VertexPick,
  EdgePick,
  EdgeTopologyData,
  BVHData,
} from './types';
import {
  formatBytes,
  formatCoordinate,
  formatCount,
  formatCountCompact,
  formatDuration,
  formatNormal,
  formatSignedCompact,
  relativeLuminance,
  safeFileName,
} from './geometry/format';
import { OrbitCamera, type ViewPreset } from './render/camera';
import { MeshRenderer, type RenderSettings, type RenderStats, type SelectionOverlay } from './render/renderer';
import { ScenePicker } from './interaction/picker';
import { icon } from './ui/icons';
import { renderAxisGizmo } from './ui/hero';
import { buildMenus, MenuController, type MenuEntry, type MenuState } from './ui/menus';

// ───────────────────────────── Constants ─────────────────────────────

const MODEL_COLORS: ColorPreset[] = [
  { name: '陶土', hex: '#d4ad7a' },
  { name: '青瓷', hex: '#66bdb2' },
  { name: '钢蓝', hex: '#82a2c6' },
  { name: '紫晶', hex: '#a993d9' },
  { name: '琥珀', hex: '#df9b4e' },
  { name: '珊瑚', hex: '#d67f6f' },
  { name: '雾白', hex: '#c7cfd8' },
];

const BG_COLORS: ColorPreset[] = [
  { name: '石墨', hex: '#171d27' },
  { name: '深夜', hex: '#0b0f15' },
  { name: '岩蓝', hex: '#222f3f' },
  { name: '暮灰', hex: '#333b46' },
  { name: '纸白', hex: '#e9e6df' },
  { name: '暖沙', hex: '#d8cfbd' },
];

const COLOR_CARDS = [
  '#ffffff', '#c7cfd8', '#8f9aa8', '#5a6674', '#2e3946', '#000000',
  '#ef5d5d', '#f08a42', '#f1cc4c', '#8bcf61', '#41c59f', '#3fc3dc',
  '#4c7fe0', '#7a5edb', '#b563da', '#e65d9f', '#a97245', '#6c4e3b',
];

const STYLE_LABELS: Record<RenderStyle, string> = {
  flat: '渲染样式',
  wireframe: '线框样式',
  smooth: '光滑样式',
};

const PICK_LABELS: Record<PickMode, string> = {
  auto: '智能拾取',
  vertex: '顶点拾取',
  face: '面片拾取',
  line: '网格边 / 线段拾取',
};

const DIGIT_STEPS = [4, 6, 8, 10, 12];
const PREFS_KEY = 'meshview.prefs.v1';
const RECENT_KEY = 'meshview.recent.v1';

const SECONDARY_PANE_HTML = [
  '<canvas class="viewport-canvas" tabindex="0" aria-label="三维模型视图 2"></canvas>',
  '<div class="vp-top-left">',
  '  <div class="vp-chip"><span class="live-dot"></span><span class="vp-view-label" data-view-label>视图 2 · 透视</span></div>',
  '  <div class="vp-crumb">场景 / 未命名工程</div>',
  '</div>',
  '<div class="vp-top-right">',
  '  <div class="axis-card"><svg class="axis-gizmo" viewBox="0 0 100 100" aria-label="方向指示器"></svg></div>',
  '  <div class="view-presets" role="group" aria-label="预设视角">',
  '    <button type="button" data-preset="front">前</button><button type="button" data-preset="right">右</button>',
  '    <button type="button" data-preset="top">顶</button><button type="button" data-preset="iso" title="等轴测视图">等轴测</button>',
  '  </div>',
  '</div>',
  '<div class="vp-bottom-right"><div class="vp-stats-chip" hidden></div></div>',
  '<div class="vp-marker hover" hidden></div>',
  '<div class="vp-marker locked" hidden><span class="locked-ring"></span><span class="locked-label"></span></div>',
].join('');

interface RecentItem {
  path: string;
  name: string;
  size: number;
  when: number;
}

interface LoadState {
  requestId: number;
  name: string;
  size: number;
  progress: number;
  status: string;
  startedAt: number;
  elapsed: number;
}

interface LoadJob {
  requestId: number;
  worker: Worker;
  abort: () => void;
}

interface LoadBufferOptions {
  name: string;
  path: string;
  size?: number;
  buffer: ArrayBuffer;
}

interface DragState {
  mode: 'orbit' | 'pan';
  button: number;
  pointerId: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  moved: boolean;
  paneIndex: number;
}

interface ViewPane {
  index: number;
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  renderer: MeshRenderer;
  camera: OrbitCamera;
  picker: ScenePicker;
  lastStats: RenderStats | null;
  axis: SVGSVGElement;
  crumb: HTMLElement;
  viewLabel: HTMLElement;
  statsChip: HTMLElement;
  markerHover: HTMLElement;
  markerLocked: HTMLElement;
  markerLabel: HTMLElement;
  presets: HTMLElement;
  display: PaneDisplay;
}

interface DisplaySettings {
  style: RenderStyle;
  wireOverlay: boolean;
  showGrid: boolean;
  backlight: boolean;
  backgroundColor: string;
  pointSize: number;
}

interface PaneDisplay extends DisplaySettings {
  hidden: Set<string>;
  colors: Map<string, string>;
}

interface ColorPickerState {
  target: 'model' | 'background';
  original: string;
  hsv: { h: number; s: number; v: number };
}

interface AppState {
  pickMode: PickMode;
  digits: number;
  leftOpen: boolean;
  rightOpen: boolean;
  models: SceneModel[];
  activeId: string | null;
  locked: PickedInfo | null;
  hover: PickedInfo | null;
  pointerInside: boolean;
  pointer: [number, number];
  loading: LoadState | null;
  recent: RecentItem[];
  viewSplit: 'none' | 'h' | 'v';
  projectName: string;
  workspaceTreeOpen: boolean;
  projectTreeOpen: boolean;
}

// ───────────────────────────── Small helpers ─────────────────────────────

function $<T extends Element = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`界面元素缺失: #${id}`);
  return el as unknown as T;
}

function escapeHtml(text: string): string {
  return String(text).replace(/[&<>"]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;'));
}

function escapeAttr(text: string): string {
  return escapeHtml(text).replace(/'/g, '&#39;');
}

function hex6(value: unknown, fallback: string): string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value.toLowerCase() : fallback;
}

function plainCoordinate(value: number, digits: number): string {
  return formatCoordinate(value, digits).replace(/−/g, '-');
}

function fixedCoordinate(value: number, digits: number): string {
  if (!Number.isFinite(value)) return String(value);
  if (Object.is(value, -0)) value = 0;
  return plainCoordinate(value, digits);
}

function normalizeHex(value: string | null | undefined): string {
  return String(value ?? '').trim().toLowerCase();
}

function rgbFromHex(hex: string): { r: number; g: number; b: number } {
  const clean = hex6(hex, '#000000').slice(1);
  return { r: parseInt(clean.slice(0, 2), 16), g: parseInt(clean.slice(2, 4), 16), b: parseInt(clean.slice(4, 6), 16) };
}

function hexFromRgb(r: number, g: number, b: number): string {
  const part = (value: number): string => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`;
}

function rgbToHsv(r: number, g: number, b: number): { h: number; s: number; v: number } {
  const rr = r / 255;
  const gg = g / 255;
  const bb = b / 255;
  const max = Math.max(rr, gg, bb);
  const min = Math.min(rr, gg, bb);
  const delta = max - min;
  let h = 0;
  if (delta > 1e-12) {
    if (max === rr) h = ((gg - bb) / delta) % 6;
    else if (max === gg) h = (bb - rr) / delta + 2;
    else h = (rr - gg) / delta + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : delta / max, v: max };
}

function hsvToRgb(h: number, s: number, v: number): { r: number; g: number; b: number } {
  const hh = ((h % 360) + 360) % 360;
  const c = v * s;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = v - c;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hh < 60) { r = c; g = x; }
  else if (hh < 120) { r = x; g = c; }
  else if (hh < 180) { g = c; b = x; }
  else if (hh < 240) { g = x; b = c; }
  else if (hh < 300) { r = x; b = c; }
  else { r = c; b = x; }
  return { r: Math.round((r + m) * 255), g: Math.round((g + m) * 255), b: Math.round((b + m) * 255) };
}

function pickIdentity(info: PickedInfo | null): string {
  if (!info) return '';
  if (info.kind === 'face') return `${info.modelId}|face|${info.triangleIndex}`;
  if (info.kind === 'vertex') return `${info.modelId}|vertex|${info.vertexIndex}`;
  if (info.kind === 'edge') return `${info.modelId}|edge|${info.edgeIndex}`;
  return `${info.modelId}|line|${info.segmentIndex}`;
}

function polygonKey(info: PickedInfo | null): string {
  if (!info) return '';
  if (info.kind === 'face') return `${info.modelId}|face|${info.faceIndex}`;
  return pickIdentity(info);
}

function samePoint(a: readonly number[], b: readonly number[]): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

function kindLabel(info: PickedInfo): string {
  if (info.kind === 'face') return '面片';
  if (info.kind === 'line') return '线段';
  if (info.kind === 'edge') return '网格边';
  return info.standalonePoint ? '点元' : '顶点';
}

function indexLabel(info: PickedInfo): string {
  if (info.kind === 'face') return `#${info.faceIndex + 1}`;
  if (info.kind === 'line') return `#${info.segmentIndex + 1}`;
  if (info.kind === 'edge') return `#${info.edgeIndex + 1}`;
  return `#${info.vertexIndex + 1}`;
}

function shortKind(info: PickedInfo): string {
  return `${kindLabel(info)} ${indexLabel(info)}`;
}

function meshSummary(stats: MeshBuffers['stats']): string {
  if (stats.triangles > 0) return `${formatCount(stats.triangles)} 三角面`;
  if (stats.lineSegments > 0) return `${formatCount(stats.lineSegments)} 线段`;
  if (stats.points > 0) return `${formatCount(stats.points)} 点元`;
  return '空几何';
}

function bufferToTransferable(data: Uint8Array | ArrayBuffer): ArrayBuffer {
  if (data instanceof ArrayBuffer) return data;
  if (data.byteOffset === 0 && data.byteLength === data.buffer.byteLength) return data.buffer as ArrayBuffer;
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
}

function halfExtent(lo: number, hi: number): number {
  const direct = (hi - lo) * 0.5;
  if (Number.isFinite(direct)) return direct;
  return hi * 0.5 - lo * 0.5;
}

function safeDifference(hi: number, lo: number): number {
  const direct = hi - lo;
  if (Number.isFinite(direct)) return direct;
  return hi * 0.5 - lo * 0.5;
}

function timeAgo(when: number): string {
  const sec = Math.max(0, Math.floor((Date.now() - when) / 1000));
  if (sec < 60) return '刚刚';
  if (sec < 3600) return `${Math.floor(sec / 60)} 分钟前`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} 小时前`;
  if (sec < 86400 * 30) return `${Math.floor(sec / 86400)} 天前`;
  return new Date(when).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
}

// ───────────────────────────── Application ─────────────────────────────

class MeshViewApp {
  private readonly bridge: DesktopBridge | undefined = window.meshview;
  private readonly panes: ViewPane[] = [];
  private activePaneIndex = 0;
  private menus: MenuController | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private readonly displayPrefs: DisplaySettings = {
    style: 'smooth',
    wireOverlay: false,
    showGrid: true,
    backlight: true,
    backgroundColor: BG_COLORS[0].hex,
    pointSize: 5.5,
  };

  private readonly state: AppState = {
    pickMode: 'auto',
    digits: 10,
    leftOpen: true,
    rightOpen: true,
    models: [],
    activeId: null,
    locked: null,
    hover: null,
    pointerInside: false,
    pointer: [0, 0],
    loading: null,
    recent: [],
    viewSplit: 'none',
    projectName: '未命名工程',
    workspaceTreeOpen: true,
    projectTreeOpen: true,
  };

  private readonly expanded = new Set<string>();
  private drag: DragState | null = null;
  private currentJob: LoadJob | null = null;
  private requestSeq = 0;
  private bvhRequestSeq = 0;
  private modelSeq = 0;
  private renderRaf = 0;
  private hoverRaf = 0;
  private hoverTimer = 0;
  private lastStats: RenderStats | null = null;
  private readonly bvhBuilding = new Set<string>();
  private readonly bvhWorkers = new Map<string, Worker>();
  private readonly bvhNodes = new Map<string, number>();
  private readonly bvhData = new Map<string, BVHData>();
  private readonly edgeWorkers = new Map<string, Worker>();
  private readonly edgeData = new Map<string, EdgeTopologyData>();
  private edgeRequestSeq = 0;
  private readonly pendingHoverTimer = { value: 0 };
  private dropDepth = 0;
  private lastDetailsKey = '';
  private fatalShown = false;
  private bvhPending = false;
  private pointerDownOnCanvas = false;
  private pendingNewProjectSelection = false;
  private lastMiddleClick: { time: number; x: number; y: number; paneIndex: number } | null = null;
  private colorPicker: ColorPickerState | null = null;
  private colorPickerReturnFocus: HTMLElement | null = null;
  private colorPickerDragging = false;
  private readonly startupTiming: Record<string, number> = {};

  private get view(): ViewPane {
    const pane = this.panes[this.activePaneIndex];
    if (!pane) throw new Error('视口尚未初始化');
    return pane;
  }

  private get camera(): OrbitCamera {
    return this.view.camera;
  }

  private get picker(): ScenePicker {
    return this.view.picker;
  }

  private get renderer(): MeshRenderer | null {
    return this.panes[this.activePaneIndex]?.renderer ?? null;
  }

  private get display(): PaneDisplay {
    const pane = this.panes[this.activePaneIndex];
    if (pane) return pane.display;
    return { ...this.displayPrefs, hidden: new Set<string>(), colors: new Map<string, string>() };
  }

  private newDisplay(base?: PaneDisplay): PaneDisplay {
    const src = base ?? this.displayPrefs;
    return {
      style: src.style,
      wireOverlay: src.wireOverlay,
      showGrid: src.showGrid,
      backlight: src.backlight,
      backgroundColor: src.backgroundColor,
      pointSize: src.pointSize,
      hidden: base ? new Set(base.hidden) : new Set(),
      colors: base ? new Map(base.colors) : new Map(),
    };
  }

  private isModelVisible(model: SceneModel, pane: ViewPane = this.view): boolean {
    return !pane.display.hidden.has(model.id);
  }

  private modelColor(model: SceneModel, pane: ViewPane = this.view): string {
    return pane.display.colors.get(model.id) ?? model.color;
  }

  private paneHasVisible(pane?: ViewPane): boolean {
    const target = pane ?? this.panes[this.activePaneIndex];
    if (!target) return false;
    return this.state.models.some((m) => this.isModelVisible(m, target));
  }

  /** Renderer/picker receive shallow scene-model views carrying this pane's visibility/color.
   *  All models stay in the list so one renderer's GPU buffers / scene unit are not torn
   *  down and rebuilt merely because a model is hidden in another viewport. */
  private paneModels(pane: ViewPane): SceneModel[] {
    return this.state.models.map((model) => {
      const visible = this.isModelVisible(model, pane);
      const color = this.modelColor(model, pane);
      return model.visible === visible && model.color === color ? model : { ...model, visible, color };
    });
  }

  async start(): Promise<void> {
    const timing = this.startupTiming;
    timing.start = performance.now();
    this.initStaticIcons();
    this.loadPrefs();
    this.loadRecent();
    this.applyPanelState();
    this.initSwatches();
    timing.iconsPrefsSwatches = performance.now();
    this.bindUi();
    this.menus = new MenuController($('menubar'), () => buildMenus(this.menuState()), (action) => {
      void this.runAction(action);
    });
    timing.uiBound = performance.now();
    this.syncAllUi();
    this.handleResize();
    timing.prePaintUiReady = performance.now();
    window.addEventListener('resize', () => this.handleResize());
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.handleResize());
      this.resizeObserver.observe($('viewport-wrap'));
    }
    // Let the static workspace paint before creating the WebGL context, compiling shaders
    // and uploading the default grid. On this class of GPU/driver that synchronous setup
    // costs ~1 s; yielding here gets the window on screen roughly that much sooner.
    await this.yieldForFirstPaint();
    timing.afterPaintYield = performance.now();
    this.setupRenderer();
    timing.rendererReady = performance.now();
    this.syncAllUi();
    this.handleResize();
    timing.uiReady = performance.now();

    if (this.bridge) {
      try {
        const launchFiles = await this.bridge.getLaunchFiles();
        timing.launchFileQueried = performance.now();
        for (const launch of launchFiles) {
          if (launch) await this.openPath(launch);
        }
      } catch (err) {
        this.showToast(`读取启动文件失败：${this.errorMessage(err)}`, 'error');
      }
    }

    // A tiny diagnostic surface for automated UI verification and power users.
    window.__meshview = {
      getState: () => ({
        models: this.state.models.map((m) => ({
          id: m.id,
          name: m.name,
          triangles: m.mesh.stats.triangles,
          vertices: m.mesh.stats.vertices,
          loadMs: m.loadMs,
          parseMs: m.mesh.stats.parseMs,
        })),
        style: this.display.style,
        backgroundColor: this.display.backgroundColor,
        wireOverlay: this.display.wireOverlay,
        showGrid: this.display.showGrid,
        backlight: this.display.backlight,
        pickMode: this.state.pickMode,
        digits: this.state.digits,
        locked: this.state.locked,
        hover: this.state.hover,
        pointer: [...this.state.pointer],
        pointerInside: this.state.pointerInside,
        loading: this.state.loading,
        lastStats: this.lastStats,
        viewSplit: this.state.viewSplit,
        activePane: this.activePaneIndex,
        paneCount: this.panes.length,
        bvhBuilding: this.bvhBuilding.size,
        edgeBuilding: this.edgeWorkers.size,
        projectName: this.state.projectName,
        workspaceTreeOpen: this.state.workspaceTreeOpen,
        projectTreeOpen: this.state.projectTreeOpen,
        orthographic: this.camera.projection === 'orthographic',
        visibleModelIds: this.state.models.filter((m) => this.isModelVisible(m, this.view)).map((m) => m.id),
        paneDisplays: this.panes.map((pane) => ({
          index: pane.index,
          style: pane.display.style,
          wireOverlay: pane.display.wireOverlay,
          showGrid: pane.display.showGrid,
          backlight: pane.display.backlight,
          backgroundColor: pane.display.backgroundColor,
          hidden: [...pane.display.hidden],
          colors: Object.fromEntries(pane.display.colors),
          orthographic: pane.camera.projection === 'orthographic',
        })),
        paneStats: this.panes.map((pane) =>
          pane.lastStats
            ? {
                triangles: pane.lastStats.triangles,
                lines: pane.lastStats.lines,
                points: pane.lastStats.points,
                drawCalls: pane.lastStats.drawCalls,
                renderMs: pane.lastStats.renderMs,
              }
            : null,
        ),
      }),
      getDebug: () => {
        const m = this.state.models[0];
        return {
          camera: {
            target: [...this.camera.target],
            distance: this.camera.distance,
            yaw: this.camera.yaw,
            pitch: this.camera.pitch,
            near: this.camera.near,
            far: this.camera.far,
            aspect: this.camera.aspect,
            fovY: this.camera.fovY,
            minDistance: this.camera.minDistance,
            maxDistance: this.camera.maxDistance,
            sceneCenter: [...this.camera.sceneCenter],
            sceneRadius: this.camera.sceneRadius,
            projection: this.camera.projection,
          },
          cameras: this.panes.map((pane) => ({
            index: pane.index,
            target: [...pane.camera.target],
            distance: pane.camera.distance,
            yaw: pane.camera.yaw,
            pitch: pane.camera.pitch,
            width: pane.renderer.viewportWidth,
            height: pane.renderer.viewportHeight,
            projection: pane.camera.projection,
          })),
          unit: this.renderer?.sceneUnit,
          center: m ? [...m.mesh.center] : null,
          radius: m?.mesh.radius,
          firstPos: m ? Array.from(m.mesh.positions.slice(0, 6)) : null,
          firstIdx: m ? Array.from(m.mesh.triangleIndices.slice(0, 6)) : null,
          proj: this.renderer ? Array.from(this.camera.projectionMatrix(new Float32Array(16), this.renderer.sceneUnit)) : null,
          renderer: this.renderer?.getRendererInfo() ?? null,
          rendererInit: this.renderer?.initTiming ?? null,
        };
      },
      pickAtLocal: (x: number, y: number, paneIndex = this.activePaneIndex) => {
        const pane = this.panes[paneIndex];
        return pane ? this.pickAt(x, y, pane) : null;
      },
      projectPoint: (p: [number, number, number], paneIndex = this.activePaneIndex) => {
        const pane = this.panes[paneIndex];
        return pane ? pane.camera.project(p, pane.renderer.viewportWidth, pane.renderer.viewportHeight) : null;
      },
      getStartupTiming: () => {
        const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
        return {
          ...this.startupTiming,
          now: performance.now(),
          domContentLoaded: nav?.domContentLoadedEventEnd ?? -1,
          loadEventEnd: nav?.loadEventEnd ?? -1,
          responseEnd: nav?.responseEnd ?? -1,
        };
      },
    };
    if (window.opener) {
      window.addEventListener('message', (event) => {
        if (event.source !== window.opener || event.origin !== location.origin) return;
        const data = event.data as { type?: string; files?: File[] } | null;
        if (data?.type === 'meshview:load-new-project-files' && Array.isArray(data.files)) {
          const files = data.files.filter((file): file is File => file instanceof File);
          if (files.length > 0) void this.loadBrowserFiles(files);
        }
      });
      try {
        window.opener.postMessage({ type: 'meshview:new-project-ready' }, location.origin);
      } catch {
        /* opener closed or cross-origin */
      }
    }
  }

  private yieldForFirstPaint(): Promise<void> {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        resolve();
      };
      // Hidden BrowserWindows may throttle rAF; the timer is a bounded fallback so startup
      // can never stall on a frame callback.
      requestAnimationFrame(() => setTimeout(finish, 0));
      window.setTimeout(finish, 90);
    });
  }

  // ───────────────────────────── Setup ─────────────────────────────

  private initStaticIcons(): void {
    const sizeFor = (el: HTMLElement): number => {
      if (el.classList.contains('loading-spin')) return 19;
      if (el.classList.contains('tree-empty-ico')) return 20;
      if (el.classList.contains('pick-empty-ico')) return 18;
      if (el.classList.contains('drop-ico')) return 36;
      if (el.classList.contains('inspector-footnote')) return 14;
      return 16;
    };
    document.querySelectorAll<HTMLElement>('[data-icon]').forEach((el) => {
      const name = el.dataset.icon;
      if (name) el.innerHTML = icon(name, sizeFor(el));
    });
    $('btn-add-sidebar').innerHTML = icon('plus', 17);
    $('btn-about-top').innerHTML = icon('info', 15);
    $('modal-close').innerHTML = icon('close', 15);
  }

  private loadPrefs(): void {
    try {
      const raw = localStorage.getItem(PREFS_KEY);
      if (!raw) return;
      const p = JSON.parse(raw) as Record<string, unknown>;
      if (p.style === 'flat' || p.style === 'wireframe' || p.style === 'smooth') this.displayPrefs.style = p.style;
      if (typeof p.wireOverlay === 'boolean') this.displayPrefs.wireOverlay = p.wireOverlay;
      if (typeof p.showGrid === 'boolean') this.displayPrefs.showGrid = p.showGrid;
      if (typeof p.backlight === 'boolean') this.displayPrefs.backlight = p.backlight;
      if (typeof p.backgroundColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(p.backgroundColor)) {
        this.displayPrefs.backgroundColor = p.backgroundColor.toLowerCase();
      }
      if (p.pickMode === 'auto' || p.pickMode === 'vertex' || p.pickMode === 'face' || p.pickMode === 'line') {
        this.state.pickMode = p.pickMode;
      }
      if (typeof p.digits === 'number' && DIGIT_STEPS.includes(p.digits)) this.state.digits = p.digits;
      if (typeof p.leftOpen === 'boolean') this.state.leftOpen = p.leftOpen;
      if (typeof p.rightOpen === 'boolean') this.state.rightOpen = p.rightOpen;
      if (typeof p.workspaceTreeOpen === 'boolean') this.state.workspaceTreeOpen = p.workspaceTreeOpen;
      if (typeof p.projectTreeOpen === 'boolean') this.state.projectTreeOpen = p.projectTreeOpen;
    } catch {
      /* a corrupt preference blob falls back to defaults */
    }
  }

  private savePrefs(): void {
    try {
      const s = this.state;
      const d = this.panes[this.activePaneIndex]?.display ?? this.displayPrefs;
      localStorage.setItem(
        PREFS_KEY,
        JSON.stringify({
          style: d.style,
          wireOverlay: d.wireOverlay,
          showGrid: d.showGrid,
          backlight: d.backlight,
          backgroundColor: d.backgroundColor,
          pickMode: s.pickMode,
          digits: s.digits,
          leftOpen: s.leftOpen,
          rightOpen: s.rightOpen,
          workspaceTreeOpen: s.workspaceTreeOpen,
          projectTreeOpen: s.projectTreeOpen,
        }),
      );
    } catch {
      /* localStorage can be unavailable in hardened environments */
    }
  }

  private loadRecent(): void {
    try {
      const raw = localStorage.getItem(RECENT_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return;
      this.state.recent = parsed
        .filter((r): r is RecentItem => {
          if (!r || typeof r !== 'object') return false;
          const x = r as Record<string, unknown>;
          return typeof x.path === 'string' && typeof x.name === 'string' && typeof x.when === 'number';
        })
        .slice(0, 8)
        .map((r) => ({ path: r.path, name: r.name, size: Number(r.size) || 0, when: r.when }));
    } catch {
      this.state.recent = [];
    }
  }

  private saveRecent(): void {
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(this.state.recent));
    } catch {
      /* ignore */
    }
  }

  private applyPanelState(): void {
    const ws = $('workspace');
    ws.classList.toggle('hide-left', !this.state.leftOpen);
    ws.classList.toggle('hide-right', !this.state.rightOpen);
    $('btn-left').classList.toggle('active', this.state.leftOpen);
    $('btn-right').classList.toggle('active', this.state.rightOpen);
    $('btn-left').setAttribute('aria-pressed', String(this.state.leftOpen));
    $('btn-right').setAttribute('aria-pressed', String(this.state.rightOpen));
    this.syncProjectChrome();
  }

  private syncProjectChrome(): void {
    $('project-name').textContent = this.state.projectName;
    $('left-panel').classList.toggle('workspace-collapsed', !this.state.workspaceTreeOpen);
    $('tree-shell').classList.toggle('project-collapsed', !this.state.projectTreeOpen);
    $('btn-workspace-toggle').setAttribute('aria-expanded', String(this.state.workspaceTreeOpen));
    $('btn-project-toggle').setAttribute('aria-expanded', String(this.state.projectTreeOpen));
  }

  private toggleWorkspaceTree(): void {
    this.state.workspaceTreeOpen = !this.state.workspaceTreeOpen;
    this.savePrefs();
    this.syncProjectChrome();
  }

  private toggleProjectTree(): void {
    this.state.projectTreeOpen = !this.state.projectTreeOpen;
    this.savePrefs();
    this.syncProjectChrome();
  }

  private beginRenameProject(): void {
    const span = $('project-name');
    const input = $<HTMLInputElement>('project-name-input');
    if (!input.hidden) {
      input.focus();
      input.select();
      return;
    }
    input.value = this.state.projectName;
    span.hidden = true;
    input.hidden = false;
    input.focus();
    input.select();
  }

  private finishRenameProject(commit: boolean): void {
    const span = $('project-name');
    const input = $<HTMLInputElement>('project-name-input');
    if (input.hidden) return;
    const next = input.value.trim().replace(/\s+/g, ' ').slice(0, 80);
    input.hidden = true;
    span.hidden = false;
    if (commit && next && next !== this.state.projectName) {
      this.state.projectName = next;
      this.updateSceneHeader();
      this.syncProjectChrome();
    }
  }

  private setupRenderer(): void {
    document.documentElement.classList.toggle('is-desktop', Boolean(this.bridge?.isDesktop));
    try {
      const canvas = $<HTMLCanvasElement>('viewport');
      const renderer = new MeshRenderer(canvas);
      const pane = this.makePane(0, $('pane-primary'), canvas, renderer);
      this.panes.push(pane);
      this.activePaneIndex = 0;
      this.bindPaneInput(pane);
      this.resizePaneToDom(pane);
      pane.camera.resetView([0, 0, 0], 1, this.paneAspect(pane));
      const info = renderer.getRendererInfo();
      const short = this.shortRendererName(info.renderer);
      $('status-renderer').textContent = short;
      $('status-renderer').title = `${info.renderer} · ${info.version}`;
    } catch (err) {
      this.showFatal(err);
    }
  }

  private makePane(
    index: number,
    root: HTMLElement,
    canvas: HTMLCanvasElement,
    renderer: MeshRenderer,
    displayBase?: PaneDisplay,
  ): ViewPane {
    const need = <T extends Element>(selector: string): T => {
      const el = root.querySelector<T>(selector);
      if (!el) throw new Error(`视图元素缺失: ${selector}`);
      return el;
    };
    const pane: ViewPane = {
      index,
      root,
      canvas,
      renderer,
      camera: new OrbitCamera(),
      picker: new ScenePicker(),
      lastStats: null,
      axis: need<SVGSVGElement>('svg.axis-gizmo'),
      crumb: need<HTMLElement>('.vp-crumb'),
      viewLabel: need<HTMLElement>('[data-view-label]'),
      statsChip: need<HTMLElement>('.vp-stats-chip'),
      markerHover: need<HTMLElement>('.vp-marker.hover'),
      markerLocked: need<HTMLElement>('.vp-marker.locked'),
      markerLabel: need<HTMLElement>('.locked-label'),
      presets: need<HTMLElement>('.view-presets'),
      display: this.newDisplay(displayBase),
    };
    for (const model of this.state.models) {
      pane.picker.registerModel(model);
      const bvh = this.bvhData.get(model.id);
      if (bvh) pane.picker.setBVH(model.id, bvh, model.mesh);
      else if (this.bvhBuilding.has(model.id)) pane.picker.markBuilding(model.id);
      const edges = this.edgeData.get(model.id);
      if (edges) pane.picker.setEdgeTopology(model.id, edges);
      else if (this.edgeWorkers.has(model.id)) pane.picker.markBuildingEdge(model.id);
    }
    return pane;
  }

  private paneAspect(pane: ViewPane): number {
    return pane.renderer.viewportHeight > 0 ? pane.renderer.viewportWidth / pane.renderer.viewportHeight : 16 / 9;
  }

  private resizePaneToDom(pane: ViewPane): boolean {
    const rect = pane.root.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return false;
    const changed = pane.renderer.resize(rect.width, rect.height, window.devicePixelRatio || 1);
    pane.camera.setAspect(rect.width / rect.height);
    pane.camera.updateClip();
    return changed;
  }

  private updatePaneChrome(): void {
    for (const pane of this.panes) {
      pane.root.classList.toggle('active', pane.index === this.activePaneIndex);
      const mode = pane.camera.projection === 'orthographic' ? '正交' : '透视';
      pane.viewLabel.textContent = this.state.viewSplit === 'none' ? mode : `视图 ${pane.index + 1} · ${mode}`;
    }
    this.updateSceneHeader();
  }

  private setActivePane(index: number): void {
    if (index === this.activePaneIndex || !this.panes[index] || !this.renderer) return;
    this.activePaneIndex = index;
    this.cancelPendingHover();
    this.state.hover = null;
    this.state.pointerInside = false;
    this.lastStats = this.view.lastStats;
    for (const pane of this.panes) pane.root.classList.toggle('active', pane.index === this.activePaneIndex);
    this.syncAllUi();
    this.updatePerfUi();
    this.scheduleRender();
  }

  private createSecondaryPane(): void {
    if (this.panes[1]) return;
    const grid = $('view-grid');
    const root = document.createElement('div');
    root.className = 'view-pane secondary';
    root.id = 'pane-secondary';
    root.dataset.pane = '1';
    root.innerHTML = SECONDARY_PANE_HTML;
    grid.appendChild(root);
    const canvas = root.querySelector<HTMLCanvasElement>('canvas');
    if (!canvas) throw new Error('无法创建第二个视口');
    const renderer = new MeshRenderer(canvas);
    const source = this.panes[this.activePaneIndex] ?? this.panes[0];
    const pane = this.makePane(1, root, canvas, renderer, source.display);
    pane.camera.copyFrom(source.camera);
    this.panes.push(pane);
    this.bindPaneInput(pane);
    this.resizePaneToDom(pane);
        this.cancelPendingHover();
    this.state.hover = null;
    this.state.pointerInside = false;
  }

  private removeSecondaryPane(): void {
    const pane = this.panes[1];
    if (!pane) return;
    this.cancelPendingHover();
    if (this.activePaneIndex === 1) {
      this.activePaneIndex = 0;
      this.state.hover = null;
      this.state.pointerInside = false;
    }
    this.panes.splice(1, 1);
    pane.root.remove();
    try {
      pane.renderer.dispose();
    } catch {
      /* context already gone */
    }
  }

  private setViewSplit(mode: 'none' | 'h' | 'v'): void {
    if (!this.panes.length) return;
    const hadSplit = this.panes.length > 1;
    if (mode === this.state.viewSplit && (mode !== 'none' || !hadSplit)) return;
    this.state.viewSplit = mode;
    const grid = $('view-grid');
    grid.classList.toggle('split-h', mode === 'h');
    grid.classList.toggle('split-v', mode === 'v');
    grid.classList.toggle('split', mode !== 'none');
    try {
      if (mode === 'none' && hadSplit) this.removeSecondaryPane();
      else if (mode !== 'none' && !hadSplit) this.createSecondaryPane();
    } catch (err) {
      this.state.viewSplit = 'none';
      grid.classList.remove('split-h', 'split-v', 'split');
      if (this.panes[1] && this.panes[1].root.id === 'pane-secondary') {
        const broken = this.panes.pop();
        broken?.root.remove();
      }
      this.showToast(`无法分割视图：${this.errorMessage(err)}`, 'error');
      return;
    }
    this.updatePaneChrome();
    this.lastStats = this.view.lastStats;
    this.updatePerfUi();
    this.handleResize();
    this.syncAllUi();
    this.scheduleRender();
  }

  private shortRendererName(renderer: string): string {
    const cleaned = renderer
      .replace(/^ANGLE\s*\(/i, '')
      .replace(/\)\s*$/, '')
      .replace(/Direct3D11 vs_5_0 ps_5_0,\s*/i, 'D3D11 ')
      .replace(/Direct3D11,\s*/i, 'D3D11 ')
      .replace(/\s+/g, ' ');
    return cleaned.length > 34 ? `${cleaned.slice(0, 32)}…` : cleaned;
  }

  private showFatal(err: unknown): void {
    if (this.fatalShown) return;
    this.fatalShown = true;
    this.openModal(
      `<div class="modal-eyebrow">RENDERER UNAVAILABLE</div>
       <h2 id="modal-title">无法初始化 WebGL 2 视图</h2>
       <p class="modal-lead">${escapeHtml(this.errorMessage(err))}</p>
       <div class="modal-note">请确认系统已启用硬件加速，并且显卡驱动支持 WebGL 2。应用界面的其余功能仍可使用，但三维视图与拾取暂不可用。</div>`,
    );
  }

  // ───────────────────────────── UI binding ─────────────────────────────

  private bindUi(): void {
    const on = (id: string, handler: (e: MouseEvent) => void): void => {
      $(id).addEventListener('click', handler);
    };
    for (const id of ['btn-open', 'btn-welcome-open', 'tree-empty', 'btn-add-project']) {
      on(id, () => {
        void this.openFileDialog();
      });
    }
    on('btn-add-sidebar', () => {
      void this.openNewProjectWithObjDialog();
    });
    on('btn-rename-project', () => this.beginRenameProject());
    $('project-name').addEventListener('dblclick', () => this.beginRenameProject());
    on('btn-workspace-toggle', () => this.toggleWorkspaceTree());
    on('btn-project-toggle', () => this.toggleProjectTree());
    const projectNameInput = $<HTMLInputElement>('project-name-input');
    projectNameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        projectNameInput.blur();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.finishRenameProject(false);
        projectNameInput.blur();
      }
    });
    projectNameInput.addEventListener('blur', () => this.finishRenameProject(true));
    on('btn-about-top', () => {
      void this.showAbout();
    });
    on('btn-fit', () => this.fitScene());
    on('btn-reset-view', () => this.resetView());
    on('btn-projection', () => this.toggleProjection());
    on('btn-left', () => this.setLeftOpen(!this.state.leftOpen));
    on('btn-right', () => this.setRightOpen(!this.state.rightOpen));
    on('btn-overlay', () => this.toggleDisplay('wireOverlay'));
    on('btn-grid', () => this.toggleDisplay('showGrid'));
    on('btn-backlight', () => this.toggleDisplay('backlight'));
    on('btn-screenshot', () => {
      void this.saveScreenshot();
    });
    on('btn-clear-recent', () => {
      this.state.recent = [];
      this.saveRecent();
      this.renderRecent();
    });
    on('btn-unlock', () => this.unlockSelection());
    on('btn-copy-coords', () => {
      void this.copyCoords();
    });
    on('btn-copy-detail', () => {
      void this.copyDetail();
    });
    on('btn-set-digits', () => this.cycleDigits());
    on('loading-cancel', () => this.cancelLoading());
    on('modal-close', () => this.closeModal());
    $('modal-backdrop').addEventListener('click', (e) => {
      if (e.target === $('modal-backdrop')) this.closeModal();
    });

    document.querySelectorAll<HTMLButtonElement>('.tool-mode').forEach((btn) => {
      btn.addEventListener('click', () => this.setStyle(btn.dataset.style as RenderStyle));
    });
    $('sw-overlay').addEventListener('click', () => this.toggleDisplay('wireOverlay'));
    $('sw-backlight').addEventListener('click', () => this.toggleDisplay('backlight'));
    $('pick-modes').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-pick]');
      if (btn?.dataset.pick) this.setPickMode(btn.dataset.pick as PickMode);
    });
    $('model-swatches').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.swatch');
      if (!btn) return;
      if (btn.dataset.customColor === 'model') this.openColorPicker('model');
      else if (btn.dataset.color) this.setActiveModelColor(btn.dataset.color);
    });
    const bgClick = (e: MouseEvent): void => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.swatch');
      if (!btn) return;
      if (btn.dataset.customColor === 'background') {
        this.setBgPopoverOpen(false);
        this.openColorPicker('background');
      } else if (btn.dataset.color) this.setBackground(btn.dataset.color);
    };
    $('bg-swatches').addEventListener('click', bgClick);
    $('bg-popover-swatches').addEventListener('click', bgClick);
    $('btn-bg').addEventListener('click', () => {
      const pop = $('bg-popover');
      this.setBgPopoverOpen(pop.hidden);
    });
    $('btn-bg-custom').addEventListener('click', () => {
      this.setBgPopoverOpen(false);
      this.openColorPicker('background');
    });
    this.bindColorPicker();
    document.addEventListener('pointerdown', (e) => {
      const wrap = document.querySelector('.bg-control-wrap');
      if (!$('bg-popover').hidden && wrap && !wrap.contains(e.target as Node)) {
        this.setBgPopoverOpen(false);
      }
    });

    const tree = $('file-tree');
    tree.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const actionEl = target.closest<HTMLElement>('[data-action]');
      const nodeEl = target.closest<HTMLElement>('[data-model-id]');
      if (!actionEl || !nodeEl) return;
      const id = nodeEl.dataset.modelId;
      if (!id) return;
      const action = actionEl.dataset.action;
      if (action === 'select') this.selectModel(id);
      else if (action === 'toggle-expand') this.toggleExpanded(id);
      else if (action === 'toggle-visible') this.toggleModelVisibility(id);
      else if (action === 'remove') this.removeModel(id);
    });
    tree.addEventListener('dblclick', (e) => {
      const target = e.target as HTMLElement;
      if (target.closest('button')) return;
      const nodeEl = target.closest<HTMLElement>('[data-model-id]');
      if (nodeEl?.dataset.modelId) this.fitModel(nodeEl.dataset.modelId);
    });
    $('recent-list').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.recent-item');
      if (!btn) return;
      const idx = Number(btn.dataset.recent);
      if (Number.isInteger(idx)) void this.openRecent(idx);
    });

    $<HTMLInputElement>('file-input').addEventListener('change', (e) => {
      const input = e.target as HTMLInputElement;
      const files = Array.from(input.files ?? []);
      input.value = '';
      if (this.pendingNewProjectSelection) {
        this.pendingNewProjectSelection = false;
        this.openBrowserFilesInNewProject(files);
      } else {
        void this.loadBrowserFiles(files);
      }
    });

    window.addEventListener('keydown', (e) => this.onKeyDown(e));
    this.bindDragAndDrop();
    this.bindSplitters();
  }

  private bindDragAndDrop(): void {
    const hasFiles = (e: DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes('Files');
    window.addEventListener('dragenter', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      this.dropDepth++;
      $('drop-overlay').hidden = false;
    });
    window.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('dragleave', (e) => {
      if (!hasFiles(e)) return;
      this.dropDepth = Math.max(0, this.dropDepth - 1);
      if (this.dropDepth === 0) $('drop-overlay').hidden = true;
    });
    window.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      this.dropDepth = 0;
      $('drop-overlay').hidden = true;
      const files = Array.from(e.dataTransfer?.files ?? []);
      void this.loadBrowserFiles(files);
    });
  }

  private bindSplitters(): void {
    const workspace = $('workspace');
    const start = (side: 'left' | 'right', e: PointerEvent): void => {
      if (e.button !== 0) return;
      e.preventDefault();
      const splitter = e.currentTarget as HTMLElement;
      const startX = e.clientX;
      const startLeft = $('left-panel').getBoundingClientRect().width;
      const startRight = $('right-panel').getBoundingClientRect().width;
      workspace.classList.add('resizing');
      splitter.setPointerCapture(e.pointerId);
      const move = (ev: PointerEvent): void => {
        const dx = ev.clientX - startX;
        if (side === 'left') {
          const w = Math.max(220, Math.min(370, startLeft + dx));
          workspace.style.setProperty('--left-w', `${Math.round(w)}px`);
        } else {
          const w = Math.max(286, Math.min(410, startRight - dx));
          workspace.style.setProperty('--right-w', `${Math.round(w)}px`);
        }
      };
      const end = (): void => {
        workspace.classList.remove('resizing');
        splitter.removeEventListener('pointermove', move);
        splitter.removeEventListener('pointerup', end);
        splitter.removeEventListener('pointercancel', end);
        try {
          splitter.releasePointerCapture(e.pointerId);
        } catch {
          /* already released */
        }
        this.handleResize();
      };
      splitter.addEventListener('pointermove', move);
      splitter.addEventListener('pointerup', end);
      splitter.addEventListener('pointercancel', end);
    };
    $('split-left').addEventListener('pointerdown', (e) => start('left', e));
    $('split-right').addEventListener('pointerdown', (e) => start('right', e));
  }

  private initSwatches(): void {
    const customSwatch = (target: 'model' | 'background', label: string): string =>
      `<button class="swatch color-custom" type="button" data-custom-color="${target}" title="${escapeAttr(`自定义${label} (RGB)…`)}" aria-label="${escapeAttr(`自定义${label}`)}">${icon('palette', 12)}</button>`;
    $('model-swatches').innerHTML =
      MODEL_COLORS.map(
        (c) =>
          `<button class="swatch" type="button" data-color="${c.hex}" title="${escapeAttr(c.name)} · ${c.hex}" aria-label="${escapeAttr(c.name)}" style="--swatch:${c.hex}"></button>`,
      ).join('') + customSwatch('model', '模型颜色');
    const bgMarkup = BG_COLORS.map(
      (c) =>
        `<button class="swatch" type="button" data-color="${c.hex}" title="${escapeAttr(c.name)} · ${c.hex}" aria-label="${escapeAttr(c.name)}" style="--swatch:${c.hex}"></button>`,
    ).join('');
    $('bg-swatches').innerHTML = bgMarkup + customSwatch('background', '视口背景');
    $('bg-popover-swatches').innerHTML = bgMarkup;
    $('cp-card-grid').innerHTML = COLOR_CARDS.map(
      (color) =>
        `<button class="cp-card" type="button" data-color="${color}" title="${color.toUpperCase()}" aria-label="色卡 ${color.toUpperCase()}" style="--card-color:${color}"></button>`,
    ).join('');
  }

  private setBgPopoverOpen(open: boolean): void {
    $('bg-popover').hidden = !open;
    $('btn-bg').setAttribute('aria-expanded', String(open));
  }

  private bindColorPicker(): void {
    $('color-picker-close').addEventListener('click', () => this.closeColorPicker(false));
    $('cp-cancel').addEventListener('click', () => this.closeColorPicker(false));
    $('cp-ok').addEventListener('click', () => this.closeColorPicker(true));
    $('color-picker-backdrop').addEventListener('pointerdown', (e) => {
      if (e.target === $('color-picker-backdrop')) this.closeColorPicker(false);
    });
    $('cp-card-grid').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.cp-card');
      const color = btn?.dataset.color;
      if (!this.colorPicker || !color || !/^#[0-9a-f]{6}$/i.test(color)) return;
      this.colorPicker.hsv = rgbToHsv(rgbFromHex(color).r, rgbFromHex(color).g, rgbFromHex(color).b);
      this.syncColorPickerUi();
    });
    for (const key of ['r', 'g', 'b'] as const) {
      const input = $<HTMLInputElement>(`cp-${key}`);
      input.addEventListener('input', () => {
        if (!this.colorPicker) return;
        if (input.value.trim() === '') return;
        const value = Number(input.value);
        if (!Number.isFinite(value)) return;
        const rgb = hsvToRgb(this.colorPicker.hsv.h, this.colorPicker.hsv.s, this.colorPicker.hsv.v);
        rgb[key] = Math.max(0, Math.min(255, Math.round(value)));
        this.colorPicker.hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
        this.syncColorPickerUi(key);
      });
      input.addEventListener('blur', () => this.syncColorPickerUi());
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          input.blur();
        }
      });
    }
    const hexInput = $<HTMLInputElement>('cp-hex');
    hexInput.addEventListener('input', () => {
      if (!this.colorPicker) return;
      const raw = hexInput.value.trim().replace(/^#/, '');
      if (!/^[0-9a-f]{6}$/i.test(raw)) return;
      const rgb = rgbFromHex(`#${raw}`);
      this.colorPicker.hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
      this.syncColorPickerUi('hex');
    });
    hexInput.addEventListener('change', () => {
      if (!this.colorPicker) return;
      const raw = hexInput.value.trim().replace(/^#/, '');
      if (/^[0-9a-f]{3}$/i.test(raw)) {
        const full = raw.split('').map((c) => c + c).join('');
        const rgb = rgbFromHex(`#${full}`);
        this.colorPicker.hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
      }
      this.syncColorPickerUi();
    });
    hexInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        hexInput.blur();
      }
    });
    $('cp-hue').addEventListener('input', (e) => {
      if (!this.colorPicker) return;
      this.colorPicker.hsv.h = Number((e.target as HTMLInputElement).value) || 0;
      this.syncColorPickerUi('hsv');
    });
    const sv = $('cp-sv');
    const pickSv = (e: PointerEvent): void => {
      if (!this.colorPicker) return;
      const rect = sv.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const s = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const v = 1 - Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
      this.colorPicker.hsv.s = s;
      this.colorPicker.hsv.v = v;
      this.syncColorPickerUi('hsv');
    };
    sv.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      this.colorPickerDragging = true;
      try {
        sv.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      pickSv(e);
    });
    sv.addEventListener('pointermove', (e) => {
      if (this.colorPickerDragging) pickSv(e);
    });
    const endSv = (): void => {
      this.colorPickerDragging = false;
    };
    sv.addEventListener('pointerup', endSv);
    sv.addEventListener('pointercancel', endSv);
    sv.addEventListener('lostpointercapture', endSv);
  }

  private colorPickerHex(): string {
    if (!this.colorPicker) return '#000000';
    const rgb = hsvToRgb(this.colorPicker.hsv.h, this.colorPicker.hsv.s, this.colorPicker.hsv.v);
    return hexFromRgb(rgb.r, rgb.g, rgb.b);
  }

  private syncColorPickerUi(source?: 'r' | 'g' | 'b' | 'hex' | 'hsv'): void {
    const picker = this.colorPicker;
    if (!picker) return;
    const rgb = hsvToRgb(picker.hsv.h, picker.hsv.s, picker.hsv.v);
    const hex = hexFromRgb(rgb.r, rgb.g, rgb.b);
    const sv = $('cp-sv');
    sv.style.setProperty('--cp-hue', `${picker.hsv.h.toFixed(1)}deg`);
    $('cp-sv-knob').style.left = `${(picker.hsv.s * 100).toFixed(2)}%`;
    $('cp-sv-knob').style.top = `${((1 - picker.hsv.v) * 100).toFixed(2)}%`;
    $<HTMLInputElement>('cp-hue').value = String(Math.round(picker.hsv.h));
    $('cp-preview').style.background = hex;
    $('cp-preview-hex').textContent = hex.toUpperCase();
    $('cp-preview-old').style.background = picker.original;
    $('cp-old-hex').textContent = picker.original.toUpperCase();
    if (source !== 'r') $<HTMLInputElement>('cp-r').value = String(rgb.r);
    if (source !== 'g') $<HTMLInputElement>('cp-g').value = String(rgb.g);
    if (source !== 'b') $<HTMLInputElement>('cp-b').value = String(rgb.b);
    if (source !== 'hex') $<HTMLInputElement>('cp-hex').value = hex.toUpperCase();
    document.querySelectorAll<HTMLButtonElement>('#cp-card-grid .cp-card').forEach((btn) => {
      btn.classList.toggle('active', normalizeHex(btn.dataset.color) === normalizeHex(hex));
    });
  }

  private openColorPicker(target: 'model' | 'background'): void {
    let hex = '#000000';
    let title = '自定义颜色';
    let context = '';
    if (target === 'model') {
      const model = this.state.models.find((m) => m.id === this.state.activeId);
      if (!model) return;
      hex = this.modelColor(model);
      title = '自定义模型颜色';
      context = `模型颜色 · ${model.name}`;
    } else {
      hex = this.display.backgroundColor;
      title = '自定义视口背景';
      context = `视口背景 · ${this.panes.length > 1 ? `视图 ${this.activePaneIndex + 1}` : '当前视口'}`;
    }
    this.setBgPopoverOpen(false);
    this.colorPickerReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.colorPicker = { target, original: hex, hsv: rgbToHsv(rgbFromHex(hex).r, rgbFromHex(hex).g, rgbFromHex(hex).b) };
    $('color-picker-title').textContent = title;
    $('color-picker-context').textContent = `${context} · 拖动色域或输入精确 RGB / HEX`;
    $('color-picker-backdrop').hidden = false;
    this.syncColorPickerUi();
    const hexInput = $<HTMLInputElement>('cp-hex');
    hexInput.focus({ preventScroll: true });
    hexInput.select();
  }

  private closeColorPicker(apply: boolean): void {
    if (!this.colorPicker) return;
    const picker = this.colorPicker;
    if (apply) {
      const hex = this.colorPickerHex();
      if (picker.target === 'model') this.setActiveModelColor(hex);
      else this.setBackground(hex);
    }
    this.colorPicker = null;
    this.colorPickerDragging = false;
    $('color-picker-backdrop').hidden = true;
    const back = this.colorPickerReturnFocus;
    this.colorPickerReturnFocus = null;
    back?.focus({ preventScroll: true });
  }

  private menuState(): MenuState {
    const s = this.state;
    const d = this.display;
    return {
      hasModels: s.models.length > 0,
      hasVisible: this.paneHasVisible(),
      activeId: s.activeId,
      pickAvailable: Boolean(s.locked ?? s.hover),
      locked: Boolean(s.locked),
      style: d.style,
      wireOverlay: d.wireOverlay,
      showGrid: d.showGrid,
      backlight: d.backlight,
      pickMode: s.pickMode,
      digits: s.digits,
      leftOpen: s.leftOpen,
      rightOpen: s.rightOpen,
      viewSplit: s.viewSplit,
      orthographic: this.panes.length > 0 && this.camera.projection === 'orthographic',
    };
  }

  // ───────────────────────────── Viewport camera / picking ─────────────────────────────

  private bindPaneInput(pane: ViewPane): void {
    const canvas = pane.canvas;
    const wrap = pane.root;
    const localPoint = (e: PointerEvent | WheelEvent | MouseEvent): [number, number] => {
      const rect = canvas.getBoundingClientRect();
      return [e.clientX - rect.left, e.clientY - rect.top];
    };

    canvas.addEventListener('pointerdown', (e) => {
      if (!pane.renderer) return;
      if (e.button === 0 || e.button === 1 || e.button === 2) {
        e.preventDefault();
        if (e.button !== 1) this.lastMiddleClick = null;
        this.setActivePane(pane.index);
        const [px, py] = localPoint(e);
        this.state.pointer = [px, py];
        this.state.pointerInside = true;
        canvas.focus({ preventScroll: true });
        const pan = e.button === 1 || e.button === 2 || (e.button === 0 && e.shiftKey);
        this.drag = {
          mode: pan ? 'pan' : 'orbit',
          button: e.button,
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          lastX: e.clientX,
          lastY: e.clientY,
          moved: false,
          paneIndex: pane.index,
        };
        this.pointerDownOnCanvas = true;
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
        this.cancelPendingHover();
      }
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!pane.renderer) return;
      // Splitting a viewport never changes the active pane by hover. Only a click selects
      // a viewport; inactive panes ignore pointer movement and wheel input.
      if (this.activePaneIndex !== pane.index) return;
      const [x, y] = localPoint(e);
      this.state.pointer = [x, y];
      this.state.pointerInside = x >= 0 && y >= 0 && x <= pane.renderer.viewportWidth && y <= pane.renderer.viewportHeight;
      if (this.drag) {
        const d = this.drag;
        const total = Math.hypot(e.clientX - d.startX, e.clientY - d.startY);
        if (!d.moved && total > 2) {
          d.moved = true;
          this.lastMiddleClick = null;
          wrap.classList.add('dragging');
          this.state.hover = null;
          this.updateMarkers();
          if (!this.state.locked) this.renderPickPanel();
        }
        const dx = e.clientX - d.lastX;
        const dy = e.clientY - d.lastY;
        d.lastX = e.clientX;
        d.lastY = e.clientY;
        if (d.moved) {
          if (d.mode === 'orbit') pane.camera.orbitBy(dx, dy);
          else pane.camera.panBy(dx, dy, pane.renderer.viewportHeight);
          pane.camera.updateClip();
          pane.picker.invalidate();
          this.scheduleRender();
        }
        return;
      }
      this.queueHoverPick();
    });

    const finishPointer = (e: PointerEvent): void => {
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      const d = this.drag;
      if (!d) return;
      this.drag = null;
      pane.root.classList.remove('dragging');
      const [x, y] = localPoint(e);
      this.state.pointer = [x, y];
      if (d.moved) {
        pane.picker.invalidate();
        this.state.hover = null;
        this.scheduleRender();
        this.queueHoverPick();
        return;
      }
      if (d.button === 0) {
        const info = this.pickAt(x, y, pane);
        this.handleViewportSelection(info);
        return;
      }
      if (d.button === 1) {
        // Browser dblclick events are defined for the primary button only, so detect a
        // middle-button double click (two no-drag pan clicks) ourselves. A single middle
        // click leaves the first-click timestamp; a drag clears it in pointermove.
        const now = performance.now();
        const prev = this.lastMiddleClick;
        const isDouble =
          prev !== null &&
          prev.paneIndex === pane.index &&
          now - prev.time <= 500 &&
          Math.hypot(x - prev.x, y - prev.y) <= 6;
        if (isDouble) {
          this.lastMiddleClick = null;
          this.fitScene();
        } else {
          this.lastMiddleClick = { time: now, x, y, paneIndex: pane.index };
        }
        return;
      }
      if (d.button === 2) {
        // Right-click (without dragging) releases the lock. Right-drag remains pan.
        if (this.state.locked) this.unlockSelection();
      }
    };
    canvas.addEventListener('pointerup', finishPointer);
    canvas.addEventListener('pointercancel', finishPointer);
    canvas.addEventListener('pointerenter', (e) => {
      if (this.activePaneIndex !== pane.index) return;
      this.state.pointerInside = true;
      const [x, y] = localPoint(e);
      this.state.pointer = [x, y];
      this.queueHoverPick();
    });
    canvas.addEventListener('pointerleave', () => {
      if (this.drag) return;
      if (this.activePaneIndex !== pane.index) return;
      this.state.pointerInside = false;
      this.state.hover = null;
      this.cancelPendingHover();
      this.updateMarkers();
      if (!this.state.locked) this.renderPickPanel();
      this.updateStatusCoords();
    });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener(
      'wheel',
      (e) => {
        if (!pane.renderer) return;
        if (this.activePaneIndex !== pane.index) return;
        e.preventDefault();
        if (!this.paneHasVisible(pane)) return;
        const [x, y] = localPoint(e);
        this.state.pointer = [x, y];
        this.state.pointerInside = true;
        const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
        const speed = e.shiftKey ? 0.011 : 0.003;
        const factor = Math.exp(Math.max(-240, Math.min(240, dy)) * speed);
        // Anchor the dolly on the real geometry under the cursor when available. This keeps
        // the picked layer under the pointer at any zoom depth and avoids target drift.
        const anchorPick = this.pickAt(x, y, pane);
        if (anchorPick) pane.camera.zoomTowardPoint(factor, anchorPick.point);
        else pane.camera.zoomBy(factor, 0, 0, false);
        pane.camera.updateClip();
        pane.picker.invalidate();
        this.state.hover = null;
        this.updateMarkers();
        if (!this.state.locked) this.renderPickPanel();
        this.updateStatusCoords();
        this.scheduleRender();
        this.scheduleHoverAfterCamera();
      },
      { passive: false },
    );
    pane.presets.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-preset]');
      if (!btn?.dataset.preset) return;
      this.setActivePane(pane.index);
      this.setViewPreset(btn.dataset.preset as ViewPreset);
    });
    // A click on any non-canvas part of an inactive pane (crumbs, chips, labels, presets)
    // also selects that viewport. Canvas pointerdown handles left / middle / right there.
    wrap.addEventListener('pointerdown', (e) => {
      if (e.button === 0 && e.target !== canvas) this.setActivePane(pane.index);
    });
  }

  private pickAt(x: number, y: number, pane: ViewPane = this.view): PickedInfo | null {
    if (!pane.renderer || !this.paneHasVisible(pane)) return null;
    const res = pane.picker.pick(
      this.paneModels(pane),
      pane.camera,
      pane.renderer.viewportWidth,
      pane.renderer.viewportHeight,
      x,
      y,
      this.state.pickMode,
    );
    this.bvhPending = res.pending;
    return res.info;
  }

  private cancelPendingHover(): void {
    if (this.hoverRaf) {
      cancelAnimationFrame(this.hoverRaf);
      this.hoverRaf = 0;
    }
    if (this.hoverTimer) {
      clearTimeout(this.hoverTimer);
      this.hoverTimer = 0;
    }
  }

  private scheduleHoverAfterCamera(): void {
    if (this.hoverTimer) clearTimeout(this.hoverTimer);
    this.hoverTimer = window.setTimeout(() => {
      this.hoverTimer = 0;
      this.queueHoverPick();
    }, 90);
  }

  private queueHoverPick(): void {
    if (this.hoverRaf) return;
    this.hoverRaf = requestAnimationFrame(() => {
      this.hoverRaf = 0;
      this.performHoverPick();
    });
  }

  private performHoverPick(): void {
    if (!this.renderer || !this.state.pointerInside || this.drag) return;
    if (!this.paneHasVisible(this.view)) {
      this.state.hover = null;
      if (!this.state.locked) {
        this.renderPickPanel();
        this.updateStatusCoords();
      }
      return;
    }
    const info = this.pickAt(this.state.pointer[0], this.state.pointer[1]);
    this.state.hover = info;
    if (!this.state.locked) {
      this.renderPickPanel();
      this.updateStatusCoords();
    }
    this.updateMarkers();
  }

  private handleViewportSelection(info: PickedInfo | null): void {
    if (!info) {
      if (this.state.locked) {
        this.state.locked = null;
        this.afterLockChanged();
      }
      this.queueHoverPick();
      return;
    }
    if (this.state.locked && pickIdentity(this.state.locked) === pickIdentity(info)) {
      this.state.locked = null;
    } else {
      this.state.locked = info;
      this.setActiveModel(info.modelId);
    }
    this.state.hover = info;
    this.afterLockChanged();
  }

  private afterLockChanged(): void {
    this.picker.invalidate();
    this.renderPickPanel();
    this.updateMarkers();
    this.updateStatusCoords();
    this.scheduleRender();
  }

  private unlockSelection(silent = false): void {
    if (!this.state.locked) return;
    this.state.locked = null;
    this.afterLockChanged();
    if (!silent && this.state.pointerInside) this.queueHoverPick();
  }

  private updateMarkers(): void {
    const locked = this.state.locked;
    const lockedModel = locked ? this.state.models.find((m) => m.id === locked.modelId) ?? null : null;
    for (const pane of this.panes) {
      const w = pane.renderer.viewportWidth;
      const h = pane.renderer.viewportHeight;
      let lockedVisible = false;
      let hoverVisible = false;
      if (locked && lockedModel && this.isModelVisible(lockedModel, pane)) {
        const p = pane.camera.project(locked.point, w, h);
        if (p.onScreen && p.depth > 0) {
          lockedVisible = true;
          pane.markerLocked.style.transform = `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0)`;
          pane.markerLabel.textContent = `${shortKind(locked)} · 已锁定`;
        }
      }
      if (pane.index === this.activePaneIndex && !locked && this.state.hover && this.state.pointerInside && !this.drag) {
        const p = pane.camera.project(this.state.hover.point, w, h);
        if (p.onScreen && p.depth > 0) {
          hoverVisible = true;
          pane.markerHover.style.transform = `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0)`;
        }
      }
      pane.markerLocked.hidden = !lockedVisible;
      pane.markerHover.hidden = !hoverVisible;
    }
  }

  private currentPick(): PickedInfo | null {
    return this.state.locked ?? this.state.hover;
  }

  private coordinateLabel(value: number): string {
    return formatCoordinate(value, this.state.digits);
  }

  // ───────────────────────────── Inspector rendering ─────────────────────────────

  private renderPickPanel(): void {
    const info = this.currentPick();
    const locked = Boolean(this.state.locked);
    const pill = $('pick-state-pill');
    pill.classList.toggle('locked', locked);
    $('pick-state-text').textContent = locked ? '已锁定拾取' : info ? '实时读取' : '悬停读取';
    $('pick-mode-meta').textContent = PICK_LABELS[this.state.pickMode];
    const digits = this.state.digits;
    $('btn-set-digits').textContent = `${digits} 位小数`;
    if (!info) {
      $('pick-empty').hidden = false;
      $('pick-detail').hidden = true;
      this.lastDetailsKey = '';
      return;
    }
    $('pick-empty').hidden = true;
    $('pick-detail').hidden = false;
    const model = this.state.models.find((m) => m.id === info.modelId);
    const kindEl = $('pick-kind');
    kindEl.textContent = `${kindLabel(info)} ${indexLabel(info)}`;
    kindEl.classList.toggle('warm', info.kind === 'line' || info.kind === 'edge' || (info.kind === 'vertex' && info.standalonePoint));
    $('pick-model').textContent = model?.name ?? '未知模型';
    $('pick-lock-badge').textContent = locked ? '已锁定' : '实时';
    $('pick-lock-badge').classList.toggle('locked', locked);
    $('pick-point-label').textContent =
      info.kind === 'face'
        ? '面上拾取点 · 精确坐标'
        : info.kind === 'vertex'
          ? '顶点坐标'
          : info.kind === 'edge'
            ? '边上拾取点 · 精确坐标'
            : '线上拾取点 · 精确坐标';
    $('pick-x').textContent = this.coordinateLabel(info.point[0]);
    $('pick-y').textContent = this.coordinateLabel(info.point[1]);
    $('pick-z').textContent = this.coordinateLabel(info.point[2]);
    const axes = ['X', 'Y', 'Z'];
    const tinyParts: string[] = [];
    for (let k = 0; k < 3; k++) {
      const v = info.point[k];
      const el = $(['pick-x', 'pick-y', 'pick-z'][k]);
      el.title = Number.isFinite(v) ? `${v.toExponential(12)}` : '';
      if (v !== 0 && Math.abs(v) < 0.5 * 10 ** -digits) {
        tinyParts.push(`${axes[k]} = ${v.toExponential(10).replace('e+', 'e')}`);
      }
    }
    const tinyNote = $('tiny-coord-note');
    tinyNote.hidden = tinyParts.length === 0;
    tinyNote.textContent = tinyParts.length
      ? `固定小数位下显示为 0 · 科学计数法：${tinyParts.join('，')}`
      : '';
    $('btn-unlock').hidden = !locked;

    const sub = $('pick-sub');
    if (info.kind === 'face') {
      const bary = info.barycentric.map((v) => v.toFixed(4)).join(', ');
      sub.innerHTML =
        `<div class="sub-row"><span>质心</span><code>${escapeHtml(this.formatTriple(info.faceCentroid, digits))}</code></div>` +
        `<div class="sub-row"><span>法向</span><code>${escapeHtml(this.formatNormalTriple(info.faceNormal))}</code></div>` +
        `<div class="sub-row"><span>面积</span><code>${escapeHtml(formatSignedCompact(info.area, 6))}</code></div>` +
        `<div class="sub-row"><span>拓扑</span><code>${info.polygonSize} 边多边形 · 三角片 #${info.triangleIndex + 1} · 重心 (${bary})</code></div>`;
    } else if (info.kind === 'vertex') {
      sub.innerHTML =
        `<div class="sub-row"><span>类型</span><code>${info.standalonePoint ? '独立点元（p）' : '网格顶点（v）'}</code></div>` +
        `<div class="sub-row"><span>索引</span><code>顶点 v${info.vertexIndex + 1}（0 基内部索引 ${info.vertexIndex}）</code></div>`;
    } else if (info.kind === 'line') {
      sub.innerHTML =
        `<div class="sub-row"><span>端点</span><code>v${info.endpoints[0] + 1} ↔ v${info.endpoints[1] + 1}（1 基索引）</code></div>` +
        `<div class="sub-row"><span>长度</span><code>${escapeHtml(formatSignedCompact(info.length, 6))}</code></div>` +
        `<div class="sub-row"><span>分段</span><code>模型线段 #${info.segmentIndex + 1}</code></div>`;
    } else {
      const adjacent = info.adjacentFaces.length;
      sub.innerHTML =
        `<div class="sub-row"><span>端点</span><code>v${info.endpoints[0] + 1} ↔ v${info.endpoints[1] + 1}（1 基索引）</code></div>` +
        `<div class="sub-row"><span>长度</span><code>${escapeHtml(formatSignedCompact(info.length, 6))}</code></div>` +
        `<div class="sub-row"><span>类型</span><code>${info.boundary ? '面片边界' : '面内三角剖分对角线'} · ${adjacent} 个邻接面片</code></div>` +
        `<div class="sub-row"><span>邻接</span><code>${info.adjacentFaces.map((f) => `面 #${f.faceIndex + 1}（${f.polygonSize} 边）`).join(' · ') || '—'}</code></div>`;
    }

    const details = $<HTMLDetailsElement>('pick-vertex-details');
    if (info.kind === 'face') {
      details.hidden = false;
      $('pick-vertices-summary').textContent = `查看该面的 ${info.polygonSize} 个顶点坐标`;
      const key = polygonKey(info);
      if (key !== this.lastDetailsKey) {
        this.lastDetailsKey = key;
        const mesh = model?.mesh;
        if (mesh) {
          $('pick-vertices').innerHTML = info.vertexIndices
            .map((vi) => {
              const p = vi * 3;
              const coords = `${this.coordinateLabel(mesh.positions[p])}, ${this.coordinateLabel(mesh.positions[p + 1])}, ${this.coordinateLabel(mesh.positions[p + 2])}`;
              return `<div class="vertex-line"><b>v${vi + 1}</b><span>${escapeHtml(coords)}</span></div>`;
            })
            .join('');
        }
      }
    } else if (info.kind === 'edge') {
      details.hidden = false;
      $('pick-vertices-summary').textContent = `查看邻接面片信息（${info.adjacentFaces.length}）`;
      const key = pickIdentity(info);
      if (key !== this.lastDetailsKey) {
        this.lastDetailsKey = key;
        $('pick-vertices').innerHTML =
          info.adjacentFaces
            .map(
              (f) =>
                `<div class="edge-face-line"><div class="edge-face-head"><b>面 #${f.faceIndex + 1}</b><span>${f.polygonSize} 边形</span></div>` +
                `<div class="edge-face-grid"><span>法向</span><code>${escapeHtml(this.formatNormalTriple(f.normal))}</code>` +
                `<span>面积</span><code>${escapeHtml(formatSignedCompact(f.area, 6))}</code>` +
                `<span>质心</span><code>${escapeHtml(this.formatTriple(f.centroid, digits))}</code></div></div>`,
            )
            .join('') || '<div class="details-note">该边没有邻接面片。</div>';
      }
    } else {
      details.hidden = true;
      details.open = false;
      this.lastDetailsKey = '';
    }
  }

  private formatTriple(v: readonly number[], digits: number): string {
    return `(${v.map((x) => formatCoordinate(x, digits)).join(', ')})`;
  }

  private formatNormalTriple(v: readonly number[]): string {
    return `(${v.map((x) => formatNormal(x)).join(', ')})`;
  }

  private updateStatusCoords(): void {
    const info = this.currentPick();
    const el = $('status-coords');
    if (info) {
      el.textContent =
        `${shortKind(info)}  X ${this.coordinateLabel(info.point[0])}  Y ${this.coordinateLabel(info.point[1])}  Z ${this.coordinateLabel(info.point[2])}`;
    } else if (this.paneHasVisible() && this.state.pointerInside) {
      el.textContent = this.bvhPending ? '拾取索引构建中… 稍候移动光标即可读取坐标' : '未命中 — 将光标移到网格面、顶点、线段或点上';
    } else {
      el.textContent = '未拾取 — 将光标移入视口';
    }
  }

  private renderModelInfo(): void {
    const model = this.state.models.find((m) => m.id === this.state.activeId) ?? null;
    const digits = this.state.digits;
    if (!model) {
      for (const [id, value] of [
        ['stat-v', '—'], ['stat-tri', '—'], ['stat-face', '—'], ['stat-lines', '—'], ['stat-points', '—'], ['stat-mat', '—'],
        ['bbox-min', '—'], ['bbox-max', '—'], ['bbox-size', '—'],
      ] as [string, string][]) {
        $(id).textContent = value;
      }
      $('model-name-small').textContent = '未选择';
      $('model-name-small').title = '';
      document.querySelectorAll<HTMLButtonElement>('#model-swatches .swatch').forEach((b) => {
        b.disabled = true;
        b.classList.remove('active');
      });
      return;
    }
    const mesh = model.mesh;
    const stats = mesh.stats;
    $('model-name-small').textContent = model.name;
    $('model-name-small').title = model.path;
    $('stat-v').textContent = formatCount(stats.vertices);
    $('stat-tri').textContent = formatCount(stats.triangles);
    $('stat-face').textContent = formatCount(stats.faces);
    $('stat-lines').textContent = formatCount(stats.lineSegments);
    $('stat-points').textContent = formatCount(stats.points);
    $('stat-mat').textContent = formatCount(stats.materials.length);
    $('bbox-min').textContent = this.formatTriple(mesh.bounds.min, digits);
    $('bbox-max').textContent = this.formatTriple(mesh.bounds.max, digits);
    const size: number[] = [];
    for (let k = 0; k < 3; k++) {
      const d = safeDifference(mesh.bounds.max[k], mesh.bounds.min[k]);
      size.push(Number.isFinite(d) ? d : Infinity);
    }
    $('bbox-size').textContent = `(${size.map((v) => (Number.isFinite(v) ? formatCoordinate(v, digits) : '超出 Float64 范围')).join(', ')})`;
    const modelColorNow = this.modelColor(model);
    document.querySelectorAll<HTMLButtonElement>('#model-swatches .swatch').forEach((b) => {
      b.disabled = false;
      b.classList.toggle('active', normalizeHex(b.dataset.color) === normalizeHex(modelColorNow));
    });
    document
      .querySelector<HTMLButtonElement>('#model-swatches [data-custom-color="model"]')
      ?.classList.toggle('active', !MODEL_COLORS.some((c) => c.hex === normalizeHex(modelColorNow)));
  }

  private syncBackgroundControls(): void {
    const bg = this.display.backgroundColor;
    $('bg-dot').style.background = bg;
    $('bg-custom-chip').style.background = bg;
    $('bg-current-hex').textContent = bg.toUpperCase();
    for (const pane of this.panes) {
      pane.root.classList.toggle('light-bg', relativeLuminance(pane.display.backgroundColor) > 0.55);
    }
    for (const containerId of ['bg-swatches', 'bg-popover-swatches']) {
      document.querySelectorAll<HTMLButtonElement>(`#${containerId} .swatch`).forEach((b) => {
        b.classList.toggle('active', normalizeHex(b.dataset.color) === bg);
      });
    }
    document
      .querySelector<HTMLButtonElement>('#bg-swatches [data-custom-color="background"]')
      ?.classList.toggle('active', !BG_COLORS.some((c) => c.hex === normalizeHex(bg)));
  }

  private syncDisplayControls(): void {
    const d = this.display;
    document.querySelectorAll<HTMLButtonElement>('.tool-mode').forEach((b) => {
      const active = b.dataset.style === d.style;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    $('display-summary').textContent = STYLE_LABELS[d.style] + (d.wireOverlay && d.style !== 'wireframe' ? ' + 线框' : '');
    $('btn-overlay').classList.toggle('active', d.wireOverlay);
    $('btn-grid').classList.toggle('active', d.showGrid);
    $('btn-backlight').classList.toggle('active', d.backlight);
    $('sw-overlay').setAttribute('aria-checked', String(d.wireOverlay));
    $('sw-backlight').setAttribute('aria-checked', String(d.backlight));
    $<HTMLButtonElement>('btn-fit').disabled = !this.paneHasVisible();
    $<HTMLButtonElement>('btn-reset-view').disabled = !this.paneHasVisible();
    this.syncProjectionControls();
  }

  private syncProjectionControls(): void {
    const ortho = this.panes.length > 0 && this.camera.projection === 'orthographic';
    const btn = $<HTMLButtonElement>('btn-projection');
    btn.classList.toggle('active', ortho);
    btn.setAttribute('aria-pressed', String(ortho));
    btn.title = ortho ? '当前：正交投影；点击切换为透视投影 (O)' : '当前：透视投影；点击切换为正交投影 (O)';
    $('btn-projection-label').textContent = ortho ? '正交' : '透视';
    $('btn-projection-icon').innerHTML = icon(ortho ? 'ortho' : 'perspective', 16);
  }

  private syncPickControls(): void {
    $('pick-mode-meta').textContent = PICK_LABELS[this.state.pickMode];
    document.querySelectorAll<HTMLButtonElement>('#pick-modes button').forEach((b) => {
      const active = b.dataset.pick === this.state.pickMode;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    $('btn-set-digits').textContent = `${this.state.digits} 位小数`;
  }

  private syncWelcomeState(): void {
    const hasModels = this.state.models.length > 0;
    $('welcome').hidden = hasModels || Boolean(this.state.loading);
    $('tree-shell').hidden = false;
    $('tree-empty').hidden = hasModels;
    $('tree-count').textContent = String(this.state.models.length);
    $<HTMLButtonElement>('btn-fit').disabled = !this.paneHasVisible();
    $<HTMLButtonElement>('btn-reset-view').disabled = !this.paneHasVisible();
  }

  private syncLoadingUi(): void {
    const loading = this.state.loading;
    const card = $('loading-card');
    if (!loading) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    $('loading-name').textContent = loading.name;
    const pct = Math.max(0, Math.min(100, Math.round(loading.progress * 100)));
    $('loading-pct').textContent = `${pct}%`;
    $('loading-status').textContent = loading.status;
    $('loading-elapsed').textContent = `${formatDuration(performance.now() - loading.startedAt)}${loading.size ? ` · ${formatBytes(loading.size)}` : ''}`;
    $<HTMLElement>('loading-fill').style.width = `${pct}%`;
  }

  private syncOpenAvailability(): void {
    const busy = Boolean(this.state.loading);
    const btn = $<HTMLButtonElement>('btn-open');
    btn.disabled = busy;
    $('btn-open-label').textContent = busy ? '正在载入…' : '打开模型';
    $('btn-open-icon').innerHTML = icon(busy ? 'spinner' : 'open', 16);
    const spin = $('btn-open-icon').firstElementChild as SVGElement | null;
    if (busy && spin) spin.style.animation = 'spin .9s linear infinite';
    for (const id of ['btn-welcome-open', 'btn-add-sidebar', 'btn-add-project', 'tree-empty']) {
      const el = document.getElementById(id) as HTMLButtonElement | null;
      if (el) el.disabled = busy;
    }
  }

  private syncAllUi(): void {
    this.syncProjectChrome();
    this.syncDisplayControls();
    this.syncPickControls();
    this.syncBackgroundControls();
    this.syncWelcomeState();
    this.syncLoadingUi();
    this.syncOpenAvailability();
    this.renderTree();
    this.renderRecent();
    this.renderModelInfo();
    this.renderPickPanel();
    this.updateStatusCoords();
    this.updateSceneHeader();
    this.updateSceneStatus();
    this.updateBvhStatus();
    this.updateMarkers();
  }

  private updateSceneHeader(): void {
    const active = this.state.models.find((m) => m.id === this.state.activeId) ?? null;
    const project = this.state.projectName;
    $('title-doc').textContent = active ? `${project} / ${active.name}` : project;
    document.title = active ? `${active.name} — ${project} — MeshView Studio` : `${project} — MeshView Studio`;
    for (const pane of this.panes) {
      pane.crumb.textContent = active ? `${project} / ${active.name}` : project;
    }
  }

  private updateSceneStatus(): void {
    const dot = $('status-dot');
    const text = $('status-scene');
    const loading = this.state.loading;
    if (loading) {
      dot.className = 'status-dot busy';
      text.textContent = `正在载入 ${loading.name} · ${Math.round(loading.progress * 100)}%`;
      return;
    }
    const totalTris = this.state.models.reduce((n, m) => n + m.mesh.stats.triangles, 0);
    if (this.state.models.length === 0) {
      dot.className = 'status-dot ok';
      text.textContent = '就绪 · 等待打开网格';
      return;
    }
    const hidden = this.state.models.filter((m) => !this.isModelVisible(m, this.view)).length;
    dot.className = 'status-dot ok';
    text.textContent =
      `${this.state.models.length} 个模型 · ${formatCount(totalTris)} 三角面` + (hidden ? ` · ${hidden} 个已隐藏` : '');
  }

  private updateBvhStatus(): void {
    const dot = $('status-bvh-dot');
    const text = $('status-bvh');
    const building = this.bvhBuilding.size;
    const anyFaces = this.state.models.some((m) => m.mesh.stats.triangles > 0);
    dot.className = `status-dot ${building > 0 ? 'busy' : anyFaces ? 'ok' : 'idle'}`;
    text.innerHTML = '';
    text.append(dot, document.createTextNode(building > 0 ? `拾取索引 构建中 · ${building}` : anyFaces ? '拾取索引 就绪' : '拾取索引 空闲'));
  }

  private refreshSceneUi(): void {
    this.syncProjectChrome();
    this.syncDisplayControls();
    this.syncPickControls();
    this.syncWelcomeState();
    this.syncOpenAvailability();
    this.renderTree();
    this.renderModelInfo();
    this.renderPickPanel();
    this.updateSceneHeader();
    this.updateSceneStatus();
    this.updateBvhStatus();
    this.updateStatusCoords();
    this.updateMarkers();
    this.scheduleRender();
  }

  // ───────────────────────────── Tree / recent lists ─────────────────────────────

  private renderTree(): void {
    const tree = $('file-tree');
    if (this.state.models.length === 0) {
      tree.innerHTML = '';
      $('tree-count').textContent = '0';
      return;
    }
    tree.innerHTML = this.state.models
      .map((model) => {
        const expanded = this.expanded.has(model.id);
        const active = model.id === this.state.activeId;
        const st = model.mesh.stats;
        const sub = meshSummary(st);
        const glyph = st.triangles > 0 ? 'cube' : st.lineSegments > 0 ? 'wire' : 'spark';
        const visible = this.isModelVisible(model, this.view);
        return (
          `<div class="tree-model${active ? ' active' : ''}${expanded ? ' expanded' : ''}${visible ? '' : ' hidden'}" data-model-id="${escapeAttr(model.id)}" title="${escapeAttr(model.name)}">` +
          `<div class="tree-row model-row" data-action="select" title="${escapeAttr(model.name)}">` +
          `<button class="tree-chevron" type="button" data-action="toggle-expand" aria-label="${expanded ? '折叠' : '展开'}模型详情" aria-expanded="${expanded}">${icon('chevronRight', 13)}</button>` +
          `<span class="model-glyph">${icon(glyph, 15)}</span>` +
          `<span class="model-label"><span class="model-title">${escapeHtml(model.name)}</span><span class="model-sub">网格模型 · ${sub}</span></span>` +
          `<button class="mini-icon eye" type="button" data-action="toggle-visible" aria-label="${visible ? '在当前视口隐藏模型' : '在当前视口显示模型'}" title="${visible ? '在当前视口隐藏模型' : '在当前视口显示模型'}">${icon(visible ? 'eye' : 'eyeOff', 15)}</button>` +
          `<button class="mini-icon remove" type="button" data-action="remove" aria-label="移除模型" title="移除模型">${icon('close', 14)}</button>` +
          `</div>${expanded ? this.renderTreeChildren(model) : ''}</div>`
        );
      })
      .join('');
  }

  private renderTreeChildren(model: SceneModel): string {
    const mesh = model.mesh;
    const st = mesh.stats;
    const rows: string[] = [];
    if (st.faces > 0) {
      rows.push(
        `<div class="tree-sub-row">${icon('flat', 13)}<span>多边形 · ${formatCountCompact(st.faces)} 面</span><span class="tree-sub-count">${formatCountCompact(st.triangles)} 三角</span></div>`,
      );
    }
    if (st.lineSegments > 0) {
      rows.push(
        `<div class="tree-sub-row">${icon('wire', 13)}<span>独立线段</span><span class="tree-sub-count">${formatCountCompact(st.lineSegments)} 段</span></div>`,
      );
    }
    if (st.points > 0) {
      rows.push(
        `<div class="tree-sub-row">${icon('spark', 13)}<span>${st.inferredPoints ? '顶点云（自动）' : '独立点元'}</span><span class="tree-sub-count">${formatCountCompact(st.points)} 点</span></div>`,
      );
    }
    const namedObjects = st.objects.filter((o) => o.faces + o.lines + o.points > 0);
    if (namedObjects.length > 0 && (namedObjects.length > 1 || namedObjects[0].name !== '默认对象')) {
      const objectRows = namedObjects.slice(0, 5).map((o) => {
        const parts: string[] = [];
        if (o.faces > 0) parts.push(`${formatCount(o.faces)} 面`);
        if (o.lines > 0) parts.push(`${formatCount(o.lines)} 线`);
        if (o.points > 0) parts.push(`${formatCount(o.points)} 点`);
        return `<div class="tree-object-row" title="${escapeAttr(o.name)}"><i class="tree-object-dot"></i><span class="tree-object-name">${escapeHtml(o.name)}</span><span class="tree-object-count">${parts.join(' · ')}</span></div>`;
      });
      if (namedObjects.length > 5) objectRows.push(`<div class="tree-object-row"><i class="tree-object-dot"></i><span class="tree-object-name">其余 ${namedObjects.length - 5} 个对象…</span></div>`);
      rows.push(`<div class="tree-objects">${objectRows.join('')}</div>`);
    }
    if (st.materials.length > 0) {
      const names = st.materials.slice(0, 3).join(' / ') + (st.materials.length > 3 ? ` 等 ${st.materials.length} 个` : '');
      rows.push(`<div class="tree-sub-row">${icon('palette', 13)}<span title="${escapeAttr(st.materials.join(' / '))}">材质 · ${escapeHtml(names)}</span></div>`);
    }
    if (st.warnings > 0 || st.inferredPoints) {
      const warn = st.warnings > 0 ? `容错跳过 ${st.warnings} 条无效记录` : '未发现面/线，按点云显示';
      rows.push(`<div class="tree-sub-row">${icon(st.warnings > 0 ? 'alert' : 'info', 13)}<span>${warn}</span></div>`);
    }
    return `<div class="tree-kids">${rows.join('')}</div>`;
  }

  private renderRecent(): void {
    const list = $('recent-list');
    const clear = $('btn-clear-recent');
    clear.hidden = this.state.recent.length === 0;
    if (!this.bridge) {
      list.innerHTML = '<div class="recent-empty">暂无最近文件</div>';
      return;
    }
    if (this.state.recent.length === 0) {
      list.innerHTML = '<div class="recent-empty">暂无最近文件</div>';
      return;
    }
    list.innerHTML = this.state.recent
      .slice(0, 5)
      .map((item, i) => {
        const meta = item.size ? formatBytes(item.size) : timeAgo(item.when);
        return (
          `<button class="recent-item" type="button" data-recent="${i}" title="${escapeAttr(item.path)} · ${escapeAttr(timeAgo(item.when))}">` +
          `<span class="recent-item-ico">${icon('file', 15)}</span>` +
          `<span class="recent-item-text"><span class="recent-item-name">${escapeHtml(item.name)}</span><span class="recent-item-path">${escapeHtml(item.path)}</span></span>` +
          `<span class="recent-item-meta">${escapeHtml(meta)}</span></button>`
        );
      })
      .join('');
  }

  private addRecent(opts: { name: string; path: string; size: number }): void {
    if (!opts.path || !this.bridge) return;
    if (!/^[a-zA-Z]:[\\/]|^\//.test(opts.path)) return;
    const filtered = this.state.recent.filter((r) => r.path !== opts.path);
    filtered.unshift({ path: opts.path, name: opts.name, size: opts.size, when: Date.now() });
    this.state.recent = filtered.slice(0, 8);
    this.saveRecent();
    this.renderRecent();
  }

  private toggleExpanded(id: string): void {
    if (this.expanded.has(id)) this.expanded.delete(id);
    else this.expanded.add(id);
    this.renderTree();
  }

  // ───────────────────────────── Actions & state mutations ─────────────────────────────

  private setStyle(style: RenderStyle): void {
    if (!STYLE_LABELS[style]) return;
    this.display.style = style;
    this.savePrefs();
    this.syncDisplayControls();
    this.scheduleRender();
  }

  private toggleDisplay(key: 'wireOverlay' | 'showGrid' | 'backlight'): void {
    this.display[key] = !this.display[key];
    this.savePrefs();
    this.syncDisplayControls();
    this.scheduleRender();
  }

  private setBackground(hex: string): void {
    const normalized = hex6(hex, this.display.backgroundColor);
    if (normalized === this.display.backgroundColor) {
      this.syncBackgroundControls();
      return;
    }
    this.display.backgroundColor = normalized;
    this.savePrefs();
    this.syncBackgroundControls();
    this.scheduleRender();
  }

  private setPickMode(mode: PickMode): void {
    if (!PICK_LABELS[mode] || this.state.pickMode === mode) return;
    this.state.pickMode = mode;
    this.savePrefs();
    this.syncPickControls();
    if (!this.state.locked) {
      this.state.hover = null;
      this.updateMarkers();
      this.renderPickPanel();
      this.updateStatusCoords();
    }
    this.cancelPendingHover();
    if (this.state.pointerInside) this.queueHoverPick();
  }

  private setDigits(digits: number): void {
    if (!DIGIT_STEPS.includes(digits)) return;
    this.state.digits = digits;
    this.savePrefs();
    this.syncPickControls();
    this.renderPickPanel();
    this.renderModelInfo();
    this.updateStatusCoords();
    this.updateBvhStatus();
  }

  private cycleDigits(): void {
    const idx = DIGIT_STEPS.indexOf(this.state.digits);
    this.setDigits(DIGIT_STEPS[(idx + 1) % DIGIT_STEPS.length]);
  }

  private setLeftOpen(open: boolean): void {
    this.state.leftOpen = open;
    this.savePrefs();
    this.applyPanelState();
    this.handleResize();
  }

  private setRightOpen(open: boolean): void {
    this.state.rightOpen = open;
    this.savePrefs();
    this.applyPanelState();
    this.handleResize();
  }

  private selectModel(id: string): void {
    if (!this.state.models.some((m) => m.id === id)) return;
    this.setActiveModel(id);
    this.scheduleRender();
  }

  private setActiveModel(id: string): void {
    if (this.state.activeId === id) return;
    this.state.activeId = id;
    this.renderTree();
    this.renderModelInfo();
    this.updateSceneHeader();
    this.updateMarkers();
  }

  private setActiveModelColor(hex: string): void {
    const model = this.state.models.find((m) => m.id === this.state.activeId);
    if (!model || !/^#[0-9a-fA-F]{6}$/.test(hex)) return;
    this.display.colors.set(model.id, hex.toLowerCase());
    this.renderModelInfo();
    this.scheduleRender();
  }

  private toggleModelVisibility(id: string): void {
    const model = this.state.models.find((m) => m.id === id);
    if (!model) return;
    const paneDisplay = this.display;
    if (this.isModelVisible(model, this.view)) paneDisplay.hidden.add(id);
    else paneDisplay.hidden.delete(id);
    if (!this.isModelVisible(model, this.view)) {
      if (this.state.locked?.modelId === id) this.state.locked = null;
      if (this.state.hover?.modelId === id) this.state.hover = null;
    }
    this.syncSceneBounds();
    this.refreshSceneUi();
    if (this.state.pointerInside) this.queueHoverPick();
  }

  private removeModel(id: string): void {
    const idx = this.state.models.findIndex((m) => m.id === id);
    if (idx < 0) return;
    const [removed] = this.state.models.splice(idx, 1);
    this.expanded.delete(id);
    for (const pane of this.panes) {
      pane.picker.removeModel(id);
      pane.renderer.disposeModel(id);
      pane.display.hidden.delete(id);
      pane.display.colors.delete(id);
    }
    const bvhWorker = this.bvhWorkers.get(id);
    if (bvhWorker) {
      bvhWorker.terminate();
      this.bvhWorkers.delete(id);
    }
    this.bvhBuilding.delete(id);
    this.bvhNodes.delete(id);
    this.bvhData.delete(id);
    const edgeWorker = this.edgeWorkers.get(id);
    if (edgeWorker) {
      edgeWorker.terminate();
      this.edgeWorkers.delete(id);
    }
    this.edgeData.delete(id);
    if (this.state.locked?.modelId === id) this.state.locked = null;
    if (this.state.hover?.modelId === id) this.state.hover = null;
    if (this.state.activeId === id) {
      const next = this.state.models.find((m) => this.isModelVisible(m, this.view)) ?? this.state.models[0] ?? null;
      this.state.activeId = next?.id ?? null;
      if (next) this.expanded.add(next.id);
    }
    this.afterSceneRemoval();
    this.showToast(`已移除模型 · ${removed.name}`, 'info');
  }

  private closeActive(): void {
    if (this.state.activeId) this.removeModel(this.state.activeId);
  }

  private clearScene(): void {
    if (this.state.models.length === 0) return;
    for (const m of [...this.state.models]) this.removeModel(m.id);
    this.showToast('已移除全部模型', 'info');
  }

  private afterSceneRemoval(): void {
    if (!this.paneHasVisible(this.view)) {
      this.state.locked = null;
      this.state.hover = null;
      this.state.pointerInside = false;
    }
    for (const pane of this.panes) {
      const b = this.visibleBounds(pane);
      const aspect = this.paneAspect(pane);
      if (b) pane.camera.fit(b.center, b.radius, aspect);
      else pane.camera.resetView([0, 0, 0], 1, aspect);
      pane.camera.updateClip();
      pane.picker.invalidate();
      pane.lastStats = null;
    }
    this.lastStats = null;
    this.refreshSceneUi();
    this.lastDetailsKey = '';
  }

  // ───────────────────────────── Camera actions ─────────────────────────────

  private viewportAspect(): number {
    if (this.renderer && this.renderer.viewportHeight > 0) return this.renderer.viewportWidth / this.renderer.viewportHeight;
    const rect = $('viewport-wrap').getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 ? rect.width / rect.height : 16 / 9;
  }

  private visibleBounds(pane: ViewPane = this.view): { center: [number, number, number]; radius: number } | null {
    const visible = this.state.models.filter((m) => this.isModelVisible(m, pane));
    if (visible.length === 0) return null;
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (const m of visible) {
      for (let k = 0; k < 3; k++) {
        if (m.mesh.bounds.min[k] < min[k]) min[k] = m.mesh.bounds.min[k];
        if (m.mesh.bounds.max[k] > max[k]) max[k] = m.mesh.bounds.max[k];
      }
    }
    const center: [number, number, number] = [min[0] / 2 + max[0] / 2, min[1] / 2 + max[1] / 2, min[2] / 2 + max[2] / 2];
    let radius = Math.hypot(halfExtent(min[0], max[0]), halfExtent(min[1], max[1]), halfExtent(min[2], max[2]));
    if (!Number.isFinite(radius) || radius === 0) radius = Math.max(...visible.map((m) => m.mesh.radius), 0.5);
    return { center, radius };
  }

  private syncSceneBounds(): void {
    for (const pane of this.panes) {
      const b = this.visibleBounds(pane);
      if (b) pane.camera.setSceneBounds(b.center, b.radius);
      // With nothing visible, keep the last bounds. The next show recomputes the exact
      // visible bounds without touching distance / target / yaw / pitch.
      pane.picker.invalidate();
    }
  }

  private fitScene(): void {
    const b = this.visibleBounds();
    if (!b) return;
    this.camera.fit(b.center, b.radius, this.viewportAspect());
    this.afterCameraAction();
  }

  private resetView(): void {
    const b = this.visibleBounds();
    if (!b) return;
    this.camera.resetView(b.center, b.radius, this.viewportAspect());
    this.afterCameraAction();
  }

  private toggleProjection(): void {
    if (!this.renderer) return;
    this.camera.setProjection(this.camera.projection === 'orthographic' ? 'perspective' : 'orthographic');
    this.camera.updateClip();
    this.picker.invalidate();
    this.cancelPendingHover();
    this.state.hover = null;
    this.updatePaneChrome();
    this.syncDisplayControls();
    this.updateMarkers();
    if (!this.state.locked) this.renderPickPanel();
    this.updateStatusCoords();
    this.scheduleRender();
    if (this.state.pointerInside) this.queueHoverPick();
  }

  private fitModel(id: string): void {
    const model = this.state.models.find((m) => m.id === id);
    if (!model) return;
    if (!this.isModelVisible(model, this.view)) {
      this.display.hidden.delete(id);
      this.refreshSceneUi();
    }
    this.camera.fit(model.mesh.center, model.mesh.radius, this.viewportAspect());
    this.afterCameraAction();
  }

  private fitActive(): void {
    if (this.state.activeId) this.fitModel(this.state.activeId);
  }

  private setViewPreset(preset: ViewPreset): void {
    const b = this.visibleBounds();
    if (!b) return;
    this.camera.setPreset(preset);
    this.camera.fit(b.center, b.radius, this.viewportAspect());
    this.afterCameraAction();
  }

  private afterCameraAction(): void {
    this.camera.updateClip();
    this.picker.invalidate();
    this.cancelPendingHover();
    this.state.hover = null;
    this.updateMarkers();
    if (!this.state.locked) {
      this.renderPickPanel();
      this.updateStatusCoords();
    }
    this.scheduleRender();
    if (this.state.pointerInside) this.queueHoverPick();
  }

  // ───────────────────────────── Rendering ─────────────────────────────

  private renderSettings(pane: ViewPane = this.view): RenderSettings {
    const s = this.state;
    const d = pane.display;
    let selection: SelectionOverlay | null = null;
    if (s.locked) {
      if (s.locked.kind === 'face') selection = { modelId: s.locked.modelId, kind: 'face', faceIndex: s.locked.faceIndex };
      else if (s.locked.kind === 'line') selection = { modelId: s.locked.modelId, kind: 'line', segmentIndex: s.locked.segmentIndex };
      else if (s.locked.kind === 'edge') {
        selection = {
          modelId: s.locked.modelId,
          kind: 'edge',
          vertexA: s.locked.endpoints[0],
          vertexB: s.locked.endpoints[1],
        };
      }
    }
    return {
      style: d.style,
      wireOverlay: d.wireOverlay,
      showGrid: d.showGrid,
      backlight: d.backlight,
      backgroundColor: d.backgroundColor,
      pointSize: d.pointSize,
      selection,
    };
  }

  private scheduleRender(): void {
    if (this.renderRaf) return;
    this.renderRaf = requestAnimationFrame(() => {
      this.renderRaf = 0;
      this.renderNow();
    });
  }

  private renderNow(): void {
    if (this.panes.length === 0) return;
    try {
      for (const pane of this.panes) {
        const models = this.paneModels(pane);
        const hasVisible = this.paneHasVisible(pane);
        const stats = pane.renderer.render(models, pane.camera, this.renderSettings(pane));
        pane.lastStats = stats;
        pane.statsChip.hidden = !hasVisible;
        if (hasVisible) {
          pane.statsChip.textContent = `${formatCount(stats.triangles)} 三角面 · ${stats.drawCalls} 次绘制 · ${stats.renderMs.toFixed(1)} ms`;
        }
        renderAxisGizmo(pane.axis, pane.camera);
      }
      this.lastStats = this.view.lastStats;
      this.updatePerfUi();
      this.updateMarkers();
    } catch (err) {
      console.error(err);
      this.showToast(`渲染失败：${this.errorMessage(err)}`, 'error', undefined, 6000);
    }
  }

  private updatePerfUi(): void {
    const stats = this.view.lastStats;
    if (!stats) {
      $('status-perf').textContent = '— ms';
      return;
    }
    const drawMs = stats.renderMs;
    $('status-perf').textContent = `${drawMs < 10 ? drawMs.toFixed(2) : drawMs.toFixed(1)} ms · ${stats.drawCalls} 次绘制`;
  }

  private handleResize(): void {
    if (this.panes.length === 0) return;
    let anyChanged = false;
    for (const pane of this.panes) {
      const beforeW = pane.renderer.viewportWidth;
      const beforeH = pane.renderer.viewportHeight;
      if (!this.resizePaneToDom(pane)) continue;
      pane.picker.invalidate();
      if (Math.abs(beforeW - pane.renderer.viewportWidth) > 0.5 || Math.abs(beforeH - pane.renderer.viewportHeight) > 0.5) {
        anyChanged = true;
      }
    }
    if (anyChanged) {
      this.state.hover = null;
      this.updateMarkers();
      if (!this.state.locked) this.renderPickPanel();
      this.updateStatusCoords();
    }
    this.scheduleRender();
    if (this.state.pointerInside) this.scheduleHoverAfterCamera();
  }

  // ───────────────────────────── File loading ─────────────────────────────

  private async openFileDialog(): Promise<void> {
    if (this.state.loading) {
      this.showToast('正在载入模型，请等待完成或取消当前任务。', 'info');
      return;
    }
    if (this.bridge) {
      try {
        const entries = await this.bridge.openObjDialog();
        await this.loadPathEntries(entries);
      } catch (err) {
        this.showToast(`无法打开文件选择器：${this.errorMessage(err)}`, 'error');
      }
    } else {
      $<HTMLInputElement>('file-input').click();
    }
  }

  private async loadPathEntries(entries: Array<{ path: string; name: string; size: number; data: Uint8Array | ArrayBuffer; error?: string }>): Promise<void> {
    for (const entry of entries) {
      if (this.state.loading) break;
      if (entry.error) {
        this.showToast(`无法打开 ${entry.name}：${entry.error}`, 'error');
        continue;
      }
      const buffer = bufferToTransferable(entry.data);
      await this.loadBuffer({ name: entry.name, path: entry.path, size: entry.size || buffer.byteLength, buffer });
    }
  }

  private async loadBrowserFiles(files: File[]): Promise<void> {
    if (files.length === 0) return;
    const objFiles: File[] = [];
    for (const f of files) {
      if (/\.obj$/i.test(f.name)) objFiles.push(f);
      else this.showToast(`已忽略 ${f.name}：当前版本支持的模型格式为 .obj`, 'warn');
    }
    for (const file of objFiles) {
      if (this.state.loading) break;
      try {
        const buffer = await file.arrayBuffer();
        const path = this.bridge?.getPathForFile(file) || file.name;
        await this.loadBuffer({ name: file.name, path, size: file.size, buffer });
      } catch (err) {
        this.showToast(`读取 ${file.name} 失败：${this.errorMessage(err)}`, 'error');
      }
    }
  }

  private async openPath(path: string): Promise<void> {
    if (!this.bridge) return;
    if (this.state.loading) {
      this.showToast('正在载入模型，请稍候。', 'info');
      return;
    }
    try {
      const entry = await this.bridge.readObjPath(path);
      if (entry.error) {
        this.showToast(`无法打开 ${entry.name}：${entry.error}`, 'error');
        return;
      }
      const buffer = bufferToTransferable(entry.data);
      await this.loadBuffer({ name: entry.name, path: entry.path, size: entry.size || buffer.byteLength, buffer });
    } catch (err) {
      this.showToast(`无法打开文件：${this.errorMessage(err)}`, 'error');
    }
  }

  private async openRecent(index: number): Promise<void> {
    const item = this.state.recent[index];
    if (!item) return;
    if (!this.bridge) {
      this.showToast('浏览器预览无法按本地路径重新打开，请使用“打开模型”。', 'info');
      return;
    }
    await this.openPath(item.path);
  }

  private cancelLoading(): void {
    const job = this.currentJob;
    if (!job) return;
    job.abort();
    this.showToast('已取消载入', 'info');
  }

  private loadBuffer(opts: LoadBufferOptions): Promise<boolean> {
    if (this.state.loading) {
      this.showToast('正在载入其它模型，请等待完成或取消当前任务。', 'info');
      return Promise.resolve(false);
    }
    return new Promise<boolean>((resolve) => {
      const requestId = ++this.requestSeq;
      const started = performance.now();
      const size = opts.size || opts.buffer.byteLength;
      let worker: Worker;
      try {
        worker = new Worker(new URL('./workers/obj.worker.ts', import.meta.url), { type: 'module' });
      } catch (err) {
        this.showToast(`无法启动解析线程：${this.errorMessage(err)}`, 'error');
        resolve(false);
        return;
      }
      let settled = false;
      this.state.loading = {
        requestId,
        name: opts.name,
        size,
        progress: 0.02,
        status: '读取文件 · 准备在后台解析',
        startedAt: started,
        elapsed: 0,
      };
      const cleanup = (): void => {
        worker.terminate();
        if (this.currentJob?.requestId === requestId) this.currentJob = null;
        if (this.state.loading?.requestId === requestId) this.state.loading = null;
        this.syncLoadingUi();
        this.syncWelcomeState();
        this.syncOpenAvailability();
        this.updateSceneStatus();
      };
      const settle = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(ok);
      };
      this.currentJob = {
        requestId,
        worker,
        abort: () => {
          if (settled) return;
          settle(false);
        },
      };
      this.syncLoadingUi();
      this.syncWelcomeState();
      this.syncOpenAvailability();
      this.updateSceneStatus();

      worker.onmessage = (event: MessageEvent) => {
        const msg = event.data as
          | { type: 'progress'; requestId: number; progress: number; elapsed: number }
          | { type: 'done'; requestId: number; mesh: MeshBuffers; elapsed: number }
          | { type: 'error'; requestId: number; message: string };
        if (!msg || msg.requestId !== requestId || settled) return;
        if (msg.type === 'progress') {
          const loading = this.state.loading;
          if (!loading || loading.requestId !== requestId) return;
          loading.progress = 0.04 + msg.progress * 0.83;
          loading.elapsed = performance.now() - started;
          loading.status = '解析顶点、法向、面片与拓扑…';
          this.syncLoadingUi();
          this.updateSceneStatus();
          return;
        }
        if (msg.type === 'error') {
          this.showToast(`无法解析 ${opts.name}：${msg.message}`, 'error', undefined, 6500);
          settle(false);
          return;
        }

        // done
        const mesh = msg.mesh;
        if (!mesh || mesh.stats.vertices === 0 || (mesh.stats.faces === 0 && mesh.stats.lineSegments === 0 && mesh.stats.points === 0)) {
          this.showToast(`${opts.name} 中没有可显示的几何体（空文件或无有效 v / f / l / p 记录）。`, 'warn', undefined, 5000);
          settle(false);
          return;
        }
        const loading = this.state.loading;
        if (loading && loading.requestId === requestId) {
          loading.progress = 0.96;
          loading.status = '建立 GPU 缓冲区并绘制首帧…';
          this.syncLoadingUi();
        }
        try {
          const hadVisible = new Map<ViewPane, boolean>();
          for (const pane of this.panes) hadVisible.set(pane, this.paneHasVisible(pane));
          const id = `mdl-${++this.modelSeq}`;
          const model: SceneModel = {
            id,
            name: opts.name,
            path: opts.path,
            sizeBytes: size,
            color: MODEL_COLORS[this.state.models.length % MODEL_COLORS.length].hex,
            visible: true,
            mesh,
            loadedAt: Date.now(),
            loadMs: 0,
          };
          this.state.models.push(model);
          this.state.activeId = id;
          this.state.hover = null;
          this.expanded.add(id);
          for (const pane of this.panes) pane.picker.registerModel(model);
          if (mesh.stats.triangles > 0) {
            this.startBvhBuild(model);
            this.startEdgeBuild(model);
          }
          for (const pane of this.panes) {
            const bounds = this.visibleBounds(pane);
            if (bounds) {
              if (!hadVisible.get(pane)) pane.camera.resetView(bounds.center, bounds.radius, this.paneAspect(pane));
              else pane.camera.fit(bounds.center, bounds.radius, this.paneAspect(pane));
            }
            pane.camera.updateClip();
            pane.picker.invalidate();
          }
          this.lastDetailsKey = '';
          // Upload + first frame happen before we declare the load complete. This makes the
          // reported load time honest and avoids a hidden hitch after the progress card closes.
          this.renderNow();
          const totalMs = performance.now() - started;
          model.loadMs = totalMs;
          this.addRecent({ name: opts.name, path: opts.path, size });
          settle(true);
          this.refreshSceneUi();
          if (this.state.pointerInside) this.queueHoverPick();
          const warn = mesh.stats.warnings > 0 ? ` · ${mesh.stats.warnings} 条容错警告` : '';
          this.showToast(
            `${opts.name} 已载入 · ${meshSummary(mesh.stats)} · ${formatDuration(totalMs)}${warn}`,
            'success',
            undefined,
            4300,
          );
        } catch (err) {
          console.error(err);
          this.showToast(`载入 ${opts.name} 后建立视图失败：${this.errorMessage(err)}`, 'error', undefined, 6500);
          settle(false);
        }
      };
      worker.onerror = (event) => {
        if (settled) return;
        this.showToast(`解析 ${opts.name} 时后台线程异常：${event.message || '未知错误'}`, 'error', undefined, 6500);
        settle(false);
      };
      try {
        worker.postMessage({ type: 'parse', requestId, buffer: opts.buffer }, [opts.buffer]);
      } catch (err) {
        this.showToast(`无法投递解析任务：${this.errorMessage(err)}`, 'error');
        settle(false);
      }
    });
  }

  private startBvhBuild(model: SceneModel): void {
    if (model.mesh.stats.triangles === 0) return;
    const mesh = model.mesh;
    const requestId = ++this.bvhRequestSeq;
    this.bvhBuilding.add(model.id);
    for (const pane of this.panes) pane.picker.markBuilding(model.id);
    this.updateBvhStatus();
    let worker: Worker;
    try {
      worker = new Worker(new URL('./workers/bvh.worker.ts', import.meta.url), { type: 'module' });
    } catch (err) {
      for (const pane of this.panes) pane.picker.setBvhError(model.id, this.errorMessage(err));
      this.bvhBuilding.delete(model.id);
      this.updateBvhStatus();
      return;
    }
    this.bvhWorkers.set(model.id, worker);
    worker.onmessage = (event: MessageEvent) => {
      const msg = event.data as
        | { type: 'done'; requestId: number; data: Parameters<ScenePicker['setBVH']>[1]; elapsed: number }
        | { type: 'error'; requestId: number; message: string };
      if (!msg || (msg.type !== 'done' && msg.type !== 'error')) return;
      if (this.bvhWorkers.get(model.id) !== worker) return;
      this.bvhWorkers.delete(model.id);
      this.bvhBuilding.delete(model.id);
      worker.terminate();
      const alive = this.state.models.some((m) => m.id === model.id);
      if (alive) {
        if (msg.type === 'done') {
          this.bvhData.set(model.id, msg.data);
          for (const pane of this.panes) pane.picker.setBVH(model.id, msg.data, mesh);
          this.bvhNodes.set(model.id, msg.data.left.length);
        } else {
          for (const pane of this.panes) pane.picker.setBvhError(model.id, msg.message);
          console.warn('BVH build failed', msg.message);
        }
      }
      this.updateBvhStatus();
      if (this.state.pointerInside && !this.drag) {
        if (!this.state.locked) this.renderPickPanel();
        this.updateStatusCoords();
        this.queueHoverPick();
      }
    };
    worker.onerror = (event) => {
      if (this.bvhWorkers.get(model.id) !== worker) return;
      this.bvhWorkers.delete(model.id);
      this.bvhBuilding.delete(model.id);
      worker.terminate();
      if (this.state.models.some((m) => m.id === model.id)) {
        for (const pane of this.panes) pane.picker.setBvhError(model.id, event.message || 'worker error');
      }
      this.updateBvhStatus();
    };
    try {
      const positions = mesh.positions.slice();
      const triangleIndices = mesh.triangleIndices.slice();
      worker.postMessage(
        { type: 'build', requestId, positions, triangleIndices },
        [positions.buffer, triangleIndices.buffer],
      );
    } catch (err) {
      this.bvhWorkers.delete(model.id);
      this.bvhBuilding.delete(model.id);
      worker.terminate();
      for (const pane of this.panes) pane.picker.setBvhError(model.id, this.errorMessage(err));
      this.updateBvhStatus();
    }
  }

  private startEdgeBuild(model: SceneModel): void {
    const mesh = model.mesh;
    if (mesh.stats.triangles === 0) return;
    const requestId = ++this.edgeRequestSeq;
    let worker: Worker;
    try {
      worker = new Worker(new URL('./workers/edge.worker.ts', import.meta.url), { type: 'module' });
    } catch (err) {
      for (const pane of this.panes) pane.picker.setEdgeError(model.id, this.errorMessage(err));
      return;
    }
    this.edgeWorkers.set(model.id, worker);
    worker.onmessage = (event: MessageEvent) => {
      const msg = event.data as
        | { type: 'done'; requestId: number; data: EdgeTopologyData; elapsed: number }
        | { type: 'error'; requestId: number; message: string };
      if (!msg || (msg.type !== 'done' && msg.type !== 'error')) return;
      if (this.edgeWorkers.get(model.id) !== worker) return;
      this.edgeWorkers.delete(model.id);
      worker.terminate();
      if (!this.state.models.some((m) => m.id === model.id)) return;
      if (msg.type === 'done') {
        this.edgeData.set(model.id, msg.data);
        for (const pane of this.panes) pane.picker.setEdgeTopology(model.id, msg.data);
      } else {
        for (const pane of this.panes) pane.picker.setEdgeError(model.id, msg.message);
        console.warn('Edge topology build failed', msg.message);
      }
      if (this.state.pointerInside && !this.drag && !this.state.locked) {
        this.queueHoverPick();
      }
    };
    worker.onerror = (event) => {
      if (this.edgeWorkers.get(model.id) !== worker) return;
      this.edgeWorkers.delete(model.id);
      worker.terminate();
      if (this.state.models.some((m) => m.id === model.id)) {
        for (const pane of this.panes) pane.picker.setEdgeError(model.id, event.message || 'worker error');
      }
    };
    try {
      const triangleIndices = mesh.triangleIndices.slice();
      const triangleFace = mesh.triangleFace.slice();
      const polygonOffsets = mesh.polygonOffsets.slice();
      const polygonVertices = mesh.polygonVertices.slice();
      worker.postMessage(
        { type: 'build', requestId, vertexCount: mesh.stats.vertices, triangleIndices, triangleFace, polygonOffsets, polygonVertices },
        [triangleIndices.buffer, triangleFace.buffer, polygonOffsets.buffer, polygonVertices.buffer],
      );
    } catch (err) {
      this.edgeWorkers.delete(model.id);
      worker.terminate();
      for (const pane of this.panes) pane.picker.setEdgeError(model.id, this.errorMessage(err));
    }
  }

  // ───────────────────────────── Keyboard & actions ─────────────────────────────

  private isTypingTarget(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (!$('color-picker-backdrop').hidden) {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.closeColorPicker(false);
      }
      return;
    }
    if (this.isTypingTarget(e.target)) return;
    const modalOpen = !$('modal-backdrop').hidden;
    if (modalOpen) {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.closeModal();
      }
      return;
    }
    if (this.menus?.isOpen) return; // MenuController handles Escape in capture phase.
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (ctrl && key === 'n') {
      e.preventDefault();
      void this.newProjectWindow();
      return;
    }
    if (ctrl && key === 'o') {
      e.preventDefault();
      void this.openFileDialog();
      return;
    }
    if (ctrl && e.shiftKey && key === 's') {
      e.preventDefault();
      void this.saveScreenshot();
      return;
    }
    if (ctrl && key === 'c') {
      if (this.currentPick()) {
        e.preventDefault();
        void this.copyCoords();
      }
      return;
    }
    if (ctrl || e.altKey) return;
    if (e.key === 'Escape') {
      if (this.state.locked) {
        e.preventDefault();
        this.unlockSelection();
      }
      return;
    }
    if (e.key === 'F1') {
      e.preventDefault();
      this.showShortcuts();
      return;
    }
    if (e.key === '1') this.setStyle('flat');
    else if (e.key === '2') this.setStyle('wireframe');
    else if (e.key === '3') this.setStyle('smooth');
    else if (key === 'f') this.fitScene();
    else if (key === 'r') this.resetView();
    else if (key === 'w') this.toggleDisplay('wireOverlay');
    else if (key === 'g') this.toggleDisplay('showGrid');
    else if (key === 'b') this.toggleDisplay('backlight');
    else if (key === 'o') this.toggleProjection();
    else if (e.key === '+' || e.key === '=') {
      this.camera.zoomBy(0.8, 0, 0, false);
      this.afterCameraAction();
    } else if (e.key === '-' || e.key === '_') {
      this.camera.zoomBy(1.25, 0, 0, false);
      this.afterCameraAction();
    }
  }

  private async runAction(action: string): Promise<void> {
    if (action === 'newProject') return this.newProjectWindow();
    if (action === 'openObjNewProject') return this.openNewProjectWithObjDialog();
    if (action === 'renameProject') return this.beginRenameProject();
    if (action.startsWith('split:')) {
      this.setViewSplit(action.slice(6) as 'none' | 'h' | 'v');
      return;
    }
    if (action === 'open') return this.openFileDialog();
    if (action === 'screenshot') return this.saveScreenshot();
    if (action === 'closeActive') return this.closeActive();
    if (action === 'clearScene') return this.clearScene();
    if (action === 'quit') {
      window.close();
      return;
    }
    if (action === 'copyCoords') return this.copyCoords();
    if (action === 'copyDetail') return this.copyDetail();
    if (action === 'unlock') return this.unlockSelection();
    if (action === 'fit') return this.fitScene();
    if (action === 'fitActive') return this.fitActive();
    if (action === 'resetView') return this.resetView();
    if (action === 'toggleOverlay') return this.toggleDisplay('wireOverlay');
    if (action === 'toggleGrid') return this.toggleDisplay('showGrid');
    if (action === 'toggleBacklight') return this.toggleDisplay('backlight');
    if (action === 'toggleProjection') return this.toggleProjection();
    if (action === 'toggleLeft') return this.setLeftOpen(!this.state.leftOpen);
    if (action === 'toggleRight') return this.setRightOpen(!this.state.rightOpen);
    if (action.startsWith('style:')) {
      this.setStyle(action.slice(6) as RenderStyle);
      return;
    }
    if (action.startsWith('view:')) {
      this.setViewPreset(action.slice(5) as ViewPreset);
      return;
    }
    if (action.startsWith('pick:')) {
      this.setPickMode(action.slice(5) as PickMode);
      return;
    }
    if (action.startsWith('digits:')) {
      this.setDigits(Number(action.slice(7)));
      return;
    }
    if (action === 'showShortcuts') return this.showShortcuts();
    if (action === 'showAbout') return this.showAbout();
    if (action === 'showRenderInfo') return this.showRenderInfo();
    if (action === 'showPrecisionInfo') return this.showPrecisionInfo();
  }

  private async newProjectWindow(filePaths: string[] = []): Promise<void> {
    if (this.bridge) {
      try {
        await this.bridge.newProjectWindow(filePaths);
      } catch (err) {
        this.showToast(`无法新建工程窗口：${this.errorMessage(err)}`, 'error');
      }
      return;
    }
    const opened = window.open(location.href, '_blank');
    if (!opened) this.showToast('浏览器阻止了新窗口，请允许本站弹出窗口。', 'info');
  }

  private async openNewProjectWithObjDialog(): Promise<void> {
    if (this.state.loading) {
      this.showToast('正在载入模型，请等待完成后再新建工程。', 'info');
      return;
    }
    if (this.bridge) {
      try {
        const paths = await this.bridge.pickObjPathsForNewProject();
        if (paths.length > 0) await this.newProjectWindow(paths);
      } catch (err) {
        this.showToast(`无法新建工程：${this.errorMessage(err)}`, 'error');
      }
      return;
    }
    // Browser preview fallback: choose the files here, then hand them to a freshly
    // opened project window via postMessage (same-origin, structured-clone File[]).
    this.pendingNewProjectSelection = true;
    $<HTMLInputElement>('file-input').click();
  }

  private openBrowserFilesInNewProject(files: File[]): void {
    if (files.length === 0) return;
    const popup = window.open(location.href, '_blank');
    if (!popup) {
      this.showToast('浏览器阻止了新窗口，请允许本站弹出窗口。', 'info');
      return;
    }
    const onReady = (event: MessageEvent): void => {
      if (event.source !== popup || event.origin !== location.origin) return;
      if ((event.data as { type?: string } | null)?.type !== 'meshview:new-project-ready') return;
      window.removeEventListener('message', onReady);
      popup.postMessage({ type: 'meshview:load-new-project-files', files }, location.origin);
    };
    window.addEventListener('message', onReady);
  }

  private errorMessage(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  // ───────────────────────────── Clipboard ─────────────────────────────

  private async copyText(text: string, okMessage: string): Promise<void> {
    try {
      if (this.bridge) {
        await this.bridge.writeClipboard(text);
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        throw new Error('当前环境不支持剪贴板 API');
      }
      this.showToast(okMessage, 'success');
    } catch (err) {
      this.showToast(`复制失败：${this.errorMessage(err)}`, 'error');
    }
  }

  private async copyCoords(): Promise<void> {
    const info = this.currentPick();
    if (!info) {
      this.showToast('当前没有可复制的拾取信息。', 'info');
      return;
    }
    const d = this.state.digits;
    const text = `X: ${fixedCoordinate(info.point[0], d)}\nY: ${fixedCoordinate(info.point[1], d)}\nZ: ${fixedCoordinate(info.point[2], d)}`;
    await this.copyText(text, '已复制拾取点坐标');
  }

  private detailLines(info: PickedInfo): string[] {
    const model = this.state.models.find((m) => m.id === info.modelId);
    const d = this.state.digits;
    const lines: string[] = [];
    lines.push('MeshView Studio · 拾取详情');
    lines.push(`模型: ${model?.name ?? info.modelId}`);
    lines.push(`类型: ${kindLabel(info)} ${indexLabel(info)}`);
    if (info.kind === 'face') {
      lines.push(`模型面索引(1基): ${info.faceIndex + 1}`);
      lines.push(`三角片索引(0基): ${info.triangleIndex}`);
      lines.push(`多边形边数: ${info.polygonSize}`);
      lines.push(`面上点坐标: ${info.point.map((v) => fixedCoordinate(v, d)).join(', ')}`);
      lines.push(`面质心坐标: ${info.faceCentroid.map((v) => fixedCoordinate(v, d)).join(', ')}`);
      lines.push(`面法向: ${info.faceNormal.map((v) => formatNormal(v).replace(/−/g, '-')).join(', ')}`);
      lines.push(`面积: ${formatSignedCompact(info.area, 8).replace(/−/g, '-')}`);
      lines.push(`重心坐标: ${info.barycentric.map((v) => v.toFixed(6)).join(', ')}`);
      lines.push('面顶点:');
      const mesh = model?.mesh;
      if (mesh) {
        for (const vi of info.vertexIndices) {
          const p = vi * 3;
          lines.push(`  v${vi + 1}: ${[mesh.positions[p], mesh.positions[p + 1], mesh.positions[p + 2]].map((v) => fixedCoordinate(v, d)).join(', ')}`);
        }
      }
    } else if (info.kind === 'vertex') {
      lines.push(`模型顶点索引(1基): ${info.vertexIndex + 1}`);
      lines.push(`类型: ${info.standalonePoint ? '独立点元 (p)' : '网格顶点 (v)'}`);
      lines.push(`坐标: ${info.point.map((v) => fixedCoordinate(v, d)).join(', ')}`);
    } else if (info.kind === 'line') {
      lines.push(`模型线段索引(1基): ${info.segmentIndex + 1}`);
      lines.push(`端点(1基): v${info.endpoints[0] + 1} ↔ v${info.endpoints[1] + 1}`);
      lines.push(`线上点坐标: ${info.point.map((v) => fixedCoordinate(v, d)).join(', ')}`);
      lines.push(`长度: ${formatSignedCompact(info.length, 8).replace(/−/g, '-')}`);
    } else {
      lines.push(`网格边索引(1基): ${info.edgeIndex + 1}`);
      lines.push(`类型: ${info.boundary ? '原模型多边形边界边' : '多边形内三角剖分对角线'}`);
      lines.push(`端点(1基): v${info.endpoints[0] + 1} ↔ v${info.endpoints[1] + 1}`);
      lines.push(`边上点坐标: ${info.point.map((v) => fixedCoordinate(v, d)).join(', ')}`);
      lines.push(`长度: ${formatSignedCompact(info.length, 8).replace(/−/g, '-')}`);
      lines.push(`邻接面片数: ${info.adjacentFaces.length}`);
      for (const f of info.adjacentFaces) {
        lines.push(`  面 #${f.faceIndex + 1}: ${f.polygonSize} 边形, 面积 ${formatSignedCompact(f.area, 8).replace(/−/g, '-')}`);
        lines.push(`    法向: ${f.normal.map((v) => formatNormal(v).replace(/−/g, '-')).join(', ')}`);
        lines.push(`    质心: ${f.centroid.map((v) => fixedCoordinate(v, d)).join(', ')}`);
      }
    }
    return lines;
  }

  private async copyDetail(): Promise<void> {
    const info = this.currentPick();
    if (!info) {
      this.showToast('当前没有可复制的拾取详情。', 'info');
      return;
    }
    await this.copyText(this.detailLines(info).join('\n'), '已复制完整拾取详情');
  }

  // ───────────────────────────── Screenshot ─────────────────────────────

  private async saveScreenshot(): Promise<void> {
    if (!this.renderer || !this.paneHasVisible(this.view)) {
      this.showToast('视口中还没有可导出的模型。', 'info');
      return;
    }
    try {
      this.renderNow();
      const canvas = this.view.canvas;
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('无法生成 PNG 数据');
      const active = this.state.models.find((m) => m.id === this.state.activeId);
      const base = safeFileName((active?.name ?? 'meshview').replace(/\.obj$/i, ''));
      const fileName = `${base}-snapshot.png`;
      if (this.bridge) {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const result = await this.bridge.savePng(bytes, fileName);
        if (result.saved) {
          this.showToast(`视图快照已保存${result.path ? ` · ${result.path}` : ''}`, 'success', undefined, 4800);
        } else if (result.error) {
          this.showToast(`保存快照失败：${result.error}`, 'error');
        }
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1500);
        this.showToast(`已导出 ${fileName}`, 'success');
      }
    } catch (err) {
      this.showToast(`导出视图快照失败：${this.errorMessage(err)}`, 'error');
    }
  }

  // ───────────────────────────── Modals ─────────────────────────────

  private openModal(html: string): void {
    $('modal-body').innerHTML = html;
    $('modal-backdrop').hidden = false;
    ($('modal-close') as HTMLButtonElement).focus({ preventScroll: true });
  }

  private closeModal(): void {
    if ($('modal-backdrop').hidden) return;
    $('modal-backdrop').hidden = true;
    $('modal-body').innerHTML = '';
    $<HTMLCanvasElement>('viewport').focus({ preventScroll: true });
  }

  private async appMeta(): Promise<{ version: string; electron: string; chrome: string; node: string; platform: string }> {
    if (this.bridge) {
      try {
        return await this.bridge.getAppInfo();
      } catch {
        /* ignore */
      }
    }
    return { version: '0.1.0', electron: '—', chrome: '—', node: '—', platform: 'web' };
  }

  private async showAbout(): Promise<void> {
    const meta = await this.appMeta();
    const info = this.renderer?.getRendererInfo();
    this.openModal(
      `<div class="modal-eyebrow">ABOUT MESHVIEW STUDIO</div>` +
        `<div class="modal-brand">` +
        `<span class="model-glyph" style="width:42px;height:42px;border-radius:10px;color:#8cddd6">${icon('cube', 25)}</span>` +
        `<div><div class="modal-brand-name">MESHVIEW <em>STUDIO</em></div><div class="modal-brand-version">版本 ${escapeHtml(meta.version)} · ${this.bridge ? 'Windows 桌面版' : '浏览器预览'} · Electron ${escapeHtml(meta.electron)}</div></div>` +
        `</div>` +
        `<h2 id="modal-title">高精度三维网格查看工作台</h2>` +
        `<p class="modal-lead">面向三角网格与点线几何的本地查看、检查与诊断工具。界面与操作参考 MeshLab，并以现代 GPU 渲染架构重新实现高精度坐标与超大模型的流畅浏览。</p>` +
        `<div class="modal-grid">` +
        `<div class="modal-tile"><b>网格模型完整几何</b><span>多边形（含凹 n 边形）、三角网格、线段、点元、对象 / 组、材质与顶点色；支持负索引与反斜杠续行。</span></div>` +
        `<div class="modal-tile"><b>三种显示样式</b><span>面法向渲染、三角线框、平均顶点法向光滑。支持叠加线框与法向相反面片的双面补光。</span></div>` +
        `<div class="modal-tile"><b>精确拾取</b><span>悬停读取、单击锁定；显示 10 位小数坐标、面质心、法向、面积、重心坐标与所有顶点坐标。</span></div>` +
        `<div class="modal-tile"><b>超大规模与极端尺度</b><span>Float64 原始坐标、局部原点 + double-single GPU 顶点、场景归一化与自适应裁剪面。</span></div>` +
        `</div>` +
        `<div class="modal-note">WebGL 2 渲染器：${escapeHtml(info?.renderer ?? '不可用')}<br>编辑、处理菜单已预留命令与界面入口，当前版本仅提供只读查看能力。</div>`,
    );
  }

  private showShortcuts(): void {
    const row = (keys: string[], label: string): string =>
      `<div class="shortcut-row"><span>${escapeHtml(label)}</span><span class="keys">${keys.map((k) => `<kbd>${escapeHtml(k)}</kbd>`).join('')}</span></div>`;
    this.openModal(
      `<div class="modal-eyebrow">KEYBOARD REFERENCE</div><h2 id="modal-title">快捷键一览</h2>` +
        `<p class="modal-lead">这些快捷键与 MeshLab 的常用手势保持一致，并针对高精度连续查看做了补充。</p>` +
        `<div class="shortcut-grid">` +
        row(['Ctrl', 'N'], '新建工程窗口') +
        row(['Ctrl', 'O'], '打开模型文件') +
        row(['Ctrl', 'Shift', 'S'], '导出当前视图 PNG') +
        row(['F'], '适应窗口（全部可见模型）') +
        row(['R'], '重置为等轴测视角') +
        row(['1'], '渲染样式（面片法向）') +
        row(['2'], '线框样式（三角网格）') +
        row(['3'], '光滑样式（顶点法向）') +
        row(['O'], '切换当前视口的正交 / 透视投影') +
        row(['W'], '显示 / 隐藏叠加线框') +
        row(['G'], '显示 / 隐藏参考网格') +
        row(['B'], '开启 / 关闭背面补光') +
        row(['Esc'], '解除拾取锁定 / 关闭菜单') +
        row(['Ctrl', 'C'], '复制当前拾取点坐标') +
        row(['+ / −'], '以视图中心缩放') +
        row(['Shift', '滚轮'], '快速深度缩放') +
        `<div class="shortcut-row"><span>左键拖动 / 单击</span><span class="keys"><kbd>旋转</kbd><kbd>锁定</kbd></span></div>` +
        `<div class="shortcut-row"><span>右键或中键拖动</span><span class="keys"><kbd>平移视图</kbd></span></div>` +
        `<div class="shortcut-row"><span>右键单击（已锁定时）</span><span class="keys"><kbd>解除拾取锁定</kbd></span></div>` +
        `<div class="shortcut-row"><span>鼠标中键双击</span><span class="keys"><kbd>适应视图</kbd></span></div>` +
        `</div>` +
        `<div class="modal-note">滚轮以光标所在的网格表面点为锚点缩放；Shift + 滚轮加速。视图菜单可水平或垂直分割当前视图。</div>`,
    );
  }

  private showRenderInfo(): void {
    const info = this.renderer?.getRendererInfo();
    const stats = this.lastStats;
    const active = this.state.models.find((m) => m.id === this.state.activeId);
    const nodes = active ? this.bvhNodes.get(active.id) ?? 0 : 0;
    const kv: [string, string][] = [
      ['渲染器', info?.renderer ?? '不可用'],
      ['WebGL 版本', info?.version ?? '—'],
      ['最大纹理尺寸', info ? String(info.maxTextureSize) : '—'],
      ['视口 / 像素', stats ? `${stats.width} × ${stats.height} CSS px · ${stats.pixelWidth} × ${stats.pixelHeight} 帧缓冲` : '—'],
      ['设备像素比', String(window.devicePixelRatio || 1)],
      ['最近一次绘制', stats ? `${stats.drawCalls} 次绘制 · ${formatCount(stats.triangles)} 三角面 · ${stats.lines.toFixed(0)} 线段 · ${stats.points} 点` : '—'],
      ['CPU 提交耗时', stats ? `${stats.renderMs.toFixed(2)} ms（不含 GPU 合成）` : '—'],
      ['场景归一化单位', this.renderer ? formatSignedCompact(this.renderer.sceneUnit, 6) : '—'],
      ['BVH 节点数（当前模型）', nodes ? formatCount(nodes) : active && active.mesh.stats.triangles > 0 ? '构建中 / 不可用' : '—'],
      ['WebGL 上下文', this.renderer ? 'WebGL 2 · 双面光照 · MSAA 抗锯齿' : '不可用'],
      ['桌面运行时', this.bridge ? `Electron ${(navigator.userAgent.match(/Electron\/([\d.]+)/) ?? [])[1] ?? '—'}` : '浏览器预览'],
    ];
    this.openModal(
      `<div class="modal-eyebrow">RENDER DIAGNOSTICS</div><h2 id="modal-title">渲染与性能信息</h2>` +
        `<p class="modal-lead">这些信息对诊断 GPU 驱动、百万面片帧成本与拾取索引状态很有帮助。</p>` +
        `<dl class="modal-kv">${kv.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd>`).join('')}</dl>` +
        `<div class="modal-note">持续性能建议使用桌面版；浏览器预览会受页面合成器与省电策略影响。视口采用事件驱动渲染，静止时不占用 GPU 帧率。</div>`,
    );
  }

  private showPrecisionInfo(): void {
    this.openModal(
      `<div class="modal-eyebrow">PRECISION ARCHITECTURE</div><h2 id="modal-title">数据精度架构说明</h2>` +
        `<p class="modal-lead">为什么 MeshView 能同时处理超大坐标、极小坐标与几乎重叠的薄片？下面是坐标从文件到屏幕的完整路径。</p>` +
        `<div class="modal-grid">` +
        `<div class="modal-tile"><b>① Float64 原始存储</b><span>模型的所有顶点坐标在解析线程中以 IEEE-754 double 保存，不在导入阶段降为 float32；拾取与坐标显示始终读取原始 double。</span></div>` +
        `<div class="modal-tile"><b>② 局部原点 + double-single</b><span>每个模型以包围盒中心为锚点，GPU 顶点保存 (高 float32, 低 float32) 两部分，等效约 48 位相对精度；相机平移也以同样方式拆分。</span></div>` +
        `<div class="modal-tile"><b>③ 场景归一化</b><span>按可见场景半径归一化所有坐标后再计算视图矩阵，因此 1e+30 与 1e−30 尺度的模型都不会使 float32 溢出或下溢。</span></div>` +
        `<div class="modal-tile"><b>④ 聚焦式裁剪面</b><span>近 / 远裁剪面随相机距离收紧，缩放倍率越高，深度缓冲在焦点附近的有效精度越高；配合双精度 CPU 射线求交，拾取坐标不受深度量化影响。</span></div>` +
        `</div>` +
        `<div class="modal-note"><b>关于 1e−8 薄片：</b>当两个薄片的间距远小于像素覆盖时，它们在任意光栅显示器上本就会落到同一像素；随着向光标位置缩放，视图深度范围与薄片间距等比例收紧，两者的遮挡关系会保持正确而不会发生 Z-fighting。建议使用 <kbd>Shift</kbd> + 滚轮快速缩放到目标区域，并用“顶点 / 面”拾取核对两个面片的精确坐标。默认 10 位小数显示足以分辨 1e−8 的间隙；可在“工具”菜单切换至 12 位，或复制完整精度坐标。</div>`,
    );
  }

  // ───────────────────────────── Toasts ─────────────────────────────

  private showToast(message: string, kind: 'info' | 'success' | 'warn' | 'error' = 'info', action?: { label: string; onClick: () => void }, duration = 3600): void {
    const stack = $('toast-stack');
    while (stack.children.length >= 4) stack.firstElementChild?.remove();
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    const ico = kind === 'success' ? 'check' : kind === 'error' ? 'alert' : kind === 'warn' ? 'alert' : 'info';
    el.innerHTML =
      `<span class="toast-ico">${icon(ico, 15)}</span><span class="toast-text">${escapeHtml(message)}</span>`;
    if (action) {
      const btn = document.createElement('button');
      btn.className = 'toast-action';
      btn.type = 'button';
      btn.textContent = action.label;
      btn.addEventListener('click', () => {
        action.onClick();
        dismiss();
      });
      el.appendChild(btn);
    }
    const close = document.createElement('button');
    close.className = 'toast-close';
    close.type = 'button';
    close.setAttribute('aria-label', '关闭通知');
    close.innerHTML = icon('close', 12);
    el.appendChild(close);
    let closed = false;
    let timer = 0;
    const dismiss = (): void => {
      if (closed) return;
      closed = true;
      window.clearTimeout(timer);
      el.classList.add('leaving');
      window.setTimeout(() => el.remove(), 190);
    };
    close.addEventListener('click', dismiss);
    stack.appendChild(el);
    timer = window.setTimeout(dismiss, duration);
  }
}

// ───────────────────────────── Boot ─────────────────────────────

const app = new MeshViewApp();
void app.start().catch((err) => {
  console.error(err);
  const body = document.getElementById('modal-body');
  const backdrop = document.getElementById('modal-backdrop');
  if (body && backdrop) {
    body.innerHTML =
      `<div class="modal-eyebrow">STARTUP ERROR</div><h2 id="modal-title">MeshView Studio 启动失败</h2>` +
      `<p class="modal-lead">${escapeHtml(err instanceof Error ? err.stack || err.message : String(err))}</p>`;
    backdrop.hidden = false;
  }
});
