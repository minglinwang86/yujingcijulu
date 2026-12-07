import { createReadStream } from 'node:fs';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import type { Connect, Plugin } from 'vite';

const nearby = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const assetRoots: Record<string, string[]> = {
  courses: [nearby('../assets-built/courses/')],
  grammar: [nearby('../assets-built/grammar/')],
  wordbooks: [nearby('../assets-built/wordbooks/')],
  phrases: [nearby('../assets-built/phrases/')],
  audio: [nearby('../assets-built/audio/'), nearby('../../app/audio/')],
};
const mediaTypes: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
};

async function findAsset(roots: string[], parts: string[]) {
  for (const root of roots) {
    try {
      const actualRoot = await realpath(root);
      const file = await realpath(resolve(actualRoot, ...parts));
      const withinRoot = relative(actualRoot, file);
      if (isAbsolute(withinRoot) || withinRoot === '..' || withinRoot.startsWith('..' + sep)) continue;
      const info = await stat(file);
      if (info.isFile()) return { file, size: info.size };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
    }
  }
  return null;
}

function byteRange(header: string, size: number): { start: number; end: number } | null {
  const parsed = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!parsed || (!parsed[1] && !parsed[2]) || size === 0) return null;
  const start = parsed[1] ? Number(parsed[1]) : Math.max(0, size - Number(parsed[2]));
  const end = parsed[1] && parsed[2] ? Math.min(Number(parsed[2]), size - 1) : size - 1;
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start <= end ? { start, end } : null;
}

function sendFile(req: IncomingMessage, res: ServerResponse, file: string, size: number): void {
  res.setHeader('Content-Type', mediaTypes[extname(file).toLowerCase()] ?? 'application/octet-stream');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'no-cache');
  const range = req.headers.range;
  const slice = range === undefined ? undefined : byteRange(range, size);
  if (slice === null) {
    res.setHeader('Content-Range', `bytes */${size}`);
    res.statusCode = 416;
    res.end();
    return;
  }
  if (slice) {
    res.statusCode = 206;
    res.setHeader('Content-Range', `bytes ${slice.start}-${slice.end}/${size}`);
  }
  res.setHeader('Content-Length', slice ? slice.end - slice.start + 1 : size);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = createReadStream(file, slice);
  stream.on('error', (error) => res.destroy(error));
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

const serveStudyAssets: Connect.NextHandleFunction = (req, res, next) => {
  const matched = /^\/(courses|grammar|wordbooks|phrases|audio)(?:\/(.*))?$/.exec((req.url ?? '').split('?')[0] ?? '');
  if (!matched || (req.method !== 'GET' && req.method !== 'HEAD')) return next();
  const roots = assetRoots[matched[1]!]!;
  let parts: string[];
  try {
    parts = (matched[2] ?? '').split('/').map(decodeURIComponent);
  } catch {
    res.statusCode = 400;
    return void res.end('Invalid asset path');
  }
  if (parts.some((part) => !part || part === '.' || part === '..' || /[\\/:\u0000-\u001f]/u.test(part))) {
    res.statusCode = 404;
    return void res.end('Asset not found');
  }
  void findAsset(roots, parts).then((asset) => {
    if (asset) return sendFile(req, res, asset.file, asset.size);
    res.statusCode = 404;
    res.end('Asset not found');
  }).catch(next);
};

const studyAssets: Plugin = {
  name: 'study-assets',
  async generateBundle() {
    const root = assetRoots.phrases![0]!;
    const entries = await readdir(root, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && extname(entry.name) === '.json') {
        const path = resolve(root, entry.name);
        this.addWatchFile(path);
        this.emitFile({ type: 'asset', fileName: `phrases/${entry.name}`, source: await readFile(path) });
      }
    }
  },
  configureServer(server) {
    server.middlewares.use(serveStudyAssets);
  },
  configurePreviewServer(server) {
    server.middlewares.use(serveStudyAssets);
  },
};

export default defineConfig({ base: './', plugins: [studyAssets] });
