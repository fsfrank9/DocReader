import { createStore, get, promisifyRequest, set } from 'idb-keyval';
import { sampleDocuments } from './samples';
import { desktop } from './desktop';

const store = createStore('leaf-reader', 'documents');
const indexKey = 'library';
const documentKey = id => `document:${id}`;
const formatAliases = { markdown: 'md', mdown: 'md', text: 'txt', htm: 'html' };
const textTypes = {
  md: 'text/markdown', txt: 'text/plain', log: 'text/plain', html: 'text/html',
  json: 'application/json', csv: 'text/csv', tsv: 'text/tab-separated-values',
};

function metadata(record) {
  const { id, name, title, format, size, addedAt, openedAt, updatedAt, isSample, encoding, path, modified } = record;
  return { id, name, title, format, size, addedAt, openedAt, updatedAt, isSample, encoding, path, modified };
}

// In the Windows and Mac apps a document can be a file on disk: the library keeps only its path,
// and the file itself is read and saved in place.
const withoutBlob = ({ blob, ...record }) => record;

function changeDocument(id, updater) {
  return store('readwrite', (objectStore) => {
    const done = promisifyRequest(objectStore.transaction);
    const changed = Promise.all([
      promisifyRequest(objectStore.get(documentKey(id))),
      promisifyRequest(objectStore.get(indexKey)),
    ]).then(([current, documents = []]) => {
      const saved = updater(current);
      if (saved !== undefined) {
        const remaining = documents.filter(item => item.id !== id);
        if (saved === null) objectStore.delete(documentKey(id));
        else objectStore.put(saved, documentKey(id));
        objectStore.put(saved === null ? remaining : [metadata(saved), ...remaining], indexKey);
      }
      return saved;
    });
    return Promise.all([changed, done]).then(([saved]) => saved);
  });
}

function textContent(name, text, format) {
  format = formatAliases[format] || format;
  name = name.trim() || '未命名文档';
  const extension = name.match(/\.([^.]+)$/)?.[1].toLowerCase();
  const nameFormat = formatAliases[extension] || extension;
  if (nameFormat !== format) {
    name = `${textTypes[nameFormat] ? name.replace(/\.[^.]+$/, '') : name}.${format}`;
  }
  if (!name.replace(/\.[^.]+$/, '').trim()) name = `未命名文档${name.slice(name.lastIndexOf('.'))}`;
  const blob = new Blob([text], { type: `${textTypes[format]};charset=utf-8` });
  return { name, title: name.replace(/\.[^.]+$/, ''), format, blob, size: blob.size, encoding: 'utf-8' };
}

export async function listDocuments() {
  const documents = (await get(indexKey, store)) ?? [];
  return documents.sort((a, b) => b.openedAt - a.openedAt);
}

export async function getDocument(id) {
  const record = await get(documentKey(id), store);
  if (!record?.path || !desktop) return record;
  return { ...record, blob: await desktop.read(record.path) };
}

// The stored record without reading a desktop file from disk, e.g. to remove one that is gone.
export function getStoredDocument(id) {
  return get(documentKey(id), store);
}

// Adds files on disk (from the desktop app) to the library, or refreshes the ones already there.
// Returns their ids in the same order. Files found in a folder keep their own date instead of "now".
export async function addFileDocuments(files, { opened = true } = {}) {
  const known = new Map((await listDocuments()).filter((item) => item.path).map((item) => [item.path, item.id]));
  const ids = [];
  for (const file of files) {
    const now = Date.now();
    const openedAt = opened ? now : file.modified || now;
    const id = known.get(file.path);
    if (id) {
      await updateDocumentMetadata(id, { size: file.size, modified: file.modified, ...(opened && { openedAt }) });
      ids.push(id);
      continue;
    }
    const format = file.name.split('.').pop().toLowerCase();
    const saved = await saveDocument({
      id: crypto.randomUUID(), path: file.path, name: file.name, title: file.name.replace(/\.[^.]+$/, ''), format,
      size: file.size, modified: file.modified, addedAt: now, openedAt,
    });
    known.set(file.path, saved.id);
    ids.push(saved.id);
  }
  return ids;
}

export async function saveDocument(record) {
  const saved = {
    assets: [],
    encoding: 'auto',
    addedAt: Date.now(),
    openedAt: Date.now(),
    isSample: false,
    ...record,
  };
  return changeDocument(saved.id, () => (saved.path ? withoutBlob(saved) : saved));
}

export function removeDocument(id) {
  return changeDocument(id, () => null);
}

export async function updateDocumentMetadata(id, patch) {
  const saved = await changeDocument(id, current => current && { ...current, ...patch, id });
  return saved ? metadata(saved) : undefined;
}

export function createTextDocument({ name = '未命名文档', format = 'md', content = '' } = {}) {
  const now = Date.now();
  return saveDocument({
    id: crypto.randomUUID(),
    ...textContent(name, content, format),
    addedAt: now, openedAt: now, updatedAt: now,
  });
}

export function inferTextFormat(name, fallback = 'txt') {
  const extension = name?.trim().match(/\.([^.]+)$/)?.[1].toLowerCase();
  const mapped = formatAliases[extension] || extension;
  return textTypes[mapped] ? mapped : (formatAliases[fallback] || fallback);
}

export async function updateDocumentContent(id, { name, text, format }) {
  const record = await get(documentKey(id), store);
  if (record?.path && desktop) {
    // A file on disk keeps its own name: write the new text back to the same file.
    const content = textContent(record.name, text, inferTextFormat(record.name, record.format));
    const file = await desktop.write(record.path, content.blob);
    const saved = await changeDocument(id, current => current && {
      ...current, size: file.size, modified: file.modified, encoding: 'utf-8', updatedAt: Date.now(),
    });
    return saved && { ...saved, blob: content.blob };
  }
  return changeDocument(id, current => {
    if (!current) return;
    const nextName = name ?? current.name;
    const resolvedFormat = format || inferTextFormat(nextName, current.format);
    return {
      ...current,
      ...textContent(nextName, text, resolvedFormat),
      updatedAt: Date.now(),
      isSample: false,
    };
  });
}

let seeding;

export function ensureSamples() {
  seeding ??= seedSamples().catch((error) => { seeding = undefined; throw error; });
  return seeding;
}

async function seedSamples() {
  if (await get('seeded', store)) return listDocuments();

  if ((await get(indexKey, store)) === undefined) {
    const now = Date.now();
    for (const [index, sample] of sampleDocuments.entries()) {
      const blob = new Blob([sample.content], { type: sample.type });
      const extension = sample.name.split('.').pop().toLowerCase();
      await saveDocument({
        id: sample.id,
        name: sample.name,
        title: sample.name.replace(/\.[^.]+$/, ''),
        format: extension,
        size: blob.size,
        addedAt: now - index,
        openedAt: now - index,
        isSample: true,
        blob,
      });
    }
  }

  await set('seeded', true, store);
  return listDocuments();
}
