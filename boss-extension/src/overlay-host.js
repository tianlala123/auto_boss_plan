(() => {
  'use strict';

  const HOST_ID = 'boss-delivery-overlay-host';
  const STORAGE_KEY = 'boss_delivery_overlay_state_v1';
  const FRAME_PATH = 'src/sidepanel.html?embedded=1';

  // An unpacked extension reload invalidates the old content-script world but leaves
  // its DOM (including this closed shadow root) mounted in the BOSS tab. When the
  // toolbar fallback injects us again, retire that stale shell instead of returning
  // early and trapping the user in an iframe that can no longer access chrome.*.
  const staleHost = document.getElementById(HOST_ID);
  if (staleHost) {
    staleHost.removeAttribute('id');
    staleHost.setAttribute('data-boss-extension-stale', 'true');
    staleHost.setAttribute('aria-hidden', 'true');
    staleHost.style.setProperty('display', 'none', 'important');
    staleHost.remove();
  }

  // OVERLAY_STATE_HELPERS_START
  function normalizeOverlayState(value) {
    return ['open', 'collapsed', 'closed'].includes(value) ? value : 'open';
  }

  function resolveOverlayActionState(value) {
    return normalizeOverlayState(value) === 'open' ? 'closed' : 'open';
  }
  // OVERLAY_STATE_HELPERS_END

  const host = document.createElement('div');
  host.id = HOST_ID;
  host.setAttribute('data-boss-extension-ui', 'true');
  const shadow = host.attachShadow({ mode: 'closed' });

  const style = document.createElement('style');
  style.textContent = `
    :host {
      all: initial;
      --boss-accent: #1a73e8;
      --boss-accent-hover: #155fc0;
      --boss-ink: #202124;
      --boss-muted: #5f6368;
      --boss-surface: #ffffff;
      --boss-layer-panel: 2147483000;
      --boss-space-1: 4px;
      --boss-space-2: 8px;
      --boss-space-3: 12px;
      --boss-space-4: 16px;
      font-family: "Segoe UI", system-ui, sans-serif;
    }

    *, *::before, *::after { box-sizing: border-box; }
    [hidden] { display: none !important; }

    .shell {
      position: fixed;
      inset: 0;
      z-index: var(--boss-layer-panel);
      pointer-events: none;
      color: var(--boss-ink);
      font-family: inherit;
    }

    .panel {
      position: absolute;
      top: var(--boss-space-2);
      right: var(--boss-space-2);
      bottom: var(--boss-space-2);
      display: flex;
      width: min(1120px, calc(100vw - 24px));
      min-width: min(720px, calc(100vw - 24px));
      flex-direction: column;
      overflow: hidden;
      border-radius: 12px;
      background: var(--boss-surface);
      box-shadow: 0 4px 8px rgba(32, 33, 36, 0.22);
      pointer-events: auto;
      transition: width 180ms cubic-bezier(.22, 1, .36, 1), bottom 180ms cubic-bezier(.22, 1, .36, 1);
    }

    .shell[data-state="collapsed"] .panel {
      top: auto;
      right: var(--boss-space-4);
      bottom: var(--boss-space-4);
      width: min(300px, calc(100vw - 32px));
      min-width: 0;
    }

    .toolbar {
      display: flex;
      min-height: 52px;
      flex: 0 0 52px;
      align-items: center;
      justify-content: space-between;
      gap: var(--boss-space-3);
      padding: 0 var(--boss-space-2) 0 var(--boss-space-4);
      border-bottom: 1px solid #e5e7eb;
      background: var(--boss-surface);
    }

    .shell[data-state="collapsed"] .toolbar {
      min-height: 48px;
      flex-basis: 48px;
      padding-left: var(--boss-space-3);
      border-bottom-color: transparent;
    }

    .shell[data-state="collapsed"] .identity span { display: none; }

    .identity {
      display: flex;
      min-width: 0;
      align-items: baseline;
      gap: var(--boss-space-2);
      white-space: nowrap;
    }

    .identity strong {
      overflow: hidden;
      color: var(--boss-ink);
      font-size: 16px;
      font-weight: 700;
      text-overflow: ellipsis;
    }

    .identity span {
      color: var(--boss-muted);
      font-size: 12px;
    }

    .toolbar-actions {
      display: flex;
      flex: 0 0 auto;
      align-items: center;
      gap: var(--boss-space-1);
    }

    button {
      min-height: 44px;
      border: 0;
      border-radius: 8px;
      font: 600 13px/1 "Segoe UI", system-ui, sans-serif;
      cursor: pointer;
      -webkit-tap-highlight-color: transparent;
    }

    button:focus-visible {
      outline: 2px solid var(--boss-accent);
      outline-offset: 2px;
    }

    button:active { transform: translateY(1px); }

    .collapse-button {
      padding: 0 var(--boss-space-3);
      background: #f1f4f9;
      color: #3c4043;
    }

    .collapse-button:hover { background: #e6ebf3; }

    .close-button {
      width: 44px;
      padding: 0;
      background: transparent;
      color: #3c4043;
      font-size: 24px;
      font-weight: 400;
    }

    .close-button:hover { background: #f1f3f4; }

    .panel-body {
      position: relative;
      min-height: 0;
      flex: 1 1 auto;
      background: #f5f7fa;
    }

    .frame-status {
      position: absolute;
      inset: 0;
      display: grid;
      place-items: center;
      color: var(--boss-muted);
      font-size: 13px;
      pointer-events: none;
    }

    .panel-body.is-ready .frame-status { display: none; }

    iframe {
      display: block;
      width: 100%;
      height: 100%;
      border: 0;
      background: #f5f7fa;
    }

    .launcher {
      position: absolute;
      top: 112px;
      right: 0;
      display: inline-flex;
      width: 48px;
      min-height: 152px;
      align-items: center;
      justify-content: center;
      padding: var(--boss-space-3) var(--boss-space-2);
      border-radius: 10px 0 0 10px;
      background: var(--boss-accent);
      box-shadow: 0 3px 8px rgba(26, 115, 232, 0.28);
      color: #ffffff;
      pointer-events: auto;
      writing-mode: vertical-rl;
      letter-spacing: .08em;
    }

    .launcher:hover { background: var(--boss-accent-hover); }

    @media (max-width: 900px) {
      .panel {
        width: calc(100vw - 16px);
        min-width: 0;
      }
    }

    @media (max-width: 520px) {
      .panel {
        inset: 0;
        width: 100vw;
        border-radius: 0;
      }
      .shell[data-state="collapsed"] .panel {
        inset: auto var(--boss-space-2) var(--boss-space-2) auto;
        width: min(300px, calc(100vw - 16px));
        min-width: 0;
        border-radius: 12px;
      }
      .identity span { display: none; }
    }

    @media (prefers-reduced-motion: reduce) {
      .panel { transition: none; }
      button:active { transform: none; }
    }
  `;

  const shell = document.createElement('div');
  shell.className = 'shell';
  shell.dataset.state = 'open';

  const panel = document.createElement('section');
  panel.className = 'panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Boss海投助手');

  const toolbar = document.createElement('header');
  toolbar.className = 'toolbar';

  const identity = document.createElement('div');
  identity.className = 'identity';
  const title = document.createElement('strong');
  title.textContent = 'Boss海投助手';
  const subtitle = document.createElement('span');
  subtitle.textContent = '固定在当前网页右侧';
  identity.append(title, subtitle);

  const actions = document.createElement('div');
  actions.className = 'toolbar-actions';
  const collapseButton = document.createElement('button');
  collapseButton.type = 'button';
  collapseButton.className = 'collapse-button';
  collapseButton.textContent = '收起';
  collapseButton.setAttribute('aria-controls', 'boss-delivery-overlay-content');
  collapseButton.setAttribute('aria-expanded', 'true');
  const closeButton = document.createElement('button');
  closeButton.type = 'button';
  closeButton.className = 'close-button';
  closeButton.textContent = '×';
  closeButton.setAttribute('aria-label', '关闭助手浮层');
  actions.append(collapseButton, closeButton);
  toolbar.append(identity, actions);

  const panelBody = document.createElement('div');
  panelBody.id = 'boss-delivery-overlay-content';
  panelBody.className = 'panel-body';
  const frameStatus = document.createElement('div');
  frameStatus.className = 'frame-status';
  frameStatus.setAttribute('role', 'status');
  frameStatus.textContent = '正在载入助手…';
  const frame = document.createElement('iframe');
  frame.title = 'Boss海投助手操作面板';
  frame.setAttribute('allow', 'clipboard-write');
  panelBody.append(frameStatus, frame);
  panel.append(toolbar, panelBody);

  const launcher = document.createElement('button');
  launcher.type = 'button';
  launcher.className = 'launcher';
  launcher.textContent = '打开 Boss海投助手';
  launcher.setAttribute('aria-label', '打开 Boss海投助手');

  shell.append(panel, launcher);
  shadow.append(style, shell);
  document.documentElement.appendChild(host);

  let currentState = 'open';
  let frameInitialized = false;

  function ensureFrame() {
    if (frameInitialized) return;
    frameInitialized = true;
    frame.src = chrome.runtime.getURL(FRAME_PATH);
  }

  function renderState(value) {
    currentState = normalizeOverlayState(value);
    const isOpen = currentState === 'open';
    const isCollapsed = currentState === 'collapsed';
    const isClosed = currentState === 'closed';
    shell.dataset.state = currentState;
    panel.hidden = isClosed;
    launcher.hidden = !isClosed;
    panelBody.hidden = !isOpen;
    collapseButton.textContent = isCollapsed ? '展开' : '收起';
    collapseButton.setAttribute('aria-expanded', String(isOpen));
    if (!isClosed) ensureFrame();
  }

  async function setState(value) {
    const next = normalizeOverlayState(value);
    renderState(next);
    await chrome.storage.local.set({ [STORAGE_KEY]: next }).catch(() => {});
  }

  collapseButton.addEventListener('click', () => {
    setState(currentState === 'open' ? 'collapsed' : 'open');
  });
  closeButton.addEventListener('click', () => setState('closed'));
  launcher.addEventListener('click', () => setState('open'));
  frame.addEventListener('load', () => panelBody.classList.add('is-ready'));

  shadow.addEventListener('keydown', event => {
    if (event.key === 'Escape' && currentState === 'open') {
      event.preventDefault();
      setState('collapsed');
      collapseButton.focus();
    }
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'TOGGLE_BOSS_OVERLAY') {
      setState(resolveOverlayActionState(currentState)).then(() => sendResponse({ ok: true, state: currentState }));
      return true;
    }
    if (message?.type === 'OPEN_BOSS_OVERLAY') {
      setState('open').then(() => sendResponse({ ok: true, state: currentState }));
      return true;
    }
    if (message?.type === 'GET_BOSS_OVERLAY_STATE') {
      sendResponse({ ok: true, state: currentState });
    }
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && changes[STORAGE_KEY]) {
      renderState(changes[STORAGE_KEY].newValue);
    }
  });

  const keepMounted = new MutationObserver(() => {
    if (!document.documentElement.contains(host)) document.documentElement.appendChild(host);
  });
  keepMounted.observe(document.documentElement, { childList: true });

  chrome.storage.local.get(STORAGE_KEY)
    .then(stored => renderState(stored[STORAGE_KEY]))
    .catch(() => renderState('open'));
})();
