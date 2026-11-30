// The graph and terminal windows share the viewport, stacking order and minimized shelf.
(() => {
  const sessions = new Map();
  const windows = new Set();
  let front = 40;
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = '/assets/floating-console.css';
  document.head.append(css);

  const shelf = document.createElement('div');
  shelf.className = 'vnms-console-shelf';
  shelf.setAttribute('role', 'group');
  shelf.setAttribute('aria-label', 'Minimized windows');
  document.body.append(shelf);

  function size(view) {
    const margin = 6;
    const availableWidth = Math.max(1, innerWidth - 2 * margin);
    const headerBottom = document.querySelector('.topbar')?.getBoundingClientRect().bottom || 0;
    const topInset = view.maximized ? Math.max(margin, headerBottom + margin) : margin;
    const availableHeight = Math.max(1, innerHeight - topInset - margin);
    const rect = view.rect;
    const width = view.maximized ? availableWidth : Math.min(availableWidth, Math.max(280, rect.width));
    const height = view.maximized ? availableHeight : Math.min(availableHeight, Math.max(view.minHeight, rect.height));
    const left = view.maximized ? margin : Math.max(margin, Math.min(rect.left, innerWidth - width - margin));
    const top = view.maximized ? topInset : Math.max(margin, Math.min(rect.top, innerHeight - height - margin));
    Object.assign(view.panel.style, {left: left+'px', top: top+'px', width: width+'px', height: height+'px'});
  }

  function bringForward(panel) {
    panel.style.zIndex = String(++front);
    shelf.style.zIndex = String(front + 1);
  }

  function raise(view) {
    bringForward(view.panel);
    view.panel.hidden = false;
    view.restore.hidden = true;
  }

  function close(view) {
    view.panel.remove();
    view.restore.remove();
    windows.delete(view);
    view.onClose();
    if (view.from?.isConnected) view.from.focus({preventScroll:true});
  }

  function bindGrip(button, readStart, applyDelta) {
    function apply(start, dx, dy, event) {
      if (!dx && !dy) return;
      window.visualnmsReleaseTile?.(button.closest('.vnms-arranged'));
      applyDelta(start, dx, dy, event);
    }
    button.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !event.isPrimary) return;
      const start = readStart(event);
      if (!start) return;
      button.setPointerCapture(event.pointerId);
      function move(next) {
        if (next.pointerId === event.pointerId) {
          apply(start, next.clientX - event.clientX, next.clientY - event.clientY, next);
        }
      }
      function end() {
        button.removeEventListener('pointermove', move);
        button.removeEventListener('lostpointercapture', end);
      }
      button.addEventListener('pointermove', move);
      button.addEventListener('lostpointercapture', end);
    });
    button.addEventListener('keydown', event => {
      const delta = {ArrowLeft:[-1,0], ArrowRight:[1,0], ArrowUp:[0,-1], ArrowDown:[0,1]}[event.key];
      if (!delta) return;
      const start = readStart(event);
      if (!start) return;
      event.preventDefault();
      const step = event.shiftKey ? 30 : 8;
      apply(start, delta[0] * step, delta[1] * step, event);
    });
  }

  function create(panel, title, rect, onRestore, onClose, minHeight = 175) {
    const restore = document.createElement('button');
    restore.type = 'button';
    restore.textContent = title;
    restore.hidden = true;
    restore.onclick = onRestore;
    shelf.append(restore);
    const offset = windows.size % 5;
    const view = {panel, restore, onClose, minHeight, from: document.activeElement, maximized: false,
      rect: {left: Math.max(8, innerWidth * .12) + offset * 26, top: Math.max(12, innerHeight * .20) + offset * 23, ...rect}};
    windows.add(view);
    panel.classList.add('vnms-window');
    document.body.append(panel);
    size(view);
    raise(view);
    return view;
  }

  const controls = {
    raise, close,
    hide(view) {
      view.panel.hidden = true;
      view.restore.hidden = false;
      view.restore.focus();
    },
    maximize(view) {
      window.visualnmsReleaseTile?.(view.panel);
      view.maximized = !view.maximized;
      size(view);
      return view.maximized;
    },
    geometry(view) {
      const {left, top, width, height} = view.panel.getBoundingClientRect();
      return {left, top, width, height};
    },
    setGeometry(view, rect) {
      window.visualnmsReleaseTile?.(view.panel);
      if (view.maximized) return;
      view.rect = rect;
      size(view);
    }
  };
  window.visualnmsWindows = {create, bringForward, bindGrip, ...controls};
  const consoleControls = {
    ...controls,
    ready(view) { view.loading.remove(); },
    unavailable(view, reason) { view.text.textContent = reason; }
  };
  window.visualnmsConsoleControl = (frame, action, ...args) => {
    const view = sessions.get(frame.closest('.vnms-console')?.dataset.consoleId);
    if (view?.frame === frame && Object.hasOwn(consoleControls, action)) return consoleControls[action](view, ...args);
  };

  window.visualnmsOpenConsole = (id, name) => {
    if (typeof id !== 'string' || !/^[\w-]+$/.test(id)) return;
    let view = sessions.get(id);
    if (view) {
      raise(view);
      view.frame.contentWindow.visualnmsFocusTerminal?.();
      return;
    }
    const panel = document.createElement('section');
    panel.className = 'vnms-console';
    panel.dataset.consoleId = id;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', name + ' console');
    const frame = document.createElement('iframe');
    frame.title = name + ' Weblab console';

    const loading = document.createElement('div');
    loading.className = 'vnms-console-loading';
    const text = document.createElement('span');
    text.setAttribute('role', 'status');
    text.textContent = 'Connecting to ' + name + '…';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Close';
    loading.append(text, cancel);
    frame.src = '/embedded-console/' + encodeURIComponent(id);
    panel.append(frame, loading);
    view = create(panel, name + ' console', {width: 730, height: 425},
      () => window.visualnmsOpenConsole(id, name), () => sessions.delete(id));
    Object.assign(view, {id, frame, loading, text});
    sessions.set(id, view);
    cancel.onclick = () => close(view);
    frame.addEventListener('load', () => {
      if (loading.isConnected && !frame.contentDocument?.getElementById('console-windows')) {
        text.textContent = 'Weblab could not load the console. Close it and try again.';
      }
    });
  };
  window.addEventListener('resize', () => windows.forEach(size));
})();
