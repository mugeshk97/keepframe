'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  events: () => ipcRenderer.invoke('events'),
  addEvent: () => ipcRenderer.invoke('add-event'),
  openEvent: (folder) => ipcRenderer.invoke('open-event', folder),
  renameEvent: (folder, name) => ipcRenderer.invoke('rename-event', folder, name),
  removeEvent: (folder) => ipcRenderer.invoke('remove-event', folder),
  scan: (token) => ipcRenderer.invoke('scan', token),
  details: (id) => ipcRenderer.invoke('details', id),
  mark: (changes) => ipcRenderer.invoke('mark', changes),
  undo: () => ipcRenderer.invoke('undo'),
  findSimilar: () => ipcRenderer.invoke('find-similar'),
  onHashes: (fn) => { ipcRenderer.on('hashes', (_e, list) => fn(list)); },
  trash: (ids) => ipcRenderer.invoke('trash', ids),
  convert: (id) => ipcRenderer.invoke('convert', id),
  isConverted: (id) => ipcRenderer.invoke('is-converted', id),
  convertAhead: (id) => ipcRenderer.invoke('convert-ahead', id),
  cancelConvert: (keepId) => ipcRenderer.invoke('cancel-convert', keepId),
  onConvertProgress: (fn) => { ipcRenderer.on('convert-progress', (_e, p) => fn(p)); },
  move: (ids) => ipcRenderer.invoke('move', ids),
  copy: (ids) => ipcRenderer.invoke('copy', ids),
  onFileProgress: (fn) => { ipcRenderer.on('file-progress', (_e, p) => fn(p)); },
  reveal: (id) => ipcRenderer.invoke('reveal', id),
  onBatch: (fn) => { ipcRenderer.on('batch', (_e, batch) => fn(batch)); },
});
