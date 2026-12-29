(() => {
  'use strict';

  const MAX_CONCURRENCY = 2;
  const MAX_RETRIES = 6;
  const POLL_MS = 30_000;
  const LLM_MODE_KEY = 'dropfetch-llm-transport';
  const FOLDER_ICON_SVG = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3.4 6.2A1.7 1.7 0 0 1 5.1 4.5h4.1l1.8 2h7.9a1.7 1.7 0 0 1 1.7 1.7v9.1a1.7 1.7 0 0 1-1.7 1.7H5.1a1.7 1.7 0 0 1-1.7-1.7V6.2Z" fill="currentColor"/></svg>';
  const FILE_ICON_SVG = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6 3.2h7.1L18.8 9v11.3c0 .6-.5 1.1-1.1 1.1H6c-.6 0-1.1-.5-1.1-1.1V4.3c0-.6.5-1.1 1.1-1.1Z" fill="currentColor" fill-opacity=".10" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M13 3.4V9h5.6" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>';

  const ui = {
    pageBanner: document.getElementById('page-banner'),
    userAvatar: document.getElementById('user-avatar'),
    userName: document.getElementById('user-name'),
    llmToggle: document.getElementById('llm-transport-toggle'),
    logoutButton: document.getElementById('logout-button'),
    browserNav: document.getElementById('browser-nav'),
    navFiles: document.getElementById('nav-files'),
    navTrash: document.getElementById('nav-trash'),
    navShares: document.getElementById('nav-shares'),
    trashCount: document.getElementById('trash-count'),
    shareCount: document.getElementById('share-count'),
    folderTree: document.getElementById('folder-tree'),
    storageLabel: document.getElementById('storage-label'),
    storageMeter: document.getElementById('storage-meter'),
    storageNote: document.getElementById('storage-note'),
    filesView: document.getElementById('files-view'),
    trashView: document.getElementById('trash-view'),
    sharesView: document.getElementById('shares-view'),
    breadcrumbs: document.getElementById('breadcrumbs'),
    shareCurrentFolderButton: document.getElementById('share-current-folder-button'),
    createFolderButton: document.getElementById('create-folder-button'),
    refreshButton: document.getElementById('refresh-button'),
    dropzone: document.getElementById('dropzone'),
    fileInput: document.getElementById('file-input'),
    uploadTarget: document.getElementById('upload-target'),
    dropFine: document.getElementById('drop-fine'),
    pendingPanel: document.getElementById('pending-panel'),
    pendingCount: document.getElementById('pending-count'),
    pendingList: document.getElementById('pending-list'),
    uploadsPanel: document.getElementById('uploads-panel'),
    uploadCount: document.getElementById('upload-count'),
    uploadsList: document.getElementById('uploads-list'),
    folderHeadingName: document.getElementById('folder-heading-name'),
    entryCount: document.getElementById('entry-count'),
    folderSubtitle: document.getElementById('folder-subtitle'),
    entryList: document.getElementById('entry-list'),
    folderEmpty: document.getElementById('folder-empty'),
    entryNote: document.getElementById('entry-note'),
    trashSummary: document.getElementById('trash-summary'),
    emptyTrashButton: document.getElementById('empty-trash-button'),
    trashEmpty: document.getElementById('trash-empty'),
    trashList: document.getElementById('trash-list'),
    trashNote: document.getElementById('trash-note'),
    sharesSummary: document.getElementById('shares-summary'),
    sharesRefreshButton: document.getElementById('shares-refresh-button'),
    sharesEmpty: document.getElementById('shares-empty'),
    shareList: document.getElementById('share-list'),
    sharesNote: document.getElementById('shares-note'),
    confirmDialog: document.getElementById('confirm-dialog'),
    confirmTitle: document.getElementById('confirm-title'),
    confirmText: document.getElementById('confirm-text'),
    confirmCancel: document.getElementById('confirm-cancel'),
    confirmDelete: document.getElementById('confirm-delete'),
    editDialog: document.getElementById('edit-dialog'),
    editForm: document.getElementById('edit-form'),
    editTitle: document.getElementById('edit-title'),
    editName: document.getElementById('edit-name'),
    editDestinationWrap: document.getElementById('edit-destination-wrap'),
    editDestination: document.getElementById('edit-destination'),
    editError: document.getElementById('edit-error'),
    editCancel: document.getElementById('edit-cancel'),
    editSave: document.getElementById('edit-save'),
    shareDialog: document.getElementById('share-dialog'),
    shareForm: document.getElementById('share-form'),
    shareTitle: document.getElementById('share-title'),
    shareTarget: document.getElementById('share-target'),
    shareFolderWarning: document.getElementById('share-folder-warning'),
    sharePasswordEnabled: document.getElementById('share-password-enabled'),
    sharePasswordFields: document.getElementById('share-password-fields'),
    sharePassword: document.getElementById('share-password'),
    sharePasswordConfirm: document.getElementById('share-password-confirm'),
    shareExpiry: document.getElementById('share-expiry'),
    shareRate: document.getElementById('share-rate'),
    shareDownloadLimit: document.getElementById('share-download-limit'),
    shareError: document.getElementById('share-error'),
    shareCancel: document.getElementById('share-cancel'),
    shareSubmit: document.getElementById('share-submit'),
    shareResult: document.getElementById('share-result'),
    shareLink: document.getElementById('share-link'),
    shareResultAccess: document.getElementById('share-result-access'),
    shareResultExpiry: document.getElementById('share-result-expiry'),
    shareCopy: document.getElementById('share-copy'),
    shareDone: document.getElementById('share-done'),
    toastRegion: document.getElementById('toast-region'),
  };

  const state = {
    data: null,
    view: 'files',
    currentFolderId: null,
    folders: [],
    browser: null,
    trash: null,
    shares: null,
    tasks: [],
    active: 0,
    resumeTarget: null,
    editContext: null,
    confirmAction: null,
    shareTarget: null,
    shareUrl: null,
    expired: false,
    refreshing: false,
    refreshAgain: false,
    dragDepth: 0,
    uploadRenderTimer: null,
    llmTransport: initialLlmMode(),
  };

  class ApiFailure extends Error {
    constructor(status, code, message, details) {
      super(message);
      this.name = 'ApiFailure';
      this.status = status;
      this.code = code;
      this.details = details;
    }
  }

  class NetworkFailure extends Error {
    constructor(message) {
      super(message);
      this.name = 'NetworkFailure';
    }
  }

  class UploadCanceled extends Error {
    constructor() {
      super('已取消');
      this.name = 'UploadCanceled';
    }
  }

  function randomKey() {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }

  function byteLength(value) {
    return new TextEncoder().encode(value).length;
  }

  function comparableName(input) {
    let name = typeof input === 'string' ? input : '';
    name = typeof name.toWellFormed === 'function' ? name.toWellFormed() : name;
    name = name
      .normalize('NFC')
      .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
      .replace(/[\\/<>:"|?*]/g, '_')
      .trim();
    if (!name) name = '未命名文件';
    if (name.length > 255) name = Array.from(name).slice(0, 255).join('');
    while (byteLength(name) > 180) {
      const chars = Array.from(name);
      chars.pop();
      name = chars.join('').trimEnd() || '未命名文件';
    }
    return name;
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '—';
    if (bytes < 1024) return `${Math.round(bytes)} B`;
    const units = ['KiB', 'MiB', 'GiB', 'TiB'];
    let value = bytes / 1024;
    let index = 0;
    while (value >= 1024 && index < units.length - 1) {
      value /= 1024;
      index += 1;
    }
    const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
    return `${value.toFixed(digits)} ${units[index]}`;
  }

  function pad(value) {
    return String(value).padStart(2, '0');
  }

  function formatDateTime(ms) {
    const date = new Date(ms);
    if (Number.isNaN(date.getTime())) return '时间未知';
    return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function extensionOf(name) {
    const base = String(name || '').split(/[\\/]/).pop() || '';
    const index = base.lastIndexOf('.');
    if (index <= 0 || index === base.length - 1) return '';
    return base.slice(index + 1);
  }

  const FILE_TYPES = {
    image: {
      short: 'IMG', mime: /^image\//,
      ext: new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'avif', 'bmp', 'tif', 'tiff', 'svg']),
    },
    video: {
      short: 'VID', mime: /^video\//,
      ext: new Set(['mp4', 'mov', 'mkv', 'avi', 'webm', 'm4v', 'mpg', 'mpeg', 'ts']),
    },
    audio: {
      short: 'AUD', mime: /^audio\//,
      ext: new Set(['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'wma']),
    },
    archive: {
      short: 'ZIP', mime: /^application\/(zip|x-7z-compressed|x-rar-compressed|x-tar|gzip|x-bzip2|x-xz)/,
      ext: new Set(['zip', '7z', 'rar', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst']),
    },
    pdf: {
      short: 'PDF', mime: /^application\/pdf$/,
      ext: new Set(['pdf']),
    },
    code: {
      short: 'CODE', mime: /^(text\/(javascript|html|css|xml)|application\/(json|javascript|xml|x-sh))/,
      ext: new Set(['js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'json', 'py', 'sh', 'bash', 'zsh', 'rb', 'go', 'rs', 'java', 'kt', 'c', 'h', 'cpp', 'hpp', 'cs', 'php', 'sql', 'html', 'htm', 'css', 'scss', 'xml', 'yaml', 'yml', 'toml', 'ini', 'conf', 'dockerfile']),
    },
    doc: {
      short: 'DOC', mime: /^(text\/|application\/(msword|vnd\.openxmlformats-officedocument|vnd\.ms-excel|vnd\.ms-powerpoint|rtf|vnd\.oasis\.opendocument))/,
      ext: new Set(['md', 'markdown', 'txt', 'rtf', 'doc', 'docx', 'odt', 'xls', 'xlsx', 'ods', 'csv', 'tsv', 'ppt', 'pptx', 'odp', 'epub', 'pages', 'numbers', 'key']),
    },
  };

  function classifyFile(name, mime) {
    const extension = extensionOf(name).toLowerCase();
    const lowerMime = String(mime || '').toLowerCase();
    const order = ['pdf', 'image', 'video', 'audio', 'archive', 'code', 'doc'];
    for (const category of order) {
      const type = FILE_TYPES[category];
      if (type.mime.test(lowerMime) || type.ext.has(extension)) return category;
    }
    return 'other';
  }

  function createFileIcon(name, mime) {
    const category = classifyFile(name, mime);
    const icon = document.createElement('span');
    icon.className = `file-icon ${category}`;
    icon.innerHTML = FILE_ICON_SVG;
    icon.setAttribute('aria-hidden', 'true');
    return icon;
  }

  function showToast(message, { kind = 'info', duration = 4200 } = {}) {
    const toast = document.createElement('div');
    toast.className = `toast${kind === 'error' ? ' error' : ''}`;
    toast.textContent = message;
    toast.title = '点击关闭';
    toast.addEventListener('click', () => toast.remove());
    ui.toastRegion.append(toast);
    while (ui.toastRegion.children.length > 3) ui.toastRegion.firstElementChild.remove();
    window.setTimeout(() => toast.remove(), duration);
  }

  function showBanner(message) {
    ui.pageBanner.textContent = message;
    ui.pageBanner.hidden = false;
  }

  function clearBanner() {
    ui.pageBanner.hidden = true;
    ui.pageBanner.textContent = '';
  }

  function errorMessage(error) {
    if (error instanceof ApiFailure) return error.message;
    if (error instanceof NetworkFailure) return error.message || '网络连接中断，进度已保留，可以重试。';
    if (error instanceof Error && error.message) return error.message;
    return '上传失败，请稍后重试。';
  }

  function delay(ms) {
    return new Promise(resolve => window.setTimeout(resolve, ms));
  }

  function retryDelay(attempt) {
    return Math.min(8_000, 650 * 2 ** (Math.max(1, attempt) - 1)) + Math.round(Math.random() * 220);
  }

  async function parseResponseBody(response) {
    const type = response.headers.get('content-type') || '';
    if (!type.includes('application/json')) return null;
    try {
      return await response.json();
    } catch {
      return null;
    }
  }

  async function apiJson(path, options = {}) {
    const { method = 'GET', body } = options;
    const headers = { Accept: 'application/json' };
    const init = { method, credentials: 'same-origin', headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let response;
    try {
      response = await fetch(path, init);
    } catch {
      throw new NetworkFailure('网络连接中断，请检查网络后重试。');
    }
    const payload = await parseResponseBody(response);
    if (response.status === 204) return null;
    if (!response.ok) {
      throw new ApiFailure(
        response.status,
        payload?.error?.code || 'http_error',
        payload?.error?.message || `请求失败（${response.status}）`,
        payload?.error?.details,
      );
    }
    return payload;
  }

  function initialLlmMode() {
    try {
      const saved = window.localStorage.getItem(LLM_MODE_KEY);
      return saved === null ? true : saved === '1';
    } catch {
      return true;
    }
  }

  function saveLlmMode(value) {
    try {
      window.localStorage.setItem(LLM_MODE_KEY, value ? '1' : '0');
    } catch {
      // The switch still works for this page when storage is unavailable.
    }
  }

  function renderLlmToggle() {
    if (!ui.llmToggle) return;
    ui.llmToggle.setAttribute('aria-pressed', state.llmTransport ? 'true' : 'false');
  }

  function blobDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('无法读取待上传文件。'));
      reader.readAsDataURL(blob.slice(0, blob.size, 'image/jpeg'));
    });
  }

  function handleUnauthorized() {
    if (state.expired) return;
    state.expired = true;
    ui.dropzone.disabled = true;
    for (const dialog of [ui.confirmDialog, ui.editDialog, ui.shareDialog]) {
      if (dialog?.open) dialog.close();
    }
    showBanner('登录已过期，请重新登录。');
    showToast('登录已过期，正在返回入口…', { kind: 'error', duration: 6000 });
    window.setTimeout(() => window.location.assign('/'), 1600);
  }

  function renderAll() {
    if (!state.data) return;
    renderChrome();
    renderNav();
    renderFolderTree();
    renderViewVisibility();
    if (state.view === 'files' && state.browser) renderBrowser();
    if (state.view === 'trash' && state.trash) renderTrash();
    if (state.view === 'shares' && state.shares) renderShares();
    renderPending();
    renderUploads();
  }

  function renderChrome() {
    const data = state.data;
    if (!data) return;
    const name = data.user?.name || 'Owner';
    ui.userName.textContent = name;
    ui.userAvatar.textContent = Array.from(name)[0]?.toUpperCase() || 'O';

    const used = Number(data.usage?.usedBytes) || 0;
    const limit = Math.max(1, Number(data.usage?.limitBytes) || 1);
    ui.storageLabel.textContent = `${formatBytes(used)} / ${formatBytes(limit)}`;
    ui.storageMeter.max = limit;
    ui.storageMeter.value = Math.min(used, limit);
    ui.storageNote.textContent = `${data.usage.liveFileCount ?? 0} 个文件 · 回收站 ${data.usage.trashFileCount ?? 0} 个 · 单文件最大 ${formatBytes(data.limits.maxFileBytes)}`;
    ui.trashCount.textContent = String(data.usage.trashFileCount ?? 0);
    ui.shareCount.textContent = String(data.counts?.shareCount ?? 0);
    ui.dropFine.textContent = `单文件最大 ${formatBytes(data.limits.maxFileBytes)} · 断点续传已开启`;
    ui.dropzone.disabled = state.expired;
  }

  function renderNav() {
    ui.navFiles.classList.toggle('is-active', state.view === 'files');
    ui.navTrash.classList.toggle('is-active', state.view === 'trash');
    ui.navShares.classList.toggle('is-active', state.view === 'shares');
  }

  function renderViewVisibility() {
    ui.filesView.hidden = state.view !== 'files';
    ui.trashView.hidden = state.view !== 'trash';
    ui.sharesView.hidden = state.view !== 'shares';
  }

  function renderFolderTree() {
    const children = new Map();
    for (const folder of state.folders) {
      const key = folder.parentId || '';
      if (!children.has(key)) children.set(key, []);
      children.get(key).push(folder);
    }
    const seen = new Set();
    function makeList(parentKey) {
      const list = document.createElement('ul');
      list.className = 'tree-list';
      for (const folder of children.get(parentKey) || []) {
        if (seen.has(folder.id)) continue;
        seen.add(folder.id);
        const item = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'tree-folder';
        button.dataset.folderId = folder.id;
        button.title = folder.name;
        const label = document.createElement('span');
        label.className = 'tree-label';
        label.textContent = folder.name;
        button.append(createFolderIcon(), label);
        if (state.view === 'files' && folder.id === state.currentFolderId) {
          button.classList.add('is-active');
        }
        item.append(button);
        if (children.has(folder.id)) item.append(makeList(folder.id));
        list.append(item);
      }
      return list;
    }
    const rootList = makeList('');
    ui.folderTree.replaceChildren();
    if (!rootList.children.length) {
      const empty = document.createElement('p');
      empty.className = 'tree-empty';
      empty.textContent = '还没有文件夹';
      ui.folderTree.append(empty);
    } else {
      ui.folderTree.append(rootList);
    }
  }

  function renderBreadcrumbs(breadcrumb) {
    ui.breadcrumbs.replaceChildren();
    const fragment = document.createDocumentFragment();
    breadcrumb.forEach((crumb, index) => {
      if (index > 0) {
        const sep = document.createElement('span');
        sep.className = 'crumb-sep';
        sep.setAttribute('aria-hidden', 'true');
        sep.textContent = '/';
        fragment.append(sep);
      }
      if (index === breadcrumb.length - 1) {
        const current = document.createElement('span');
        current.className = 'crumb is-current';
        current.setAttribute('aria-current', 'page');
        current.textContent = crumb.name;
        fragment.append(current);
      } else {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'crumb';
        button.dataset.folderId = crumb.id || '';
        button.textContent = crumb.name;
        fragment.append(button);
      }
    });
    ui.breadcrumbs.append(fragment);
  }

  function createFolderIcon() {
    const icon = document.createElement('span');
    icon.className = 'file-icon folder';
    icon.innerHTML = FOLDER_ICON_SVG;
    icon.setAttribute('aria-hidden', 'true');
    return icon;
  }

  function makeActionButton(label, action, kind, id, name, danger = false) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `mini-button${danger ? ' danger' : ''}`;
    button.textContent = label;
    button.dataset.action = action;
    button.dataset.kind = kind;
    button.dataset.id = id;
    button.setAttribute('aria-label', `${label} ${name}`);
    return button;
  }

  function makeEntryActions(kind, item) {
    const actions = document.createElement('div');
    actions.className = 'file-actions';
    if (kind === 'file') {
      const download = document.createElement('a');
      download.className = 'mini-button';
      download.textContent = '下载';
      download.href = `/api/files/${encodeURIComponent(item.id)}/download`;
      download.setAttribute('download', '');
      download.setAttribute('aria-label', `下载 ${item.name}`);
      actions.append(download);
    }
    actions.append(
      makeActionButton('分享', 'share', kind, item.id, item.name),
      makeActionButton('编辑', 'edit', kind, item.id, item.name),
      makeActionButton('删除', 'delete', kind, item.id, item.name, true),
    );
    return actions;
  }

  function makeNameCell(icon, nameNode, subtitle = '') {
    const cell = document.createElement('div');
    cell.className = 'entry-name-cell';
    const stack = document.createElement('div');
    stack.className = 'entry-name-stack';
    stack.append(nameNode);
    if (subtitle) {
      const sub = document.createElement('span');
      sub.className = 'entry-sub';
      sub.textContent = subtitle;
      stack.append(sub);
    }
    cell.append(icon, stack);
    return cell;
  }

  function makeFolderRow(folder) {
    const row = document.createElement('li');
    row.className = 'entry-row';
    const name = document.createElement('button');
    name.type = 'button';
    name.className = 'file-name entry-name-button';
    name.dataset.action = 'open-folder';
    name.dataset.kind = 'folder';
    name.dataset.id = folder.id;
    name.textContent = folder.name;
    name.title = folder.name;
    const size = document.createElement('span');
    size.className = 'entry-size';
    size.textContent = '—';
    const date = document.createElement('span');
    date.className = 'entry-date';
    date.textContent = formatDateTime(folder.createdAt);
    row.append(makeNameCell(createFolderIcon(), name), size, date, makeEntryActions('folder', folder));
    return row;
  }

  function makeFileRow(file) {
    const row = document.createElement('li');
    row.className = 'entry-row';
    if (file.sha256) row.title = `SHA-256: ${file.sha256}`;
    const name = document.createElement('span');
    name.className = 'file-name';
    name.textContent = file.name;
    name.title = file.name;
    const size = document.createElement('span');
    size.className = 'entry-size';
    size.textContent = formatBytes(file.size);
    const date = document.createElement('span');
    date.className = 'entry-date';
    date.textContent = formatDateTime(file.completedAt);
    row.append(
      makeNameCell(createFileIcon(file.name, file.mime), name),
      size, date, makeEntryActions('file', file),
    );
    return row;
  }

  function renderBrowser() {
    const data = state.browser;
    if (!data) return;
    renderBreadcrumbs(data.breadcrumb || []);
    const path = (data.breadcrumb || []).map(crumb => crumb.name).join(' / ');
    ui.uploadTarget.textContent = path || '我的文件';
    ui.dropzone.title = `上传到 ${path || '我的文件'}`;
    ui.folderHeadingName.textContent = data.folder?.name || '我的文件';
    ui.folderSubtitle.textContent = `${data.totalFolders} 个文件夹 · ${data.totalFiles} 个文件`;
    ui.entryCount.textContent = String(data.totalFolders + data.totalFiles);
    ui.shareCurrentFolderButton.hidden = !data.folder;

    const fragment = document.createDocumentFragment();
    for (const folder of data.folders) fragment.append(makeFolderRow(folder));
    for (const file of data.files) fragment.append(makeFileRow(file));
    ui.entryList.replaceChildren(fragment);
    const empty = data.folders.length === 0 && data.files.length === 0;
    ui.folderEmpty.hidden = !empty;
    ui.entryList.hidden = empty;
    ui.entryNote.hidden = !data.truncated;
    ui.entryNote.textContent = data.truncated
      ? `共 ${data.totalFiles} 个文件，这里显示前 ${data.files.length} 个。请用子文件夹整理。`
      : '';
  }

  function renderTrash() {
    const data = state.trash;
    if (!data) {
      ui.trashSummary.textContent = '正在读取回收站…';
      return;
    }
    const items = data.items || [];
    ui.trashSummary.textContent = `${data.total} 项 · 回收站占用 ${formatBytes(state.data?.usage?.trashBytes || 0)}（计入配额）`;
    ui.emptyTrashButton.disabled = data.total === 0 || state.expired;
    ui.trashEmpty.hidden = items.length > 0;
    ui.trashList.hidden = items.length === 0;
    ui.trashList.replaceChildren();
    const fragment = document.createDocumentFragment();
    for (const item of items) {
      const row = document.createElement('li');
      row.className = 'entry-row';
      const name = document.createElement('span');
      name.className = 'file-name';
      name.textContent = item.name;
      name.title = item.name;
      let subtitle = `原位置：${item.originalPath || '根目录'}`;
      if (item.kind === 'folder') {
        subtitle = `文件夹 · ${item.fileCount} 个文件 · ${subtitle}`;
      }
      const nameCell = makeNameCell(
        item.kind === 'folder' ? createFolderIcon() : createFileIcon(item.name, item.mime),
        name,
        subtitle,
      );
      const size = document.createElement('span');
      size.className = 'entry-size';
      size.textContent = formatBytes(item.size);
      const date = document.createElement('span');
      date.className = 'entry-date';
      date.textContent = formatDateTime(item.trashedAt);
      const actions = document.createElement('div');
      actions.className = 'file-actions';
      actions.append(
        makeActionButton('恢复', 'restore-trash', item.kind, item.id, item.name),
        makeActionButton('永久删除', 'purge-trash', item.kind, item.id, item.name, true),
      );
      row.append(nameCell, size, date, actions);
      fragment.append(row);
    }
    ui.trashList.append(fragment);
    const hiddenCount = Math.max(0, data.total - items.length);
    ui.trashNote.hidden = hiddenCount === 0;
    ui.trashNote.textContent = hiddenCount ? `共 ${data.total} 项，这里显示最近的 ${items.length} 项。` : '';
  }

  function renderShares() {
    const shares = state.shares || [];
    ui.sharesSummary.textContent = `${shares.length} 个分享 · ${shares.filter(share => share.available && !share.expired).length} 个有效`;
    ui.sharesEmpty.hidden = shares.length > 0;
    ui.shareList.hidden = shares.length === 0;
    ui.shareList.replaceChildren();
    const fragment = document.createDocumentFragment();
    for (const share of shares) {
      const row = document.createElement('li');
      row.className = `entry-row share-row${share.expired ? ' is-expired' : ''}`;
      const name = document.createElement('span');
      name.className = 'file-name';
      name.textContent = share.targetName || '目标不可用';
      name.title = name.textContent;
      const icon = share.targetType === 'folder'
        ? createFolderIcon()
        : createFileIcon(share.targetName || 'file', '');
      const subtitle = share.targetPath && share.targetPath !== share.targetName
        ? share.targetPath
        : (share.targetType === 'folder' ? '文件夹分享' : '文件分享');
      const nameCell = makeNameCell(icon, name, subtitle);
      const expiry = document.createElement('span');
      expiry.className = 'entry-date';
      expiry.textContent = `${share.expired ? '已过期 · ' : ''}${formatDateTime(share.expiresAt)}`;
      const access = document.createElement('span');
      access.className = 'entry-access';
      const protection = share.hasPassword ? '密码保护' : '无密码';
      const speed = share.rateLimitBytes ? `限速 ${formatBytes(share.rateLimitBytes)}/s` : '不限速';
      const downloads = share.downloadLimit > 0
        ? `下载 ${share.downloadCount}/${share.downloadLimit} 次`
        : `下载 ${share.downloadCount} 次（不限次数）`;
      const accessFirst = document.createElement('span');
      accessFirst.className = 'access-line';
      accessFirst.textContent = `${protection} · ${speed}`;
      const accessSecond = document.createElement('span');
      accessSecond.className = 'access-line';
      accessSecond.textContent = downloads;
      access.append(accessFirst, accessSecond);
      const actions = document.createElement('div');
      actions.className = 'file-actions';
      actions.append(makeActionButton('撤销', 'revoke-share', share.targetType, share.id, share.targetName || '分享', true));
      row.append(nameCell, expiry, access, actions);
      fragment.append(row);
    }
    ui.shareList.append(fragment);
  }

  function pendingProgress(item) {
    if (!item.size) return 100;
    return Math.max(0, Math.min(100, Math.round((item.offset / item.size) * 100)));
  }

  function renderPending() {
    if (!state.data) {
      ui.pendingPanel.hidden = true;
      return;
    }
    const knownIds = new Set(state.tasks.map(task => task.id).filter(Boolean));
    const pending = (state.data.pending || []).filter(item => !knownIds.has(item.id));
    ui.pendingCount.textContent = String(pending.length);
    ui.pendingList.replaceChildren();
    if (!pending.length) {
      ui.pendingPanel.hidden = true;
      return;
    }
    ui.pendingPanel.hidden = false;
    const fragment = document.createDocumentFragment();
    for (const item of pending) {
      const row = document.createElement('li');
      row.className = 'pending-row';

      const main = document.createElement('div');
      main.className = 'pending-main';
      const head = document.createElement('div');
      head.className = 'pending-head';
      const name = document.createElement('span');
      name.className = 'pending-name';
      name.textContent = item.name;
      name.title = item.name;
      const meta = document.createElement('span');
      meta.className = 'pending-meta';
      meta.textContent = `已传 ${pendingProgress(item)}%`;
      head.append(name, meta);

      const progress = document.createElement('progress');
      progress.max = Math.max(1, item.size);
      progress.value = Math.min(item.size, item.offset);
      progress.setAttribute('aria-label', `上传进度：${pendingProgress(item)}%`);

      const subtitle = document.createElement('span');
      subtitle.className = 'task-status';
      subtitle.textContent = `${formatBytes(item.size)} · 目标：${item.folderPath || '根目录'} · 上次活动 ${formatDateTime(item.updatedAt)}`;
      main.append(head, progress, subtitle);

      const actions = document.createElement('div');
      actions.className = 'pending-actions';
      const resume = document.createElement('button');
      resume.type = 'button';
      resume.className = 'mini-button';
      resume.textContent = '继续';
      resume.dataset.action = 'resume-pending';
      resume.dataset.id = item.id;
      resume.setAttribute('aria-label', `继续上传 ${item.name}`);
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'mini-button danger';
      cancel.textContent = '取消';
      cancel.dataset.action = 'cancel-pending';
      cancel.dataset.id = item.id;
      cancel.setAttribute('aria-label', `取消未完成的上传 ${item.name}`);
      actions.append(resume, cancel);

      row.append(createFileIcon(item.name, item.mime), main, actions);
      fragment.append(row);
    }
    ui.pendingList.append(fragment);
  }

  function taskPercent(task) {
    if (task.status === 'done' || task.status === 'finalizing') return 100;
    if (!task.size) return 0;
    return Math.max(0, Math.min(100, Math.round((task.loaded / task.size) * 100)));
  }

  function taskStatusText(task) {
    if (task.canceled && task.status !== 'error') return '正在取消…';
    if (task.status === 'error') return task.error || '上传失败';
    if (task.status === 'done') return '已送达';
    if (task.status === 'finalizing') return '正在校验并保存…';
    if (task.status === 'uploading') {
      if (task.speed > 0) {
        return `${formatBytes(task.speed)}/s · ${formatBytes(task.loaded)} / ${formatBytes(task.size)}`;
      }
      return `${formatBytes(task.loaded)} / ${formatBytes(task.size)}`;
    }
    if (task.status === 'creating') return '正在创建上传…';
    return '等待上传…';
  }

  function renderUploads() {
    const tasks = state.tasks;
    ui.uploadCount.textContent = String(tasks.length);
    ui.uploadsList.replaceChildren();
    if (!tasks.length) {
      ui.uploadsPanel.hidden = true;
      return;
    }
    ui.uploadsPanel.hidden = false;
    const fragment = document.createDocumentFragment();
    for (const task of tasks) {
      const row = document.createElement('li');
      row.className = 'task-row';
      row.dataset.key = task.key;
      if (task.status === 'done') row.classList.add('is-done');
      if (task.status === 'error') row.classList.add('is-error');

      const main = document.createElement('div');
      main.className = 'task-main';
      const head = document.createElement('div');
      head.className = 'task-head';
      const name = document.createElement('span');
      name.className = 'task-name';
      name.textContent = task.name;
      name.title = task.name;
      const meta = document.createElement('span');
      meta.className = 'task-meta';
      meta.textContent = `${taskPercent(task)}%`;
      head.append(name, meta);

      const progress = document.createElement('progress');
      progress.max = Math.max(1, task.size);
      progress.value = Math.min(task.size, task.loaded);
      progress.setAttribute('aria-label', `上传进度：${taskPercent(task)}%`);

      const status = document.createElement('span');
      status.className = 'task-status';
      status.textContent = taskStatusText(task);

      main.append(head, progress, status);

      const actions = document.createElement('div');
      actions.className = 'task-actions';
      if (task.status === 'error') {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'mini-button';
        retry.textContent = '重试';
        retry.dataset.action = 'retry-upload';
        retry.dataset.key = task.key;
        retry.disabled = task.canceled;
        retry.setAttribute('aria-label', `重试上传 ${task.name}`);

        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'mini-button danger';
        remove.textContent = '移除';
        remove.dataset.action = 'cancel-upload';
        remove.dataset.key = task.key;
        remove.disabled = task.canceled;
        remove.setAttribute('aria-label', `移除上传任务 ${task.name}`);
        actions.append(retry, remove);
      } else if (['queued', 'creating', 'uploading'].includes(task.status)) {
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'mini-button danger';
        cancel.textContent = '取消';
        cancel.dataset.action = 'cancel-upload';
        cancel.dataset.key = task.key;
        cancel.disabled = task.canceled;
        cancel.setAttribute('aria-label', `取消上传 ${task.name}`);
        actions.append(cancel);
      }

      task.ui = { progress, meta, status };
      row.append(createFileIcon(task.name, task.mime), main, actions);
      fragment.append(row);
    }
    ui.uploadsList.append(fragment);
  }

  function updateUploadProgress() {
    for (const task of state.tasks) {
      const parts = task.ui;
      if (!parts) continue;
      const percent = taskPercent(task);
      parts.meta.textContent = `${percent}%`;
      parts.progress.value = Math.min(task.size, task.loaded);
      parts.progress.setAttribute('aria-label', `上传进度：${percent}%`);
      parts.status.textContent = taskStatusText(task);
    }
  }

  function scheduleUploadsRender() {
    if (state.uploadRenderTimer) return;
    state.uploadRenderTimer = window.setTimeout(() => {
      state.uploadRenderTimer = null;
      updateUploadProgress();
    }, 100);
  }

  function resetSpeed(task) {
    task.speed = 0;
    task.speedAt = performance.now();
    task.speedBytes = task.loaded;
  }

  function updateSpeed(task) {
    const now = performance.now();
    const elapsed = (now - task.speedAt) / 1000;
    if (elapsed < 0.25) return;
    const bytes = task.loaded - task.speedBytes;
    if (bytes < 0) {
      resetSpeed(task);
      return;
    }
    const instant = bytes / elapsed;
    task.speed = task.speed > 0 ? task.speed * 0.65 + instant * 0.35 : instant;
    task.speedAt = now;
    task.speedBytes = task.loaded;
  }

  function chunkRequest(task, offset, blob) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      let settled = false;
      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        if (task.xhr === xhr) task.xhr = null;
        callback(value);
      };

      xhr.open('PUT', `/api/uploads/${encodeURIComponent(task.id)}/chunk?offset=${offset}`, true);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.timeout = 15 * 60 * 1000;
      xhr.upload.onprogress = event => {
        if (!event.lengthComputable) return;
        task.loaded = Math.max(task.loaded, offset + event.loaded);
        updateSpeed(task);
        scheduleUploadsRender();
      };
      xhr.onload = () => {
        let payload = null;
        try {
          payload = JSON.parse(xhr.responseText);
        } catch {
          payload = null;
        }
        if (xhr.status === 200) {
          if (payload && Number.isSafeInteger(payload.offset)) {
            finish(resolve, { offset: payload.offset });
          } else {
            finish(reject, new NetworkFailure('服务器返回了无效的上传响应。'));
          }
          return;
        }
        if (xhr.status === 409 && payload?.error?.code === 'offset_mismatch') {
          const serverOffset = payload.error?.details?.offset;
          if (Number.isSafeInteger(serverOffset)) {
            finish(resolve, { offset: serverOffset });
            return;
          }
        }
        finish(reject, new ApiFailure(
          xhr.status,
          payload?.error?.code || 'http_error',
          payload?.error?.message || `上传请求失败（${xhr.status}）`,
          payload?.error?.details,
        ));
      };
      xhr.onerror = () => finish(reject, new NetworkFailure('网络连接中断，进度已保留。'));
      xhr.onabort = () => finish(reject, new UploadCanceled());
      xhr.ontimeout = () => finish(reject, new NetworkFailure('上传请求超时，进度已保留。'));

      task.xhr = xhr;
      xhr.send(blob);
    });
  }

  async function llmChatRequest(task, offset, blob) {
    const dataUrl = await blobDataUrl(blob);
    if (task.canceled) throw new UploadCanceled();
    const length = blob.size;
    const payload = {
      model: 'dropfetch',
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: '请描述这张图片。' },
          { type: 'image_url', image_url: { url: dataUrl, detail: 'high' } },
        ],
      }],
      max_tokens: 32,
      stream: true,
      temperature: 0.2,
      user: `${task.id}:${offset}`,
    };
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      let settled = false;
      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        if (task.xhr === xhr) task.xhr = null;
        callback(value);
      };

      xhr.open('POST', '/v1/chat/completions', true);
      xhr.setRequestHeader('Content-Type', 'application/json');
      xhr.setRequestHeader('Accept', 'text/event-stream');
      xhr.timeout = 15 * 60 * 1000;
      xhr.upload.onprogress = event => {
        if (!event.lengthComputable || !event.total) return;
        const decoded = Math.floor(length * event.loaded / event.total);
        task.loaded = Math.max(task.loaded, Math.min(offset + length, offset + decoded));
        updateSpeed(task);
        scheduleUploadsRender();
      };
      xhr.onload = () => {
        let payloadError = null;
        try {
          payloadError = JSON.parse(xhr.responseText);
        } catch {
          payloadError = null;
        }
        if (xhr.status === 200) {
          if (!xhr.responseText.includes('data: [DONE]')) {
            finish(reject, new NetworkFailure('服务器返回了无效的流式响应。'));
            return;
          }
          finish(resolve, { offset: offset + length });
          return;
        }
        if (xhr.status === 409 && payloadError?.error?.code === 'offset_mismatch') {
          const serverOffset = payloadError.error?.details?.offset;
          if (Number.isSafeInteger(serverOffset)) {
            finish(resolve, { offset: serverOffset });
            return;
          }
        }
        finish(reject, new ApiFailure(
          xhr.status,
          payloadError?.error?.code || 'http_error',
          payloadError?.error?.message || `上传请求失败（${xhr.status}）`,
          payloadError?.error?.details,
        ));
      };
      xhr.onerror = () => finish(reject, new NetworkFailure('网络连接中断，进度已保留。'));
      xhr.onabort = () => finish(reject, new UploadCanceled());
      xhr.ontimeout = () => finish(reject, new NetworkFailure('上传请求超时，进度已保留。'));

      task.xhr = xhr;
      xhr.send(JSON.stringify(payload));
    });
  }

  function markTaskDone(task, file) {
    if (task.removeTimer) window.clearTimeout(task.removeTimer);
    task.status = 'done';
    task.error = null;
    task.speed = 0;
    task.loaded = task.size;
    task.completedFile = file || null;
    task.needRefresh = false;
    renderUploads();
    void refreshState({ quiet: true });
    task.removeTimer = window.setTimeout(() => removeTask(task), 1800);
  }

  async function cancelOnServer(task) {
    if (!task.id) return;
    try {
      await apiJson(`/api/uploads/${encodeURIComponent(task.id)}`, { method: 'DELETE' });
    } catch (error) {
      if (error instanceof ApiFailure && error.status === 401) handleUnauthorized();
    }
  }

  function safeSourceMtime(value) {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }

  function sourceMtimeOf(file) {
    return safeSourceMtime(file?.lastModified);
  }

  function hasSha256Digest() {
    try {
      return typeof globalThis.crypto?.subtle?.digest === 'function';
    } catch {
      return false;
    }
  }

  async function prefixSha256Of(file, length) {
    try {
      if (!hasSha256Digest()) return null;
      const bytes = Math.max(0, Math.min(Math.floor(Number(length) || 0), file.size));
      const buffer = bytes === 0 ? new ArrayBuffer(0) : await file.slice(0, bytes).arrayBuffer();
      const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
      const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
      return /^[a-f0-9]{64}$/.test(hex) ? hex : null;
    } catch {
      return null;
    }
  }

  function taskIdentity(task) {
    if (!task.identityPromise) {
      task.identityPromise = (async () => {
        const prefixBytes = Math.min(task.file.size, task.chunkBytes);
        let prefixSha256 = null;
        try {
          prefixSha256 = await prefixSha256Of(task.file, prefixBytes);
        } catch {
          prefixSha256 = null;
        }
        return { sourceMtime: sourceMtimeOf(task.file), prefixSha256, prefixBytes };
      })();
    }
    return task.identityPromise;
  }

  async function resumeIdentityDrift(info, file) {
    const localMtime = sourceMtimeOf(file);
    const serverMtime = safeSourceMtime(info.sourceMtime);
    if (serverMtime !== null && localMtime !== null && serverMtime !== localMtime) return 'mtime';
    if (typeof info.prefixSha256 === 'string' && info.prefixSha256 && hasSha256Digest()) {
      const prefixBytes = Number.isSafeInteger(info.prefixBytes) && info.prefixBytes >= 0
        ? Math.min(info.prefixBytes, file.size)
        : Math.min(file.size, info.chunkBytes);
      const prefixSha256 = await prefixSha256Of(file, prefixBytes);
      if (prefixSha256 !== null && prefixSha256 !== info.prefixSha256) return 'content';
    }
    return null;
  }

  async function runTask(task) {
    try {
      if (task.canceled) throw new UploadCanceled();
      let needsSync = false;

      if (!task.id) {
        task.status = 'creating';
        renderUploads();
        const identity = await taskIdentity(task);
        if (task.canceled) throw new UploadCanceled();
        const created = await apiJson('/api/uploads', {
          method: 'POST',
          body: {
            name: task.name,
            size: task.size,
            type: task.mime,
            folderId: task.folderId ?? null,
            sourceMtime: identity.sourceMtime,
            prefixSha256: identity.prefixSha256,
            prefixBytes: identity.prefixBytes,
          },
        });
        if (task.canceled) {
          task.id = created.id;
          throw new UploadCanceled();
        }
        task.id = created.id;
        task.folderId = created.folderId ?? task.folderId;
        task.name = created.name || task.name;
        task.size = created.size ?? task.size;
        task.chunkBytes = created.chunkBytes || task.chunkBytes;
        task.offset = 0;
        task.loaded = 0;
      } else if (task.needRefresh) {
        task.needRefresh = false;
        needsSync = true;
      }

      task.status = 'uploading';
      resetSpeed(task);
      renderUploads();

      let failures = 0;
      while (task.offset < task.size) {
        if (task.canceled) throw new UploadCanceled();
        if (needsSync) {
          try {
            const info = await apiJson(`/api/uploads/${encodeURIComponent(task.id)}`);
            if (task.canceled) throw new UploadCanceled();
            if (info.status === 'complete') {
              markTaskDone(task, null);
              return;
            }
            task.offset = info.offset;
            task.loaded = info.offset;
            task.chunkBytes = info.chunkBytes || task.chunkBytes;
            needsSync = false;
            resetSpeed(task);
            scheduleUploadsRender();
            if (task.offset >= task.size) break;
          } catch (error) {
            if (error instanceof UploadCanceled) throw error;
            if (error instanceof ApiFailure && error.status === 401) {
              handleUnauthorized();
              throw error;
            }
            if (error instanceof ApiFailure && (error.status === 404 || error.status === 410)) {
              throw new ApiFailure(error.status, error.code, '未完成的上传已失效，请重新选择文件上传。');
            }
            failures += 1;
            if (failures > MAX_RETRIES) throw error;
            await delay(retryDelay(failures));
            continue;
          }
        }

        const offset = task.offset;
        const useLlmTransport = state.llmTransport;
        const chunkLimit = useLlmTransport
          ? (Number(state.data?.limits?.llmChunkBytes) || 512 * 1024)
          : task.chunkBytes;
        const length = Math.min(chunkLimit, task.size - offset);
        const blob = task.file.slice(offset, offset + length);
        let result;
        try {
          result = useLlmTransport
            ? await llmChatRequest(task, offset, blob)
            : await chunkRequest(task, offset, blob);
        } catch (error) {
          if (error instanceof UploadCanceled) throw error;
          if (error instanceof ApiFailure && error.status === 401) {
            handleUnauthorized();
            throw error;
          }
          if (error instanceof ApiFailure && error.code === 'upload_complete') {
            markTaskDone(task, null);
            return;
          }
          const retryable = error instanceof NetworkFailure
            || (error instanceof ApiFailure && (error.status >= 500 || error.status === 429));
          if (!retryable) throw error;
          failures += 1;
          if (failures > MAX_RETRIES) throw error;
          await delay(retryDelay(failures));
          needsSync = true;
          continue;
        }
        if (task.canceled) throw new UploadCanceled();
        if (!Number.isSafeInteger(result.offset) || result.offset <= offset) {
          failures += 1;
          if (failures > MAX_RETRIES) throw new NetworkFailure('上传进度未能保存，请重试。');
          needsSync = true;
          await delay(retryDelay(failures));
          continue;
        }
        task.offset = result.offset;
        task.loaded = Math.max(task.loaded, task.offset);
        failures = 0;
        scheduleUploadsRender();
      }

      if (task.canceled) throw new UploadCanceled();
      task.loaded = task.size;
      task.status = 'finalizing';
      resetSpeed(task);
      renderUploads();

      let completeFailures = 0;
      for (;;) {
        if (task.canceled) throw new UploadCanceled();
        try {
          const completed = await apiJson(`/api/uploads/${encodeURIComponent(task.id)}/complete`, { method: 'POST' });
          markTaskDone(task, completed?.file || null);
          return;
        } catch (error) {
          if (error instanceof ApiFailure && error.status === 401) {
            handleUnauthorized();
            throw error;
          }
          if (error instanceof ApiFailure && error.status === 409) throw error;
          const retryable = error instanceof NetworkFailure
            || (error instanceof ApiFailure && (error.status >= 500 || error.status === 429));
          if (!retryable || completeFailures >= MAX_RETRIES) throw error;
          completeFailures += 1;
          await delay(retryDelay(completeFailures));
        }
      }
    } catch (error) {
      if (error instanceof UploadCanceled || task.canceled) {
        await cancelOnServer(task);
        removeTask(task);
        void refreshState({ quiet: true });
        return;
      }
      if (error instanceof ApiFailure && error.status === 401) handleUnauthorized();
      task.status = 'error';
      task.error = errorMessage(error);
      task.speed = 0;
      task.xhr = null;
      task.loaded = Math.min(task.loaded, task.size);
      renderUploads();
    }
  }

  function removeTask(task) {
    if (task.removeTimer) {
      window.clearTimeout(task.removeTimer);
      task.removeTimer = null;
    }
    const index = state.tasks.indexOf(task);
    if (index !== -1) state.tasks.splice(index, 1);
    renderUploads();
    renderPending();
    pump();
  }

  function pump() {
    if (state.expired) return;
    while (state.active < MAX_CONCURRENCY) {
      const task = state.tasks.find(item => item.status === 'queued' && !item.running && !item.canceled);
      if (!task) break;
      task.running = true;
      state.active += 1;
      runTask(task)
        .catch(() => {})
        .finally(() => {
          task.running = false;
          state.active -= 1;
          pump();
        });
    }
  }

  function makeTask(file, options = {}) {
    const offset = Math.max(0, Number(options.offset) || 0);
    return {
      key: randomKey(),
      file,
      name: options.name || file.name || '未命名文件',
      mime: options.mime || file.type || 'application/octet-stream',
      folderId: Object.hasOwn(options, 'folderId') ? (options.folderId ?? null) : (state.currentFolderId ?? null),
      size: file.size,
      id: options.id || null,
      offset,
      loaded: offset,
      chunkBytes: Number(options.chunkBytes) || Number(state.data?.limits?.chunkBytes) || 8 * 1024 * 1024,
      status: 'queued',
      error: null,
      speed: 0,
      speedAt: 0,
      speedBytes: 0,
      xhr: null,
      canceled: false,
      running: false,
      needRefresh: false,
      identityPromise: null,
      removeTimer: null,
      completedFile: null,
    };
  }

  function addTask(task) {
    state.tasks.push(task);
    ui.uploadsPanel.hidden = false;
    renderUploads();
    renderPending();
    pump();
  }

  function queueFiles(files) {
    if (state.expired) return;
    if (state.view !== 'files') {
      showToast('请先回到“我的文件”再上传。', { kind: 'error', duration: 2600 });
      return;
    }
    if (!state.data) {
      showToast('DropFetch 还在准备，请稍后再试。', { kind: 'error' });
      return;
    }
    const maximum = state.data.limits.maxFileBytes;
    const rejected = [];
    let added = 0;
    for (const file of files) {
      if (!(file instanceof Blob)) continue;
      if (file.size > maximum) {
        rejected.push(file.name || '未命名文件');
        continue;
      }
      addTask(makeTask(file));
      added += 1;
    }
    if (rejected.length) {
      const names = rejected.slice(0, 2).join('、');
      const extra = rejected.length > 2 ? ` 等 ${rejected.length} 个文件` : '';
      showToast(`${names}${extra}超过单文件上限 ${formatBytes(maximum)}，未加入队列。`, { kind: 'error' });
    }
    if (added) {
      showToast(`已加入 ${added} 个文件。`, { duration: 2200 });
    }
  }

  function resetDrag() {
    state.dragDepth = 0;
    ui.dropzone.classList.remove('is-dragging');
  }

  function hasFiles(event) {
    const types = event.dataTransfer?.types;
    return Boolean(types && Array.from(types).includes('Files'));
  }

  function cancelTask(task) {
    if (!task || task.canceled || task.status === 'done' || task.status === 'finalizing') return;
    task.canceled = true;

    if (task.status === 'error' || (task.status === 'queued' && !task.running)) {
      void (async () => {
        await cancelOnServer(task);
        removeTask(task);
        void refreshState({ quiet: true });
      })();
      renderUploads();
      return;
    }

    if (task.xhr) {
      try {
        task.xhr.abort();
      } catch {
        // The worker will still observe task.canceled.
      }
    }
    renderUploads();
  }

  function retryTask(task) {
    if (!task || task.status !== 'error' || task.canceled || state.expired) return;
    task.status = 'queued';
    task.error = null;
    task.canceled = false;
    task.speed = 0;
    task.needRefresh = Boolean(task.id);
    if (!task.id) {
      task.offset = 0;
      task.loaded = 0;
    }
    renderUploads();
    pump();
  }

  function openFilePicker(multiple) {
    ui.fileInput.multiple = multiple;
    ui.fileInput.value = '';
    ui.fileInput.click();
  }

  async function resumePending(target, file) {
    if (!file) return;
    if (file.size !== target.size || comparableName(file.name) !== target.name) {
      showToast(`请选择与上次相同的文件：${target.name}（${formatBytes(target.size)}）。`, { kind: 'error', duration: 6000 });
      return;
    }
    let info;
    try {
      info = await apiJson(`/api/uploads/${encodeURIComponent(target.id)}`);
    } catch (error) {
      if (error instanceof ApiFailure && error.status === 401) {
        handleUnauthorized();
        return;
      }
      if (error instanceof ApiFailure && (error.status === 404 || error.status === 410)) {
        showToast('这个未完成的上传已经过期，请重新选择文件上传。', { kind: 'error' });
        void refreshState({ quiet: true });
        return;
      }
      showToast(errorMessage(error), { kind: 'error' });
      return;
    }
    if (info.status === 'complete') {
      showToast('这个文件已经传完了。');
      void refreshState({ quiet: true });
      return;
    }
    if (file.size !== info.size) {
      showToast('文件大小与未完成的上传不一致。', { kind: 'error' });
      return;
    }
    const drift = await resumeIdentityDrift(info, file);
    if (drift === 'mtime') {
      showToast('文件修改时间已变化，无法续传。请取消这条未完成记录后重新上传。', { kind: 'error', duration: 6000 });
      return;
    }
    if (drift) {
      showToast('文件内容已变化，无法续传。请取消这条未完成记录后重新上传。', { kind: 'error', duration: 6000 });
      return;
    }
    const task = makeTask(file, {
      id: info.id,
      name: target.name,
      mime: target.mime,
      offset: info.offset,
      chunkBytes: info.chunkBytes,
      folderId: info.folderId ?? target.folderId ?? null,
    });
    addTask(task);
  }

  async function cancelPending(id) {
    try {
      await apiJson(`/api/uploads/${encodeURIComponent(id)}`, { method: 'DELETE' });
      showToast('已取消未完成的上传。');
    } catch (error) {
      if (error instanceof ApiFailure && error.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!(error instanceof ApiFailure && error.status === 409)) {
        showToast(errorMessage(error), { kind: 'error' });
        return;
      }
      showToast('这个上传已经完成。');
    }
    await refreshState({ quiet: true });
  }

  function currentEntry(kind, id) {
    if (!state.browser) return null;
    if (kind === 'folder') return state.browser.folders?.find(item => item.id === id) || null;
    if (kind === 'file') return state.browser.files?.find(item => item.id === id) || null;
    return null;
  }

  function setView(view) {
    if (!['files', 'trash', 'shares'].includes(view)) return;
    state.view = view;
    resetDrag();
    renderNav();
    renderViewVisibility();
    void refreshState({ quiet: true });
  }

  function navigateToFolder(folderId) {
    state.view = 'files';
    state.currentFolderId = folderId || null;
    resetDrag();
    renderNav();
    renderViewVisibility();
    void refreshState({ quiet: true });
  }

  async function loadViewData() {
    if (state.view === 'files') {
      const query = state.currentFolderId
        ? `?folder=${encodeURIComponent(state.currentFolderId)}`
        : '';
      try {
        state.browser = await apiJson(`/api/fs${query}`);
      } catch (error) {
        if (error instanceof ApiFailure && error.status === 404 && state.currentFolderId) {
          state.currentFolderId = null;
          state.browser = await apiJson('/api/fs');
          showToast('原文件夹不存在，已回到“我的文件”。', { kind: 'error', duration: 3200 });
          return;
        }
        throw error;
      }
    } else if (state.view === 'trash') {
      state.trash = await apiJson('/api/trash');
    } else if (state.view === 'shares') {
      const result = await apiJson('/api/shares');
      state.shares = result.shares || [];
    }
  }

  async function refreshState({ quiet = false, initial = false } = {}) {
    if (state.expired) return;
    if (state.refreshing) {
      state.refreshAgain = true;
      return;
    }
    state.refreshing = true;
    try {
      const [data, foldersResult] = await Promise.all([
        apiJson('/api/state'),
        apiJson('/api/folders'),
      ]);
      state.data = data;
      state.folders = foldersResult.folders || [];
      await loadViewData();
      renderAll();
      clearBanner();
    } catch (error) {
      if (error instanceof ApiFailure && error.status === 401) {
        handleUnauthorized();
      } else if (!quiet || initial) {
        showBanner(errorMessage(error));
      }
    } finally {
      state.refreshing = false;
      if (state.refreshAgain && !state.expired) {
        state.refreshAgain = false;
        void refreshState({ quiet: true });
      }
    }
  }

  function openConfirm({ title, message, label = '确认', action }) {
    state.confirmAction = action;
    ui.confirmTitle.textContent = title;
    ui.confirmText.textContent = message;
    ui.confirmDelete.textContent = label;
    ui.confirmDelete.disabled = false;
    ui.confirmDialog.showModal();
  }

  function closeEditDialog() {
    if (ui.editDialog.open) ui.editDialog.close();
  }

  function setEditError(message) {
    ui.editError.textContent = message || '';
    ui.editError.hidden = !message;
  }

  function collectDescendantFolders(folderId) {
    const children = new Map();
    for (const folder of state.folders) {
      const key = folder.parentId || '';
      if (!children.has(key)) children.set(key, []);
      children.get(key).push(folder);
    }
    const result = new Set();
    const stack = [folderId];
    while (stack.length) {
      const current = stack.pop();
      if (result.has(current)) continue;
      result.add(current);
      for (const child of children.get(current) || []) stack.push(child.id);
    }
    return result;
  }

  function fillDestinationOptions(excludeIds, selected) {
    const children = new Map();
    for (const folder of state.folders) {
      const key = folder.parentId || '';
      if (!children.has(key)) children.set(key, []);
      children.get(key).push(folder);
    }
    const options = [{ value: '', label: '我的文件' }];
    const seen = new Set();
    function walk(parentKey, depth) {
      for (const folder of children.get(parentKey) || []) {
        if (seen.has(folder.id)) continue;
        seen.add(folder.id);
        if (excludeIds.has(folder.id)) continue;
        options.push({
          value: folder.id,
          label: `${'— '.repeat(Math.max(0, depth - 1))}${folder.name}`,
        });
        walk(folder.id, depth + 1);
      }
    }
    walk('', 1);
    ui.editDestination.replaceChildren();
    for (const option of options) {
      const element = document.createElement('option');
      element.value = option.value;
      element.textContent = option.label;
      ui.editDestination.append(element);
    }
    ui.editDestination.value = selected || '';
    if (ui.editDestination.value !== (selected || '')) ui.editDestination.value = '';
  }

  function openCreateFolderDialog() {
    if (!state.data || state.view !== 'files') return;
    state.editContext = { mode: 'create', parentId: state.currentFolderId };
    ui.editTitle.textContent = '新建文件夹';
    ui.editName.value = '';
    ui.editSave.textContent = '创建';
    ui.editDestinationWrap.hidden = true;
    ui.editDestination.disabled = true;
    setEditError('');
    ui.editDialog.showModal();
    ui.editName.focus();
  }

  function openEditDialog(kind, id) {
    const item = currentEntry(kind, id);
    if (!item) {
      showToast('这个项目已经发生变化，请刷新后重试。', { kind: 'error' });
      return;
    }
    state.editContext = { mode: kind, id, name: item.name };
    ui.editTitle.textContent = kind === 'folder' ? '编辑文件夹' : '编辑文件';
    ui.editName.value = item.name;
    ui.editSave.textContent = '保存';
    const exclude = kind === 'folder' ? collectDescendantFolders(id) : new Set();
    fillDestinationOptions(exclude, kind === 'folder' ? (item.parentId || '') : (item.folderId || ''));
    ui.editDestinationWrap.hidden = false;
    ui.editDestination.disabled = false;
    ui.editDestination.value = kind === 'folder' ? (item.parentId || '') : (item.folderId || '');
    setEditError('');
    ui.editDialog.showModal();
    ui.editName.focus();
    ui.editName.select();
  }

  async function handleEditSubmit(event) {
    event.preventDefault();
    const context = state.editContext;
    if (!context) return;
    const name = ui.editName.value.trim();
    if (!name) {
      setEditError('名称不能为空。');
      ui.editName.focus();
      return;
    }
    const destination = ui.editDestination.value || null;
    setEditError('');
    ui.editSave.disabled = true;
    try {
      if (context.mode === 'create') {
        await apiJson('/api/folders', {
          method: 'POST',
          body: { name, parentId: context.parentId || null },
        });
        showToast('文件夹已创建。');
      } else if (context.mode === 'folder') {
        await apiJson(`/api/folders/${encodeURIComponent(context.id)}`, {
          method: 'PATCH',
          body: { name, parentId: destination },
        });
        showToast('文件夹已保存。');
      } else {
        await apiJson(`/api/files/${encodeURIComponent(context.id)}`, {
          method: 'PATCH',
          body: { name, folderId: destination },
        });
        showToast('文件已保存。');
      }
      closeEditDialog();
      await refreshState({ quiet: true });
    } catch (error) {
      if (error instanceof ApiFailure && error.status === 401) {
        handleUnauthorized();
      } else {
        setEditError(errorMessage(error));
      }
    } finally {
      ui.editSave.disabled = false;
    }
  }

  function setShareError(message) {
    ui.shareError.textContent = message || '';
    ui.shareError.hidden = !message;
  }

  function openShareDialog(kind, item) {
    if (!item) return;
    state.shareTarget = { kind, id: item.id, name: item.name };
    state.shareUrl = null;
    ui.shareTitle.textContent = kind === 'folder' ? '分享文件夹' : '分享文件';
    ui.shareTarget.textContent = kind === 'folder'
      ? `正在分享文件夹：${item.name}`
      : `正在分享文件：${item.name}`;
    ui.shareFolderWarning.hidden = kind !== 'folder';
    ui.shareForm.reset();
    ui.shareExpiry.value = '24';
    ui.shareRate.value = '0';
    ui.shareDownloadLimit.value = '0';
    ui.sharePasswordEnabled.checked = true;
    ui.sharePasswordFields.hidden = false;
    ui.sharePassword.value = '';
    ui.sharePasswordConfirm.value = '';
    ui.shareForm.hidden = false;
    ui.shareResult.hidden = true;
    ui.shareLink.value = '';
    ui.shareSubmit.disabled = false;
    ui.shareSubmit.textContent = '创建分享';
    setShareError('');
    ui.shareDialog.showModal();
    ui.sharePassword.focus();
  }

  async function handleShareSubmit(event) {
    event.preventDefault();
    const target = state.shareTarget;
    if (!target) return;
    const passwordEnabled = ui.sharePasswordEnabled.checked;
    const password = passwordEnabled ? ui.sharePassword.value : '';
    if (passwordEnabled) {
      const passwordLength = Array.from(password).length;
      if (passwordLength < 4 || passwordLength > 128) {
        setShareError('密码需要 4–128 个字符。');
        ui.sharePassword.focus();
        return;
      }
      if (password !== ui.sharePasswordConfirm.value) {
        setShareError('两次输入的密码不一致。');
        ui.sharePasswordConfirm.focus();
        return;
      }
    }
    const expiresInHours = Number(ui.shareExpiry.value);
    const rateLimitKib = Number(ui.shareRate.value);
    const downloadLimit = Number(ui.shareDownloadLimit.value || 0);
    if (!Number.isSafeInteger(downloadLimit) || downloadLimit < 0 || downloadLimit > 100000) {
      setShareError('下载次数上限需为 0–100000 的整数。');
      ui.shareDownloadLimit.focus();
      return;
    }
    setShareError('');
    ui.shareSubmit.disabled = true;
    ui.shareSubmit.textContent = '正在创建…';
    try {
      const result = await apiJson('/api/shares', {
        method: 'POST',
        body: {
          targetType: target.kind,
          targetId: target.id,
          passwordEnabled,
          password,
          expiresInHours,
          rateLimitKib,
          downloadLimit,
        },
      });
      state.shareUrl = result.url;
      ui.shareLink.value = result.url;
      ui.shareResultAccess.textContent = passwordEnabled
        ? '接收者打开链接后需要输入你刚设置的提取密码。'
        : '接收者打开链接后可直接访问。';
      ui.shareResultExpiry.textContent = formatDateTime(result.share.expiresAt);
      ui.sharePassword.value = '';
      ui.sharePasswordConfirm.value = '';
      ui.shareForm.hidden = true;
      ui.shareResult.hidden = false;
      ui.shareSubmit.disabled = false;
      ui.shareSubmit.textContent = '创建分享';
      void refreshState({ quiet: true });
      ui.shareLink.focus();
      ui.shareLink.select();
    } catch (error) {
      if (error instanceof ApiFailure && error.status === 401) {
        handleUnauthorized();
      } else {
        setShareError(errorMessage(error));
        ui.shareSubmit.disabled = false;
        ui.shareSubmit.textContent = '创建分享';
      }
    }
  }

  async function copyShareUrl() {
    const link = ui.shareLink.value;
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      showToast('分享链接已复制。');
    } catch {
      ui.shareLink.focus();
      ui.shareLink.select();
      showToast('无法自动复制，请手动复制已选中的链接。', { kind: 'error' });
    }
  }

  async function trashEntry(kind, id, name) {
    const endpoint = kind === 'folder'
      ? `/api/folders/${encodeURIComponent(id)}`
      : `/api/files/${encodeURIComponent(id)}`;
    await apiJson(endpoint, { method: 'DELETE' });
    showToast(kind === 'folder' ? '文件夹已移到回收站。' : '文件已移到回收站。');
    await refreshState({ quiet: true });
  }

  async function restoreTrashEntry(kind, id, name) {
    await apiJson(`/api/trash/${kind}/${encodeURIComponent(id)}/restore`, { method: 'POST' });
    showToast(`已恢复“${name}”。`);
    await refreshState({ quiet: true });
  }

  async function purgeTrashEntry(kind, id, name) {
    await apiJson(`/api/trash/${kind}/${encodeURIComponent(id)}`, { method: 'DELETE' });
    showToast('已永久删除。');
    await refreshState({ quiet: true });
  }

  function bindEvents() {
    ui.llmToggle.addEventListener('click', () => {
      state.llmTransport = !state.llmTransport;
      saveLlmMode(state.llmTransport);
      renderLlmToggle();
      showToast(state.llmTransport ? '已开启 LLM 流式传输。' : '已切回标准分块传输。', { duration: 2400 });
    });

    ui.browserNav.addEventListener('click', event => {
      const button = event.target.closest('button[data-view]');
      if (!button) return;
      if (button.dataset.view === 'files') navigateToFolder(null);
      else setView(button.dataset.view);
    });

    ui.folderTree.addEventListener('click', event => {
      const button = event.target.closest('button[data-folder-id]');
      if (!button) return;
      navigateToFolder(button.dataset.folderId || null);
    });

    ui.breadcrumbs.addEventListener('click', event => {
      const button = event.target.closest('button[data-folder-id]');
      if (!button) return;
      navigateToFolder(button.dataset.folderId || null);
    });

    ui.entryList.addEventListener('click', event => {
      const action = event.target.closest('[data-action]');
      if (!action) return;
      const { action: name, kind, id } = action.dataset;
      if (name === 'open-folder') {
        navigateToFolder(id);
        return;
      }
      const item = currentEntry(kind, id);
      if (!item) return;
      if (name === 'share') {
        openShareDialog(kind, item);
      } else if (name === 'edit') {
        openEditDialog(kind, id);
      } else if (name === 'delete') {
        openConfirm({
          title: `删除“${item.name}”？`,
          message: kind === 'folder'
            ? '文件夹及其中的内容会一起移到回收站，可以整体恢复。相关的分享会被立即撤销。'
            : '文件会移到回收站，可以恢复。相关的分享会被立即撤销。',
          label: '移到回收站',
          action: () => trashEntry(kind, id, item.name),
        });
      }
    });

    ui.trashList.addEventListener('click', async event => {
      const action = event.target.closest('[data-action]');
      if (!action) return;
      const { action: name, kind, id } = action.dataset;
      const item = state.trash?.items?.find(entry => entry.kind === kind && entry.id === id);
      if (!item) return;
      if (name === 'restore-trash') {
        if (action.disabled) return;
        action.disabled = true;
        try {
          await restoreTrashEntry(kind, id, item.name);
        } catch (error) {
          if (error instanceof ApiFailure && error.status === 401) handleUnauthorized();
          else showToast(errorMessage(error), { kind: 'error' });
          action.disabled = false;
        }
      } else if (name === 'purge-trash') {
        openConfirm({
          title: `永久删除“${item.name}”？`,
          message: item.kind === 'folder'
            ? '文件夹及其中所有内容会被永久删除，无法恢复。'
            : '文件会被永久删除，无法恢复。',
          label: '永久删除',
          action: () => purgeTrashEntry(kind, id, item.name),
        });
      }
    });

    ui.shareList.addEventListener('click', event => {
      const action = event.target.closest('[data-action="revoke-share"]');
      if (!action) return;
      const share = state.shares?.find(item => item.id === action.dataset.id);
      if (!share) return;
      openConfirm({
        title: '撤销这个分享？',
        message: '已经打开的分享页面和下载链接会立即失效，无法恢复。',
        label: '撤销分享',
        action: async () => {
          await apiJson(`/api/shares/${encodeURIComponent(share.id)}`, { method: 'DELETE' });
          showToast('分享已撤销。');
          await refreshState({ quiet: true });
        },
      });
    });

    ui.createFolderButton.addEventListener('click', openCreateFolderDialog);

    ui.shareCurrentFolderButton.addEventListener('click', () => {
      if (state.browser?.folder) openShareDialog('folder', state.browser.folder);
    });

    ui.refreshButton.addEventListener('click', () => {
      void refreshState();
    });

    ui.sharesRefreshButton.addEventListener('click', () => {
      void refreshState();
    });

    ui.emptyTrashButton.addEventListener('click', () => {
      if (!state.trash || !state.trash.total) return;
      openConfirm({
        title: '清空回收站？',
        message: '回收站中的文件和文件夹会被永久删除，无法恢复。',
        label: '清空回收站',
        action: async () => {
          const result = await apiJson('/api/trash', { method: 'DELETE' });
          showToast(`已清空回收站：永久删除 ${result.files} 个文件、${result.folders} 个文件夹。`);
          await refreshState({ quiet: true });
        },
      });
    });

    ui.dropzone.addEventListener('click', () => {
      if (state.expired || !state.data || state.view !== 'files') return;
      state.resumeTarget = null;
      openFilePicker(true);
    });

    ui.fileInput.addEventListener('change', () => {
      const files = Array.from(ui.fileInput.files || []);
      ui.fileInput.value = '';
      ui.fileInput.multiple = true;
      if (!files.length) return;
      if (state.resumeTarget) {
        const target = state.resumeTarget;
        state.resumeTarget = null;
        void resumePending(target, files[0]);
        return;
      }
      queueFiles(files);
    });

    ui.pendingList.addEventListener('click', event => {
      const button = event.target.closest('button[data-action]');
      if (!button) return;
      const pending = state.data?.pending?.find(item => item.id === button.dataset.id);
      if (!pending) return;
      if (button.dataset.action === 'resume-pending') {
        state.resumeTarget = pending;
        openFilePicker(false);
        showToast(`请选择原来的文件：${pending.name}`, { duration: 3600 });
      } else if (button.dataset.action === 'cancel-pending') {
        void cancelPending(pending.id);
      }
    });

    ui.uploadsList.addEventListener('click', event => {
      const button = event.target.closest('button[data-action]');
      if (!button) return;
      const task = state.tasks.find(item => item.key === button.dataset.key);
      if (!task) return;
      if (button.dataset.action === 'cancel-upload') {
        cancelTask(task);
      } else if (button.dataset.action === 'retry-upload') {
        retryTask(task);
      }
    });

    ui.confirmCancel.addEventListener('click', () => {
      ui.confirmDialog.close();
    });

    ui.confirmDialog.addEventListener('close', () => {
      state.confirmAction = null;
      ui.confirmDelete.disabled = false;
    });

    ui.confirmDelete.addEventListener('click', async () => {
      const action = state.confirmAction;
      if (!action || ui.confirmDelete.disabled) return;
      ui.confirmDelete.disabled = true;
      try {
        await action();
        if (ui.confirmDialog.open) ui.confirmDialog.close();
      } catch (error) {
        if (error instanceof ApiFailure && error.status === 401) {
          handleUnauthorized();
        } else {
          showToast(errorMessage(error), { kind: 'error' });
          ui.confirmDelete.disabled = false;
        }
      }
    });

    ui.editCancel.addEventListener('click', closeEditDialog);
    ui.editForm.addEventListener('submit', handleEditSubmit);
    ui.editDialog.addEventListener('close', () => {
      state.editContext = null;
      setEditError('');
      ui.editSave.disabled = false;
      ui.editSave.textContent = '保存';
    });

    ui.shareCancel.addEventListener('click', () => ui.shareDialog.close());
    ui.shareDone.addEventListener('click', () => ui.shareDialog.close());
    ui.shareCopy.addEventListener('click', () => void copyShareUrl());
    ui.shareForm.addEventListener('submit', handleShareSubmit);
    ui.sharePasswordEnabled.addEventListener('change', () => {
      const enabled = ui.sharePasswordEnabled.checked;
      ui.sharePasswordFields.hidden = !enabled;
      setShareError('');
      if (enabled) {
        ui.sharePassword.focus();
      } else {
        ui.sharePassword.value = '';
        ui.sharePasswordConfirm.value = '';
      }
    });
    ui.sharePassword.addEventListener('input', () => setShareError(''));
    ui.sharePasswordConfirm.addEventListener('input', () => setShareError(''));
    ui.shareDownloadLimit.addEventListener('input', () => setShareError(''));
    ui.shareDialog.addEventListener('close', () => {
      state.shareTarget = null;
      state.shareUrl = null;
      ui.shareForm.reset();
      ui.shareForm.hidden = false;
      ui.shareResult.hidden = true;
      ui.shareLink.value = '';
      ui.sharePassword.value = '';
      ui.sharePasswordConfirm.value = '';
      ui.sharePasswordEnabled.checked = true;
      ui.sharePasswordFields.hidden = false;
      ui.shareDownloadLimit.value = '0';
      ui.shareSubmit.disabled = false;
      ui.shareSubmit.textContent = '创建分享';
      setShareError('');
      ui.shareFolderWarning.hidden = true;
    });

    ui.logoutButton.addEventListener('click', async () => {
      ui.logoutButton.disabled = true;
      try {
        const response = await fetch('/auth/logout', {
          method: 'POST',
          credentials: 'same-origin',
          redirect: 'follow',
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        window.location.assign('/');
      } catch {
        ui.logoutButton.disabled = false;
        showToast('退出登录失败，请检查网络后重试。', { kind: 'error' });
      }
    });

    window.addEventListener('dragenter', event => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      state.dragDepth += 1;
      if (state.view === 'files' && !state.expired && state.data) ui.dropzone.classList.add('is-dragging');
    });

    window.addEventListener('dragover', event => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = state.view === 'files' && !state.expired && state.data ? 'copy' : 'none';
      }
    });

    window.addEventListener('dragleave', event => {
      if (event.relatedTarget === null) {
        resetDrag();
        return;
      }
      if (state.dragDepth === 0) return;
      state.dragDepth = Math.max(0, state.dragDepth - 1);
      if (state.dragDepth === 0) ui.dropzone.classList.remove('is-dragging');
    });

    window.addEventListener('drop', event => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      resetDrag();
      state.resumeTarget = null;
      ui.fileInput.multiple = true;
      if (state.view !== 'files' || ui.dropzone.disabled || !state.data) return;
      const items = Array.from(event.dataTransfer?.items || []).filter(item => item.kind === 'file');
      const hasDirectory = items.some(item => {
        try {
          return item.webkitGetAsEntry?.()?.isDirectory === true;
        } catch {
          return false;
        }
      });
      if (hasDirectory) {
        showToast('暂不支持上传整个文件夹，请选择具体文件。', { kind: 'error' });
        return;
      }
      queueFiles(Array.from(event.dataTransfer?.files || []));
    });

    window.addEventListener('paste', event => {
      const files = Array.from(event.clipboardData?.files || []);
      if (!files.length || state.view !== 'files') return;
      event.preventDefault();
      state.resumeTarget = null;
      ui.fileInput.multiple = true;
      queueFiles(files);
    });

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && !state.expired) void refreshState({ quiet: true });
    });

    window.addEventListener('online', () => {
      if (!state.expired) void refreshState({ quiet: true });
    });
  }

  function init() {
    bindEvents();
    renderLlmToggle();
    void refreshState({ initial: true });
    window.setInterval(() => {
      if (!document.hidden && !state.expired) void refreshState({ quiet: true });
    }, POLL_MS);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
