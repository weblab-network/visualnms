(() => {
  const map = document.getElementById('network-map');
  const windows = window.visualnmsWindows;
  const cards = new Map();
  const margin = 8, gap = 10;
  let transient, openTimer, pointer = 'mouse', restoringFocus = false, nextTitle = 0;

  function mapItem(el) {
    const anchor = el?.closest?.('g.edge[data-id],g.node[data-id]');
    if (!anchor || !map.contains(anchor)) return null;
    const id = anchor.dataset.id, device = anchor.classList.contains('node');
    const type = device ? 'device' : 'link';
    return (device ? nodes : links).has(id) ? {id, type, anchor, key:type + ':' + id} : null;
  }

  function closeCard(card, restoreFocus = false) {
    clearTimeout(card.leaveTimer);
    cards.delete(card.key);
    if (transient === card) transient = null;
    sizes.unobserve(card.panel);
    card.panel.remove();
    if (restoreFocus && card.anchor?.isConnected) {
      restoringFocus = true;
      card.anchor.focus({preventScroll:true});
      restoringFocus = false;
    }
  }

  function leave(card) {
    if (!card || card !== transient) return;
    clearTimeout(card.leaveTimer);
    card.leaveTimer = setTimeout(() => {
      if (card === transient && !card.panel.matches(':hover') && !card.panel.contains(document.activeElement)) {
        closeCard(card);
      }
    }, 260);
  }

  function keep(card, value) {
    clearTimeout(card.leaveTimer);
    card.kept = value;
    card.panel.dataset.kept = String(value);
    card.keepOpen.setAttribute('aria-pressed', String(value));
    card.keepOpen.title = value ? 'Resume following the pointer' : 'Keep this quick view open';
    if (value) {
      if (transient === card) transient = null;
      windows.bringForward(card.panel);
    } else if (transient && transient !== card) {
      closeCard(card, card.panel.contains(document.activeElement));
    } else {
      transient = card;
      card.panel.style.removeProperty('z-index');
    }
  }

  function bounded(value, viewport, length) {
    return Math.max(margin, Math.min(value, viewport - length - margin));
  }
  function place(card, x, y, rect = card.panel.getBoundingClientRect()) {
    card.panel.style.left = bounded(x, innerWidth, rect.width) + 'px';
    card.panel.style.top = bounded(y, innerHeight, rect.height) + 'px';
  }
  function keepInView(card) {
    if (card.panel.classList.contains('vnms-arranged')) return;
    const rect = card.panel.getBoundingClientRect();
    place(card, rect.left, rect.top, rect);
  }

  function placeNear(card, point) {
    const anchor = card.anchor.getBoundingClientRect(), box = card.panel.getBoundingClientRect();
    const {x, y} = point || {x:anchor.left + anchor.width / 2, y:anchor.top + anchor.height / 2};
    const right = x + gap, left = x - gap - box.width, below = y + gap, above = y - gap - box.height;
    const candidates = [[right, below], [left, below], [right, above], [left, above]];
    const kept = [...cards.values()].filter(other => other !== card && other.kept)
      .map(other => other.panel.getBoundingClientRect());
    // Try beside a parked card as well as around the pointer, so both cards' controls stay reachable.
    for (const r of kept) {
      candidates.push([r.right + gap, below], [r.left - gap - box.width, below],
                      [right, r.bottom + gap], [right, r.top - gap - box.height]);
    }
    let best, least = Infinity;
    for (const [cx, cy] of candidates) {
      const px = bounded(cx, innerWidth, box.width), py = bounded(cy, innerHeight, box.height);
      const overlap = kept.reduce((sum, r) => sum +
        Math.max(0, Math.min(r.right, px + box.width) - Math.max(r.left, px)) *
        Math.max(0, Math.min(r.bottom, py + box.height) - Math.max(r.top, py)), 0);
      const coversPointer = px <= x && x <= px + box.width && py <= y && y <= py + box.height;
      const distance = Math.hypot(Math.max(px - x, x - px - box.width, 0), Math.max(py - y, y - py - box.height, 0));
      const score = overlap * 100 + (coversPointer ? 1e8 : 0) + distance + Math.abs(cx - px) + Math.abs(cy - py);
      if (score < least) { least = score; best = [px, py]; }
    }
    place(card, best[0], best[1], box);
  }

  function update(card) {
    const device = card.type === 'device', item = (device ? nodes : links).get(card.id);
    if (!item && !card.kept) { closeCard(card); return; }
    if (!card.anchor?.isConnected) {
      card.anchor = map.querySelector('g.' + (device ? 'node' : 'edge') + '[data-id="' + CSS.escape(card.id) + '"]');
    }
    const waiting = !item || (!device && card.hasSamples && !item.samples?.length);
    card.status.hidden = !waiting;
    if (waiting) card.status.textContent = !item ? 'Waiting for ' + card.type + ' to be rediscovered' : 'Waiting for new traffic samples';
    card.detail.disabled = card.floatGraph.disabled = !item;
    card.access.hidden = !device || !item;
    if (!item) return;
    card.title.textContent = device ? label(item) : pairName(item);
    card.detail.textContent = device ? 'Device details' : pinnedGraphs.has(item.id) ? 'Show pinned graph' : 'Pin graph';
    if (device) {
      const methods = deviceMethods(item);
      const signature = JSON.stringify([methods, label(item)]);
      if (card.access.dataset.signature !== signature) {
        card.access.dataset.signature = signature;
        card.access.replaceChildren(...methods.map(method => deviceButton(item, method, false, () => closeCard(card, true))));
      }
    }
    if (waiting) return;
    const body = document.createDocumentFragment();
    if (device) {
      body.append(element('div', 'quick-meta', kinds[kind(item)] + ' · ' + item.ip));
      const neighbors = [...links.values()].filter(l => l.a === item.id || l.b === item.id);
      body.append(element('div', 'quick-neighbor-title', neighbors.length + ' discovered ' + (neighbors.length === 1 ? 'link' : 'links')));
      for (const link of neighbors) {
        const atA = link.a === item.id, peer = nodes.get(atA ? link.b : link.a);
        const row = element('div', 'quick-peer');
        row.append(element('span', '', label(peer)), element('span', '', atA ? link.aPort : link.bPort));
        body.append(row);
      }
    } else {
      body.append(element('div', 'quick-meta', label(nodes.get(item.a)) + ' · ' + item.aPort),
                  element('div', 'quick-meta', label(nodes.get(item.b)) + ' · ' + item.bPort));
      const chart = svg('svg', {class:'traffic-chart', role:'img', 'aria-label':'Directional traffic history'});
      drawChart(item.samples, chart);
      const rates = element('div', 'quick-rate'), s = newest(item);
      rates.append(element('span', 'quick-forward', 'A → B  ' + rate(s?.outBps)),
                   element('span', 'quick-reverse', 'B → A  ' + rate(s?.inBps)));
      body.append(chart, rates);
      card.hasSamples = Boolean(item.samples?.length);
    }
    card.content.replaceChildren(body);
  }

  function createCard(item) {
    const panel = element('aside', 'nms-quick');
    panel.dataset.quickKey = item.key;
    panel.dataset.itemId = item.id;
    panel.dataset.itemType = item.type;
    const header = element('header'), title = element('h3'), move = element('button', 'quick-move');
    title.id = 'quick-title-' + nextTitle++;
    panel.setAttribute('aria-labelledby', title.id);
    move.setAttribute('aria-label', 'Move quick view');
    move.title = 'Drag to move, or use the arrow keys. Hold Shift for larger steps.';
    const keepOpen = element('button', 'small-btn', 'Keep open');
    const close = element('button', 'small-btn quick-close', '×');
    close.setAttribute('aria-label', 'Close quick view');
    const content = element('div', 'quick-body'), status = element('p', 'quick-status'), actions = element('footer');
    status.setAttribute('role','status');
    const detail = element('button','small-btn'), access = element('span','quick-access');
    const floatGraph = element('button','small-btn','Float graph');
    floatGraph.hidden = item.type === 'device';
    header.append(move, title, keepOpen, close);
    actions.append(detail, floatGraph, access);
    panel.append(header, status, content, actions);
    const card = {...item, panel, title, keepOpen, status, content, detail, access, floatGraph};
    cards.set(card.key, card);
    document.body.append(panel);
    sizes.observe(panel);
    keep(card, false);
    update(card);

    panel.addEventListener('pointerenter', () => clearTimeout(card.leaveTimer));
    panel.addEventListener('pointerleave', () => leave(card));
    panel.addEventListener('focusout', e => { if (!panel.contains(e.relatedTarget)) leave(card); });
    for (const type of ['focusin','pointerdown']) {
      panel.addEventListener(type, () => {
        clearTimeout(card.leaveTimer);
        if (card.kept) windows.bringForward(panel);
      });
    }
    windows.bindGrip(move, () => panel.getBoundingClientRect(), (start, dx, dy) => {
      if (!dx && !dy) return;
      if (!card.kept) keep(card, true);
      place(card, start.left + dx, start.top + dy);
    });
    keepOpen.onclick = () => keep(card, !card.kept);
    close.onclick = () => closeCard(card, panel.contains(document.activeElement));
    detail.onclick = () => {
      if (card.type === 'device') inspectNode(card.id);
      else selectPinnedGraph(card.id);
      closeCard(card);
      const destination = document.querySelector(card.type === 'device' ? '#device-details .detail-heading button'
        : '.chart-panel [role="tab"][aria-selected="true"]');
      destination?.focus({preventScroll:true});
      destination?.scrollIntoView({block:'nearest'});
    };
    floatGraph.onclick = () => { closeCard(card, true); openGraphWindow(card.id); };
    return card;
  }

  function show(item, point, explicit = false) {
    clearTimeout(openTimer);
    if (!item.anchor.isConnected) return;
    let card = cards.get(item.key);
    if (transient && transient !== card) {
      // Crossing the map with a mouse must not remove a keyboard user's focused controls.
      if (!explicit && transient.panel.contains(document.activeElement)) return;
      closeCard(transient);
    }
    if (card) {
      card.anchor = item.anchor;
      clearTimeout(card.leaveTimer);
      if (explicit && card.kept) windows.bringForward(card.panel);
      return card;
    }
    card = createCard(item);
    placeNear(card, point);
    return card;
  }

  const sizes = new ResizeObserver(entries => {
    for (const entry of entries) {
      const card = cards.get(entry.target.dataset.quickKey);
      if (card?.kept) keepInView(card);
    }
  });
  map.addEventListener('pointerover', e => {
    const item = mapItem(e.target);
    if (e.pointerType === 'touch' || !item || item.anchor.contains(e.relatedTarget)) return;
    clearTimeout(openTimer);
    if (cards.has(item.key)) show(item);
    else openTimer = setTimeout(() => show(item, {x:e.clientX,y:e.clientY}), 320);
  });
  map.addEventListener('pointerout', e => {
    const item = mapItem(e.target);
    if (e.pointerType === 'touch' || !item || item.anchor.contains(e.relatedTarget)) return;
    clearTimeout(openTimer);
    leave(cards.get(item.key));
  });
  map.addEventListener('focusin', e => {
    const item = mapItem(e.target);
    if (restoringFocus || !item || !item.anchor.matches(':focus-visible')) return;
    clearTimeout(openTimer);
    openTimer = setTimeout(() => show(item), 200);
  });
  map.addEventListener('focusout', e => {
    clearTimeout(openTimer);
    const card = cards.get(mapItem(e.target)?.key);
    if (card && !card.panel.contains(e.relatedTarget)) leave(card);
  });
  map.addEventListener('pointerdown', e => { pointer = e.pointerType; });
  map.addEventListener('click', e => {
    const item = mapItem(e.target);
    if (item && pointer === 'touch') show(item, {x:e.clientX,y:e.clientY}, true);
  });
  map.addEventListener('keydown', e => {
    const item = mapItem(e.target);
    if (item && (e.key === 'Enter' || e.key === ' ')) show(item, null, true)?.detail.focus();
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    clearTimeout(openTimer);
    const panel = e.target.closest?.('.nms-quick');
    const card = cards.get(panel?.dataset.quickKey || mapItem(e.target)?.key) || transient;
    if (card) { e.preventDefault(); closeCard(card, card.panel.contains(document.activeElement)); }
  });
  document.addEventListener('pointerdown', e => {
    if (transient && !e.target.closest?.('.nms-quick') && !mapItem(e.target)) closeCard(transient);
  });
  map.addEventListener('nms-snapshot', () => { for (const card of cards.values()) update(card); });
  window.addEventListener('resize', () => {
    for (const card of cards.values()) {
      if (card.kept) keepInView(card);
      else if (card.anchor?.isConnected) placeNear(card);
      else closeCard(card);
    }
  });
})();
