const { app, BrowserWindow, ipcMain, dialog, shell, screen } = require('electron');
const path = require('path');
const fsp = require('fs').promises;
const { openPath, isArchive, naturalSort, IMAGE_EXTS, ARCHIVE_EXTS } = require('./sources');

let win = null;
let current = null; // 현재 열린 소스
let pendingPath = null; // 창이 준비되기 전에 요청된 경로 (macOS open-file, 명령행 인자)

function pathFromArgv(argv) {
  // 개발 모드: electron . <file>, 패키징: app <file>
  const args = argv.slice(app.isPackaged ? 1 : 2);
  return args.find((a) => !a.startsWith('-')) || null;
}

async function loadPath(p) {
  if (!win) { pendingPath = p; return; }
  win.webContents.send('loading', path.basename(p));
  try {
    const { source, start } = await openPath(path.resolve(p));
    // 먼저 교체한 뒤 이전 소스를 닫는다 (연달아 열어도 닫히지 않는 소스가 없도록)
    const prev = current;
    current = source;
    win.setTitle(`${source.title} - Comic Viewer`);
    win.webContents.send('opened', { title: source.title, pages: source.pages, start });
    if (prev) await prev.close();
  } catch (e) {
    win.webContents.send('error', e.message);
  }
}

function createWindow() {
  // 너비는 화면의 절반, 높이는 화면 전체, 가운데 정렬 (메뉴바·독 제외한 작업 영역 기준)
  const area = screen.getPrimaryDisplay().workArea;
  const width = Math.round(area.width / 2);
  win = new BrowserWindow({
    x: area.x + Math.round((area.width - width) / 2),
    y: area.y,
    width,
    height: area.height,
    backgroundColor: '#111111',
    title: 'Comic Viewer',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.once('did-finish-load', () => {
    if (pendingPath) { const p = pendingPath; pendingPath = null; loadPath(p); }
  });
  win.on('closed', () => { win = null; });
}

// 이미 실행 중이면 기존 창에서 열기
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const p = pathFromArgv(argv);
    if (p) loadPath(p);
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });

  // macOS: Finder에서 "다음으로 열기" / 독 아이콘에 드롭
  app.on('open-file', (e, p) => {
    e.preventDefault();
    if (win && !win.webContents.isLoading()) loadPath(p);
    else pendingPath = p;
  });

  app.whenReady().then(() => {
    pendingPath = pendingPath || pathFromArgv(process.argv);
    createWindow();
    app.on('activate', () => { if (!win) createWindow(); });
  });
}

ipcMain.handle('read-page', async (_e, i) => {
  if (!current || i < 0 || i >= current.pages.length) return null;
  return current.read(i);
});

ipcMain.handle('open-dialog', async () => {
  const exts = [...ARCHIVE_EXTS, ...IMAGE_EXTS].map((e) => e.slice(1));
  const r = await dialog.showOpenDialog(win, {
    properties: ['openFile'],
    filters: [{ name: '이미지 / 압축 파일', extensions: exts }, { name: '모든 파일', extensions: ['*'] }],
  });
  if (!r.canceled && r.filePaths[0]) loadPath(r.filePaths[0]);
});

ipcMain.on('open-path', (_e, p) => { if (p) loadPath(p); });

/* ---------- 파일명 태그 / 삭제 ---------- */
const TAGS = ['J', 'S', 'SS', 'SSS'];
// 교체 대상 기존 태그: [j [s [ss [sss [l [ls (대소문자 무관, 닫는 ] 생략 가능)
// ] 가 없을 때는 바로 뒤에 영문자가 오면 태그로 보지 않음 (예: "[sakura] ..." 보호)
const TAG_RE = /^\[(?:sss|ss|s|ls|l|j)(?:\]|(?![a-z]))\s*/i;

// 지금 보고 있는 "파일": 압축 파일이면 압축 파일 자체, 아니면 현재 이미지
function currentFilePath(i) {
  if (!current) return null;
  if (current.archivePath) return current.archivePath;
  if (current.dir && current.pages[i] != null) return path.join(current.dir, current.pages[i]);
  return null;
}

function sendOpened(start, keepCache) {
  win.setTitle(`${current.title} - Comic Viewer`);
  win.webContents.send('opened', { title: current.title, pages: current.pages, start, keepCache });
}

ipcMain.handle('tag-file', async (_e, i, tag) => {
  if (!TAGS.includes(tag)) return;
  const file = currentFilePath(i);
  if (!file) return;
  const base = path.basename(file);
  const newBase = `[${tag}]${base.replace(TAG_RE, '')}`; // 기존 태그는 교체
  if (newBase === base) { win.webContents.send('notice', `이미 [${tag}] 입니다`); return; }
  const target = path.join(path.dirname(file), newBase);
  try {
    await fsp.access(target);
    win.webContents.send('error', `같은 이름의 파일이 이미 있습니다: ${newBase}`);
    return;
  } catch {}
  try {
    await fsp.rename(file, target);
  } catch (e) {
    win.webContents.send('error', `이름 변경 실패: ${e.message}`);
    return;
  }
  if (current.archivePath) {
    current.archivePath = target;
    current.title = newBase;
    // 압축 파일이면 같은 폴더에서 (크기 → 변경 전 이름 기준) 다음 압축 파일을 연다
    const { size } = await fsp.stat(target);
    const next = await nextArchiveAfter(path.dirname(file), base, size, { exclude: newBase, fallbackLast: false });
    if (next) {
      await loadPath(next);
      win.webContents.send('notice', `→ ${newBase}  ·  다음: ${path.basename(next)}`);
      return;
    }
    sendOpened(i, true);
    win.webContents.send('notice', `→ ${newBase}  ·  마지막 파일입니다`);
    return;
  }
  current.pages[i] = newBase;
  sendOpened(i, true); // 내용은 같으므로 캐시 유지
  win.webContents.send('notice', `→ ${newBase}`);
});

// 같은 폴더의 압축 파일을 (크기 오름차순, 크기가 같으면 이름 자연 정렬) 순서로 세웠을 때
// 기준 (refSize, refName) 바로 뒤에 오는 파일.
// 없으면 fallbackLast 가 true 일 때 마지막 압축 파일, 아니면 null
async function nextArchiveAfter(dir, refName, refSize, { exclude = null, fallbackLast = true } = {}) {
  const names = (await fsp.readdir(dir))
    .filter((n) => isArchive(n) && !n.startsWith('.') && n !== exclude);
  const list = [];
  for (const n of names) {
    try { list.push({ n, size: (await fsp.stat(path.join(dir, n))).size }); } catch {}
  }
  const cmp = (a, b) => a.size - b.size || naturalSort(a.n, b.n);
  list.sort(cmp);
  const ref = { n: refName, size: refSize };
  const next = list.find((e) => cmp(e, ref) > 0) || (fallbackLast ? list[list.length - 1] : null);
  return next ? path.join(dir, next.n) : null;
}

ipcMain.handle('delete-file', async (_e, i) => {
  const file = currentFilePath(i);
  if (!file) return;
  // 삭제 후 다음 파일을 고를 기준이므로 지우기 전에 크기를 읽어 둔다
  let size = 0;
  try { size = (await fsp.stat(file)).size; } catch {}
  try {
    await shell.trashItem(file); // 휴지통으로 이동 (확인 없음)
  } catch (e) {
    win.webContents.send('error', `삭제 실패: ${e.message}`);
    return;
  }
  const name = path.basename(file);
  if (current.archivePath) {
    // 압축 파일을 지웠으면 같은 폴더의 다음 압축 파일을 연다
    await current.close();
    current = null;
    const next = await nextArchiveAfter(path.dirname(file), name, size);
    if (next) {
      await loadPath(next);
    } else {
      win.setTitle('Comic Viewer');
      win.webContents.send('opened', { title: '', pages: [], start: 0 });
    }
  } else {
    current.pages.splice(i, 1);
    sendOpened(Math.min(i, current.pages.length - 1), false);
  }
  win.webContents.send('notice', `삭제됨: ${name}`);
});

ipcMain.on('quit', () => app.quit());

ipcMain.on('toggle-fullscreen', () => { if (win) win.setFullScreen(!win.isFullScreen()); });

let cleaned = false;
app.on('before-quit', (e) => {
  if (cleaned || !current) return;
  e.preventDefault();
  current.close().finally(() => { cleaned = true; current = null; app.quit(); });
});

app.on('window-all-closed', () => app.quit());
