/**
 * Loop desktop — main process.
 *
 * The whole UI (screens, Redux, API services) is loop-customer-mobile's web
 * build; this file only provides the window and the OS integration around it.
 * See README.md for the architecture.
 */
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, Menu, ipcMain, screen, shell, session } = require('electron');

// Apply Chromium's audio/video autoplay policy before any renderer or AudioContext exists.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const { APP_ORIGIN, DEV_URL, isDev, APP_USER_MODEL_ID, getWebRoot } = require('./config');
const { registerSchemePrivileges, registerAppProtocol } = require('./protocol');
const { isAppUrl, canUseAppPermission, classifyMainNavigation, classifyNewWindow } = require('./routing');
const windowState = require('./windowState');

/**
 * Below this the screens stop looking like a desktop app; keep in sync with
 * renderer/desktop/Breakpoints.js (`minWindow`).
 */
const MIN_WINDOW = { width: 1100, height: 700 };

/**
 * On Windows the native frame is replaced by the app's own title bar
 * (renderer/desktop/DesktopTitleBar.js) with Windows still drawing the
 * minimise / maximise / close buttons over it. Height and colour must match
 * `titleBarHeight` and `chrome.titleBar` in the renderer.
 * `LOOP_TITLEBAR=overlay|native` forces either style (e.g. to try it on Linux).
 */
const TITLE_BAR =
  process.env.LOOP_TITLEBAR || (process.platform === 'win32' ? 'overlay' : 'native');
const TITLE_BAR_OVERLAY = { color: '#081a30', symbolColor: '#ffffff', height: 36 };

/**
 * Desktop-only chrome:
 *   - thin Windows-11-style scrollbars instead of Chromium's wide default,
 *   - the custom title bar drags the window (React Native Web has no style for it),
 *   - a visible focus ring for keyboard users only.
 */
const DESKTOP_CSS = `
  #loop-titlebar { -webkit-app-region: drag; }
  #loop-titlebar [role="button"], #loop-titlebar [tabindex] { -webkit-app-region: no-drag; }
  [tabindex]:focus-visible { outline: 2px solid rgba(255, 215, 0, 0.9); outline-offset: 1px; }
  ::-webkit-scrollbar { width: 10px; height: 10px; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb {
    background: rgba(0, 43, 84, 0.35);
    border-radius: 8px;
    border: 3px solid transparent;
    background-clip: padding-box;
  }
  ::-webkit-scrollbar-thumb:hover { background-color: rgba(0, 43, 84, 0.6); }
`;

const START_URL = isDev ? DEV_URL : `${APP_ORIGIN}/`;
const APP_ORIGINS = isDev ? [new URL(DEV_URL).origin] : [APP_ORIGIN];

/** @type {BrowserWindow | null} */
let mainWindow = null;

registerSchemePrivileges();

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(onReady);

  app.on('window-all-closed', () => app.quit());
}

function onReady() {
  const updater = require('./updater').createUpdater(app, (state) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (state.status === 'downloading') mainWindow.setProgressBar(state.progress / 100);
      else mainWindow.setProgressBar(-1);
      mainWindow.webContents.send('loop:update:state', state);
      if (state.status === 'ready' && mainWindow.isMinimized()) mainWindow.flashFrame(true);
    }
  });
  for (const operation of ['check', 'download', 'install']) {
    ipcMain.handle('loop:update:' + operation, (event) => {
      if (!mainWindow || event.sender !== mainWindow.webContents || !isAppUrl(event.senderFrame?.url, APP_ORIGINS)) throw Error('Untrusted update caller');
      return updater[operation]();
    });
  }
  app.setAppUserModelId(APP_USER_MODEL_ID);
  Menu.setApplicationMenu(null);

  if (!isDev) {
    const webRoot = getWebRoot(app);
    if (!fs.existsSync(path.join(webRoot, 'index.html'))) {
      console.error(`[loop] web build not found at ${webRoot} — run "npm run build:web" first.`);
      app.exit(1);
      return;
    }
    registerAppProtocol(webRoot);
  }

  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const requestingUrl = details?.requestingUrl || (details?.isMainFrame === true ? contents?.getURL() : null);
    callback(isAppUrl(contents?.getURL(), APP_ORIGINS) &&
      canUseAppPermission(permission, requestingUrl, APP_ORIGINS));
  });
  session.defaultSession.setPermissionCheckHandler((contents, permission, requestingOrigin) =>
    (!contents || isAppUrl(contents.getURL(), APP_ORIGINS)) &&
    canUseAppPermission(permission, requestingOrigin, APP_ORIGINS));

  // On Windows a page can be left unable to take keyboard focus after a native
  // confirm()/prompt() closes (inputs look focused, typing does nothing). The
  // renderer (renderer/desktop/dialogShims.js) asks for a blur/focus round trip.
  ipcMain.on('loop:refocus', (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return;
    mainWindow.blur();
    mainWindow.focus();
    event.sender.focus();
  });

  createMainWindow();
  let quitting = false;
  app.on('before-quit', () => { quitting = true; });
  mainWindow.on('close', (event) => {
    if (!quitting && updater.isDownloading()) {
      event.preventDefault();
      mainWindow.minimize();
    }
  });
  mainWindow.on('focus', () => mainWindow.flashFrame(false));
}

function createMainWindow() {
  // A small laptop screen (1280×720 minus the taskbar) must still fit the window.
  const workArea = screen.getPrimaryDisplay().workAreaSize;
  const minSize = {
    width: Math.min(MIN_WINDOW.width, workArea.width),
    height: Math.min(MIN_WINDOW.height, workArea.height),
  };
  const state = windowState.load(minSize);

  mainWindow = new BrowserWindow({
    ...state,
    minWidth: minSize.width,
    minHeight: minSize.height,
    ...(TITLE_BAR === 'overlay' && { titleBarStyle: 'hidden', titleBarOverlay: TITLE_BAR_OVERLAY }),
    show: false,
    title: 'Loop',
    backgroundColor: '#020305', // matches the loading screen in public/index.html
    autoHideMenuBar: true,
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      // the background music (renderer/desktop/backgroundMusic.js) starts with the app
      autoplayPolicy: 'no-user-gesture-required',
      additionalArguments: [`--loop-app-version=${app.getVersion()}`, `--loop-title-bar=${TITLE_BAR}`],
    },
  });

  windowState.track(mainWindow);
  if (state.isMaximized) mainWindow.maximize();

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // Keep the Persian product name instead of the page's <title> churn.
  mainWindow.on('page-title-updated', (event) => event.preventDefault());

  // Desktop-only chrome; injected here so the public web build stays untouched.
  mainWindow.webContents.on('dom-ready', () => {
    mainWindow?.webContents.insertCSS(DESKTOP_CSS).catch(() => {});
  });

  wireNavigation(mainWindow.webContents);
  wireShortcuts(mainWindow.webContents);
  wireContextMenu(mainWindow.webContents);
  wireScreenshotMode(mainWindow.webContents);

  mainWindow.loadURL(START_URL);
}

function openExternal(url) {
  shell.openExternal(url).catch((error) => console.warn('[loop] openExternal failed:', error));
}

/**
 * - in-app routes: allowed
 * - payment gateway (any other https): allowed in the same window, like web
 * - bank → app redirect: re-issued with loadURL (see routing.classifyMainNavigation)
 * - backend PDFs/receipts, tel:, mailto:: system handler
 * - window.open: never a second Electron window
 */
function wireNavigation(webContents) {
  const onNavigate = (event, url) => {
    const decision = classifyMainNavigation(url, {
      appOrigins: APP_ORIGINS,
      currentUrl: webContents.getURL(),
    });
    if (decision === 'allow') return;

    event.preventDefault();
    if (decision === 'load-app') webContents.loadURL(url);
    else if (decision === 'external') openExternal(url);
  };

  // Electron 22 (Windows 7/8 build) passes url / isMainFrame as arguments, not on the event.
  webContents.on('will-navigate', (event, url) => onNavigate(event, event.url ?? url));
  webContents.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
    if (event.isMainFrame ?? isMainFrame) onNavigate(event, event.url ?? url);
  });

  webContents.setWindowOpenHandler(({ url }) => {
    if (classifyNewWindow(url) === 'external') openExternal(url);
    return { action: 'deny' };
  });

  webContents.on('will-attach-webview', (event) => event.preventDefault());
}

/** There is no app menu on Windows, so the usual browser shortcuts are wired by hand. */
function wireShortcuts(webContents) {
  webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const ctrl = input.control || input.meta;
    const key = input.key;
    const history = webContents.navigationHistory ?? webContents; // Electron 22 has no navigationHistory

    let handled = true;
    if (key === 'F5' || (ctrl && key.toLowerCase() === 'r')) {
      webContents.reload();
    } else if (input.alt && key === 'ArrowLeft') {
      if (history.canGoBack()) history.goBack();
    } else if (input.alt && key === 'ArrowRight') {
      if (history.canGoForward()) history.goForward();
    } else if (ctrl && (key === '=' || key === '+')) {
      webContents.setZoomLevel(Math.min(webContents.getZoomLevel() + 0.5, 4));
    } else if (ctrl && key === '-') {
      webContents.setZoomLevel(Math.max(webContents.getZoomLevel() - 0.5, -3));
    } else if (ctrl && key === '0') {
      webContents.setZoomLevel(0);
    } else if (key === 'F11') {
      const win = BrowserWindow.fromWebContents(webContents);
      win?.setFullScreen(!win.isFullScreen());
    } else if ((isDev || !app.isPackaged) && (key === 'F12' || (ctrl && input.shift && key.toLowerCase() === 'i'))) {
      webContents.toggleDevTools();
    } else {
      handled = false;
    }

    if (handled) event.preventDefault();
  });
}

/** Electron has no default right-click menu; text fields need copy/paste. */
function wireContextMenu(webContents) {
  const labels = { cut: 'برش', copy: 'کپی', paste: 'چسباندن', selectAll: 'انتخاب همه' };
  webContents.ipc.on('loop:context-menu:labels', (event, values) => {
    if (!isAppUrl(event.senderFrame?.url, APP_ORIGINS) || !values || typeof values !== 'object') return;
    for (const key of Object.keys(labels)) {
      const value = values[key];
      if (typeof value === 'string' && value.trim() && value.length <= 100) labels[key] = value;
    }
  });

  webContents.on('context-menu', (_event, params) => {
    const { isEditable, selectionText, editFlags } = params;
    if (!isEditable && !selectionText) return;

    const template = isEditable
      ? [
          { label: labels.cut, role: 'cut', enabled: editFlags.canCut },
          { label: labels.copy, role: 'copy', enabled: editFlags.canCopy },
          { label: labels.paste, role: 'paste', enabled: editFlags.canPaste },
          { type: 'separator' },
          { label: labels.selectAll, role: 'selectAll', enabled: editFlags.canSelectAll },
        ]
      : [{ label: labels.copy, role: 'copy', enabled: editFlags.canCopy }];

    Menu.buildFromTemplate(template).popup({ window: BrowserWindow.fromWebContents(webContents) });
  });
}

/**
 * `LOOP_SCREENSHOT=out.png electron .` — loads the app, saves a screenshot and
 * quits. Used to smoke-test a build without clicking through it.
 */
function wireScreenshotMode(webContents) {
  const target = process.env.LOOP_SCREENSHOT;
  if (!target) return;

  const delay = Number(process.env.LOOP_SCREENSHOT_DELAY) || 6000;
  webContents.once('did-finish-load', () => {
    setTimeout(async () => {
      try {
        const image = await webContents.capturePage();
        fs.writeFileSync(path.resolve(target), image.toPNG());
        console.log(`[loop] screenshot saved: ${target} (url: ${webContents.getURL()})`);
      } catch (error) {
        console.error('[loop] screenshot failed:', error);
      } finally {
        app.quit();
      }
    }, delay);
  });
}
