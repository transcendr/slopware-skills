// The Tern window owns this child and closes stdin on reload or exit.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const dir = path.join(os.homedir(), '.local', 'share', 'codex-app-link', 'tern');
process.umask(0o077);
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
const stat = fs.lstatSync(dir);
if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077)) {
  throw new Error('Codex App Link requires a private Tern socket directory');
}
const pending = new Map();
let next = 0;
const input = createInterface({ input: process.stdin });
input.on('line', line => {
  const reply = JSON.parse(line);
  pending.get(reply.id)?.(reply);
});

function ask(socket, request) {
  const id = ++next;
  const line = JSON.stringify({ ...request, id }) + '\n';
  // Tern splits longer stdout lines into 16 MiB pieces.
  if (Buffer.byteLength(line) > 16 * 1024 * 1024) return { error: 'tern-message-too-large' };
  return new Promise(resolve => {
    const cancel = () => { pending.delete(id); resolve({ error: 'disconnected' }); };
    socket.once('close', cancel);
    pending.set(id, response => {
      pending.delete(id);
      socket.off('close', cancel);
      resolve(response);
    });
    process.stdout.write(line);
  });
}

async function owns(pane, pid) {
  try {
    const { stdout } = await exec('tern', ['process', String(pane), '--json']);
    const info = JSON.parse(stdout);
    const fg = info.foreground;
    return info.pane === pane && fg?.pid === pid && fg.argv?.[1] === 'acp';
  } catch { return false; }
}

const busy = new Set();
async function handle(socket, { op, pid, pane, text }) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return { error: 'invalid-owner' };
  if (op === 'list') {
    const result = await ask(socket, { op });
    if (result.error) return result;
    for (const candidate of Object.values(result.panes)) {
      if (await owns(candidate, pid)) return { pane: candidate };
    }
    return { pane: null };
  }
  if (!['start', 'steer', 'interrupt', 'compact'].includes(op) || !Number.isSafeInteger(pane)
      || (['start', 'steer'].includes(op) && (typeof text !== 'string' || !text.trim()))) {
    return { error: 'invalid-request' };
  }
  // codex-acp handles these locally, sometimes changing settings or signing out.
  // A message must reach the conversation. Only the compact operation sends a command.
  if (typeof text === 'string' && /^\s*\/\s*(plan|compact|goal|review|review-branch|review-commit|status|rename|logout|skills|mcp)(?:\s|$)/i.test(text)) {
    return { error: 'tern-command' };
  }
  if (!await owns(pane, pid) || socket.destroyed) return { error: 'tern-pane-gone' };
  if (busy.has(pane)) return { error: 'tern-composer-busy' };
  busy.add(pane);
  try { return await ask(socket, { op, pane, text }); }
  finally { busy.delete(pane); }
}

const server = net.createServer(socket => {
  socket.on('error', () => socket.destroy());
  createInterface({ input: socket }).once('line', async line => {
    try { socket.end(JSON.stringify(await handle(socket, JSON.parse(line))) + '\n'); }
    catch { socket.destroy(); }
  });
});
server.listen(path.join(dir, process.pid + '.sock'));
input.once('close', () => {
  server.close();
  for (const resolve of pending.values()) resolve({ error: 'disconnected' });
});
