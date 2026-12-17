const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');

const audioExtensions = new Set(['.wav', '.flac', '.mp3', '.m4a', '.ogg', '.opus', '.aiff', '.aif']);
const kinds = new Set(['voices', 'effects']);

function key(relative) {
  return relative.replaceAll('\\', '/').toLowerCase();
}

function checkedName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 90 || /[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(name) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) {
    throw new Error('Enter a valid Windows file name of up to 90 characters.');
  }
  return name;
}

async function scan(kind, root, preferred = []) {
  const favorites = new Set(preferred.map(key));
  const records = [];
  async function list(folder) {
    let children;
    try {
      children = await fs.readdir(folder, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    for (const child of children) {
      const file = path.join(folder, child.name);
      if (child.isDirectory() && !child.isSymbolicLink()) await list(file);
      if (!child.isFile() || !audioExtensions.has(path.extname(child.name).toLowerCase())) continue;
      const relative = path.relative(root, file);
      const id = createHash('sha256').update(kind + ':' + path.resolve(file).toLowerCase()).digest('hex').slice(0, 24);
      records.push({ id, kind, file, name: child.name, relative,
        preferred: kind === 'voices' && favorites.has(key(relative)), url: 'speaker-audio://asset/' + id });
    }
  }
  await list(root);
  return records.sort((a, b) => a.relative.localeCompare(b.relative, undefined, { numeric: true, sensitivity: 'base' }));
}

function renamedFile(file, newName) {
  const ext = path.extname(file);
  const name = checkedName(newName);
  const stem = name.toLowerCase().endsWith(ext.toLowerCase()) ? name.slice(0, -ext.length) : name;
  return path.join(path.dirname(file), checkedName(stem) + ext);
}

module.exports = { audioExtensions, kinds, key, checkedName, scan, renamedFile };
