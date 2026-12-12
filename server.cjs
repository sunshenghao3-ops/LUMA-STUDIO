const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const root = __dirname;
const noOpen = process.argv.includes('--no-open');
const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
};

function requestedFile(requestUrl) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(requestUrl, 'http://127.0.0.1').pathname);
  } catch {
    return null;
  }
  if (pathname === '/') pathname = '/index.html';
  const resolved = path.resolve(root, `.${pathname}`);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) return null;
  return resolved;
}

function createServer() {
  return http.createServer((request, response) => {
    const filePath = requestedFile(request.url);
    if (!filePath) {
      response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Invalid request');
      return;
    }

    fs.stat(filePath, (statError, stat) => {
      const finalPath = !statError && stat.isFile() ? filePath : path.join(root, 'index.html');
      fs.readFile(finalPath, (readError, content) => {
        if (readError) {
          response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          response.end('File not found');
          return;
        }
        response.writeHead(200, {
          'Content-Type': mimeTypes[path.extname(finalPath).toLowerCase()] || 'application/octet-stream',
          'Cache-Control': 'no-cache',
          'X-Content-Type-Options': 'nosniff',
        });
        response.end(content);
      });
    });
  });
}

function openBrowser(url) {
  const child = spawn('explorer.exe', [url], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
}

function listen(port) {
  const server = createServer();
  server.once('error', error => {
    if (error.code === 'EADDRINUSE' && port < 5199) {
      listen(port + 1);
      return;
    }
    console.error(`Server error: ${error.message}`);
    process.exitCode = 1;
  });
  server.listen(port, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${port}/`;
    console.log('');
    console.log(`LUMA STUDIO 15.0 is running at ${url}`);
    console.log('Keep this window open. Close it to stop the project.');
    console.log('');
    if (!noOpen) openBrowser(url);
  });
}

listen(5174);
