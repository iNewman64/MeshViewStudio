import { checks, type Check, type Finding, type Job, type Mark, type Mode, type Report, type AuditResult } from '../audit/kernel';
import type { SceneModel } from '../types';
import { icon } from './icons';
import './audit.css';

export class AuditWindow {
  readonly element = document.createElement('section');
  private model?: SceneModel;
  private worker?: Worker;
  private result?: AuditResult;
  private popup?: Window;
  private readonly detach: HTMLButtonElement;
  private marks: Mark[] = [];
  private readonly name: HTMLElement;
  private readonly status: HTMLElement;
  private readonly rows: HTMLElement;
  private readonly run: HTMLButtonElement;
  private readonly hint: HTMLElement;

  constructor(private readonly parent: HTMLElement, private readonly redraw: () => void,
    private readonly reveal: (id: string) => void, private readonly notify: (message: string) => void) {
    const el = this.element;
    el.className = 'audit-window';
    el.hidden = true;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-labelledby', 'audit-title');
    el.innerHTML = `
      <header><strong id="audit-title">网格质量总览</strong>
        <button class="text-btn" id="audit-detach">独立窗口</button>
        <button class="icon-btn" aria-label="关闭网格质量总览">${icon('close', 16)}</button></header>
      <div class="audit-target"><span id="audit-name"></span><button class="btn btn-primary" id="audit-run">审核</button></div>
      <div id="audit-status" role="status"></div>
      <div id="audit-rows"></div>
      <footer>在文件树中选择网格。勾选项目定位问题，右键清除高亮。</footer>`;
    parent.append(el);
    this.name = el.querySelector('#audit-name')!;
    this.run = el.querySelector('#audit-run')!;
    this.status = el.querySelector('#audit-status')!;
    this.rows = el.querySelector('#audit-rows')!;
    this.hint = el.querySelector('footer')!;
    this.detach = el.querySelector('#audit-detach')!;
    this.detach.onclick = () => this.popup ? this.attach() : this.detachWindow();
    el.querySelector('header .icon-btn')!.addEventListener('click', () => this.close());
    window.addEventListener('pagehide', () => this.popup?.close());
    this.run.onclick = () => this.worker ? this.clear() : this.check('full');
    this.rows.onchange = () => {
      if (!this.result) return;
      const selected = this.rows.querySelectorAll<HTMLInputElement>('input:checked');
      this.show([...selected].map(input => input.value as Check), this.result.report);
    };
    const handle = el.querySelector('header')!;
    let dx = 0, dy = 0;
    handle.onpointerdown = e => {
      if (this.popup || e.button || (e.target as HTMLElement).closest('button')) return;
      const x = el.offsetLeft, y = el.offsetTop;
      place(x, y);
      dx = e.clientX - x;
      dy = e.clientY - y;
      handle.setPointerCapture(e.pointerId);
    };
    const place = (x: number, y: number) => {
      el.style.left = Math.max(0, Math.min(x, parent.clientWidth - el.offsetWidth)) + 'px';
      el.style.top = Math.max(0, Math.min(y, parent.clientHeight - el.offsetHeight)) + 'px';
    };
    handle.onpointermove = e => {
      if (handle.hasPointerCapture(e.pointerId)) place(e.clientX - dx, e.clientY - dy);
    };
    const resize = new ResizeObserver(() => {
      if (!this.popup && !el.hidden) place(el.offsetLeft, el.offsetTop);
    });
    resize.observe(el);
    resize.observe(parent);
  }

  // Move the existing panel between documents. Selection, worker and report
  // stay in the project so model data never crosses a window boundary.
  private detachWindow() {
    const rect = this.parent.getBoundingClientRect();
    const left = Math.round(window.screenX + rect.left);
    const top = Math.round(window.screenY + rect.top);
    const popup = window.open('about:blank', 'meshview-audit',
      `popup,width=340,height=580,left=${left},top=${top}`);
    if (!popup) return this.notify('请允许打开独立窗口');
    this.popup = popup;
    const doc = popup.document;
    doc.title = '网格质量总览';
    doc.documentElement.lang = 'zh-CN';
    for (const style of document.querySelectorAll('link[rel="stylesheet"], style')) {
      const copy = style.cloneNode(true);
      if (copy instanceof HTMLLinkElement) copy.href = (style as HTMLLinkElement).href;
      doc.head.append(copy);
    }
    this.detach.textContent = '返回主窗口';
    doc.body.className = 'audit-popout';
    doc.body.append(this.element);
    popup.addEventListener('pagehide', () => {
      if (this.popup !== popup) return;
      this.popup = undefined;
      this.attach();
      this.close();
    }, { once: true });
    popup.addEventListener('keydown', e => {
      if (e.key === 'Escape') this.clear();
    });
  }

  private attach() {
    const popup = this.popup;
    this.popup = undefined;
    this.parent.append(this.element);
    this.detach.textContent = '独立窗口';
    popup?.close();
  }

  get layers(): readonly Mark[] { return this.marks; }

  select(model?: SceneModel) {
    if (model === this.model) return;
    this.model = model;
    this.result = undefined;
    this.clear();
  }

  open() {
    if (!this.element.hidden) { this.popup?.focus(); this.run.focus(); return; }
    this.clear();
    this.element.hidden = false;
    this.render();
    this.run.focus();
  }

  private close() {
    this.element.hidden = true;
    if (this.popup) this.attach();
    this.element.removeAttribute('style');
    this.clear();
  }

  clear(): boolean {
    const hadWork = !!this.worker || this.marks.length > 0;
    this.worker?.terminate();
    this.worker = undefined;
    this.marks = [];
    this.render();
    if (hadWork) this.redraw();
    return hadWork;
  }

  private show(keys: Check[], report: Report) {
    if (!this.model) return;
    const modelId = this.model.id;
    this.marks = checks.filter(([id]) => keys.includes(id) && report[id].count)
      .map(([id, , kind, color]) => ({ modelId, indices: report[id].indices, kind, color }));
    if (this.marks.length) this.reveal(modelId);
    this.redraw();
  }

  check(mode: Mode) {
    const model = this.model;
    if (!model?.mesh.triangleIndices.length) return;
    if (mode !== 'full') this.close();
    else this.clear();
    const done = (result: AuditResult) => {
      const { report } = result;
      if (mode === 'full') {
        this.result = result;
        this.render();
      } else {
        this.show([mode], report);
        const label = mode === 'boundary' ? '边界边' : '重叠面片';
        const count = report[mode].count;
        this.notify(count ? `${label} ${count.toLocaleString()}　右键取消高亮` : `未发现${label}`);
      }
    };
    if (mode !== 'full' && this.result) return done(this.result);
    const fail = (message: string) => {
      this.clear();
      if (this.element.hidden) this.notify(message);
      else this.status.textContent = message;
    };
    try {
      const worker = new Worker(new URL('../workers/audit.worker.ts', import.meta.url), { type: 'module' });
      this.worker = worker;
      this.render();
      worker.onmessage = ({ data }: MessageEvent<AuditResult | { error: string }>) => {
        if (this.worker !== worker) return;
        if ('error' in data) return fail(data.error || '审核失败');
        worker.terminate();
        this.worker = undefined;
        done(data);
      };
      worker.onerror = () => { if (this.worker === worker) fail('无法运行网格审核组件'); };
      const { positions, triangleIndices } = model.mesh;
      worker.postMessage({ mode, positions, triangleIndices } satisfies Job);
      if (mode !== 'full') window.setTimeout(() => {
        if (this.worker === worker) this.notify('正在检查网格，右键可取消');
      }, 400);
    } catch {
      fail('无法启动审核，请检查可用内存');
    }
  }

  private render() {
    if (this.element.hidden) return;
    const ready = !!this.model?.mesh.triangleIndices.length;
    this.name.textContent = this.name.title = this.model?.name ?? '未选择模型';
    this.run.disabled = !ready;
    this.run.textContent = this.worker ? '取消' : '审核';
    this.status.className = '';
    this.rows.replaceChildren();
    this.hint.textContent = '在文件树中选择网格。勾选项目定位问题，右键清除高亮。';
    if (this.worker || !this.result?.summary) {
      this.status.textContent = this.worker ? '正在审核…' : ready ? '点击审核查看结果' : '请在文件树中选择含面片的模型';
      return;
    }
    const { topologyErrors, watertight } = this.result.summary;
    this.status.innerHTML =
      `<span class="${topologyErrors ? 'issue' : 'clean'}">${topologyErrors ? '存在拓扑错误' : '未发现拓扑错误'}</span>` +
      `<span class="${watertight ? 'clean' : ''}">${watertight ? '水密' : '非水密'}</span>`;
    const helpText = this.model?.mesh.stats.warnings
      ? '仅审核成功载入的几何。孔洞和边界边不计入拓扑错误。'
      : '孔洞和边界边不计入拓扑错误。右键清除高亮。';
    this.hint.textContent = helpText;
    this.rows.innerHTML = '<div><span>检查项目</span><span>数量</span><span>显示</span></div>';
    for (const [id, label, , color, help] of checks) {
      const { count }: Finding = this.result.report[id];
      const row = document.createElement('label');
      row.title = help;
      row.style.setProperty('--marker', color);
      row.innerHTML = `<span>${label}</span><b>${count.toLocaleString()}</b>
        <input type="checkbox" aria-label="显示${label}" value="${id}" ${count ? '' : 'disabled'}>`;
      const explain = () => { this.hint.textContent = help; };
      row.onmouseenter = explain;
      row.addEventListener('focusin', explain);
      row.onmouseleave = () => { this.hint.textContent = helpText; };
      this.rows.append(row);
    }
  }
}
