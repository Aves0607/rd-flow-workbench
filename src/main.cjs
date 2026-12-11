const { app, BrowserWindow, dialog, ipcMain, nativeTheme, net, shell } = require('electron');
const { execFile, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createInterface } = require('node:readline');
const { Readable, Writable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { pathToFileURL } = require('node:url');
const { promisify } = require('node:util');
const { crc32, createDeflate } = require('node:zlib');
const { registerPromptAssistant } = require('./prompt-assistant.cjs');
const { registerHistoryFiles } = require('./history-files.cjs');
const { registerAppUpdater } = require('./app-updater.cjs');
const { createRuntimeManager, modes } = require('./runtime-manager.cjs');
const { supported, translate } = require('./i18n-messages.js');

const appRoot = app.getAppPath();
const userDataOverride = process.argv.find(argument => argument.startsWith('--rd-flow-user-data='))?.split('=').slice(1).join('=');
if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
  const legacyProfile = app.getPath('userData');
  const localProfile = userDataOverride || path.join(process.env.LOCALAPPDATA, 'RD Flow Workbench');
  try {
    if (!userDataOverride && !fs.existsSync(localProfile) && fs.existsSync(legacyProfile)) {
      try {
        fs.cpSync(legacyProfile, localProfile, { recursive: true, filter: source =>
          !/(?:^|\\)(?:Cache|Code Cache|GPUCache|DawnCache|GrShaderCache|ShaderCache)(?:\\|$)/i.test(source) });
      } catch (error) { console.warn('Unable to migrate the previous workbench profile:', error.message); }
    }
    fs.mkdirSync(localProfile, { recursive: true });
    app.setPath('userData', localProfile);
  } catch (error) {
    console.warn('Unable to prepare the local workbench profile:', error.message);
  }
}
const argumentValue = name => process.argv.find(argument => argument.startsWith(name + '='))?.slice(name.length + 1);
const probeFileArg = argumentValue('--rd-flow-probe-file');
const frontendMode = argumentValue('--rd-flow-mode') || 'electron';
if (!process.argv.includes('--no-sandbox') && !probeFileArg) {
  try {
    const supportFile = path.join(app.getPath('userData'), 'frontend-support.json');
    const support = JSON.parse(fs.readFileSync(supportFile, 'utf8'));
    const mode = support.modes?.[frontendMode];
    if (mode?.noSandbox === true || mode?.engineNoSandbox === true) app.commandLine.appendSwitch('no-sandbox');
  } catch { /* Installation support checks have not run yet. */ }
}
function findModelRoot() {
  for (let dir = appRoot; dir !== path.dirname(dir); dir = path.dirname(dir)) {
    for (const candidate of [dir, path.join(dir, 'rd-flow-64')]) {
      if (fs.existsSync(path.join(candidate, 'rdflow', 'pipeline.py'))) return candidate;
    }
  }
  return app.getPath('userData');
}
const modelRoot = process.env.RD_FLOW_HOME || findModelRoot();
const outputFolder = path.join(modelRoot, 'outputs', 'workbench');
const entry = path.join(__dirname, 'index.html');
const entryUrl = pathToFileURL(entry).href;
const backendRoot = path.join(appRoot, 'backend');
const runtimes = createRuntimeManager(modelRoot, backendRoot);
const pngPrefix = 'data:image/png;base64,';
const generationKeyword = Buffer.from('rd_flow\0', 'ascii');
const maxPromptChars = 1500;
let window;
let worker;
let activeGeneration;
let activeDownload;
let interfaceLanguage = 'zh-CN';
const text = (source, values) => translate(interfaceLanguage, source, values);

function checkSender(event) {
  if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame ||
      event.senderFrame.url !== entryUrl) throw new Error('无效的窗口请求。');
}

function sendUi(channel, payload) {
  if (window && !window.isDestroyed()) window.webContents.send(channel, payload);
}
registerPromptAssistant(checkSender, maxPromptChars);
const updater = registerAppUpdater({
  app, ipcMain, net, shell, checkSender,
  send: status => sendUi('rd:update-status-changed', status),
  isBusy: () => Boolean(activeGeneration || activeDownload)
});

function terminateProcessTree(child) {
  if (child.pid && child.exitCode === null && child.signalCode === null) {
    // The Windows venv launcher can have a separate Python interpreter child.
    spawnSync(path.join(process.env.SystemRoot, 'System32', 'taskkill.exe'),
      ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
  }
}

function stopWorker(current) {
  if (worker === current) worker = null;
  terminateProcessTree(current.child);
}

function clearCancelMarker(file) {
  try { fs.rmSync(file, { force: true }); }
  catch (error) { console.warn('Unable to remove RD Flow stop marker:', error.message); }
}

function startWorker({ python, runtime, index }) {
  const child = spawn(python, ['-B', path.join(backendRoot, 'generate_job.py'), '--serve', runtime, String(index)], {
    cwd: modelRoot, windowsHide: true, shell: false,
    env: { ...process.env, HF_HOME: path.join(modelRoot, '.hf-cache'), HF_HUB_OFFLINE: '1',
      TRANSFORMERS_OFFLINE: '1', PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
  });
  const current = { child, runtime, python, index, pending: null };
  let errors = '';
  const fail = error => {
    const request = current.pending;
    stopWorker(current);
    current.pending = null;
    request?.reject(error);
  };
  child.stderr.setEncoding('utf8').on('data', chunk => { errors = (errors + chunk).slice(-3000); });
  child.once('error', error => {
    error.deviceFailure = true;
    fail(error);
  });
  child.stdin.on('error', error => {
    if (error.code !== 'EPIPE') fail(error);
  });
  child.once('close', code => {
    const error = new Error(errors.trim().split(/\r?\n/).pop() || '生成进程已结束。');
    error.deviceFailure = current.pending?.phase !== 'save' && (!errors.trim() || (code !== null && (code >>> 0) >= 0xC0000000));
    fail(error);
  });
  createInterface({ input: child.stdout }).on('line', line => {
    const message = /^(RD_RESULT|RD_PROGRESS) (.+)$/.exec(line);
    if (!current.pending || !message) return;
    let result;
    try { result = JSON.parse(message[2]); }
    catch { fail(new Error('无法读取模型返回的图像。')); return; }
    if (message[1] === 'RD_PROGRESS') {
      current.pending.phase = result.phase;
    sendUi('rd:progress', result);
      return;
    }
    const { resolve } = current.pending;
    current.pending = null;
    errors = '';
    resolve(result);
  });
  return current;
}

function validateOptions(options, promptLimit = maxPromptChars) {
  const { prompt, batch, seed, steps, guidance, transparent, palette, silhouette = null, canvasSize = 64,
    model = 'rd-flow-64', textEncoder = 'qwen3-vl-4b', textDevice = 'cpu', runtime = 'cpu' } = options;
  if (model !== 'rd-flow-64' || textEncoder !== 'qwen3-vl-4b' ||
      !['auto', 'cpu'].includes(textDevice) || !modes.includes(runtime)) throw new Error('模型、文本编码器或运行配置无效。');
  if (![16, 32, 64].includes(canvasSize)) throw new Error('画布尺寸必须为 16、32 或 64。');
  if (silhouette !== null && (canvasSize !== 64 || typeof silhouette !== 'string' || silhouette.length !== 4096 ||
      /[^01]/.test(silhouette) || !silhouette.includes('1') || !transparent)) throw new Error('剪影必须包含有效的 64 × 64 前景。');
  if (typeof prompt !== 'string' || !prompt.trim() || Array.from(prompt).length > promptLimit ||
      ![1, 2, 4].includes(batch) || !Number.isInteger(seed) || seed < 0 || seed + batch > 2147483648 ||
      !Number.isInteger(steps) || steps < 4 || steps > 64 ||
      !Number.isFinite(guidance) || guidance < 1 || guidance > 10 ||
      typeof transparent !== 'boolean' || !(palette === null || (Array.isArray(palette) &&
        palette.length > 0 && palette.length <= 256 && palette.every(color => /^[a-f\d]{6}$/i.test(color))))) {
    throw new Error('生成参数无效，请检查提示词、种子和色板。');
  }
  return { prompt, batch, seed, steps, guidance, transparent, palette, silhouette, canvasSize,
    model, textEncoder, textDevice, runtime };
}

function runWorker(candidate, options, cancelFile) {
  if (worker && (worker.runtime !== candidate.runtime || worker.python !== candidate.python || worker.index !== candidate.index)) {
    stopWorker(worker);
  }
  const current = worker ??= startWorker(candidate);
  return new Promise((resolve, reject) => {
    // Poll a per-job stop marker at safe model boundaries. Python keeps a
    // single stdin reader, avoiding contention with native Windows libraries.
    current.pending = { resolve, reject, phase: 'load' };
    current.child.stdin.write(JSON.stringify({ ...options, runtime: candidate.runtime, _cancelFile: cancelFile }) + '\n');
  });
}

async function generate(input) {
  if (updater.installing()) throw new Error('工作台正在重启更新。');
  if (activeGeneration) throw new Error('请等待本次生成完成。');
  if (activeDownload) throw new Error('模型文件正在下载，请等待下载完成。');
  const options = validateOptions(input);
  const job = { cancelFile: path.join(app.getPath('temp'), 'rd-flow-stop-' + randomUUID()), cancelled: false };
  activeGeneration = job;
  const failedRuntimes = [];
  try {
    sendUi('rd:progress', { phase: 'detect' });
    for await (const candidate of runtimes.candidates(options.runtime)) {
      if (job.cancelled) return { cancelled: true };
      if (failedRuntimes.length) sendUi('rd:progress', { phase: 'fallback', runtime: candidate.runtime });
      let result;
      try { result = await runWorker(candidate, options, job.cancelFile); }
      catch (error) {
        if (job.cancelled) return { cancelled: true };
        if (!error.deviceFailure || options.runtime !== 'auto' || candidate.family === 'cpu') throw error;
        result = { error: error.message, deviceError: true };
      }
      if (result.cancelled || (job.cancelled && !result.images)) return { cancelled: true };
      if (result.deviceError && options.runtime === 'auto' && candidate.family !== 'cpu') {
        failedRuntimes.push(candidate.runtime);
        runtimes.markUnavailable(candidate);
        if (worker) stopWorker(worker);
        continue;
      }
      if (result.deviceError) result.error += ' 可在设置中改用自动模式或 CPU。';
      if (result.timing) result.timing.fallback_from = failedRuntimes;
      return result;
    }
  } catch (error) {
    if (job.cancelled) return { cancelled: true };
    throw error;
  } finally {
    activeGeneration = null;
    clearCancelMarker(job.cancelFile);
  }
}

ipcMain.on('rd:theme', (event, mode) => {
  checkSender(event);
  if (['system', 'light', 'dark'].includes(mode)) nativeTheme.themeSource = mode;
});
ipcMain.on('rd:language', (event, locale) => {
  checkSender(event);
  if (supported.includes(locale)) interfaceLanguage = locale;
});
ipcMain.handle('rd:runtime-info', event => {
  checkSender(event);
  return runtimes.getInstalled();
});
ipcMain.handle('rd:probe-runtimes', event => {
  checkSender(event);
  if (activeGeneration) throw new Error('请等待本次生成完成后再检测。');
  return runtimes.detect();
});
function modelWeightsPython() {
  if (!fs.existsSync(path.join(modelRoot, 'rdflow', 'pipeline.py'))) {
    throw new Error('请先运行 install_requirements_and_test_environment.cmd 安装官方推理源码和运行环境，然后重启工作台。');
  }
  const python = runtimes.weightsPython();
  if (!python) throw new Error('请先运行 install_requirements_and_test_environment.cmd 安装运行环境。');
  return python;
}

const weightsScript = path.join(backendRoot, 'runtime_device.py');
ipcMain.handle('rd:weights-status', async event => {
  checkSender(event);
  const python = modelWeightsPython();
  try {
    const { stdout } = await promisify(execFile)(python, ['-B', weightsScript, '--weights-status'], {
      cwd: modelRoot, windowsHide: true, timeout: 10000
    });
    return JSON.parse(stdout).ready === true;
  } catch {
    throw new Error('无法检查本地模型文件，请重启工作台后重试。');
  }
});

ipcMain.handle('rd:download-weights', async event => {
  checkSender(event);
  if (updater.installing()) throw new Error('工作台正在重启更新。');
  if (activeGeneration) throw new Error('请等待本次生成完成后再下载。');
  if (activeDownload) throw new Error('模型文件正在下载，请等待下载完成。');
  const python = modelWeightsPython();

  const child = spawn(python, ['-B', weightsScript, '--weights-progress'], {
    cwd: modelRoot, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HF_HOME: path.join(modelRoot, '.hf-cache'), HF_ENDPOINT: 'https://huggingface.co',
      HF_HUB_OFFLINE: '0', TRANSFORMERS_OFFLINE: '0', HF_HUB_DISABLE_IMPLICIT_TOKEN: '1',
      HF_HUB_DISABLE_PROGRESS_BARS: '1', PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
  });
  const download = { child, cancelled: false };
  activeDownload = download;
  let reason = 'download';
  let reused = false;
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
  createInterface({ input: child.stdout }).on('line', line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message?.reason) reason = message.reason;
    if (message?.reused === true) reused = true;
    if (!download.cancelled && ['model', 'encoder'].includes(message?.phase) && !event.sender.isDestroyed()) {
      event.sender.send('rd:weights-progress', message.phase);
    }
  });
  try {
    const code = await new Promise(resolve => {
      child.once('error', () => { reason = 'runtime'; });
      child.once('close', resolve);
    });
    if (download.cancelled) return { cancelled: true };
    if (code === 0) return { complete: true, reused };
    if (stderr.trim()) console.warn('Model download failed:', stderr.trim());
    const errors = {
      runtime: '运行环境无法下载模型，请重新安装运行环境后再试。',
      space: '磁盘空间不足，请释放空间后重试。',
      permission: '无法写入模型缓存，请检查目录权限后重试。',
      download: '模型下载失败，请检查网络和磁盘空间后重试。'
    };
    throw new Error(errors[reason] || errors.download);
  } finally {
    activeDownload = null;
  }
});
ipcMain.handle('rd:cancel-weights-download', event => {
  checkSender(event);
  if (!activeDownload) return;
  activeDownload.cancelled = true;
  terminateProcessTree(activeDownload.child);
});
ipcMain.handle('rd:generate', (event, options) => { checkSender(event); return generate(options); });
ipcMain.handle('rd:cancel', event => {
  checkSender(event);
  if (!activeGeneration) return false;
  fs.writeFileSync(activeGeneration.cancelFile, '');
  activeGeneration.cancelled = true;
  return true;
});

function decodePng(data) {
  if (typeof data !== 'string' || data.length > 6500000 ||
      !data.startsWith(pngPrefix + 'iVBORw0KGgo')) throw new Error('PNG 数据无效。');
  const png = Buffer.from(data.slice(pngPrefix.length), 'base64');
  if (png.length < 45 || png.readUInt32BE(8) !== 13 ||
      png.toString('ascii', 12, 16) !== 'IHDR') throw new Error('PNG 数据无效。');
  return png;
}

function pngChunk(type, data) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(data.length, 0);
  header.write(type, 4, 'ascii');
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(data, crc32(header.subarray(4))));
  return Buffer.concat([header, data, checksum]);
}

function* scaledRows(pixels, sourceSize, size) {
  const scale = size / sourceSize;
  const repeatedRow = Buffer.alloc(1 + size * 4);
  // PNG's Up filter represents an identical preceding row as zeros.
  repeatedRow[0] = 2;
  for (let y = 0; y < sourceSize; y++) {
    const row = Buffer.alloc(1 + size * 4);
    for (let x = 0; x < sourceSize; x++) {
      const sourceOffset = (y * sourceSize + x) * 4;
      const start = 1 + x * scale * 4;
      row.fill(pixels.subarray(sourceOffset, sourceOffset + 4), start, start + scale * 4);
    }
    yield row;
    for (let repeat = 1; repeat < scale; repeat++) yield repeatedRow;
  }
}

async function encodeScaledPng({ pixels, sourceSize, size }) {
  if (![16, 32, 64].includes(sourceSize) || ![512, 1024, 4096, 8192].includes(size) ||
      !(pixels instanceof Uint8Array) || pixels.length !== sourceSize * sourceSize * 4) {
    throw new Error('导出尺寸或像素数据无效。');
  }
  const compressed = [];
  await pipeline(
    Readable.from(scaledRows(pixels, sourceSize, size), { objectMode: false }),
    createDeflate(),
    new Writable({
      write(chunk, _encoding, done) {
        compressed.push(chunk);
        done();
      },
    }),
  );
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', Buffer.concat(compressed)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function generationChunk(png) {
  // IHDR ends at byte 33. Copy the original metadata chunk with its checksum.
  for (let offset = 33; offset + 12 <= png.length;) {
    const length = png.readUInt32BE(offset);
    const next = offset + length + 12;
    if (next > png.length) break;
    const type = png.toString('ascii', offset + 4, offset + 8);
    const data = png.subarray(offset + 8, next - 4);
    if (type === 'iTXt' && data.subarray(0, generationKeyword.length).equals(generationKeyword)) {
      return png.subarray(offset, next);
    }
    if (type === 'IEND') break;
    offset = next;
  }
  return null;
}

async function inspectPng(file) {
  const handle = await fs.promises.open(file, 'r');
  let bytes;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 4_800_000) throw new Error('请选择小于 4.8 MB 的 PNG。');
    bytes = await handle.readFile();
  } finally {
    await handle.close();
  }
  if (bytes.length < 33 || bytes.readUInt32BE(16) > 4096 || bytes.readUInt32BE(20) > 4096) {
    throw new Error('请选择宽高都不超过 4096 像素的 PNG。');
  }
  const png = pngPrefix + bytes.toString('base64');
  const chunk = generationChunk(decodePng(png));
  let parameters = null;
  if (chunk) {
    const header = 8 + generationKeyword.length;
    const end = chunk.length - 4;
    const languageEnd = chunk.indexOf(0, header + 2);
    const keywordEnd = languageEnd < 0 ? -1 : chunk.indexOf(0, languageEnd + 1);
    if (chunk[header] === 0 && chunk[header + 1] === 0 && keywordEnd >= 0 && keywordEnd < end) {
      try {
        const saved = JSON.parse(chunk.toString('utf8', keywordEnd + 1, end));
        parameters = validateOptions({ palette: null, ...saved, batch: 1 }, 8192);
      }
      catch { /* Invalid or unsupported metadata can still be viewed as an image. */ }
    }
  }
  return { name: path.basename(file), png, parameters };
}

registerHistoryFiles({ checkSender, outputFolder, getWindow: () => window, inspectPng, text });

ipcMain.handle('rd:save', async (event, name, png, originalPng) => {
  checkSender(event);
  if (typeof name !== 'string' || !/^rd-flow-[a-z0-9-]+\.png$/.test(name)) throw new Error('文件名无效。');
  const result = await dialog.showSaveDialog(window, {
    title: text('导出 PNG'), defaultPath: path.join(app.getPath('pictures'), name),
    filters: [{ name: text('PNG 图像'), extensions: ['png'] }]
  });
  if (result.canceled) return null;
  let bytes = png !== null && typeof png === 'object' ? await encodeScaledPng(png) : decodePng(png);
  if (originalPng !== undefined) {
    const metadata = generationChunk(decodePng(originalPng));
    if (!metadata) throw new Error('未找到原图中的生成参数。');
    bytes = Buffer.concat([bytes.subarray(0, 33), metadata, bytes.subarray(33)]);
  }
  const staged = path.join(path.dirname(result.filePath), '.rd-export-' + randomUUID() + '.tmp');
  const handle = await fs.promises.open(staged, 'wx');
  try {
    try { await handle.writeFile(bytes); }
    finally { await handle.close(); }
    await fs.promises.rename(staged, result.filePath);
  } finally {
    await fs.promises.rm(staged, { force: true });
  }
  return result.filePath;
});

app.whenReady().then(() => {
  if (probeFileArg) {
    // Probe with the same visible-window code path a real double-click uses.
    // A hidden BrowserWindow can suppress renderer initialization, which made
    // the probe report "界面加载超时" even when the workbench opened normally.
    // Keep the window off-screen so the check stays unobtrusive.
    window = new BrowserWindow({ width: 900, height: 700, autoHideMenuBar: true,
      x: -2000, y: -2000, focusable: false, skipTaskbar: true,
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true,
        sandbox: true, nodeIntegration: false } });
    const finish = result => {
      try { fs.writeFileSync(probeFileArg, JSON.stringify(result)); } catch {}
      app.quit();
    };
    const timeout = setTimeout(() => finish({ ok: false, error: '页面启动超时（可能未触发 did-finish-load）。' }), 20_000);
    window.webContents.once('did-finish-load', () => { clearTimeout(timeout); finish({ ok: true }); });
    window.webContents.once('did-fail-load', (_event, code, description) => {
      clearTimeout(timeout); finish({ ok: false, error: description || String(code) });
    });
    window.webContents.on('render-process-gone', (_event, details) => {
      clearTimeout(timeout); finish({ ok: false, error: '渲染进程退出：' + (details?.reason || 'unknown') });
    });
    window.loadFile(entry);
    return;
  }
  window = new BrowserWindow({
    width: 1140, height: 820, minWidth: 580, minHeight: 500, autoHideMenuBar: true,
    icon: path.join(appRoot, 'assets', 'icons', 'rd-icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true,
      sandbox: true, nodeIntegration: false }
  });
  window.removeMenu();
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.loadFile(entry);
  updater.start();
});
app.on('before-quit', () => {
  if (activeDownload) terminateProcessTree(activeDownload.child);
  if (activeGeneration) clearCancelMarker(activeGeneration.cancelFile);
  if (worker) stopWorker(worker);
});
app.on('window-all-closed', () => app.quit());
