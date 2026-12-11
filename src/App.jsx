import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown, ArrowUp, ArrowsIn, ArrowsOut, BookOpen, Check, Code,
  DotsThree, DownloadSimple, FileText, ListBullets, MagnifyingGlass,
  FilePdf, FilePlus, FolderPlus, PencilSimple, Plus, SidebarSimple, TextAa, Trash, X,
} from '@phosphor-icons/react';
import { parseDocument, SUPPORTED_EXTENSIONS } from './lib/parse.js';
import { ensureSamples, listDocuments, getDocument, getStoredDocument, saveDocument, removeDocument, updateDocumentMetadata, createTextDocument, addFileDocuments } from './lib/storage.js';
import { android, desktop, fileName, resolvePath } from './lib/desktop.js';
import { applySearch } from './lib/search.js';
import { decodeText, ENCODING_OPTIONS } from './lib/encoding.js';
import { useDocumentEditor } from './lib/useDocumentEditor.js';
import { LibrarySidebar } from './components/LibrarySidebar.jsx';
import { DocumentEditor, NewDocumentDialog } from './components/DocumentEditor.jsx';
import { version } from '../package.json';

const PdfReader = lazy(() => import('./components/PdfReader.jsx').then((module) => ({ default: module.PdfReader })));
const defaults = { theme: 'paper', fontSize: 19, lineHeight: 1.9, font: 'serif', width: 'comfortable' };
const formatName = (format) => ({ markdown: 'MD', md: 'MD', txt: 'TXT', log: 'LOG', html: 'HTML', htm: 'HTML', docx: 'DOCX', pdf: 'PDF', json: 'JSON', csv: 'CSV', tsv: 'TSV' }[format] || format?.toUpperCase() || 'TXT');
const withoutExtension = (name) => name.replace(/\.[^.]+$/, '');
const fileSize = (bytes) => bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const readStorage = (key, fallback = null) => { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } };
const writeStorage = (key, value) => { try { localStorage.setItem(key, value); } catch {} };
const removeStorage = (key) => { try { localStorage.removeItem(key); } catch {} };
const readJson = (key, fallback) => {
  try {
    const raw = localStorage.getItem(key);
    const value = raw ? JSON.parse(raw) : null;
    return value && typeof value === 'object' ? value : fallback;
  } catch { return fallback; }
};
const clampProgress = (value) => Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
const readProgress = (id) => clampProgress(Number(readStorage(`leaf.progress.${id}`, '0')));
const scrollRatio = (el) => {
  const range = el.scrollHeight - el.clientHeight;
  return range > 0 ? clampProgress(el.scrollTop / range) : 0;
};
const safeDecode = (value) => { try { return decodeURIComponent(value); } catch { return value; } };
const isSupported = (path) => SUPPORTED_EXTENSIONS.includes(`.${path.split('.').pop().toLowerCase()}`);
const pathList = (key) => { const value = readJson(key, []); return Array.isArray(value) ? value : []; };
const day = 24 * 60 * 60 * 1000;

function IconButton({ label, children, active, className = '', ...props }) {
  return <button type="button" className={`icon-button ${active ? 'is-active' : ''} ${className}`} title={label} aria-label={label} {...props}>{children}</button>;
}

export function App() {
  const [documents, setDocuments] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [record, setRecord] = useState(null);
  const [parsed, setParsed] = useState(null);
  const [ready, setReady] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [prefs, setPrefs] = useState(() => ({ ...defaults, ...readJson('leaf.preferences', {}) }));
  const [libraryQuery, setLibraryQuery] = useState('');
  const [drawer, setDrawer] = useState(null);
  const [panel, setPanel] = useState(null);
  const [focus, setFocus] = useState(false);
  const [source, setSource] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [matches, setMatches] = useState(0);
  const [matchIndex, setMatchIndex] = useState(0);
  const [progress, setProgress] = useState(0);
  const [activeHeading, setActiveHeading] = useState('');
  const [dragging, setDragging] = useState(false);
  const [toast, setToast] = useState('');
  const [lastRemoved, setLastRemoved] = useState(null);
  const [installPrompt, setInstallPrompt] = useState(null);
  const [offlineReady, setOfflineReady] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => readStorage('leaf.sidebar-collapsed') === 'true');
  const [compact, setCompact] = useState(() => matchMedia('(max-width: 1000px)').matches);
  const [newDocumentOpen, setNewDocumentOpen] = useState(false);
  const picker = useRef(null);
  const scrollArea = useRef(null);
  const article = useRef(null);
  const searchInput = useRef(null);
  const searchResult = useRef(null);
  const scrollTimer = useRef(null);
  const dragDepth = useRef(0);
  const restoreFrame = useRef(0);
  const restoring = useRef(false);
  const pendingAnchor = useRef(null);
  const removing = useRef(new Set());
  const dialogOpen = useRef(false);
  const desktopActions = useRef({});
  const refreshLibrary = useCallback(async () => setDocuments(await listDocuments()), []);
  // One system dialog at a time, even when the menu shortcut and the page both catch Ctrl / ⌘ O.
  const withDialog = useCallback(async (action) => {
    if (dialogOpen.current) return;
    dialogOpen.current = true;
    try { await action(); } finally { dialogOpen.current = false; }
  }, []);
  const openPicker = useCallback(() => {
    if (!desktop) { picker.current?.click(); return; }
    withDialog(async () => desktopActions.current.openHandedOver(await desktop.pickDocuments()));
  }, [withDialog]);
  const editor = useDocumentEditor({ onSaved: refreshLibrary });
  const editing = Boolean(editor.draft);
  const isPdf = record?.id === activeId && /\.pdf$/i.test(record?.name || '');
  const copyOnly = record?.id === activeId && /\.(docx|epub|xlsx|pptx|rtf)$/i.test(record?.name || '');

  useEffect(() => {
    writeStorage('leaf.sidebar-collapsed', String(sidebarCollapsed));
  }, [sidebarCollapsed]);

  useEffect(() => {
    const media = matchMedia('(max-width: 1000px)');
    const change = () => setCompact(media.matches);
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);

  useEffect(() => {
    ensureSamples().then(listDocuments).then(async (items) => {
      setDocuments(items);
      const last = readStorage('leaf.active');
      setActiveId(items.find((item) => item.id === last)?.id || items[0]?.id || null);
      setReady(true);
      if (desktop) await desktopActions.current.start();
    }).catch((e) => { setError(e.message); setReady(true); });
    const install = (event) => { event.preventDefault(); setInstallPrompt(event); };
    const offline = () => setOfflineReady(true);
    window.addEventListener('beforeinstallprompt', install);
    window.addEventListener('leaf:offline-ready', offline);
    return () => { window.removeEventListener('beforeinstallprompt', install); window.removeEventListener('leaf:offline-ready', offline); };
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = prefs.theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', prefs.theme === 'dark' ? '#20211f' : prefs.theme === 'light' ? '#ffffff' : '#faf8f3');
    writeStorage('leaf.preferences', JSON.stringify(prefs));
  }, [prefs]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => { setToast(''); setLastRemoved(null); }, lastRemoved ? 8000 : 3600);
    return () => clearTimeout(timer);
  }, [toast, lastRemoved]);

  useEffect(() => {
    let current = true;
    setSource(false); setError(''); setPanel(null); setQuery(''); setSearchTerm(''); setSearchOpen(false); setParsed(null);
    if (!activeId) { setRecord(null); setLoading(false); document.title = '纸间 · Leaf'; return; }
    setLoading(true);
    writeStorage('leaf.active', activeId);
    getDocument(activeId).then((doc) => { if (current) setRecord(doc); }).catch((e) => { if (current) { setError(e.message); setLoading(false); } });
    return () => { current = false; };
  }, [activeId]);

  useEffect(() => {
    if (!record || record.id !== activeId) return;
    if (isPdf) {
      const title = withoutExtension(record.name);
      setParsed(null); setLoading(false); setError('');
      document.title = `${title} · 纸间 Leaf`;
      updateDocumentMetadata(record.id, { title, format: 'pdf', openedAt: Date.now() }).then(refreshLibrary).catch(() => {});
      return;
    }
    let current = true;
    let urls = [];
    setLoading(true);
    parseDocument(record).then(async (result) => {
      urls = result.objectUrls || [];
      if (!current) { urls.forEach(URL.revokeObjectURL); return; }
      restoring.current = true;
      setParsed(result); setLoading(false); setError('');
      document.title = `${result.title} · 纸间 Leaf`;
      await updateDocumentMetadata(record.id, { title: result.title, format: result.format, openedAt: Date.now() });
      if (current) refreshLibrary();
    }).catch((e) => { if (current) { setError(`无法打开这份文档：${e.message}`); setLoading(false); } });
    return () => { current = false; urls.forEach(URL.revokeObjectURL); };
  }, [record, activeId, isPdf, refreshLibrary]);

  const updateScroll = useCallback(() => {
    const el = scrollArea.current;
    if (!el || !activeId || !parsed || loading || record?.id !== activeId || restoring.current) return;
    const ratio = scrollRatio(el);
    setProgress(Math.round(ratio * 100));
    let heading = parsed?.headings[0]?.id || '';
    const top = el.getBoundingClientRect().top;
    for (const item of article.current?.querySelectorAll('h1[id],h2[id],h3[id],h4[id],h5[id],h6[id]') || []) {
      if (item.getBoundingClientRect().top - top < 155) heading = item.id;
      else break;
    }
    setActiveHeading(heading);
    clearTimeout(scrollTimer.current);
    scrollTimer.current = setTimeout(() => writeStorage(`leaf.progress.${activeId}`, String(ratio)), 250);
  }, [activeId, parsed, loading, record]);

  useEffect(() => {
    if (!parsed || !scrollArea.current) return;
    const ratio = readProgress(activeId);
    restoreFrame.current = requestAnimationFrame(() => {
      restoreFrame.current = requestAnimationFrame(() => {
        const el = scrollArea.current;
        if (!el) return;
        el.scrollTop = ratio * Math.max(0, el.scrollHeight - el.clientHeight);
        setProgress(Math.round(ratio * 100));
        setActiveHeading(parsed.headings[0]?.id || '');
        restoring.current = false;
        if (pendingAnchor.current?.documentId === activeId) {
          const fragment = pendingAnchor.current.fragment;
          const anchor = document.getElementById(fragment) || document.getElementById(`section-${fragment}`);
          anchor?.scrollIntoView({ block: 'start' });
          pendingAnchor.current = null;
        }
      });
    });
    return () => cancelAnimationFrame(restoreFrame.current);
  }, [parsed, activeId, source, editing]);

  useEffect(() => {
    const remember = () => {
      const el = scrollArea.current;
      if (el && activeId && parsed && !loading && record?.id === activeId && !restoring.current) {
        writeStorage(`leaf.progress.${activeId}`, String(scrollRatio(el)));
      }
    };
    window.addEventListener('pagehide', remember);
    return () => window.removeEventListener('pagehide', remember);
  }, [activeId, parsed, loading, record]);

  useEffect(() => {
    if (!query.trim()) { setSearchTerm(''); return; }
    // Wait for a pause in typing so long documents are not searched on every keystroke.
    const timer = setTimeout(() => setSearchTerm(query), 220);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (!article.current || !parsed) return;
    const result = applySearch(article.current, searchOpen ? searchTerm : '');
    searchResult.current = result;
    setMatches(result.count); setMatchIndex(0);
    if (result.count) result.focus(0);
    return () => { result.clear(); searchResult.current = null; };
  }, [searchTerm, searchOpen, parsed, source, editing]);

  useEffect(() => { if (searchOpen) searchInput.current?.focus(); }, [searchOpen]);

  useEffect(() => {
    const keyboard = (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'o') { event.preventDefault(); openPicker(); }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f' && activeId && parsed && !editing && !isPdf) { event.preventDefault(); setSearchOpen(true); searchInput.current?.focus(); }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's' && editing) { event.preventDefault(); editor.flush().catch(() => {}); }
      if (event.key === 'Escape' && !event.defaultPrevented && !newDocumentOpen) {
        if (panel) setPanel(null);
        else if (drawer) setDrawer(null);
        else if (searchOpen) setSearchOpen(false);
        else if (focus) setFocus(false);
      }
    };
    window.addEventListener('keydown', keyboard);
    return () => window.removeEventListener('keydown', keyboard);
  }, [openPicker, activeId, parsed, editing, isPdf, editor.flush, newDocumentOpen, panel, drawer, searchOpen, focus]);

  useEffect(() => {
    if (!desktop) return;
    const stops = [
      desktop.listen('open-files', () => desktopActions.current.openQueued()),
      desktop.listen('menu', (id) => desktopActions.current.menu(id)),
      desktop.onDragDrop((event) => {
        if (event.type === 'enter' || event.type === 'over') setDragging(true);
        else setDragging(false);
        if (event.type === 'drop') desktopActions.current.openPaths(event.paths);
      }),
    ];
    // Web links in documents open in the browser, not inside the app window.
    const openLink = (event) => {
      const link = event.target.closest?.('a[href]');
      if (!link || !/^(https?|mailto):/i.test(link.getAttribute('href'))) return;
      event.preventDefault();
      desktop.openExternal(link.href).catch(() => {});
    };
    const focused = () => { refreshLibrary(); desktopActions.current.watch().catch(() => {}); };
    // On Android, opening a document from another app brings 纸间 back to the front.
    const shown = () => { if (android && !document.hidden) desktopActions.current.openQueued().catch(() => {}); };
    const timer = setInterval(() => desktopActions.current.watch().catch(() => {}), 4000);
    document.addEventListener('click', openLink, true);
    document.addEventListener('visibilitychange', shown);
    window.addEventListener('focus', focused);
    return () => {
      stops.forEach((stop) => stop());
      clearInterval(timer);
      document.removeEventListener('click', openLink, true);
      document.removeEventListener('visibilitychange', shown);
      window.removeEventListener('focus', focused);
    };
  }, [refreshLibrary]);

  async function importFiles(fileList) {
    const files = Array.from(fileList || []);
    // Clear the picker now so choosing the same file again still triggers a change.
    if (picker.current) picker.current.value = '';
    if (!files.length) return;
    const images = files.filter((file) => file.type.startsWith('image/')).map((file) => ({ name: file.webkitRelativePath || file.name, blob: file }));
    const readable = files.filter((file) => SUPPORTED_EXTENSIONS.includes(`.${file.name.split('.').pop().toLowerCase()}`));
    if (!readable.length) { setToast('请选择支持的文档：TXT、Markdown、PDF、DOCX、EPUB、XLSX、PPTX、RTF、HTML、JSON、CSV 或 TSV。'); return; }
    try {
      await editor.flush();
      editor.end();
      const ids = [];
      for (const file of readable) {
        const id = crypto.randomUUID();
        await saveDocument({ id, name: file.name, title: withoutExtension(file.name), format: file.name.split('.').pop().toLowerCase(), size: file.size, addedAt: Date.now(), openedAt: Date.now(), blob: file, assets: images, encoding: 'auto', isSample: false });
        ids.push(id);
      }
      await refreshLibrary(); setActiveId(ids[0]); setDrawer(null);
      setToast(readable.length === 1 ? '文档已放进书架' : `${readable.length} 份文档已放进书架`);
      navigator.storage?.persist?.();
    } catch (e) { setToast(`文档未能保存：${e.message}`); }
  }

  // Desktop apps: documents are files on disk, opened in place.
  async function openPaths(paths, { quiet = false } = {}) {
    const readable = paths.filter(isSupported);
    if (!readable.length) { if (paths.length && !quiet) setToast('纸间打不开这种文件。'); return; }
    try {
      const files = [];
      for (const path of readable) {
        try { files.push(await desktop.stat(path)); } catch (e) { setToast(e.message); }
      }
      if (!files.length) return;
      const ids = await addFileDocuments(files);
      await refreshLibrary(); setDrawer(null);
      if (ids[0] === activeId) {
        // Already open: read it again in case it changed.
        const doc = await getDocument(ids[0]);
        setRecord((current) => current?.id === doc?.id ? doc : current);
      } else await chooseDocument(ids[0]);
      if (ids.length > 1) setToast(`${ids.length} 份文档已放进书架`);
    } catch (e) { setToast(`文档没有打开：${e.message}`); }
  }

  // Documents from the picker or from other apps: files opened in place, and on Android
  // copies of the ones 纸间 can't keep access to, which go into the library like in the browser.
  async function openHandedOver({ paths, copies, errors }) {
    if (errors.length) setToast(errors[0]);
    if (copies.length) await importFiles(copies);
    if (paths.length) await openPaths(paths);
  }

  async function scanFolder(folder) {
    const ignored = new Set(pathList('leaf.ignored'));
    const files = (await desktop.listFolder(folder)).filter((file) => !ignored.has(file.path));
    await addFileDocuments(files, { opened: false });
    return files.length;
  }

  function addFolder() {
    setPanel(null);
    withDialog(async () => {
      const folder = await desktop.pickFolder();
      if (!folder) return;
      try {
        writeStorage('leaf.folders', JSON.stringify([...new Set([...pathList('leaf.folders'), folder])]));
        const count = await scanFolder(folder);
        await refreshLibrary(); showLibrary();
        setToast(count ? `「${fileName(folder)}」里的 ${count} 份文档已放进书架` : `「${fileName(folder)}」里没有纸间能打开的文档`);
      } catch (e) { setToast(`文件夹没有加入：${e.message}`); }
    });
  }

  async function checkForUpdates({ quiet = false } = {}) {
    setPanel(null);
    try {
      const status = await desktop.updateStatus();
      if (!status.enabled) { if (!quiet) await desktop.tell(`纸间 ${status.version}\n\n这个版本没有开启自动更新，新版本请到 GitHub Releases 下载。`); return; }
      writeStorage('leaf.update-checked', String(Date.now()));
      const update = await desktop.checkUpdate();
      if (!update) { if (!quiet) await desktop.tell(`纸间 ${status.version} 已经是最新版本。`); return; }
      if (quiet) { setToast(`纸间 ${update.version} 可以更新了，${android ? '在右上角「…」里点' : '在菜单'}「检查更新」升级`); return; }
      const notes = update.notes ? `\n\n${update.notes.slice(0, 600)}` : '';
      if (!await desktop.ask(`纸间 ${update.version} 可以更新了（现在是 ${status.version}）。现在下载并${android ? '安装' : '重启'}？${notes}`, { okLabel: '更新', cancelLabel: '稍后' })) return;
      await editor.flush();
      setToast('正在下载更新…');
      await desktop.installUpdate();
      // Android asks in its own window; the desktop apps restart by themselves.
      if (android) setToast('下好了，在系统弹出的窗口里点「安装」');
    } catch (e) { if (!quiet) { setToast(''); await desktop.tell(e.message, { kind: 'error' }); } }
  }

  function installUpdatePackage() {
    setPanel(null);
    withDialog(async () => {
      const path = await desktop.pickUpdatePackage();
      if (!path) return;
      try {
        await editor.flush();
        setToast('正在检查更新包…');
        await desktop.installUpdatePackage(path);
      } catch (e) { setToast(''); await desktop.tell(e.message, { kind: 'error' }); }
    });
  }

  desktopActions.current = {
    openPaths,
    async start() {
      for (const folder of pathList('leaf.folders')) await scanFolder(folder).catch(() => {});
      await refreshLibrary();
      await openHandedOver(await desktop.takeOpenedFiles());
      if (Date.now() - Number(readStorage('leaf.update-checked', '0')) > day) checkForUpdates({ quiet: true });
    },
    openHandedOver,
    async openQueued() { await openHandedOver(await desktop.takeOpenedFiles()); },
    menu(id) {
      if (id === 'open') openPicker();
      else if (id === 'open-folder') addFolder();
      else if (id === 'check-update') checkForUpdates();
      else if (id === 'update-package') installUpdatePackage();
    },
    async watch() {
      // Pick up changes made to the open file by other programs.
      const item = documents.find((doc) => doc.id === activeId);
      if (!item?.path || editing || document.hidden) return;
      const file = await desktop.stat(item.path).catch(() => null);
      if (!file || (file.modified === item.modified && file.size === item.size)) return;
      await updateDocumentMetadata(item.id, { size: file.size, modified: file.modified });
      const doc = await getDocument(item.id);
      await refreshLibrary();
      setRecord((current) => current?.id === doc?.id ? doc : current);
    },
  };

  async function chooseDocument(id) {
    if (id === activeId) { setDrawer(null); return; }
    try { await editor.flush(); } catch (e) { setToast(`修改未能保存：${e.message}`); return; }
    editor.end();
    if (activeId && scrollArea.current && !editing) {
      clearTimeout(scrollTimer.current);
      writeStorage(`leaf.progress.${activeId}`, String(scrollRatio(scrollArea.current)));
    }
    setActiveId(id); setDrawer(null);
  }

  async function deleteDocument(id) {
    if (removing.current.has(id)) return;
    removing.current.add(id);
    try {
      if (editor.draft?.id === id) {
        try { await editor.flush(); } catch {}
        editor.end();
      }
      if (id === activeId) clearTimeout(scrollTimer.current);
      const removed = await getStoredDocument(id);
      if (!removed) return;
      if (removed.path) writeStorage('leaf.ignored', JSON.stringify([...new Set([...pathList('leaf.ignored'), removed.path])]));
      const previousProgress = readStorage(`leaf.progress.${id}`);
      const previousPdfPosition = readStorage(`leaf.pdf.${id}`);
      await removeDocument(id);
      removeStorage(`leaf.progress.${id}`);
      removeStorage(`leaf.pdf.${id}`);
      const items = await listDocuments(); setDocuments(items);
      setActiveId((current) => current === id ? items[0]?.id || null : current);
      setLastRemoved({ record: removed, progress: previousProgress, pdfPosition: previousPdfPosition, wasActive: id === activeId });
      setPanel(null); setToast('文档已从书架移除');
    } catch (e) { setToast(`文档未能移除：${e.message}`); }
    finally { removing.current.delete(id); }
  }

  async function undoRemoval() {
    if (!lastRemoved?.record) return;
    try {
      await saveDocument(lastRemoved.record);
      if (lastRemoved.record.path) writeStorage('leaf.ignored', JSON.stringify(pathList('leaf.ignored').filter((path) => path !== lastRemoved.record.path)));
      if (lastRemoved.progress !== null) writeStorage(`leaf.progress.${lastRemoved.record.id}`, lastRemoved.progress);
      if (lastRemoved.pdfPosition !== null) writeStorage(`leaf.pdf.${lastRemoved.record.id}`, lastRemoved.pdfPosition);
      if (lastRemoved.wasActive) await chooseDocument(lastRemoved.record.id);
      await refreshLibrary();
      setLastRemoved(null); setToast('文档已放回书架');
    } catch (e) { setToast(`文档未能恢复：${e.message}`); }
  }

  async function downloadDocument() {
    let download;
    try { download = await editor.flush() || record; }
    catch (e) { setToast(`修改未能保存：${e.message}`); return; }
    if (desktop) {
      setPanel(null);
      withDialog(async () => {
        const copyName = download.name.replace(/(\.[^.]+)?$/, ' 副本$1');
        const target = await desktop.chooseSaveLocation(download.path ? resolvePath(download.path, copyName) : copyName);
        if (!target) return;
        try { await desktop.write(target, download.blob ?? await getDocument(download.id).then((doc) => doc.blob)); setToast(`已另存为「${fileName(target)}」`); }
        catch (e) { setToast(`没有存好：${e.message}`); }
      });
      return;
    }
    const url = URL.createObjectURL(download.blob);
    const link = document.createElement('a');
    link.href = url; link.download = download.name; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000); setPanel(null);
  }

  async function changeEncoding(encoding) {
    if (!record) return;
    try {
      await updateDocumentMetadata(record.id, { encoding });
      const updated = await getDocument(record.id);
      setRecord((current) => current?.id === updated?.id ? updated : current);
    } catch (e) { setToast(`切换编码失败：${e.message}`); }
  }

  function showLibrary() {
    setFocus(false); setPanel(null); setSidebarCollapsed(false);
    if (compact) setDrawer('library');
  }

  function toggleLibrary() {
    setPanel(null);
    if (compact) { setFocus(false); setDrawer((value) => value === 'library' ? null : 'library'); }
    else if (focus) { setFocus(false); setSidebarCollapsed(false); }
    else setSidebarCollapsed((value) => !value);
  }

  function openNewDocument() {
    setPanel(null); setDrawer(null); setNewDocumentOpen(true);
  }

  async function createDocument({ name, format, content = '' }) {
    await editor.flush();
    if (desktop) {
      // In the apps a new document is a real file: ask where to keep it, next to the open one by default.
      const near = record?.path ? resolvePath(record.path, name) : name;
      let target;
      await withDialog(async () => { target = await desktop.chooseSaveLocation(near); });
      if (!target) { setNewDocumentOpen(false); return; }
      if (!isSupported(target)) target = `${target}.${format}`;
      const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
      const file = await desktop.write(target, blob);
      const [id] = await addFileDocuments([file]);
      const created = await getDocument(id);
      setActiveId(id); setRecord(created); setSource(false); setSearchOpen(false);
      setDrawer(null); setPanel(null); setNewDocumentOpen(false); setLibraryQuery('');
      editor.begin(created, content, format);
      await refreshLibrary();
      return created;
    }
    const created = await createTextDocument({ name, format, content });
    setActiveId(created.id); setRecord(created); setSource(false); setSearchOpen(false);
    setDrawer(null); setPanel(null); setNewDocumentOpen(false); setLibraryQuery('');
    editor.begin(created, content, format);
    await refreshLibrary();
    return created;
  }

  async function beginEditing() {
    if (isPdf || (copyOnly && !parsed)) return;
    setPanel(null); setSearchOpen(false); setSource(false); setDrawer(null);
    try {
      if (copyOnly && parsed) {
        if (await createDocument({ name: `${withoutExtension(record.name)}.txt`, format: 'txt', content: parsed.text })) setToast('已创建可编辑的 TXT 副本');
      } else {
        const text = parsed?.text ?? (await decodeText(record.blob, record.encoding)).text;
        editor.begin(record, text, parsed?.format || record.format);
      }
    } catch (e) { setToast(`无法开始编辑：${e.message}`); }
  }

  async function finishEditing() {
    try {
      const saved = await editor.flush();
      editor.end();
      if (saved) setRecord(saved);
    } catch (e) { setToast(`修改未能保存：${e.message}`); }
  }

  function nextDocumentName() {
    let name = '未命名文档';
    let number = 2;
    while (documents.some((item) => withoutExtension(item.name) === name)) name = `未命名文档 ${number++}`;
    return name;
  }

  function jumpToHeading(id) {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setActiveHeading(id); setDrawer(null);
  }

  function moveMatch(direction) {
    if (!matches) return;
    const next = (matchIndex + direction + matches) % matches;
    setMatchIndex(next); searchResult.current?.focus(next);
  }

  async function articleClick(event) {
    const copy = event.target.closest('[data-copy-code]');
    if (copy) {
      const code = copy.closest('.code-block')?.querySelector('pre code')?.textContent;
      if (code !== undefined) {
        try { await navigator.clipboard.writeText(code); setToast('代码已复制'); }
        catch { setToast('无法复制代码，请手动选择复制'); }
      }
      return;
    }
    const link = event.target.closest('a');
    if (!link) return;
    const href = link.getAttribute('href');
    if (desktop && href && /^(https?|mailto):/i.test(href)) return; // opened in the browser by the app
    if (href === null) return;
    if (!href.trim()) { event.preventDefault(); return; }
    if (href.startsWith('#')) {
      event.preventDefault();
      const id = safeDecode(href.slice(1));
      const anchor = document.getElementById(id) || document.getElementById(`section-${id}`);
      if (anchor) {
        anchor.scrollIntoView({ behavior: 'smooth', block: 'start' });
        if (/^H[1-6]$/.test(anchor.tagName)) setActiveHeading(anchor.id);
        setDrawer(null);
      }
    } else if (!/^[a-z][a-z\d+.-]*:/i.test(href)) {
      event.preventDefault();
      const [path, fragment] = href.split('#');
      const targetName = safeDecode(path.split('?')[0].split('/').pop());
      const target = documents.find((item) => item.name === targetName);
      if (!target && desktop && !android && record?.path && path) {
        // A link to another file next to this one: open it from disk.
        openPaths([resolvePath(record.path, safeDecode(path.split('?')[0]))]);
        return;
      }
      if (target) {
        if (fragment) {
          const decoded = safeDecode(fragment);
          if (target.id === activeId) {
            const anchor = document.getElementById(decoded) || document.getElementById(`section-${decoded}`);
            anchor?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          } else pendingAnchor.current = { documentId: target.id, fragment: decoded };
        }
        chooseDocument(target.id);
      }
      else setToast('先将链接指向的文档加入书架');
    }
  }

  function pdfLoaded({ title }) {
    // Use the title stored in the PDF itself for the tab and bookshelf search when it has one.
    const id = record?.id;
    title = title?.replace(/^Microsoft (?:Word|PowerPoint|Excel) - /i, '').trim();
    if (!id || !title || /^untitled$/i.test(title)) return;
    document.title = `${title} · 纸间 Leaf`;
    updateDocumentMetadata(id, { title }).then(refreshLibrary).catch(() => {});
  }

  async function installApp() {
    setPanel(null);
    if (desktop) { checkForUpdates(); return; }
    if (installPrompt) { await installPrompt.prompt(); setInstallPrompt(null); }
    else setPanel('install');
  }

  const filtered = documents.filter((item) => `${item.title} ${item.name}`.toLowerCase().includes(libraryQuery.toLowerCase()));
  const setPreference = (key, value) => setPrefs((old) => ({ ...old, [key]: value }));
  const togglePanel = (next) => setPanel((current) => current === next ? null : next);
  const format = formatName(parsed?.format || record?.format);
  const documentMarkup = useMemo(() => ({ __html: parsed?.html || '' }), [parsed?.html]);
  const readerStyle = { '--reading-size': `${prefs.fontSize}px`, '--reading-leading': prefs.lineHeight, '--reading-width': prefs.width === 'wide' ? '1040px' : '820px' };

  const outline = <>
    <div className="outline-title"><span>目录</span><IconButton label="关闭目录" className="drawer-close" onClick={() => setDrawer(null)}><X size={20} /></IconButton></div>
    {parsed?.headings.length && !source ? <nav className="outline-links" aria-label="文档目录">{parsed.headings.map((heading) => <button key={heading.id} className={`${heading.id === activeHeading ? 'current' : ''} level-${Math.min(heading.level, 4)}`} onClick={() => jumpToHeading(heading.id)}>{heading.text}</button>)}</nav> : <p className="outline-empty">{source ? '切换到阅读视图查看目录' : '文档中的标题会显示在这里'}</p>}
  </>;

  return <div className={`app ${sidebarCollapsed ? 'sidebar-collapsed' : ''} ${focus ? 'focus-mode' : ''} ${editing ? 'editing-mode' : ''} ${dragging ? 'is-dragging' : ''}`} style={readerStyle}
    onDragEnter={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); dragDepth.current++; setDragging(true); } }}
    onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
    onDragLeave={(e) => { if (e.dataTransfer.types.includes('Files')) { dragDepth.current = Math.max(0, dragDepth.current - 1); if (dragDepth.current === 0) setDragging(false); } }}
    onDrop={(e) => {
      if (dragging || e.dataTransfer.types.includes('Files')) {
        e.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        if (e.dataTransfer.files.length) importFiles(e.dataTransfer.files);
      }
    }}>
    <input ref={picker} type="file" className="file-input" aria-label="选择要阅读的文档" accept={`${SUPPORTED_EXTENSIONS.join(',')},image/*`} multiple onChange={(e) => importFiles(e.target.files)} />
    {drawer && <button className="drawer-backdrop" aria-label="关闭侧栏" onClick={() => setDrawer(null)} />}
    <LibrarySidebar
      filtered={filtered} activeId={activeId} ready={ready} libraryQuery={libraryQuery}
      drawerOpen={drawer === 'library'} offlineReady={offlineReady} prefs={prefs}
      onHome={() => { setFocus(false); setDrawer(null); }} onClose={() => setDrawer(null)}
      onCollapse={() => setSidebarCollapsed(true)} onOpen={openPicker} onNew={openNewDocument}
      onChoose={chooseDocument} onRemove={deleteDocument} onQueryChange={setLibraryQuery}
      onPreferenceChange={setPreference} onInstall={installApp} installLabel={desktop ? '检查更新' : undefined}
    />

    <main className="workspace">
      <header className="toolbar">
        <IconButton label={compact ? drawer === 'library' ? '关闭书架' : '打开书架' : sidebarCollapsed || focus ? '展开书架' : '收起侧栏'} className="sidebar-toggle" aria-controls="document-library" aria-expanded={compact ? drawer === 'library' : !sidebarCollapsed && !focus} onClick={toggleLibrary}><SidebarSimple size={22} weight="light" /></IconButton>
        {focus && <IconButton label="打开文档" onClick={openPicker}><Plus size={22} weight="light" /></IconButton>}
        <div className="document-caption">{isPdf ? <FilePdf size={21} weight="light" /> : <FileText size={21} weight="light" />}<span>{editor.draft?.name || record?.name || '纸间 · Leaf'}</span></div>
        <div className="toolbar-actions">
          {!isPdf && <button className={`toolbar-action edit-button ${editing ? 'is-active' : ''}`} aria-label={editing ? '返回阅读' : copyOnly ? '创建可编辑副本' : '编辑文档'} title={editing ? '保存并返回阅读' : copyOnly ? '创建可编辑的 TXT 副本' : '编辑文档'} disabled={!record || loading || record.id !== activeId || (copyOnly && !parsed)} onClick={editing ? finishEditing : beginEditing}>{editing ? <BookOpen size={21} weight="light" /> : <PencilSimple size={21} weight="light" />}<span>{editing ? '阅读' : '编辑'}</span></button>}
          {!editing && <>
          {!isPdf && <>
          <button className={`toolbar-action ${searchOpen ? 'is-active' : ''}`} title="查找文档内容 · Ctrl / ⌘ F" aria-label="查找文档内容" disabled={!parsed} onClick={() => { setSearchOpen((v) => !v); setPanel(null); }}><MagnifyingGlass size={21} weight="light" /><span>搜索</span></button>
          <span className="toolbar-divider" />
          <button className={`toolbar-action appearance-button ${panel === 'appearance' ? 'is-active' : ''}`} aria-label="阅读设置" title="阅读设置" aria-expanded={panel === 'appearance'} onClick={() => togglePanel('appearance')}><TextAa size={25} weight="light" /></button>
          <span className="toolbar-divider desktop-divider" />
          </>}
          <button className={`toolbar-action focus-button ${focus ? 'is-active' : ''}`} aria-label={focus ? '退出专注' : '专注阅读'} title="专注阅读 · Esc 退出" onClick={() => { setFocus((v) => !v); setPanel(null); }}>{focus ? <ArrowsIn size={20} weight="light" /> : <ArrowsOut size={20} weight="light" />}<span>{focus ? '退出' : '专注'}</span></button>
          {!isPdf && <IconButton label="打开目录" className="mobile-outline" onClick={() => { setDrawer('outline'); setPanel(null); }}><ListBullets size={22} weight="light" /></IconButton>}
          </>}
          <IconButton label="文档选项" active={panel === 'more'} onClick={() => togglePanel('more')}><DotsThree size={24} /></IconButton>
        </div>
      </header>

      {searchOpen && !isPdf && <div className="search-bar"><MagnifyingGlass size={19} /><input ref={searchInput} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); if (query !== searchTerm) setSearchTerm(query); else moveMatch(e.shiftKey ? -1 : 1); } }} placeholder="在文档中查找…" aria-label="查找内容" /><span className="search-count" aria-live="polite">{query.trim() && query === searchTerm ? matches ? `${matchIndex + 1} / ${matches}` : '无匹配' : ''}</span><IconButton label="上一个匹配" disabled={!matches} onClick={() => moveMatch(-1)}><ArrowUp size={18} /></IconButton><IconButton label="下一个匹配" disabled={!matches} onClick={() => moveMatch(1)}><ArrowDown size={18} /></IconButton><IconButton label="关闭查找" onClick={() => setSearchOpen(false)}><X size={18} /></IconButton></div>}

      {panel && <button className="popover-backdrop" aria-label="关闭菜单" onClick={() => setPanel(null)} />}
      {panel === 'appearance' && !isPdf && <section className="popover appearance-panel" role="dialog" aria-label="阅读设置">
        <div className="popover-heading"><span>让阅读更合心意</span><IconButton label="关闭阅读设置" onClick={() => setPanel(null)}><X size={17} /></IconButton></div>
        <div className="setting-row"><label htmlFor="font-size">字号</label><div className="stepper"><button aria-label="减小字号" disabled={prefs.fontSize <= 14} onClick={() => setPreference('fontSize', prefs.fontSize - 1)}>−</button><output id="font-size">{prefs.fontSize}</output><button aria-label="增大字号" disabled={prefs.fontSize >= 30} onClick={() => setPreference('fontSize', prefs.fontSize + 1)}>+</button></div></div>
        <div className="setting-row"><span>字体</span><div className="segmented">{[['serif', '宋体'], ['sans', '黑体'], ['mono', '等宽']].map(([key, label]) => <button key={key} className={prefs.font === key ? 'chosen' : ''} onClick={() => setPreference('font', key)}>{label}</button>)}</div></div>
        <div className="setting-row"><span>行距</span><div className="segmented">{[[1.6, '紧凑'], [1.9, '舒适'], [2.2, '宽松']].map(([key, label]) => <button key={key} className={prefs.lineHeight === key ? 'chosen' : ''} onClick={() => setPreference('lineHeight', key)}>{label}</button>)}</div></div>
        <div className="setting-row width-setting"><span>页宽</span><div className="segmented">{[['comfortable', '适中'], ['wide', '宽页']].map(([key, label]) => <button key={key} className={prefs.width === key ? 'chosen' : ''} onClick={() => setPreference('width', key)}>{label}</button>)}</div></div>
        <div className="theme-options">{[['light', '浅色'], ['paper', '纸色'], ['dark', '深色']].map(([key, label]) => <button key={key} aria-pressed={prefs.theme === key} className={`theme-choice ${prefs.theme === key ? 'chosen' : ''}`} onClick={() => setPreference('theme', key)}><span className={`theme-swatch ${key}`}>{prefs.theme === key && <Check size={19} />}</span><span>{label}</span></button>)}</div>
        <button className="reset-preferences" onClick={() => setPrefs(defaults)}>恢复默认</button>
      </section>}

      {panel === 'more' && <section className="popover more-panel" role="menu" aria-label="文档选项">
        <button role="menuitem" onClick={openNewDocument}><FilePlus size={19} />新建文档</button>
        {record && record.id === activeId && <>
          {!editing && !isPdf && <button role="menuitem" onClick={() => { setSource((value) => !value); setPanel(null); }}><Code size={19} />{source ? '阅读视图' : copyOnly ? '查看提取的文本' : '查看原文'}</button>}
          <button role="menuitem" onClick={downloadDocument}><DownloadSimple size={19} />{desktop ? '另存为…' : '下载文档'}</button>
          <div className="menu-divider" />
          {!editing && !isPdf && !copyOnly && <label className="encoding-control">文本编码<select value={record.encoding || 'auto'} onChange={(event) => changeEncoding(event.target.value)}>{ENCODING_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}</select></label>}
          <div className="document-details"><span>{format} · {fileSize(record.size || record.blob.size)}</span><span>{isPdf ? '' : editing ? 'UTF-8' : parsed?.encoding && parsed.encoding !== 'binary' ? parsed.encoding.toUpperCase() : ''}</span></div>
          <div className="menu-divider" />
        </>}
        {desktop ? <>
          {!android && <button role="menuitem" onClick={addFolder}><FolderPlus size={19} />添加文件夹…</button>}
          <button role="menuitem" onClick={() => checkForUpdates()}><DownloadSimple size={19} />检查更新</button>
          {!android && <button role="menuitem" onClick={installUpdatePackage}><DownloadSimple size={19} />用更新包升级…</button>}
        </> : <button role="menuitem" onClick={installApp}><DownloadSimple size={19} />安装到设备</button>}
        {record && record.id === activeId && <button role="menuitem" className="danger" onClick={() => deleteDocument(record.id)}><Trash size={19} />从书架移除</button>}
      </section>}

      {panel === 'install' && <section className="popover install-panel" role="dialog" aria-label="安装纸间"><div className="popover-heading"><span>把纸间放在手边</span><IconButton label="关闭安装说明" onClick={() => setPanel(null)}><X size={18} /></IconButton></div><img src="/icons/icon-192.png" className="install-icon" alt="纸间应用图标" /><h3>像 App 一样打开</h3><p><strong>iPhone / iPad</strong><br />在 Safari 中打开，轻点「分享」，选择「添加到主屏幕」。</p><p><strong>MacBook</strong><br />Safari 菜单「文件」→「添加到程序坞」。</p><p><strong>Windows</strong><br />在 Edge 或 Chrome 地址栏选择「安装应用」。</p><span className="install-note">纸间 {version} · 文档和阅读进度保存在当前设备。</span></section>}

      {editing ? <DocumentEditor key={editor.draft.id} draft={editor.draft} status={editor.status} error={editor.error} onChange={editor.change} onSave={() => editor.flush().catch(() => {})} onDone={finishEditing} /> : isPdf ? <Suspense fallback={<div className="loading-state" role="status"><BookOpen size={30} weight="light" /><span>正在打开 PDF…</span></div>}><PdfReader key={record.id} record={record} onLoaded={pdfLoaded} onToast={setToast} /></Suspense> : <>
      <div className={`reading-layout ${source ? 'source-layout' : ''}`}>
        <div ref={scrollArea} className="document-scroll" onScroll={updateScroll}>
          {!activeId && ready ? <div className="empty-state"><img src="/icons/icon-192.png" alt="" /><span className="eyebrow">纸间 LEAF</span><h1>留一点时间，<br />给文字。</h1><p>打开一份文档，或写下新的一页。</p><div className="empty-actions"><button className="open-document" onClick={openPicker}><Plus size={21} />打开文档</button><button className="new-document" onClick={openNewDocument}><FilePlus size={21} />新建文档</button></div><span className="supported-formats">TXT · Markdown · PDF · DOCX · EPUB · XLSX · PPTX · RTF · HTML · JSON · CSV</span><span className="drop-hint">也可以将文件拖到这里</span></div> : error ? <div className="error-state"><FileText size={35} weight="light" /><h2>文档没有打开</h2><p>{error}</p><button className="open-document" onClick={openPicker}>打开其他文档</button></div> : loading || !parsed ? <div className="loading-state" role="status"><BookOpen size={30} weight="light" /><span>正在翻开这一页…</span></div> : <div className={`reading-page font-${prefs.font} ${source ? 'showing-source' : ''}`}>
            <header className="article-header"><h1>{parsed.title}</h1><div className="article-meta"><span className="format-badge">{source ? '原文' : format}</span><span className="meta-dot">·</span><span>{parsed.minutes} 分钟阅读</span>{record?.isSample && <span className="sample-label">示例文档</span>}</div></header>
            <article ref={article} className={`article-content ${source ? 'source-content' : ''} format-${parsed.format}`} onClick={articleClick}>{source ? <pre className="source-text"><code>{parsed.text}</code></pre> : <div dangerouslySetInnerHTML={documentMarkup} />}</article>
            <div className="article-end"><span /><BookOpen size={20} weight="light" /><span /><p>读到这里，刚刚好。</p></div>
          </div>}
        </div>
        <aside className={`outline ${drawer === 'outline' ? 'drawer-open' : ''}`} aria-label="当前文档目录">{outline}</aside>
      </div>
      <footer className="reading-footer"><button className="footer-document" onClick={showLibrary} title="切换文档"><BookOpen size={16} weight="light" /><span>{parsed ? `${parsed.words.toLocaleString()} 字` : '纸间 · Leaf'}</span></button><input type="range" min="0" max="100" step="1" value={progress} aria-label="阅读进度" style={{ '--progress': `${progress}%` }} onChange={(e) => { const el = scrollArea.current; if (el) el.scrollTop = Number(e.target.value) / 100 * (el.scrollHeight - el.clientHeight); }} /><span className="progress-label">{progress}%</span></footer>
      </>}
    </main>
    {newDocumentOpen && <NewDocumentDialog defaultName={nextDocumentName()} onCreate={createDocument} onClose={() => setNewDocumentOpen(false)} />}
    {dragging && <div className="drop-overlay"><FileText size={46} weight="light" /><h2>松开，开始阅读</h2><p>文档与引用的图片可以一起拖入</p></div>}
    {toast && <div className="toast" role="status"><Check size={17} /><span>{toast}</span>{lastRemoved && toast === '文档已从书架移除' && <button className="toast-undo" onClick={undoRemoval}>撤销</button>}</div>}
  </div>;
}
