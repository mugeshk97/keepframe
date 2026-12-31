'use strict';
const fs = require('fs');
const { Readable } = require('stream');

/** Serve a file with byte ranges, which video seeking needs. */
async function serveFile(file, type, request) {
  const { size } = await fs.promises.stat(file);
  const headers = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'max-age=31536000, immutable' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') || '');
  let start = 0, end = size - 1, status = 200;
  if (m && (m[1] || m[2])) {
    start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    if (m[1] && m[2]) end = Math.min(end, Number(m[2]));
    if (start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
    status = 206;
    headers['content-range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['content-length'] = String(Math.max(0, end - start + 1));
  if (!size) return new Response(null, { status, headers });
  return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), { status, headers });
}

module.exports = { serveFile };
