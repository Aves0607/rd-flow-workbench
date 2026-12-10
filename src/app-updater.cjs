const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createWriteStream } = require('node:fs');
const { createHash } = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { setTimeout: delay } = require('node:timers/promises');

const repo = 'Aves0607/rd-flow-workbench';
const releasesUrl = 'https://github.com/' + repo + '/releases';
const exeName = 'RD Flow 64 Workbench.exe';
const githubHosts = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const checkInterval = 6 * 60 * 60 * 1000;

function versionParts(tag) {
  if (typeof tag !== 'string' || !/^v?\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(tag)) return null;
  return tag.replace(/^v/, '').split('.').map(Number);
}

function isNewer(tag, current) {
  const next = versionParts(tag);
  const installed = versionParts(current);
  if (!next || !installed) return false;
  const index = next.findIndex((value, part) => value !== installed[part]);
  return index !== -1 && next[index] > installed[index];
}

function validAsset(tag, asset) {
  if (!versionParts(tag) || !asset) return false;
  const name = 'RD-Flow-Workbench-' + tag.replace(/^v/, '') + '-Windows-x64.zip';
  return asset.name === name && asset.state === 'uploaded' &&
    Number.isSafeInteger(asset.size) && asset.size > 0 &&
    /^sha256:[a-f0-9]{64}$/i.test(asset.digest) &&
    asset.browser_download_url === releasesUrl + '/download/' + tag + '/' + name;
}

function openDownload(net, url, signal) {
  return new Promise((resolve, reject) => {
    const request = net.request({url, credentials:'omit', redirect:'manual'});
    const abort = () => {
      reject(signal.reason);
      request.abort();
    };
    request.on('redirect', (_status, _method, location) => {
      // Electron's Fetch response can omit its final URL. Check each hop before following it.
      const target = URL.canParse(location) ? new URL(location) : null;
      if (target?.protocol === 'https:' && githubHosts.has(target.hostname) && !target.port) {
        request.followRedirect();
      } else {
        reject(new Error('Invalid update redirect'));
        request.abort();
      }
    });
    request.once('response', resolve);
    request.once('error', reject);
    request.once('abort', () => reject(new Error('Update download was aborted')));
    request.once('close', () => signal.removeEventListener('abort', abort));
    signal.addEventListener('abort', abort, {once:true});
    request.end();
  });
}

function registerAppUpdater({ app, ipcMain, net, shell, checkSender, send, isBusy }) {
  const currentVersion = app.getVersion();
  const installDir = path.dirname(process.execPath);
  const supported = process.platform === 'win32' && process.arch === 'x64' && app.isPackaged &&
    path.basename(process.execPath).toLowerCase() === exeName.toLowerCase() &&
    path.relative(installDir, app.getAppPath()).toLowerCase() === path.join('resources', 'app');
  const key = createHash('sha256').update(installDir.toLowerCase()).digest('hex').slice(0, 20);
  const storage = path.join(app.getPath('userData'), 'workbench-updates');
  const cache = path.join(storage, key);
  const preferences = path.join(storage, 'preferences.json');
  const pendingFile = path.join(cache, 'pending.json');
  const resultFile = path.join(cache, 'install-result.json');
  const archive = path.join(cache, 'update.zip');
  const partial = path.join(cache, 'update.part');
  let autoCheck = true;
  let state = supported ? 'idle' : 'unsupported';
  let notice = null;
  let release = null;
  let downloaded = 0;
  let lastCheck = 0;
  let checking;
  let installing = false;
  let timer;

  function snapshot() {
    return {
      state, notice, autoCheck, currentVersion, downloaded,
      version: release?.tag ?? null, notes: release?.notes ?? '',
      size: release?.asset.size ?? 0, lastCheck
    };
  }

  function setState(next, message = null) {
    state = next;
    notice = message;
    send(snapshot());
  }

  async function readJson(file) {
    try { return JSON.parse(await fs.readFile(file, 'utf8')); }
    catch { return null; }
  }

  async function discardDownload() {
    await Promise.all([pendingFile, archive, partial].map(file => fs.rm(file, {force:true})));
  }

  async function initialize() {
    autoCheck = (await readJson(preferences))?.autoCheck !== false;
    if (!supported) return;
    const pending = await readJson(pendingFile);
    const cached = await fs.stat(archive).catch(() => null);
    const result = await readJson(resultFile);
    if (pending && isNewer(pending.tag, currentVersion) && validAsset(pending.tag, pending.asset) &&
        cached?.isFile() && cached.size === pending.asset.size) {
      release = pending;
      downloaded = cached.size;
      setState('ready', result?.failed ? 'installError' : null);
    } else {
      await discardDownload().catch(() => {});
      if (result?.failed) setState('idle', 'installError');
    }
    await fs.rm(resultFile, {force:true}).catch(() => {});
    await fs.rm(partial, {force:true}).catch(() => {});
  }

  const ready = initialize().catch(() => setState('error', 'checkError'));

  function check() {
    if (checking) return checking;
    if (['unsupported', 'ready', 'downloading', 'installing'].includes(state)) return;
    if (!net.isOnline()) {
      setState(release ? 'available' : 'offline', 'offline');
      return;
    }
    lastCheck = Date.now();
    setState('checking');
    checking = (async () => {
      try {
        const response = await net.fetch('https://api.github.com/repos/' + repo + '/releases/latest', {
          headers: {Accept:'application/vnd.github+json'},
          credentials: 'omit',
          signal: AbortSignal.timeout(12000)
        });
        if (!response.ok) throw new Error('GitHub returned ' + response.status);
        const latest = await response.json();
        if (latest.draft || latest.prerelease || !versionParts(latest.tag_name)) throw new Error('Invalid release');
        if (!isNewer(latest.tag_name, currentVersion)) {
          release = null;
          setState('current');
          return;
        }
        const asset = latest.assets?.find(item => validAsset(latest.tag_name, item));
        if (!asset) {
          release = null;
          setState('error', 'noPackage');
          return;
        }
        release = {tag:latest.tag_name, asset, notes:String(latest.body ?? '').slice(0, 20000)};
        setState('available');
      } catch {
        const online = net.isOnline();
        setState(release ? 'available' : online ? 'error' : 'offline', online ? 'checkError' : 'offline');
      } finally { checking = null; }
    })();
    return checking;
  }

  async function download() {
    if (state !== 'available' || !release) return;
    if (!net.isOnline()) {
      setState('available', 'offline');
      return;
    }
    const {asset} = release;
    downloaded = 0;
    setState('downloading');
    let response;
    try {
      await fs.mkdir(cache, {recursive:true});
      await discardDownload();
      const signal = AbortSignal.timeout(30 * 60 * 1000);
      response = await openDownload(net, asset.browser_download_url, signal);
      if (response.statusCode !== 200) {
        throw new Error('Invalid update download');
      }
      const digest = createHash('sha256');
      let lastProgress = 0;
      await pipeline(response, new Transform({
        transform(chunk, _encoding, done) {
          downloaded += chunk.length;
          if (downloaded > asset.size) return done(new Error('Update exceeds declared size'));
          digest.update(chunk);
          if (Date.now() - lastProgress >= 150) {
            lastProgress = Date.now();
            send(snapshot());
          }
          done(null, chunk);
        }
      }), createWriteStream(partial, {flags:'wx'}), {signal});
      if (downloaded !== asset.size || 'sha256:' + digest.digest('hex') !== asset.digest.toLowerCase()) {
        await discardDownload();
        setState('available', 'badDownload');
        return;
      }
      await fs.rename(partial, archive);
      await fs.writeFile(pendingFile, JSON.stringify(release), {flag:'wx'});
      setState('ready');
    } catch {
      response?.destroy();
      await discardDownload().catch(() => {});
      setState('available', net.isOnline() ? 'downloadError' : 'offline');
    }
  }

  async function install() {
    if (state !== 'ready' || installing || !release) return;
    if (isBusy()) {
      setState('ready', 'busy');
      return;
    }
    installing = true;
    setState('installing');
    try {
      const helper = path.join(cache, 'apply-update.ps1');
      const installerReady = path.join(cache, 'installer-ready');
      await fs.copyFile(path.join(app.getAppPath(), 'updater', 'apply-update.ps1'), helper);
      await fs.rm(installerReady, {force:true});
      const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const log = await fs.open(path.join(cache, 'installer.log'), 'w');
      try {
        // Windows PowerShell can exit without running -File under DETACHED_PROCESS.
        const child = spawn(powershell, [
          '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper,
          '-InstallDir', installDir, '-Archive', archive, '-ResultFile', resultFile,
          '-ReadyFile', installerReady,
          '-ExpectedHash', release.asset.digest.slice(7), '-ExpectedVersion', release.tag.replace(/^v/, ''),
          '-ParentId', String(process.pid)
        ], {cwd:cache, windowsHide:true, stdio:['ignore', log.fd, log.fd]});
        await new Promise((resolve, reject) => {
          child.once('spawn', resolve);
          child.once('error', reject);
        });
        const deadline = Date.now() + 15000;
        while (!(await fs.stat(installerReady).catch(() => null))) {
          if (child.exitCode !== null || child.signalCode !== null) {
            throw new Error('The update installer exited during startup: ' + (child.exitCode ?? child.signalCode));
          }
          if (Date.now() >= deadline) {
            child.kill();
            throw new Error('The update installer did not start');
          }
          await delay(150);
        }
        child.unref();
      } finally { await log.close().catch(() => {}); }
      app.quit();
    } catch (error) {
      await fs.appendFile(path.join(cache, 'installer.log'), '\nInstaller launch: ' + (error.message ?? error) + '\n').catch(() => {});
      installing = false;
      setState('ready', 'installError');
    }
  }

  function handle(channel, action) {
    ipcMain.handle('rd:update-' + channel, async (event, arg) => {
      checkSender(event);
      await ready;
      await action(arg);
      return snapshot();
    });
  }
  handle('status', () => {});
  handle('check', check);
  handle('download', download);
  handle('install', install);
  handle('releases', () => shell.openExternal(releasesUrl));
  handle('preferences', async value => {
    if (typeof value !== 'boolean') return;
    await fs.mkdir(storage, {recursive:true});
    await fs.writeFile(preferences, JSON.stringify({autoCheck:value}));
    autoCheck = value;
    send(snapshot());
    if (autoCheck && !lastCheck) void check();
  });

  function start() {
    if (!supported || timer) return;
    let wasOnline;
    const tick = () => {
      const online = net.isOnline();
      if (autoCheck && online && (!wasOnline || Date.now() - lastCheck >= checkInterval)) void check();
      if (autoCheck && !online && state === 'idle' && !notice) setState('offline');
      wasOnline = online;
    };
    void ready.then(tick);
    timer = setInterval(tick, 15000);
    timer.unref();
  }
  return {start, installing: () => installing};
}

module.exports = { registerAppUpdater };
