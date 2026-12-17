(() => {
  const workspace = document.querySelector('.workspace');
  const drawer = document.getElementById('activity-drawer');
  const activities = [...document.querySelectorAll('[data-view]')];
  const panels = [...drawer.querySelectorAll('[data-panel]')];
  const menus = [...document.querySelectorAll('.command-menu')];
  const commands = [...document.querySelectorAll('[data-command]')];
  const views = new Set(panels.map(panel => panel.dataset.panel));
  let current = 'voices';
  let last = 'voices';

  function setView(view) {
    if (view !== null && !views.has(view)) return;
    if (!view && drawer.contains(document.activeElement)) {
      activities.find(button => button.dataset.view === current)?.focus();
    }
    current = view;
    if (view) last = view;
    for (const button of activities) {
      const selected = button.dataset.view === current;
      button.setAttribute('aria-pressed', selected);
      button.setAttribute('aria-expanded', selected);
    }
    for (const panel of panels) panel.hidden = panel.dataset.panel !== (current || last);
    workspace.classList.toggle('drawer-open', Boolean(current));
    drawer.inert = current === null;
    window.dispatchEvent(new CustomEvent('speaker-view', { detail: current }));
    try { localStorage.setItem('speaker.sidebar', JSON.stringify({ current, last })); } catch {}
  }

  function toggleDrawer() { setView(current ? null : last); }

  function dismissMenus(other) {
    for (const menu of menus) if (menu !== other) menu.open = false;
  }

  for (const button of activities) {
    button.addEventListener('click', () => {
      dismissMenus();
      setView(current === button.dataset.view ? null : button.dataset.view);
    });
  }

  for (const button of document.querySelectorAll('[data-open-view]')) {
    button.addEventListener('click', () => {
      const from = button.closest('details')?.querySelector('summary');
      setView(button.dataset.openView);
      dismissMenus();
      from?.focus();
    });
  }

  function updateCommands() {
    for (const button of commands) {
      const action = document.getElementById(button.dataset.command);
      button.disabled = action.disabled || action.hidden;
    }
  }

  const observer = new MutationObserver(updateCommands);
  for (const button of commands) {
    const action = document.getElementById(button.dataset.command);
    observer.observe(action, { attributes: true, attributeFilter: ['disabled', 'hidden'] });
    button.addEventListener('click', () => {
      const summary = button.closest('details').querySelector('summary');
      dismissMenus();
      summary.focus();
      action.click();
    });
  }

  document.getElementById('toggle-sidebar').addEventListener('click', event => {
    const summary = event.currentTarget.closest('details').querySelector('summary');
    toggleDrawer();
    dismissMenus();
    summary.focus();
  });

  for (const menu of menus) {
    menu.addEventListener('toggle', () => { if (menu.open) dismissMenus(menu); });
    menu.addEventListener('keydown', event => {
      if (event.key === 'Escape' && menu.open) {
        event.preventDefault();
        menu.open = false;
        menu.querySelector('summary').focus();
      }
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      menu.open = true;
      const items = [...menu.querySelectorAll('button:not(:disabled)')];
      if (!items.length) return;
      const index = items.indexOf(document.activeElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
        : event.key === 'ArrowDown' ? (index + 1) % items.length
          : index <= 0 ? items.length - 1 : index - 1;
      items[next].focus();
    });
  }

  document.addEventListener('click', event => {
    if (event.target.closest('#open-project, #save-project')) dismissMenus();
  });
  document.addEventListener('pointerdown', event => {
    if (!event.target.closest('.command-menu')) dismissMenus();
  });
  document.addEventListener('keydown', event => {
    if (!event.ctrlKey || event.altKey || event.shiftKey || document.querySelector('dialog[open]')) return;
    const key = event.key.toLowerCase();
    if (!['b', 'o', 's'].includes(key)) return;
    event.preventDefault();
    dismissMenus();
    if (key === 'b') toggleDrawer();
    else document.getElementById(key === 'o' ? 'open-passage' : 'save-passage').click();
  });

  try {
    const stored = JSON.parse(localStorage.getItem('speaker.sidebar') || 'null');
    if (views.has(stored?.last)) last = stored.last;
    if (stored?.current === null || views.has(stored?.current)) current = stored.current;
  } catch {}
  setView(current);
  updateCommands();
})();
