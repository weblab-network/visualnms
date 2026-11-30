// Tiling changes CSS geometry in place, so Weblab terminals keep the original iframe and session.
(() => {
  const body = document.body;
  const workspace = document.querySelector('.workspace-grid');
  const map = workspace.querySelector('.map-panel');
  const chart = workspace.querySelector('.chart-panel');
  const devices = workspace.querySelector('.devices-panel');
  const footer = document.querySelector('.bottom-status');
  const shelf = document.querySelector('.vnms-console-shelf');
  const gap = 8, minWidth = 280, minHeight = 205;
  let mode = 'restore', tiled = new Set(), frame = 0, previousScroll = 0, lastNotice;

  const floating = () => [...body.querySelectorAll('.vnms-window:not([hidden]),.nms-quick[data-kept="true"]:not([hidden])')];

  function notice(count) {
    const stamp = mode + ':' + count;
    if (stamp === lastNotice) return;
    lastNotice = stamp;
    document.dispatchEvent(new CustomEvent('vnms-arrangement', {detail: {mode, count}}));
  }

  // Pick a readable grid; a short last row shares its whole width.
  function grid(count, area) {
    if (!count) return null;
    let best;
    const maxRows = Math.min(count, Math.floor((area.height + gap) / (minHeight + gap)));
    for (let rows = 1; rows <= maxRows; rows++) {
      const cols = Math.ceil(count / rows);
      const w = (area.width - gap * (cols - 1)) / cols;
      const h = (area.height - gap * (rows - 1)) / rows;
      if (w < Math.min(area.width, minWidth)) continue;
      const score = Math.abs(Math.log(w / h / 1.65)) + (rows * cols - count) / count;
      if (!best || score < best.score) best = {rows, score};
    }
    return best;
  }

  function drawRows(panels, area, rows, place) {
    const h = (area.height - gap * (rows - 1)) / rows;
    let index = 0;
    for (let row = 0; row < rows; row++) {
      const cols = Math.floor(panels.length / rows) + (row < panels.length % rows ? 1 : 0);
      const w = (area.width - gap * (cols - 1)) / cols;
      for (let col = 0; col < cols; col++) {
        place(panels[index++], area.left + col * (w + gap), area.top + row * (h + gap), w, h);
      }
    }
  }

  function fill(panels, area, place) {
    const fit = grid(panels.length, area);
    if (fit) {
      drawRows(panels, area, fit.rows, place);
      return area.height;
    }
    // Extend the page when the live plots and terminal would otherwise be too short to use.
    const cols = Math.max(1, Math.floor((area.width + gap) / (minWidth + gap)));
    const rows = Math.ceil(panels.length / cols);
    const h = Math.max(area.height, rows * 250 + (rows - 1) * gap);
    drawRows(panels, {...area, height:h}, rows, place);
    return h;
  }

  function tileWithMap(panels, area, place) {
    if (area.width < 620 || area.height < 2 * minHeight + gap) {
      const h = Math.min(380, Math.max(250, area.height / 2));
      place(map, area.left, area.top, area.width, h);
      const rest = {...area, top:area.top + h + gap, height:Math.max(0, area.height - h - gap)};
      return h + gap + fill(panels, rest, place);
    }
    const w = (area.width - gap) / 2, h = (area.height - gap) / 2;
    place(map, area.left, area.top, w, h);
    const right = {left:area.left + w + gap, top:area.top, width:w, height:h};
    const below = {...area, top:area.top + h + gap, height:h};
    // One quarter remains beside the map and two quarters remain below it.
    let split = 1, overflowSplit = 1, bestScore = Infinity;
    for (let n = 1; n < panels.length; n++) {
      const topGrid = grid(n, right);
      if (!topGrid) continue;
      overflowSplit = n;
      const bottomGrid = grid(panels.length - n, below);
      if (!bottomGrid) continue;
      const balance = Math.abs(Math.log((panels.length - n) / (2 * n)));
      const score = balance + .25 * (topGrid.score + bottomGrid.score);
      if (score < bestScore) { split = n; bestScore = score; }
    }
    if (bestScore === Infinity) split = overflowSplit;
    fill(panels.slice(0, split), right, place);
    return h + gap + fill(panels.slice(split), below, place);
  }

  function clear(panel) {
    panel.classList.remove('vnms-arranged');
    for (const field of ['left', 'top', 'width', 'height']) panel.style.removeProperty('--tile-' + field);
  }

  function render() {
    cancelAnimationFrame(frame);
    frame = 0;
    const visible = floating();
    if (mode === 'floating' && !visible.length) mode = 'restore';
    if (mode === 'restore') {
      for (const panel of tiled) clear(panel);
      tiled.clear();
      delete body.dataset.arrangeMode;
      workspace.style.removeProperty('--arranged-height');
      notice(visible.length);
      return;
    }
    body.dataset.arrangeMode = mode;
    const included = new Set(mode === 'map' ? [map, chart, devices, ...visible] : visible);
    for (const panel of tiled) if (!included.has(panel)) clear(panel);
    tiled = included;
    // These are document coordinates. Even in a crowded arrangement every tile is reachable by scrolling.
    const rect = workspace.getBoundingClientRect();
    const top = rect.top + scrollY;
    const bottom = footer.offsetHeight + parseFloat(getComputedStyle(workspace.parentElement).paddingBottom) + shelf.offsetHeight;
    const area = {left:rect.left + scrollX, top, width:rect.width, height:Math.max(1, innerHeight - top - bottom)};
    function place(panel, left, y, width, height) {
      panel.classList.add('vnms-arranged');
      for (const [name, value] of Object.entries({left, top:y, width, height})) {
        panel.style.setProperty('--tile-' + name, value + 'px');
      }
    }
    const h = mode === 'map' ? tileWithMap([chart, devices, ...visible], area, place) : fill(visible, area, place);
    if (mode === 'map') workspace.style.setProperty('--arranged-height', h + 'px');
    else workspace.style.removeProperty('--arranged-height');
    notice(visible.length);
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(render);
  }

  window.visualnmsArrange = requested => {
    if (!['floating', 'map', 'restore'].includes(requested)) return mode;
    if (mode === 'restore') previousScroll = scrollY;
    mode = requested;
    render();
    window.scrollTo({top: mode === 'restore' ? previousScroll : 0, behavior:'instant'});
    return mode;
  };

  // Return to free placement before a deliberate move, resize or maximize. The grip starts
  // from the visible tile's rectangle; the remaining windows recover their prior positions.
  window.visualnmsReleaseTile = panel => {
    if (!tiled.has(panel)) return;
    mode = 'restore';
    render();
  };

  const relevant = node => node.matches?.('.vnms-window,.nms-quick');
  new MutationObserver(records => {
    if (records.some(r => relevant(r.target))) schedule();
  }).observe(body, {subtree:true, attributes:true, attributeFilter:['hidden','data-kept']});
  // Only watch direct additions/removals. Graph samples and xterm redraws don't trigger layout.
  new MutationObserver(records => {
    if (records.some(r => [...r.addedNodes, ...r.removedNodes].some(relevant))) schedule();
  }).observe(body, {childList:true});
  const observer = new ResizeObserver(schedule);
  for (const panel of [document.querySelector('.topbar'), document.getElementById('warning'), shelf, footer]) observer.observe(panel);
  window.addEventListener('resize', schedule);
  render();
})();
