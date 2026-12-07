const { constants, promises: fs } = require('node:fs');
const path = require('node:path');
const { dialog, ipcMain, shell } = require('electron');

const isHistoryName = name => typeof name === 'string' && /^rd-flow-[a-z0-9-]+\.png$/.test(name);

async function readFolder(folder) {
  try {
    return (await fs.readdir(folder, { withFileTypes: true })).filter(entry => entry.isFile() && isHistoryName(entry.name));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function isFile(file) {
  try { return (await fs.lstat(file)).isFile(); }
  catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

// Use an exclusive copy so moves also work across drives and never replace an existing PNG.
async function transfer(source, folder, { move, allowRename }) {
  const name = path.basename(source, '.png');
  for (let number = 1; ; number++) {
    const target = path.join(folder, name + (number === 1 ? '' : '-copy-' + number) + '.png');
    try {
      await fs.copyFile(source, target, constants.COPYFILE_EXCL);
    } catch (error) {
      if (error.code === 'EEXIST' && allowRename) continue;
      if (error.code === 'EEXIST') throw new Error('目标文件夹已有同名图片。');
      throw error;
    }
    if (move) {
      try { await fs.unlink(source); }
      catch (error) {
        await fs.unlink(target).catch(() => {});
        throw error;
      }
    }
    return;
  }
}

function fileError(error) {
  if (error.code === 'ENOENT') return '找不到原文件。';
  if (error.code === 'EACCES' || error.code === 'EPERM') return '无法访问文件，请检查权限或关闭正在使用它的程序。';
  if (error.code === 'ENOSPC') return '目标磁盘空间不足。';
  return error.code ? '文件操作失败（' + error.code + '）。' : error.message;
}

function registerHistoryFiles({ checkSender, outputFolder, getWindow, inspectPng, text }) {
  const favoritesFolder = path.join(outputFolder, 'favorites');
  let changing = false;

  async function locate(name) {
    const protectedFile = path.join(favoritesFolder, name);
    if (await isFile(protectedFile)) return { file: protectedFile, favorite: true };
    const file = path.join(outputFolder, name);
    if (await isFile(file)) return { file, favorite: false };
    throw new Error('找不到原文件。');
  }

  ipcMain.handle('rd:recent', async event => {
    checkSender(event);
    const [ordinary, favorites] = await Promise.all([readFolder(outputFolder), readFolder(favoritesFolder)]);
    const items = new Map(ordinary.map(entry => [entry.name, { name: entry.name, favorite: false }]));
    for (const { name } of favorites) items.set(name, { name, favorite: true });
    return [...items.keys()].sort().reverse().map(name => items.get(name));
  });
  ipcMain.handle('rd:inspect-png', async (event, name) => {
    checkSender(event);
    if (!isHistoryName(name)) throw new Error('文件名无效。');
    return inspectPng((await locate(name)).file);
  });
  ipcMain.handle('rd:open-output', async (event, favorites) => {
    checkSender(event);
    const folder = favorites === true ? favoritesFolder : outputFolder;
    await fs.mkdir(folder, { recursive: true });
    const error = await shell.openPath(folder);
    if (error) throw new Error(error);
  });

  ipcMain.handle('rd:history-action', async (event, { action, names, confirm } = {}) => {
    checkSender(event);
    if (!['favorite', 'unfavorite', 'trash', 'copy', 'move'].includes(action) ||
        !Array.isArray(names) || !names.length || !names.every(isHistoryName)) {
      throw new Error('无效的图库操作。');
    }
    if (changing) throw new Error('另一个图库操作正在进行。');
    changing = true;
    try {
      const result = { changed: [], protected: 0, failed: [], canceled: false };
      const candidates = [];
      for (const name of new Set(names)) {
        try {
          const source = await locate(name);
          if (source.favorite && (action === 'trash' || action === 'move')) result.protected++;
          else if ((action !== 'favorite' || !source.favorite) && (action !== 'unfavorite' || source.favorite)) {
            candidates.push({ name, ...source });
          }
        } catch (error) {
          result.failed.push({ name, reason: fileError(error) });
        }
      }
      if (!candidates.length) return result;
      let destination;
      if (action === 'copy' || action === 'move') {
        const chosen = await dialog.showOpenDialog(getWindow(), {
          title: text(action === 'copy' ? '选择另存位置' : '选择移动位置'),
          properties: ['openDirectory', 'createDirectory']
        });
        if (chosen.canceled || !chosen.filePaths.length) return { ...result, canceled: true };
        destination = await fs.realpath(chosen.filePaths[0]);
        const managed = await Promise.all([outputFolder, favoritesFolder].map(folder =>
          fs.realpath(folder).catch(error => {
            if (error.code === 'ENOENT') return null;
            throw error;
          })));
        if (managed.some(folder => folder && path.relative(folder, destination) === '')) {
          throw new Error(action === 'move' ? '请选择其他文件夹，或使用「移入收藏夹」。' : '请选择图库以外的文件夹作为另存位置。');
        }
      } else if (action === 'favorite' || action === 'unfavorite') {
        destination = action === 'favorite' ? favoritesFolder : outputFolder;
        await fs.mkdir(destination, { recursive: true });
      } else if (confirm === true || candidates.length > 1) {
        const answer = await dialog.showMessageBox(getWindow(), {
          type: 'question', title: text('删除所选图片'), message: text('将 {n} 张图片移至回收站？', { n: candidates.length }),
          buttons: [text('取消'), text('移至回收站')], defaultId: 0, cancelId: 0
        });
        if (answer.response !== 1) return { ...result, canceled: true };
      }
      for (const { name, file } of candidates) {
        try {
          if (action === 'trash') await shell.trashItem(file);
          else await transfer(file, destination, {
            move: action !== 'copy',
            allowRename: action === 'copy' || action === 'move'
          });
          result.changed.push(name);
        } catch (error) {
          result.failed.push({ name, reason: fileError(error) });
        }
      }
      return result;
    } finally {
      changing = false;
    }
  });
}

module.exports = { registerHistoryFiles };
