// Interactive management sessions use the collector's route to the selected device.
(() => {
  const sessions = new Map();
  let assets;
  const assetRoot = '/terminal-assets/';
  const defaultFontSize = 13, minFontSize = 8, maxFontSize = 28;
  const shortcuts = [
    ['Ctrl+C', '\x03', 'Interrupt'], ['Tab', '\t', 'Tab completion'], ['Esc', '\x1b', 'Escape'],
    ['Ctrl+Z', '\x1a', 'Suspend or leave configuration'], ['Ctrl+Shift+6', '\x1e', 'Cisco interrupt'],
    ['Enter', '\r', 'Enter'], ['Ctrl+A', '\x01', 'Start of line'], ['Ctrl+E', '\x05', 'End of line'],
    ['Ctrl+L', '\x0c', 'Redraw screen'], ['Ctrl+U', '\x15', 'Erase to start of line'],
    ['Ctrl+W', '\x17', 'Erase previous word'], ['Ctrl+D', '\x04', 'End of input or log out'],
    ['←', '\x1b[D', 'Left arrow'], ['↑', '\x1b[A', 'Up arrow'],
    ['↓', '\x1b[B', 'Down arrow'], ['→', '\x1b[C', 'Right arrow']
  ];

  function button(caption, text, cls = 'graph-control') {
    const control = element('button',cls,text);
    control.type = 'button';
    control.title = caption;
    control.setAttribute('aria-label',caption);
    return control;
  }

  function terminalTools(id, resizeText, sendKey) {
    let fontSize = defaultFontSize;
    const font = element('div','inband-font');
    font.setAttribute('role','group');
    font.setAttribute('aria-label','Terminal text size');
    const smaller = button('Decrease text size','A−','');
    const reset = button('Reset text size to ' + defaultFontSize + ' pixels',fontSize + 'px','inband-font-value');
    const larger = button('Increase text size','A+','');
    function setSize(size) {
      fontSize = size;
      reset.textContent = fontSize + 'px';
      smaller.disabled = size <= minFontSize;
      larger.disabled = size >= maxFontSize;
      resizeText(size);
    }
    smaller.onclick = () => setSize(fontSize - 1);
    larger.onclick = () => setSize(fontSize + 1);
    reset.onclick = () => setSize(defaultFontSize);
    font.append(smaller, reset, larger);

    const keys = element('div','inband-keys');
    const quick = element('div','inband-quick-keys');
    const toggle = button('Keys','Keys','inband-keys-toggle');
    const keypad = element('div','inband-keypad');
    keypad.id = id;
    keypad.setAttribute('role','group');
    keypad.setAttribute('aria-label','Terminal keys');
    toggle.setAttribute('aria-controls',id);
    toggle.setAttribute('aria-expanded','false');
    keypad.hidden = true;
    function outside(event) {
      if (!keys.contains(event.target)) closeKeys();
    }
    function closeKeys() {
      keypad.hidden = true;
      toggle.setAttribute('aria-expanded','false');
      document.removeEventListener('pointerdown',outside,true);
    }
    for (const [label, sequence, description] of shortcuts) {
      const arrow = sequence.startsWith('\x1b[');
      const key = button(arrow ? description : label, label, arrow ? 'inband-arrow' : '');
      key.title = description;
      key.onclick = () => { closeKeys(); sendKey(sequence); };
      keypad.append(key);
      if (label === 'Ctrl+C' || label === 'Tab') {
        const shortcut = button('Send ' + label, label, '');
        shortcut.title = description;
        shortcut.onclick = key.onclick;
        quick.append(shortcut);
      }
    }
    toggle.onclick = () => {
      if (!keypad.hidden) return closeKeys();
      keypad.hidden = false;
      toggle.setAttribute('aria-expanded','true');
      document.addEventListener('pointerdown',outside,true);
      keypad.firstElementChild.focus();
    };
    keys.addEventListener('focusout',event => {
      if (!keys.contains(event.relatedTarget)) closeKeys();
    });
    keys.addEventListener('keydown',event => {
      if (event.key === 'Escape' && !keypad.hidden) {
        event.preventDefault();
        event.stopPropagation();
        closeKeys();
        toggle.focus();
      }
    });
    keys.append(quick,toggle,keypad);
    function setWritable(writable) {
      toggle.disabled = !writable;
      for (const shortcut of quick.children) shortcut.disabled = !writable;
      if (!writable) closeKeys();
    }
    setWritable(false);
    return {font, keys, get fontSize() { return fontSize; }, setWritable};
  }

  function loadTerminal() {
    if (assets) return assets;
    const loaded = [];
    function load(file) {
      const style = file.endsWith('.css');
      const tag = document.createElement(style ? 'link' : 'script');
      if (style) { tag.rel = 'stylesheet'; tag.href = assetRoot + file; }
      else tag.src = assetRoot + file;
      loaded.push(tag);
      return new Promise((resolve, reject) => {
        tag.onload = resolve;
        tag.onerror = () => reject(new Error('Could not load terminal assets.'));
        document.head.append(tag);
      });
    }
    assets = Promise.all([load('xterm.css'), load('xterm.js'), load('addon-fit.js')]).catch(error => {
      for (const tag of loaded) tag.remove();
      assets = null;
      throw error;
    });
    return assets;
  }

  function palette() {
    const css = getComputedStyle(document.documentElement);
    return {background:css.getPropertyValue('--panel').trim(), foreground:css.getPropertyValue('--text').trim(),
      cursor:css.getPropertyValue('--mint').trim(), selectionBackground:css.getPropertyValue('--mint-tint').trim()};
  }

  window.visualnmsOpenTerminal = (node, protocol) => {
    if (!['ssh','telnet'].includes(protocol) || !deviceMethods(node).includes(protocol)) return;
    const key = protocol + ':' + node.id;
    if (sessions.has(key)) { sessions.get(key)(); return; }
    const windows = window.visualnmsWindows, name = accessNames[protocol];
    const title = name + ' · ' + label(node);
    const panel = element('section','vnms-inband');
    panel.setAttribute('role','dialog');
    panel.setAttribute('aria-label', title);
    panel.dataset.protocol = protocol;
    panel.dataset.deviceId = node.id;
    const toolbar = element('header','graph-toolbar inband-toolbar');
    const move = button('Move terminal window',title,'graph-move');
    const minimize = button('Minimize terminal','−');
    const maximize = button('Maximize terminal','');
    maximize.append(icon('ico-fit'));
    maximize.setAttribute('aria-pressed','false');
    const close = button('Close terminal','×');
    const state = element('span','inband-state',node.ip);
    state.setAttribute('role','status');
    const again = button('Reconnect terminal','Reconnect','again');
    again.hidden = true;
    const tools = terminalTools('terminal-keys-' + protocol + '-' + node.id, size => {
      if (!terminal) return;
      terminal.options.fontSize = size;
      scheduleFit();
      if (writable()) terminal.focus();
    }, sequence => {
      if (!writable()) return;
      if (sequence.startsWith('\x1b[') && terminal.modes.applicationCursorKeysMode) {
        sequence = '\x1bO' + sequence.slice(2);
      }
      terminal.input(sequence);
      terminal.focus();
    });
    toolbar.append(move,state,again,tools.font,tools.keys,minimize,maximize,close);
    const body = element('div','inband-body'), host = element('div','inband-host');
    const overlay = element('div','inband-connect'), form = element('form','inband-login');
    const message = element('span','inband-message',node.ip);
    message.setAttribute('role','status');
    form.append(message);
    function field(caption, type) {
      const labelEl = element('label','',caption);
      const input = element('input');
      input.type = type;
      input.autocomplete = type === 'password' ? 'off' : 'username';
      input.spellcheck = false; input.required = true;
      labelEl.append(input);
      form.append(labelEl);
      return input;
    }
    const ssh = protocol === 'ssh';
    const username = ssh ? field('Username','text') : null;
    const password = ssh ? field('Password','password') : null;
    const submit = element('button','small-btn','Connect');
    submit.type = 'submit';
    form.append(submit); overlay.append(form); body.append(host,overlay);
    const resize = button('Resize terminal window','','graph-resize');
    panel.append(toolbar,body,resize);

    let terminal, fitter, socket, disposed = false, ready = false, loading = false, resizeFrame;
    const view = windows.create(panel,title,{width:710,height:405},restore,dispose,200);
    function scheduleFit() {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(fit);
    }
    const observer = new ResizeObserver(scheduleFit);
    observer.observe(host);
    const colorObserver = new MutationObserver(() => { if (terminal) terminal.options.theme = palette(); });
    colorObserver.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
    sessions.set(key,restore);

    function restore() {
      windows.raise(view);
      if (ready) { fit(); terminal.focus(); }
      else if (!overlay.hidden) (username || submit).focus();
    }
    function dispose() {
      disposed = true;
      tools.setWritable(false);
      sessions.delete(key);
      observer.disconnect();
      colorObserver.disconnect();
      cancelAnimationFrame(resizeFrame);
      if (password) password.value = '';
      socket?.close();
      terminal?.dispose();
    }
    function dimensions() {
      return {cols:Math.max(2,Math.min(500,terminal.cols)),rows:Math.max(1,Math.min(250,terminal.rows))};
    }
    function fit() {
      if (!terminal || !host.clientWidth || !host.clientHeight) return;
      const proposed = fitter.proposeDimensions();
      if (proposed) terminal.resize(Math.min(proposed.cols,500),Math.min(proposed.rows,250));
    }
    function status(text) {
      state.textContent = text;
      state.title = text;
      state.classList.toggle('connected',ready);
    }
    function writable() { return ready && socket?.readyState === WebSocket.OPEN; }
    function sendBytes(bytes) {
      if (!writable()) return;
      for (let i = 0; i < bytes.length; i += 4096) socket.send(bytes.subarray(i,i + 4096));
    }
    async function prepare() {
      if (disposed || loading) return;
      loading = true; submit.disabled = true; again.hidden = true;
      try {
        await loadTerminal();
        if (disposed) return;
        if (!terminal) {
          terminal = new Terminal({cursorBlink:true, fontSize:tools.fontSize, theme:palette(), disableStdin:true,
            fontFamily:'ui-monospace, "DejaVu Sans Mono", Consolas, monospace', scrollback:3000});
          fitter = new FitAddon.FitAddon();
          terminal.loadAddon(fitter);
          terminal.open(host);
          const encoder = new TextEncoder();
          terminal.onData(data => sendBytes(encoder.encode(data)));
          terminal.onBinary(data => sendBytes(Uint8Array.from(data,ch => ch.charCodeAt(0))));
          terminal.onResize(() => {
            if (writable()) socket.send(JSON.stringify({type:'resize',...dimensions()}));
          });
        }
        fit();
        message.textContent = node.ip;
        if (ssh) {
          status('Sign in'); overlay.hidden = false;
          if (!panel.hidden) (username.value ? password : username).focus();
        } else connect();
      } catch {
        status('Unavailable'); message.textContent = 'Could not load terminal assets.';
        overlay.hidden = false; again.hidden = false;
      } finally {
        loading = false;
        submit.disabled = !terminal || !!socket;
      }
    }
    function connect() {
      if (disposed || socket || !terminal) return;
      const url = new URL('/visualnms-api/terminal/' + encodeURIComponent(node.id) + '/' + protocol, location.href);
      url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      let ws;
      try { ws = new WebSocket(url); } catch {
        status('Connection failed'); overlay.hidden = false; message.textContent = 'Unable to connect to VisualNMS.';
        if (password) password.value = '';
        return;
      }
      socket = ws;
      ws.binaryType = 'arraybuffer';
      ready = false; terminal.options.disableStdin = true;
      submit.disabled = true; again.hidden = true;
      if (username) username.disabled = password.disabled = true;
      status('Connecting');
      message.textContent = 'Connecting to ' + node.ip + '…';
      let error = '', authenticated = false;
      ws.onopen = () => {
        if (disposed || socket !== ws) return;
        fit();
        const open = {type:'open', ...dimensions()};
        if (ssh) {
          open.username = username.value;
          open.password = password.value;
          password.value = '';
        }
        ws.send(JSON.stringify(open));
      };
      ws.onmessage = event => {
        if (disposed || socket !== ws) return;
        if (typeof event.data !== 'string') {
          terminal.write(new Uint8Array(event.data));
          return;
        }
        let data;
        try { data = JSON.parse(event.data); } catch { ws.close(); return; }
        if (data.type === 'ready') {
          authenticated = ready = true;
          overlay.hidden = true;
          status('Connected'); terminal.options.disableStdin = false;
          tools.setWritable(true);
          fit(); ws.send(JSON.stringify({type:'resize',...dimensions()}));
          if (!panel.hidden) terminal.focus();
        } else if (data.type === 'error' || data.type === 'closed') {
          error = data.type === 'error' ? String(data.message || 'Connection failed.') : '';
          ws.close();
        }
      };
      ws.onerror = () => { if (!error) error = 'Unable to connect to VisualNMS.'; };
      ws.onclose = () => {
        if (disposed || socket !== ws) return;
        ready = false; socket = null; terminal.options.disableStdin = true;
        tools.setWritable(false);
        if (ssh) { password.value = ''; username.disabled = password.disabled = false; }
        submit.disabled = false;
        if (authenticated) {
          again.hidden = false;
          status(error || 'Disconnected');
        } else {
          message.textContent = error || 'Session closed before connecting.';
          overlay.hidden = false;
          status('Disconnected');
          if (ssh && !panel.hidden) password.focus();
        }
      };
    }
    form.onsubmit = event => { event.preventDefault(); connect(); };
    again.onclick = () => { if (terminal) terminal.reset(); prepare(); };
    close.onclick = () => windows.close(view);
    minimize.onclick = () => windows.hide(view);
    maximize.onclick = () => {
      const expanded = windows.maximize(view);
      maximize.title = expanded ? 'Restore terminal size' : 'Maximize terminal';
      maximize.setAttribute('aria-label',maximize.title); maximize.setAttribute('aria-pressed',String(expanded));
      move.disabled = expanded; resize.hidden = expanded;
    };
    const geometry = () => view.maximized ? null : windows.geometry(view);
    windows.bindGrip(move,geometry,(rect,dx,dy) => windows.setGeometry(view,{...rect,left:rect.left+dx,top:rect.top+dy}));
    windows.bindGrip(resize,geometry,(rect,dx,dy) => windows.setGeometry(view,{...rect,width:rect.width+dx,height:rect.height+dy}));
    for (const event of ['pointerdown','focusin']) panel.addEventListener(event,() => windows.raise(view));
    prepare();
  };
})();
