#!/usr/bin/env node
// Frame sink for the trailer composer: receives PNG frames and the event log
// from tools/trailer/index.html and writes them to disk.
// Usage: node tools/trailer/sink.mjs <outDir> [port=4041]

import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const OUT = resolve(process.argv[2] || 'trailer-out');
const PORT = Number(process.argv[3] || 4041);
await mkdir(join(OUT, 'frames'), { recursive: true });

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type' };

createServer(async (req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);
  const url = new URL(req.url, 'http://x');
  let file = null;
  const m = url.pathname.match(/^\/frame\/(\d+)$/);
  if (m) file = join(OUT, 'frames', `${m[1].padStart(5, '0')}.png`);
  else if (url.pathname === '/events') file = join(OUT, 'events.json');
  if (!file) { res.writeHead(404, cors); return res.end(); }
  await writeFile(file, body);
  res.writeHead(200, { ...cors, 'content-type': 'text/plain' });
  res.end('ok');
}).listen(PORT, () => console.log(`trailer sink → ${OUT} on :${PORT}`));
