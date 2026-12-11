// Assemble a Windows Electron distribution from the locally installed runtime.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const source = path.dirname(__dirname);
const output = path.join(source, 'desktop');
const expectedElectronVersion = require('../package.json').dependencies.electron;
let runtime;
try {
  runtime = path.join(path.dirname(require.resolve('electron/package.json')), 'dist');
} catch (error) {
  const bundledVersion = path.join(output, 'version');
  const bundledExecutable = path.join(output, 'RD Flow 64 Workbench.exe');
  if (!fs.existsSync(bundledVersion) || !fs.existsSync(bundledExecutable) ||
      fs.readFileSync(bundledVersion, 'utf8').trim() !== expectedElectronVersion) {
    throw new Error('Install the Node.js dependencies, or provide the matching Electron runtime in desktop/.', {cause:error});
  }
  runtime = output;
}
const reusingBundledRuntime = path.resolve(runtime) === path.resolve(output);
const app = path.join(output, 'resources', 'app');
const executable = path.join(output, 'RD Flow 64 Workbench.exe');
const iconFile = path.join(source, 'assets', 'icons', 'rd-icon.ico');
const appManifest = path.join(app, 'package.json');

function buildExecutable(icon) {
  const { NtExecutable, NtExecutableResource, Data, Resource } = require('resedit');
  const exe = NtExecutable.from(fs.readFileSync(path.join(runtime, 'electron.exe')), {ignoreCert:true});
  const resources = NtExecutableResource.from(exe);
  const groups = Resource.IconGroupEntry.fromEntries(resources.entries);
  if (!groups.length) throw new Error('The Electron executable has no icon resource.');
  const images = Data.IconFile.from(icon).icons.map(item => item.data);
  for (const {id,lang} of groups) {
    Resource.IconGroupEntry.replaceIconsForResource(resources.entries, id, lang, images);
  }
  resources.outputResource(exe);
  const staged = executable + '.' + process.pid + '.tmp';
  try {
    fs.writeFileSync(staged, Buffer.from(exe.generate()));
    fs.renameSync(staged, executable);
  } finally {
    if (fs.existsSync(staged)) fs.unlinkSync(staged);
  }
}

fs.mkdirSync(app, {recursive:true});
const versionFile = path.join(output, 'version');
const sameRuntime = fs.existsSync(versionFile) &&
  fs.readFileSync(versionFile, 'utf8') === fs.readFileSync(path.join(runtime, 'version'), 'utf8');
if (!reusingBundledRuntime) {
  for (const file of fs.readdirSync(runtime)) {
    if (file === 'version' || file === 'electron.exe') continue;
    fs.cpSync(path.join(runtime, file), path.join(output, file), {recursive:true, force:!sameRuntime});
  }
}
const icon = fs.readFileSync(iconFile);
const iconHash = createHash('sha256').update(icon).digest('hex');
const previous = fs.existsSync(appManifest) ? JSON.parse(fs.readFileSync(appManifest, 'utf8')) : {};
// A bundled runtime is an already branded executable. Preserve it when its
// historical manifest predates the icon hash instead of requiring resedit.
if (reusingBundledRuntime && fs.existsSync(executable) && !previous.rdIconHash) previous.rdIconHash = iconHash;
if (!sameRuntime || !fs.existsSync(executable) || previous.rdIconHash !== iconHash) {
  buildExecutable(icon);
}
for (const item of ['src', 'backend', 'updater/apply-update.ps1', 'assets/icons/rd-icon.png', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'docs/rd-flow-mit.txt']) {
  const destination = path.join(app, item);
  fs.mkdirSync(path.dirname(destination), {recursive:true});
  fs.cpSync(path.join(source,item), destination, {recursive:true});
}
// The launcher resolves the standalone service at resources/app/backend/web_server.py.
// A previous deployment nested it under resources/resources/app/backend, which made
// both WebView2 and WebUI fail with "找不到独立本机服务程序". Fail the build loudly
// rather than shipping a package without it.
const packagedService = path.join(app, 'backend', 'web_server.py');
if (!fs.existsSync(packagedService)) {
  throw new Error('Packaged backend/web_server.py is missing; the frontend launchers cannot start.');
}
fs.copyFileSync(path.join(source, 'LICENSE'), path.join(output, 'WORKBENCH-LICENSE.txt'));
for (const item of [
  'install_requirements_and_test_environment.cmd', 'scripts/install-runtime.ps1', 'README.md', 'README.zh-CN.md',
  'THIRD_PARTY_NOTICES.md', 'docs/rd-flow-mit.txt', 'docs/windows-runtime.md'
]) {
  const destination = path.join(output, item);
  fs.mkdirSync(path.dirname(destination), {recursive:true});
  fs.copyFileSync(path.join(source, item), destination);
}
const launcherStage = path.join(output, '.launcher-stage');
const launcherBuild = spawnSync('dotnet', ['publish', path.join(source, 'launchers', 'WindowsLauncher.csproj'),
  '--configuration', 'Release', '--output', launcherStage, '-p:RestoreIgnoreFailedSources=true'],
  { cwd: source, stdio: 'inherit', windowsHide: true });
if (launcherBuild.error) throw launcherBuild.error;
if (launcherBuild.status !== 0) throw new Error('Failed to build the Windows frontend launchers.');
const launcherExecutable = path.join(launcherStage, 'RD Flow 64 Launcher.exe');
fs.copyFileSync(launcherExecutable, path.join(output, 'RD Flow 64 Launcher.exe'));
const frameworkRoots = [process.env.WINDIR || 'C:\\Windows'];
const csharpCompiler = frameworkRoots.flatMap(root => [
  path.join(root, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
  path.join(root, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe')
]).find(file => fs.existsSync(file));
if (!csharpCompiler) throw new Error('The .NET Framework C# compiler is required to build the small WebView2 and WebUI launch stubs.');
for (const [name, define] of [['RD Flow 64 WebView2.exe', 'RD_FLOW_WEBVIEW2'], ['RD Flow 64 WebUI.exe', 'RD_FLOW_WEBUI']]) {
  const staged = path.join(launcherStage, name);
  const stubBuild = spawnSync(csharpCompiler, ['/nologo', '/target:winexe', '/reference:System.Windows.Forms.dll',
    '/define:' + define, '/win32icon:' + iconFile, '/out:' + staged,
    path.join(source, 'launchers', 'ModeStub.cs')], { cwd: source, stdio: 'inherit', windowsHide: true });
  if (stubBuild.error) throw stubBuild.error;
  if (stubBuild.status !== 0) throw new Error('Failed to build ' + name + '.');
  fs.copyFileSync(staged, path.join(output, name));
}
fs.copyFileSync(iconFile, path.join(output, 'rd-icon.ico'));
for (const item of ['WebView2Loader.dll', 'WebView2-LICENSE.txt', 'WebView2-NOTICE.txt']) {
  fs.copyFileSync(path.join(source, 'launchers', 'vendor', item), path.join(output, item));
}
fs.rmSync(launcherStage, {recursive:true, force:true});
fs.rmSync(path.join(output, 'Install RD Flow Runtime.cmd'), {force:true});
// Compatibility results belong to the machine that ran setup and must never
// be copied into another user's portable package.
fs.rmSync(path.join(output, 'frontend-support.json'), {force:true});
const icons = path.join('node_modules','lucide');
const umd = path.join(icons,'dist','umd');
let lucideRoot;
try { lucideRoot = path.dirname(require.resolve('lucide/package.json')); }
catch {
  const bundledIcons = path.join(app,umd,'lucide.min.js');
  const bundledLicense = path.join(app,icons,'LICENSE');
  if (!fs.existsSync(bundledIcons) || !fs.existsSync(bundledLicense)) {
    throw new Error('Install the Node.js dependencies or provide the packaged Lucide files in desktop/.');
  }
}
if (lucideRoot) {
  fs.mkdirSync(path.join(app,umd), {recursive:true});
  fs.copyFileSync(path.join(lucideRoot,'dist','umd','lucide.min.js'), path.join(app,umd,'lucide.min.js'));
  fs.copyFileSync(path.join(lucideRoot,'LICENSE'), path.join(app,icons,'LICENSE'));
}
const {name,version,productName,main} = require('../package.json');
if (!sameRuntime) fs.copyFileSync(path.join(runtime, 'version'), versionFile);
fs.writeFileSync(appManifest, JSON.stringify({name,version,productName,main,rdIconHash:iconHash},null,2));
console.log(executable);
