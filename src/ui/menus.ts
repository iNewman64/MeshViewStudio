import { icon } from './icons';

export interface MenuState {
  hasModels: boolean;
  hasVisible: boolean;
  activeId: string | null;
  pickAvailable: boolean;
  locked: boolean;
  style: 'flat' | 'wireframe' | 'smooth';
  wireOverlay: boolean;
  showGrid: boolean;
  backlight: boolean;
  pickMode: 'auto' | 'vertex' | 'face' | 'line';
  digits: number;
  leftOpen: boolean;
  rightOpen: boolean;
  viewSplit: 'none' | 'h' | 'v';
  orthographic: boolean;
}

export type MenuEntry =
  | {
      kind: 'item';
      label: string;
      action?: string;
      shortcut?: string;
      reserved?: boolean;
      disabled?: boolean;
      checked?: boolean;
    }
  | { kind: 'section'; label: string }
  | { kind: 'sep' }
  | { kind: 'note'; text: string };

function item(
  label: string,
  action: string | undefined,
  extra: Partial<Extract<MenuEntry, { kind: 'item' }>> = {},
): MenuEntry {
  return { kind: 'item', label, action, ...extra };
}

const sep: MenuEntry = { kind: 'sep' };
const section = (label: string): MenuEntry => ({ kind: 'section', label });
const reserved = (label: string): MenuEntry => ({ kind: 'item', label, reserved: true, disabled: true });

export function buildMenus(s: MenuState): Record<string, MenuEntry[]> {
  return {
    file: [
      item('新建工程窗口', 'newProject', { shortcut: 'Ctrl+N' }),
      item('新建工程并打开 OBJ…', 'openObjNewProject'),
      item('打开 OBJ…', 'open', { shortcut: 'Ctrl+O' }),
      item('重命名当前工程…', 'renameProject'),
      item('载入示例模型', 'loadSample'),
      sep,
      item('导出 PNG…', 'screenshot', { shortcut: 'Ctrl+Shift+S', disabled: !s.hasModels }),
      sep,
      item('关闭当前模型', 'closeActive', { disabled: !s.activeId }),
      item('移除全部模型', 'clearScene', { disabled: !s.hasModels }),
      sep,
      item('退出', 'quit', { shortcut: 'Alt+F4' }),
    ],
    edit: [
      item('撤销', undefined, { reserved: true, disabled: true, shortcut: 'Ctrl+Z' }),
      item('重做', undefined, { reserved: true, disabled: true, shortcut: 'Ctrl+Y' }),
      sep,
      item('复制拾取坐标', 'copyCoords', { shortcut: 'Ctrl+C', disabled: !s.pickAvailable }),
      item('复制拾取详情', 'copyDetail', { disabled: !s.pickAvailable }),
      item('解除拾取锁定', 'unlock', { shortcut: 'Esc', disabled: !s.locked }),
      sep,
      section('网格编辑（预留）'),
      reserved('顶点选择与移动'),
      reserved('面选择与编辑'),
      reserved('删除选中元素'),
      reserved('局部 / 全局变换'),
      reserved('合并或拆分对象'),
    ],
    view: [
      item('渲染样式', 'style:flat', { shortcut: '1', checked: s.style === 'flat' }),
      item('线框样式', 'style:wireframe', { shortcut: '2', checked: s.style === 'wireframe' }),
      item('光滑样式', 'style:smooth', { shortcut: '3', checked: s.style === 'smooth' }),
      sep,
      item('正交投影', 'toggleProjection', { shortcut: 'O', checked: s.orthographic }),
      sep,
      item('叠加三角线框', 'toggleOverlay', { shortcut: 'W', checked: s.wireOverlay, disabled: !s.hasModels }),
      item('参考网格', 'toggleGrid', { shortcut: 'G', checked: s.showGrid, disabled: !s.hasModels }),
      item('背面补光', 'toggleBacklight', { shortcut: 'B', checked: s.backlight, disabled: !s.hasModels }),
      sep,
      item('正视图', 'view:front', { disabled: !s.hasVisible }),
      item('右视图', 'view:right', { disabled: !s.hasVisible }),
      item('顶视图', 'view:top', { disabled: !s.hasVisible }),
      item('等轴测视图', 'view:iso', { disabled: !s.hasVisible }),
      sep,
      item('适应窗口', 'fit', { shortcut: 'F', disabled: !s.hasVisible }),
      item('重置视角', 'resetView', { shortcut: 'R', disabled: !s.hasVisible }),
      sep,
      item('水平分割视图（上下）', 'split:h', { checked: s.viewSplit === 'h' }),
      item('垂直分割视图（左右）', 'split:v', { checked: s.viewSplit === 'v' }),
      item('取消视图分割', 'split:none', { disabled: s.viewSplit === 'none' }),
      sep,
      item('显示左侧工作区', 'toggleLeft', { checked: s.leftOpen }),
      item('显示右侧检查器', 'toggleRight', { checked: s.rightOpen }),
    ],
    mesh: [
      item('聚焦当前模型', 'fitActive', { disabled: !s.activeId }),
      item('聚焦全部可见模型', 'fit', { disabled: !s.hasVisible }),
      sep,
      section('网格编辑（预留）'),
      reserved('删除顶点与面'),
      reserved('选择连通域 / 边界'),
      reserved('边折叠简化'),
      reserved('顶点拖动与变换'),
      reserved('网格布尔运算'),
      reserved('提取边界轮廓'),
    ],
    process: [
      section('滤波与重建（预留）'),
      reserved('拉普拉斯平滑'),
      reserved('二次误差简化（QEM）'),
      reserved('Loop 细分曲面'),
      reserved('孔洞填充'),
      reserved('法向重算与一致化'),
      reserved('坐标变换 / 配准'),
      reserved('网格修复'),
      reserved('采样与重网格化'),
    ],
    tools: [
      item('智能拾取', 'pick:auto', { checked: s.pickMode === 'auto' }),
      item('顶点拾取', 'pick:vertex', { checked: s.pickMode === 'vertex' }),
      item('面片拾取', 'pick:face', { checked: s.pickMode === 'face' }),
      item('线段 / 网格边拾取', 'pick:line', { checked: s.pickMode === 'line' }),
      sep,
      section('坐标显示精度'),
      item('4 位小数', 'digits:4', { checked: s.digits === 4 }),
      item('6 位小数', 'digits:6', { checked: s.digits === 6 }),
      item('8 位小数', 'digits:8', { checked: s.digits === 8 }),
      item('10 位小数', 'digits:10', { checked: s.digits === 10 }),
      item('12 位小数', 'digits:12', { checked: s.digits === 12 }),
      sep,
      item('复制拾取坐标', 'copyCoords', { shortcut: 'Ctrl+C', disabled: !s.pickAvailable }),
      item('复制完整拾取详情', 'copyDetail', { disabled: !s.pickAvailable }),
      item('解除拾取锁定', 'unlock', { shortcut: 'Esc', disabled: !s.locked }),
      sep,
      item('快捷键一览', 'showShortcuts'),
      item('渲染与性能信息', 'showRenderInfo'),
      item('数据精度架构说明', 'showPrecisionInfo'),
    ],
    help: [
      item('快捷键一览', 'showShortcuts', { shortcut: 'F1' }),
      item('数据精度架构说明', 'showPrecisionInfo'),
      sep,
      item('关于 MeshView Studio', 'showAbout'),
    ],
  };
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;'));
}

export class MenuController {
  private readonly menubar: HTMLElement;
  private readonly getEntries: () => Record<string, MenuEntry[]>;
  private readonly onAction: (action: string) => void;
  private openName: string | null = null;
  private readonly onDocPointerDown: (e: PointerEvent) => void;
  private readonly onKeyDownCapture: (e: KeyboardEvent) => void;

  constructor(
    menubar: HTMLElement,
    getEntries: () => Record<string, MenuEntry[]>,
    onAction: (action: string) => void,
  ) {
    this.menubar = menubar;
    this.getEntries = getEntries;
    this.onAction = onAction;

    this.menubar.addEventListener('click', (event) => {
      const target = event.target as HTMLElement;
      const trigger = target.closest('.menu-trigger');
      if (trigger) {
        const root = trigger.closest<HTMLElement>('.menu-root');
        if (!root) return;
        const name = root.dataset.menu ?? '';
        if (this.openName === name) this.close();
        else this.open(name);
        return;
      }
      const itemEl = target.closest<HTMLButtonElement>('.menu-item');
      if (itemEl && !itemEl.disabled && itemEl.dataset.action) {
        const action = itemEl.dataset.action;
        this.close();
        this.onAction(action);
      }
    });

    this.menubar.addEventListener('pointerover', (event) => {
      if (!this.openName) return;
      const trigger = (event.target as HTMLElement).closest<HTMLElement>('.menu-trigger');
      const root = trigger?.closest<HTMLElement>('.menu-root');
      const name = root?.dataset.menu;
      if (name && name !== this.openName) this.open(name);
    });

    this.onDocPointerDown = (event) => {
      if (!this.openName) return;
      const target = event.target as Node;
      if (!this.menubar.contains(target)) this.close();
    };
    this.onKeyDownCapture = (event) => {
      if (event.key === 'Escape' && this.openName) {
        event.preventDefault();
        event.stopPropagation();
        this.close();
        (document.querySelector<HTMLElement>('.menu-trigger') as HTMLElement | null)?.focus();
      }
    };
    document.addEventListener('pointerdown', this.onDocPointerDown, true);
    document.addEventListener('keydown', this.onKeyDownCapture, true);
  }

  get isOpen(): boolean {
    return this.openName !== null;
  }

  close(): void {
    if (!this.openName) return;
    for (const root of this.menubar.querySelectorAll<HTMLElement>('.menu-root.open')) {
      root.classList.remove('open');
      root.querySelector('.menu-trigger')?.setAttribute('aria-expanded', 'false');
    }
    this.openName = null;
  }

  open(name: string): void {
    const entries = this.getEntries()[name];
    if (!entries) return;
    for (const root of this.menubar.querySelectorAll<HTMLElement>('.menu-root')) {
      root.classList.remove('open');
      root.querySelector('.menu-trigger')?.setAttribute('aria-expanded', 'false');
    }
    const root = this.menubar.querySelector<HTMLElement>(`.menu-root[data-menu="${name}"]`);
    const pop = root?.querySelector<HTMLElement>('.menu-pop');
    if (!root || !pop) return;
    pop.innerHTML = entries
      .map((entry) => {
        if (entry.kind === 'sep') return '<div class="menu-sep" role="separator"></div>';
        if (entry.kind === 'section') return `<div class="menu-section">${escapeHtml(entry.label)}</div>`;
        if (entry.kind === 'note') return `<div class="menu-note">${escapeHtml(entry.text)}</div>`;
        const disabled = entry.disabled || entry.reserved ? 'disabled' : '';
        const check = entry.checked ? icon('check', 13) : '';
        const trailing = entry.reserved
          ? '<span class="menu-soon">即将推出</span>'
          : entry.shortcut
            ? `<span class="menu-shortcut">${escapeHtml(entry.shortcut)}</span>`
            : '';
        return (
          `<button class="menu-item" type="button" role="menuitem" ${disabled} ` +
          `data-action="${entry.action ? escapeHtml(entry.action) : ''}">` +
          `<span class="menu-check">${check}</span>` +
          `<span class="menu-label">${escapeHtml(entry.label)}</span>${trailing}</button>`
        );
      })
      .join('');
    root.classList.add('open');
    root.querySelector('.menu-trigger')?.setAttribute('aria-expanded', 'true');
    this.openName = name;
  }
}
