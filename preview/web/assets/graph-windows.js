// Each window follows one physical link across collector snapshots.
(() => {
  const windows = window.visualnmsWindows;
  const graphs = new Map();

  function button(label, text, className) {
    const control = element('button', className, text);
    control.type = 'button';
    control.setAttribute('aria-label', label);
    control.title = label;
    return control;
  }

  function update(graph, link) {
    const waiting = !link || (graph.hasSamples && !link.samples?.length);
    graph.status.hidden = connected && !waiting;
    if (!connected) {
      graph.status.textContent = 'Collector disconnected · Waiting for updates';
    } else if (waiting) {
      graph.status.textContent = graph.hasSamples ? 'Waiting for link samples · Last readings shown' : 'Waiting for link';
    }
    if (waiting) return;
    const name = pairName(link);
    const ports = [link.aPort, link.bPort].map(port => port ? shortInterface(port) : '—').join(' ↔ ');
    const parallel = [...links.values()].some(peer => peer.id !== link.id &&
      ((peer.a === link.a && peer.b === link.b) || (peer.a === link.b && peer.b === link.a)));
    const title = parallel ? name + ' · ' + ports : name;
    graph.view.restore.textContent = title + ' graph';
    graph.view.restore.title = name + ' · ' + ports;
    graph.view.panel.setAttribute('aria-label', title + ' traffic graph');
    graph.move.textContent = title;
    renderLinkTraffic(link, graph.parts);
    graph.hasSamples = Boolean(link.samples?.length);
  }

  window.openGraphWindow = id => {
    const existing = graphs.get(id);
    if (existing) {
      windows.raise(existing.view);
      existing.view.panel.focus({preventScroll:true});
      update(existing, links.get(id));
      return;
    }
    const link = links.get(id);
    if (!link) return;
    const name = pairName(link);
    const panel = element('section', 'vnms-graph-window');
    panel.dataset.linkId = id;
    panel.setAttribute('role', 'dialog');
    panel.tabIndex = -1;
    const toolbar = element('header', 'graph-toolbar');
    const move = button('Move graph window', name, 'graph-move');
    const minimize = button('Minimize graph', '−', 'graph-control');
    const maximize = button('Maximize graph', '', 'graph-control');
    maximize.append(icon('ico-fit'));
    maximize.setAttribute('aria-pressed', 'false');
    const close = button('Close graph', '×', 'graph-control');
    toolbar.append(move, minimize, maximize, close);
    const status = element('p', 'graph-status');
    status.setAttribute('role', 'status');
    status.hidden = true;
    const parts = createLinkTraffic();
    parts.body.classList.add('graph-window-body');
    // The draggable header displays this title, leaving more room for the plot.
    parts.name.hidden = true;
    const resize = button('Resize graph window', '', 'graph-resize');
    panel.append(toolbar, status, parts.body, resize);

    const view = windows.create(panel, name + ' graph', {width: 435, height: 282},
      () => window.openGraphWindow(id), () => graphs.delete(id), 205);
    const graph = {view, parts, move, status, hasSamples: false};
    graphs.set(id, graph);
    for (const type of ['pointerdown', 'focusin']) panel.addEventListener(type, () => windows.raise(view));
    const geometry = () => view.maximized ? null : windows.geometry(view);
    windows.bindGrip(move, geometry, (rect, dx, dy) =>
      windows.setGeometry(view, {...rect, left: rect.left + dx, top: rect.top + dy}));
    windows.bindGrip(resize, geometry, (rect, dx, dy) =>
      windows.setGeometry(view, {...rect, width: rect.width + dx, height: rect.height + dy}));
    move.title = 'Move graph window (drag or use the arrow keys)';
    resize.title = 'Resize graph window (drag or use the arrow keys)';
    minimize.onclick = () => windows.hide(view);
    maximize.onclick = () => {
      const expanded = windows.maximize(view);
      maximize.title = expanded ? 'Restore graph size' : 'Maximize graph';
      maximize.setAttribute('aria-label', maximize.title);
      maximize.setAttribute('aria-pressed', String(expanded));
      resize.hidden = expanded;
      move.disabled = expanded;
    };
    close.onclick = () => windows.close(view);
    panel.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        windows.close(view);
      }
    });
    update(graph, link);
    panel.focus({preventScroll:true});
  };

  window.refreshGraphWindows = () => {
    for (const [id, graph] of graphs) {
      if (!graph.view.panel.hidden) update(graph, links.get(id));
    }
  };
})();
