// Bridge to the Windows, Mac and Android apps (src-tauri). In the browser `desktop` is null and
// the reader keeps its own copies of documents; in the apps it reads and saves the files on disk.
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { ask, message, open, save } from '@tauri-apps/plugin-dialog';
import { openUrl } from '@tauri-apps/plugin-opener';
import { SUPPORTED_EXTENSIONS } from './parse.js';

const documents = [{ name: '纸间支持的文档', extensions: SUPPORTED_EXTENSIONS.map((extension) => extension.slice(1)) }];
const failure = (error) => new Error(typeof error === 'string' ? error : error?.message || String(error));
const call = (command, args, options) => invoke(command, args, options).catch((error) => { throw failure(error); });

// Android names a document `content://…#name.ext`: the system's address for it plus its name.
export const fileName = (path) => /^content:/.test(path) ? path.slice(path.indexOf('#') + 1) : path.split(/[\\/]/).pop();
export const folderOf = (path) => path.slice(0, Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')));

// Resolves a relative link inside a document against the document's own folder.
export function resolvePath(documentPath, link) {
  const separator = documentPath.includes('\\') && !documentPath.startsWith('/') ? '\\' : '/';
  const parts = folderOf(documentPath).split(/[\\/]/);
  for (const part of link.split(/[\\/]/)) {
    if (part === '..') { if (parts.length > 1) parts.pop(); } else if (part && part !== '.') parts.push(part);
  }
  return parts.join(separator);
}

const app = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
export const android = app && /Android/i.test(navigator.userAgent);

// Documents handed to the Android app either stay where they are (`path`) or, when 纸间 can't
// keep access to them, arrive as a copy that the reader keeps in its own library.
async function handedOver(entries) {
  const opened = { paths: [], copies: [], errors: [] };
  for (const entry of entries) {
    if (entry.path) opened.paths.push(entry.path);
    else if (entry.copy) {
      try { opened.copies.push(new File([await call('read_document', { path: entry.copy })], entry.name, { lastModified: entry.modified || Date.now() })); }
      catch (e) { opened.errors.push(e.message); }
    } else if (entry.error) opened.errors.push(entry.error);
  }
  return opened;
}

const androidOnly = android ? {
  pickDocuments: async () => handedOver(await call('pick_documents')),
  takeOpenedFiles: async () => handedOver(await call('take_opened_files')),
  chooseSaveLocation: (defaultPath) => call('choose_save_location', { name: fileName(defaultPath) }),
} : {};

export const desktop = app ? {
  pickDocuments: async () => ({ paths: [].concat(await open({ multiple: true, filters: documents }) ?? []), copies: [], errors: [] }),
  pickFolder: () => open({ directory: true }),
  pickUpdatePackage: () => open({ filters: [{ name: '纸间更新包', extensions: ['zip'] }] }),
  chooseSaveLocation: (defaultPath) => save({ defaultPath, filters: documents }),
  stat: (path) => call('stat_document', { path }),
  read: async (path) => new Blob([await call('read_document', { path })]),
  async write(path, blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return call('write_document', bytes, { headers: { path: encodeURIComponent(path) } });
  },
  listFolder: (path) => call('list_folder', { path }),
  takeOpenedFiles: async () => ({ paths: await call('take_opened_files'), copies: [], errors: [] }),
  newWindow: () => call('new_window'),
  updateStatus: () => call('update_status'),
  checkUpdate: () => call('check_update'),
  installUpdate: () => call('install_update'),
  installUpdatePackage: (path) => call('install_update_package', { path }),
  openExternal: (url) => openUrl(url),
  ask: (text, options) => ask(text, { title: '纸间 · Leaf', ...options }),
  tell: (text, options) => message(text, { title: '纸间 · Leaf', ...options }),
  // Events from the app: open-files, menu. Returns a function that stops listening.
  listen(name, handler) {
    const stop = getCurrentWebviewWindow().listen(`leaf://${name}`, (event) => handler(event.payload));
    return () => { stop.then((unlisten) => unlisten()); };
  },
  onDragDrop(handler) {
    const stop = getCurrentWebviewWindow().onDragDropEvent((event) => handler(event.payload));
    return () => { stop.then((unlisten) => unlisten()); };
  },
  ...androidOnly,
} : null;
