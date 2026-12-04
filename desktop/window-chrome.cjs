// Keep native traffic lights while drawing the title area with the page theme.
//
// Desktop navigation shares the title row with the main pane in both sidebar
// states. Windows without this layout reserve a separate title bar as needed.
const MAC_TITLEBAR_HEIGHT = 48
const MAC_TRAFFIC_LIGHTS_WIDTH = 88
const attached = new WeakSet()

const windowChromeCSS = `
  @property --aivory-titlebar-height { syntax: '<length>'; inherits: true; initial-value: ${MAC_TITLEBAR_HEIGHT}px; }
  :root {
    --aivory-window-controls: ${MAC_TITLEBAR_HEIGHT}px;
    --aivory-titlebar-height: var(--aivory-window-controls);
    transition: --aivory-titlebar-height 200ms cubic-bezier(0.2, 0, 0, 1);
  }
  :root[data-aivory-chrome="sidebar"] { --aivory-titlebar-height: 0px; }
  :root[data-aivory-chrome="navigation"] {
    --aivory-titlebar-height: 0px;
    --aivory-titlebar-left-inset: max(0px, ${MAC_TRAFFIC_LIGHTS_WIDTH + 44}px - var(--aivory-chrome-sidebar-width, 0px));
  }
  :root[data-aivory-fullscreen] { --aivory-window-controls: 0px; --aivory-titlebar-height: 0px; }
  @media (prefers-reduced-motion: reduce) { :root { transition: none; } }
  body { box-sizing: border-box; padding-top: var(--aivory-titlebar-height) !important; }
  #root {
    top: calc(var(--app-viewport-top, 0px) + var(--aivory-titlebar-height)) !important;
    height: calc(min(var(--app-height, 100dvh), 100dvh) - var(--aivory-titlebar-height)) !important;
  }
  /* Follows the band as it animates, so the sidebar's content never moves. */
  #root aside[data-variant="desktop"], #root aside[data-window-sidebar] {
    padding-top: calc(var(--aivory-window-controls) - var(--aivory-titlebar-height)) !important;
  }
  :root[data-aivory-chrome="navigation"]:not([data-aivory-fullscreen]) #root aside[data-variant="desktop"] {
    padding-top: 0 !important;
    transition-property: width, opacity, visibility;
  }
  :root[data-aivory-chrome="navigation"]:not([data-aivory-fullscreen]) aside[data-variant="desktop"] [data-window-sidebar-header] {
    height: var(--aivory-window-controls);
    padding-left: ${MAC_TRAFFIC_LIGHTS_WIDTH}px;
    -webkit-app-region: drag;
  }
  :root[data-aivory-chrome="navigation"]:not([data-aivory-fullscreen]) aside[data-variant="desktop"] [data-window-sidebar-header] :is(a, button) {
    -webkit-app-region: no-drag;
  }
  :root[data-aivory-chrome="navigation"]:not([data-aivory-fullscreen]) #root aside[data-variant="desktop"][data-collapsed="true"] {
    width: 0 !important;
    opacity: 0;
    visibility: hidden;
    pointer-events: none;
  }
  :root[data-aivory-chrome="navigation"]:not([data-aivory-fullscreen]) #aivory-sidebar-reopen {
    display: inline-flex;
    position: fixed;
    top: calc(var(--aivory-window-controls) / 2);
    left: ${MAC_TRAFFIC_LIGHTS_WIDTH + 4}px;
    transform: translateY(-50%);
    -webkit-app-region: no-drag;
    z-index: 41;
    opacity: 0;
    visibility: hidden;
    pointer-events: none;
    transition: opacity var(--duration-base, 220ms) var(--ease-out, ease-out),
      visibility var(--duration-base, 220ms);
  }
  :root[data-aivory-chrome="navigation"]:not([data-aivory-fullscreen]):has(aside[data-variant="desktop"][data-collapsed="true"]) #aivory-sidebar-reopen {
    opacity: 1;
    visibility: visible;
    pointer-events: auto;
  }
  :root[data-aivory-chrome="navigation"]:not([data-aivory-fullscreen]) [data-window-main]:not(:has([data-window-main-title], [data-window-home])) {
    padding-top: var(--aivory-window-controls);
  }
  :root[data-aivory-chrome="navigation"]:not([data-aivory-fullscreen]) [data-window-announcements] > * {
    margin-left: var(--aivory-titlebar-left-inset);
    width: calc(100% - var(--aivory-titlebar-left-inset));
  }
  :root[data-aivory-chrome="navigation"]:not([data-aivory-fullscreen]) [data-window-main-title] {
    padding-left: max(var(--aivory-titlebar-left-inset), var(--aivory-header-padding, 0px));
  }
  :root[data-aivory-chrome="navigation"]:not([data-aivory-fullscreen]) [data-window-home] [data-window-home-actions] {
    left: max(var(--aivory-titlebar-left-inset), 12px);
  }
  :root[data-aivory-chrome="navigation"]:not([data-aivory-fullscreen]) [data-window-home-mode] {
    top: calc(var(--aivory-window-controls) / 2);
    translate: -50% -50%;
  }
  :root[data-aivory-chrome="navigation"]:not([data-aivory-fullscreen]) [data-window-home-bar] {
    height: var(--aivory-window-controls);
  }
  @media (prefers-reduced-motion: reduce) {
    :root[data-aivory-chrome="navigation"] #root aside[data-variant="desktop"],
    :root[data-aivory-chrome="navigation"] #aivory-sidebar-reopen { transition: none; }
  }
  [data-slot="dialog-content"][data-dialog-presentation="modal"] {
    top: calc(50% + var(--aivory-window-controls) / 2) !important;
    max-height: calc(100dvh - var(--aivory-window-controls) - 32px) !important;
  }
  [data-slot="sheet-content"][data-side="left"],
  [data-slot="dialog-content"][data-dialog-presentation="drawer"],
  [data-slot="dialog-content"][data-dialog-presentation="fullscreen"]:not([data-mobile-panel="sheet"]) {
    top: var(--aivory-window-controls) !important;
    height: calc(100dvh - var(--aivory-window-controls)) !important;
    max-height: calc(100dvh - var(--aivory-window-controls)) !important;
  }
  [data-slot="sheet-content"][data-side="right"] {
    top: var(--aivory-titlebar-height) !important;
    height: calc(100dvh - var(--aivory-titlebar-height)) !important;
    max-height: calc(100dvh - var(--aivory-titlebar-height)) !important;
  }
  #aivory-window-drag {
    position: fixed; inset: 0 0 auto; height: var(--aivory-window-controls);
    background: var(--color-bg, #ffffff);
    background-image: linear-gradient(to right,
      var(--color-sidebar-bg, var(--color-bg, #ffffff)) 0 var(--aivory-chrome-sidebar-width, 0px),
      var(--color-bg, #ffffff) var(--aivory-chrome-sidebar-width, 0px) 100%);
    -webkit-app-region: drag; z-index: 40;
  }
  :root[data-aivory-chrome="sidebar"] #aivory-window-drag {
    right: auto; width: var(--aivory-chrome-sidebar-width, 0px);
    background: var(--color-sidebar-bg, var(--color-bg, #ffffff));
  }
  :root[data-aivory-chrome="navigation"] #aivory-window-drag {
    right: auto;
    width: ${MAC_TRAFFIC_LIGHTS_WIDTH}px;
    background: transparent;
  }
  :root[data-aivory-fullscreen] #aivory-window-drag { display: none; }
`

/** Narrower than this, the lights do not fit beside the sidebar's content. */
const SIDEBAR_STRIP_MIN_WIDTH = 160

function windowChromeOptions() {
  return process.platform === 'darwin' ? {
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 16, y: 17 },
  } : {}
}

function attachWindowChrome(contents, window) {
  if (process.platform !== 'darwin' || attached.has(contents)) return
  attached.add(contents)
  let htmlFullscreen = false
  const isFullscreen = () => htmlFullscreen || Boolean(window && !window.isDestroyed() && window.isFullScreen())
  const syncFullscreen = () => {
    if (contents.isDestroyed()) return
    void contents.executeJavaScript(`document.documentElement.toggleAttribute('data-aivory-fullscreen', ${isFullscreen()})`).catch(() => {})
  }
  window?.on('enter-full-screen', syncFullscreen)
  window?.on('leave-full-screen', syncFullscreen)
  contents.on('enter-html-full-screen', () => { htmlFullscreen = true; syncFullscreen() })
  contents.on('leave-html-full-screen', () => { htmlFullscreen = false; syncFullscreen() })
  contents.on('destroyed', () => {
    window?.removeListener('enter-full-screen', syncFullscreen)
    window?.removeListener('leave-full-screen', syncFullscreen)
  })
  contents.on('dom-ready', () => {
    if (contents.isDestroyed()) return
    void contents.insertCSS(windowChromeCSS).catch(() => {})
    void contents.executeJavaScript(`(() => {
      document.documentElement.toggleAttribute('data-aivory-fullscreen', ${isFullscreen()});
      if (document.getElementById('aivory-window-drag')) return;
      const area = document.createElement('div');
      area.id = 'aivory-window-drag';
      area.setAttribute('aria-hidden', 'true');
      document.body.append(area);
      // Extend the sidebar surface into the native title area. Only observe
      // its size and collapsed state; streaming messages cause no measurement.
      let sidebar;
      const update = () => {
        const width = sidebar?.isConnected ? sidebar.getBoundingClientRect().width : 0;
        const navigation = sidebar?.matches('aside[data-variant="desktop"]') && sidebar.querySelector('[data-window-sidebar-header]');
        const collapsed = sidebar?.dataset.collapsed;
        const open = width > 0 && (collapsed ? collapsed !== 'true' : width >= ${SIDEBAR_STRIP_MIN_WIDTH});
        document.documentElement.style.setProperty('--aivory-chrome-sidebar-width', width + 'px');
        document.documentElement.dataset.aivoryChrome = navigation ? 'navigation' : open ? 'sidebar' : 'band';
      };
      const sizes = new ResizeObserver(update);
      const states = new MutationObserver(update);
      const connect = () => {
        if (sidebar?.isConnected) return;
        if (sidebar) { sizes.unobserve(sidebar); states.disconnect(); }
        sidebar = document.querySelector('#root aside[data-variant="desktop"], #root aside[data-window-sidebar]');
        if (sidebar) {
          sizes.observe(sidebar);
          states.observe(sidebar, { attributes: true, attributeFilter: ['data-collapsed'] });
        }
        update();
      };
      // Coalesce DOM churn (streaming replies) into one check per frame.
      let queued = false;
      new MutationObserver(() => {
        if (queued) return;
        queued = true;
        requestAnimationFrame(() => { queued = false; connect(); });
      }).observe(document.body, { childList: true, subtree: true });
      connect();
    })()`).catch(() => {})
  })
}

module.exports = { MAC_TITLEBAR_HEIGHT, windowChromeOptions, attachWindowChrome, windowChromeCSS }
