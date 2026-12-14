import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createLiveHandler, handleReplay, send } from './dashboard.mjs';

const live = createLiveHandler(process.env.T04_STORAGE === 'github' ? 'github' : 'local');
const publicFiles = new Map([
  ['/', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
]);
const server = createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname === '/api/live' || pathname === '/api/live/refresh') return await live(req, res);
    if (pathname === '/api/replay') return await handleReplay(req, res);
    const asset = publicFiles.get(pathname);
    if (req.method === 'GET' && asset) {
      const [file, mime] = asset;
      return send(res, 200, mime, await readFile(new URL(`./public/${file}`, import.meta.url)));
    }
    return send(res, 404, 'text/plain', '페이지를 찾을 수 없습니다.');
  } catch (error) {
    console.error(error);
    return send(res, 500, 'text/plain', '서버 요청을 처리하지 못했습니다.');
  }
});

const port = Number(process.env.PORT || 3000);
server.listen(port, process.env.T04_HOST || '127.0.0.1', () => {
  console.log(`서울 기온 모니터 · http://localhost:${server.address().port}`);
});
