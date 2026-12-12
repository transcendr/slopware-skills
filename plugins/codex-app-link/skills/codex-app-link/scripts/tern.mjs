import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const directory = path.join(os.homedir(), '.local', 'share', 'codex-app-link', 'tern');
const fail = (code, ambiguous = false) => Object.assign(new Error(code), { code, ambiguous });

// Tern runs a separate stdio Codex server under each ACP adapter. Only the
// current writer identifies a live thread; the original client in SQLite can change.
async function processInfo(pid) {
  const { stdout } = await exec('ps', ['-ww', '-p', pid, '-o', 'ppid=,comm=']);
  const [, parent, exe] = stdout.trim().match(/^(\d+)\s+(.+)$/) ?? [];
  return { parent, name: exe && path.basename(exe) };
}

// One adapter can keep child threads open. Its composer belongs only to the
// top-level chat. Never guess which chat to address if it has several.
async function checkChat(home, pid, threadId) {
  const { stdout } = await exec('lsof', ['-nP', '-p', pid, '-Fn']);
  const ids = stdout.split('\n').flatMap(line => {
    const id = /^n.*\/thread-writer-locks\/([\da-f-]{36})\.lock$/i.exec(line)?.[1];
    return id ? [id] : [];
  });
  if (!ids.includes(threadId)) throw fail('tern-pane-gone');
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(home, 'state_5.sqlite'), { readOnly: true });
  try {
    const source = db.prepare('SELECT source FROM threads WHERE id = ?');
    const chats = ids.filter(id => {
      const value = source.get(id)?.source;
      return !value?.startsWith('{') || !JSON.parse(value).subagent;
    });
    if (chats.length !== 1 || chats[0] !== threadId) throw fail('ambiguous-thread-writer');
  } finally { db.close(); }
}

async function writer(home, threadId) {
  if (!/^[\da-f-]{36}$/i.test(threadId)) return null;
  const lock = path.join(home, 'thread-writer-locks', threadId + '.lock');
  if (!fs.existsSync(lock)) return null;
  let stdout;
  try { ({ stdout } = await exec('lsof', ['-nP', '-t', lock])); }
  catch (e) { if (e.code === 1 && !e.stdout) return null; throw e; }
  const pid = stdout.trim();
  if (!/^\d+$/.test(pid)) throw fail('ambiguous-thread-writer');
  const server = await processInfo(pid);
  if (server.name !== 'codex') return null;
  const adapter = await processInfo(server.parent);
  if (!['node', 'codex-acp'].includes(adapter.name)) return null;
  const parent = await processInfo(adapter.parent);
  if (parent.name !== 'tern') return null;
  await checkChat(home, pid, threadId);
  return { writer: pid, pid: Number(adapter.parent) };
}

function request(host, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(path.join(directory, host + '.sock'));
    let sent = false, response = '';
    const error = code => reject(fail(code, sent && body.op !== 'list'));
    const timer = setTimeout(() => { error('tern-timeout'); socket.destroy(); }, timeoutMs);
    socket.setEncoding('utf8');
    socket.once('connect', () => { sent = true; socket.write(JSON.stringify(body) + '\n'); });
    socket.on('data', data => { response += data; });
    socket.once('error', e => error(e.code ?? 'tern-disconnected'));
    socket.once('close', () => {
      clearTimeout(timer);
      try {
        const result = JSON.parse(response);
        if (result.error) reject(fail(result.error, result.error === 'disconnected' && body.op !== 'list'));
        else resolve(result);
      } catch { error('tern-disconnected'); }
    });
  });
}

function matchingMessage(item, text) {
  // The Tern composer trims outer whitespace, including stdin's final newline.
  return item?.type === 'UserMessage' && item.content?.some(part =>
    part.type === 'text' && (part.text === text || part.text === text.trim()));
}

export function receipt(record, op, expected, text, threadId) {
  if (record?.type !== 'event_msg') return;
  const p = record.payload;
  if (!p?.turn_id || (p.thread_id && p.thread_id !== threadId)) return;
  if (op === 'interrupt') {
    if (p.type === 'turn_aborted' && p.turn_id === expected) return {};
    return;
  }
  if (op === 'compact') {
    // The controller waits for a separate native compaction record before resuming.
    if (p.type === 'task_started' && p.turn_id !== expected) return {};
    return;
  }
  if (p.type !== 'item_completed' || !matchingMessage(p.item, text)) return;
  if ((op === 'steer') !== (p.turn_id === expected)) throw fail('tern-turn-mismatch', true);
  return op === 'steer' ? { turnId: p.turn_id } : { turn: { id: p.turn_id } };
}

// Watch before the first read to include replies already written during submission.
function confirmed(file, offset, op, expected, text, threadId, timeoutMs) {
  return new Promise((resolve, reject) => {
    let watcher, timer, tail = Buffer.alloc(0);
    const finish = (error, value) => {
      clearTimeout(timer);
      watcher?.close();
      if (error) reject(error); else resolve(value);
    };
    const scan = () => {
      let fd;
      try {
        fd = fs.openSync(file, 'r');
        const size = fs.fstatSync(fd).size;
        if (size === offset) return;
        const chunk = Buffer.alloc(size - offset);
        const n = fs.readSync(fd, chunk, 0, chunk.length, offset);
        offset += n;
        tail = Buffer.concat([tail, chunk.subarray(0, n)]);
        for (let end; (end = tail.indexOf(10)) !== -1;) {
          const line = tail.toString('utf8', 0, end);
          tail = tail.subarray(end + 1);
          if (!line) continue;
          const result = receipt(JSON.parse(line), op, expected, text, threadId);
          if (result) return finish(null, result);
        }
      } catch (e) { finish(e.ambiguous ? e : fail('tern-delivery-unconfirmed', true)); }
      finally { if (fd !== undefined) fs.closeSync(fd); }
    };
    const unknown = () => finish(fail('tern-delivery-unconfirmed', true));
    try { watcher = fs.watch(file, scan); } catch { return unknown(); }
    watcher.once('error', unknown);
    timer = setTimeout(unknown, timeoutMs);
    scan();
  });
}

const actions = { 'turn/start': 'start', 'turn/steer': 'steer', 'turn/interrupt': 'interrupt', 'thread/compact/start': 'compact' };

export class Tern {
  constructor(home, timeoutMs) { this.home = home; this.timeoutMs = timeoutMs; }

  async owner(threadId) {
    const target = await writer(this.home, threadId);
    if (!target) return null;
    const names = await fs.promises.readdir(directory).catch(e => { if (e.code === 'ENOENT') return []; throw e; });
    for (const name of names) {
      const host = /^(\d+)\.sock$/.exec(name)?.[1];
      if (!host) continue;
      try {
        const { pane } = await request(host, { op: 'list', pid: target.pid }, this.timeoutMs);
        if (Number.isSafeInteger(pane)) return `tern:${host}:${pane}:${target.pid}:${target.writer}`;
      } catch (e) { if (!['ENOENT', 'ECONNREFUSED'].includes(e.code)) throw e; }
    }
    throw fail('tern-not-connected');
  }

  async dispatch(state, method, params, isCurrent) {
    const { threadId, ownerClientId, rolloutPath, lastTurnId } = state;
    const op = actions[method], text = params.input?.[0]?.text;
    if (!op) throw fail('unsupported-method');
    if (op === 'steer' && params.expectedTurnId !== lastTurnId) throw fail('stale-turn');
    const [, host, pane, pid, server] = ownerClientId.split(':');
    const current = await writer(this.home, threadId);
    if (!current || current.writer !== server || current.pid !== Number(pid)) throw fail('tern-pane-gone');
    const offset = fs.statSync(rolloutPath).size;
    if (isCurrent && isCurrent() !== true) throw fail('stale-action');
    const r = await request(host, { op, pane: Number(pane), pid: Number(pid), text }, this.timeoutMs);
    if (!r.submitted) throw fail('tern-delivery-unconfirmed', true);
    return confirmed(rolloutPath, offset, op, lastTurnId, text, threadId, this.timeoutMs);
  }
}
