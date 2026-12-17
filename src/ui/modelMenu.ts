import { icon } from './icons';

export function bindModelMenu(tree: HTMLElement, canRestore: () => boolean, isolate: (id: string | null) => void) {
  const menu = document.createElement('div');
  menu.className = 'model-menu';
  menu.setAttribute('role', 'menu');
  menu.hidden = true;
  menu.innerHTML = `<button role="menuitem">${icon('eye', 15)}隔离元素</button>
    <button role="menuitem">${icon('layers', 15)}恢复隔离前的显示</button>`;
  document.body.append(menu);
  const [only, restore] = menu.querySelectorAll('button');
  let target: HTMLElement | null = null;
  function close() {
    menu.hidden = true;
    target?.classList.remove('menu-target');
    target = null;
  }
  tree.addEventListener('contextmenu', e => {
    const node = (e.target as HTMLElement).closest<HTMLElement>('[data-model-id]');
    if (!node) return;
    e.preventDefault();
    close();
    target = node;
    target.classList.add('menu-target');
    restore.hidden = !canRestore();
    menu.hidden = false;
    menu.style.left = Math.min(e.clientX, innerWidth - menu.offsetWidth - 4) + 'px';
    menu.style.top = Math.min(e.clientY, innerHeight - menu.offsetHeight - 4) + 'px';
    only.focus({ preventScroll: true });
  });
  only.onclick = () => {
    const id = target?.dataset.modelId;
    close();
    if (id) isolate(id);
  };
  restore.onclick = () => { close(); isolate(null); };
  document.addEventListener('pointerdown', e => {
    if (!menu.hidden && !menu.contains(e.target as Node)) close();
  }, true);
  menu.addEventListener('keydown', e => {
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.stopPropagation();
      close();
    } else if (!restore.hidden && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault();
      (document.activeElement === only ? restore : only).focus();
    }
  });
  window.addEventListener('blur', close);
  window.addEventListener('resize', close);
  document.addEventListener('scroll', close, true);
}
