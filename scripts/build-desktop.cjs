// Assemble a Windows Electron distribution from the locally installed runtime.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const source = path.dirname(__dirname);
const runtime = path.join(path.dirname(require.resolve('electron/package.json')), 'dist');
const output = path.join(source, 'desktop');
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
for (const file of fs.readdirSync(runtime)) {
  if (file === 'version' || file === 'electron.exe') continue;
  fs.cpSync(path.join(runtime, file), path.join(output, file), {recursive:true, force:!sameRuntime});
}
const icon = fs.readFileSync(iconFile);
const iconHash = createHash('sha256').update(icon).digest('hex');
const previous = fs.existsSync(appManifest) ? JSON.parse(fs.readFileSync(appManifest, 'utf8')) : {};
if (!sameRuntime || !fs.existsSync(executable) || previous.rdIconHash !== iconHash) {
  buildExecutable(icon);
}
for (const item of ['src', 'backend', 'updater/apply-update.ps1', 'assets/icons/rd-icon.png', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'docs/rd-flow-mit.txt']) {
  const destination = path.join(app, item);
  fs.mkdirSync(path.dirname(destination), {recursive:true});
  fs.cpSync(path.join(source,item), destination, {recursive:true});
}
fs.copyFileSync(path.join(source, 'LICENSE'), path.join(output, 'WORKBENCH-LICENSE.txt'));
for (const item of [
  'Install RD Flow Runtime.cmd', 'scripts/install-runtime.ps1', 'README.md', 'README.zh-CN.md',
  'THIRD_PARTY_NOTICES.md', 'docs/rd-flow-mit.txt', 'docs/windows-runtime.md'
]) {
  const destination = path.join(output, item);
  fs.mkdirSync(path.dirname(destination), {recursive:true});
  fs.copyFileSync(path.join(source, item), destination);
}
const icons = path.join('node_modules','lucide');
const umd = path.join(icons,'dist','umd');
const lucideRoot = path.dirname(require.resolve('lucide/package.json'));
fs.mkdirSync(path.join(app,umd), {recursive:true});
fs.copyFileSync(path.join(lucideRoot,'dist','umd','lucide.min.js'), path.join(app,umd,'lucide.min.js'));
fs.copyFileSync(path.join(lucideRoot,'LICENSE'), path.join(app,icons,'LICENSE'));
const {name,version,productName,main} = require('../package.json');
if (!sameRuntime) fs.copyFileSync(path.join(runtime, 'version'), versionFile);
fs.writeFileSync(appManifest, JSON.stringify({name,version,productName,main,rdIconHash:iconHash},null,2));
console.log(executable);
