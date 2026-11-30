/**
 * Sandboxed preload. Exposes a small, read-only `window.loopDesktop` so the
 * shared web code can tell it is running inside the desktop app:
 *
 *   const isDesktop = typeof window !== 'undefined' && !!window.loopDesktop;
 *
 * Keep this surface minimal — every addition is reachable from page script.
 */
const { contextBridge, ipcRenderer } = require('electron');

const argValue = (name) => {
  const arg = process.argv.find((a) => a.startsWith(`--${name}=`));
  return arg ? arg.slice(name.length + 3) : null;
};

contextBridge.exposeInMainWorld('loopDesktop', {
  isDesktop: true,
  platform: process.platform,
  appVersion: argValue('loop-app-version'),
  /** 'overlay': the app draws its own title bar (Windows); 'native': the OS frame. */
  titleBar: argValue('loop-title-bar') || 'native',
  electronVersion: process.versions.electron,
  setContextMenuLabels: (labels) => ipcRenderer.send('loop:context-menu:labels', labels),
  updates: {
    check: () => ipcRenderer.invoke('loop:update:check'),
    download: () => ipcRenderer.invoke('loop:update:download'),
    install: () => ipcRenderer.invoke('loop:update:install'),
    subscribe: (listener) => {
      const handler = (_event, value) => listener(value);
      ipcRenderer.on('loop:update:state', handler);
      return () => ipcRenderer.removeListener('loop:update:state', handler);
    },
  },
  /** After a native confirm()/prompt(): give the window keyboard focus back (Windows). */
  refocus: () => ipcRenderer.send('loop:refocus'),
});
