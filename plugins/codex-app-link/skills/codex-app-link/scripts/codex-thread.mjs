#!/usr/bin/env node
// Drive Codex desktop-app threads from the terminal.
//
// Current desktop and shared CLI clients use local app-server WebSockets.
// Tern ACP chats use the window plugin and native Codex rollout receipts.
// Older desktop builds expose length-prefixed JSON over ipc.sock.
// Read-only history comes from the thread index and rollout files.

import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { connect, messages, writeFrame } from './app-server-socket.mjs';
import { Tern } from './tern.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';

// node:sqlite prints an ExperimentalWarning on load; drop the default printer first.
process.removeAllListeners('warning');
const { DatabaseSync } = await import('node:sqlite');

function query(sql, ...params) {
  const db = new DatabaseSync(path.join(CODEX_HOME, 'state_5.sqlite'), { readOnly: true });
  try { return db.prepare(sql).all(...params); } finally { db.close(); }
}

const CODEX_HOME = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const SOCKET = path.join(CODEX_HOME, 'ipc', 'ipc.sock');
// Longest message text printed in compact output (watch events, question answers).
const MESSAGE_LIMIT = 2000;
// `open codex://...` is handled by the default Codex instance (~/.codex), whatever
// CODEX_HOME says; other instances are reached by process instead (openInInstance).
const DEFAULT_HOME = path.join(os.homedir(), '.codex');
const IS_DEFAULT_HOME = path.resolve(CODEX_HOME) === path.resolve(DEFAULT_HOME);
// Prefer the CLI bundled with the desktop app: it matches the app's version and
// supports the same models. An older `codex` on PATH may reject the configured model.
const APP_CODEX = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex';
const CODEX_BIN = process.env.CODEX_BIN || (fs.existsSync(APP_CODEX) ? APP_CODEX : 'codex');
const PROTOCOL = {
  initialize: 0,
  'thread-owner-discovery': 1,
  'thread-follower-start-turn': 2,
  'thread-follower-steer-turn': 1,
  'thread-follower-update-thread-settings': 2,
};

// Access presets, as the composer's access selector sends them (`full-access`
// agent mode). Measured against the app bundle on 2026-10-19.
const ACCESS_PRESETS = {
  full: { permissions: ':danger-full-access', approvalPolicy: 'never', approvalsReviewer: 'user' },
};

class Fail extends Error {
  constructor(code, detail, options) { super(detail ? `${code}: ${detail}` : code, options); this.code = code; }
}

// ---------- IPC client ----------

class Ipc {
  constructor(timeoutMs) { this.timeoutMs = timeoutMs; this.pending = new Map(); this.buf = Buffer.alloc(0); this.clientId = 'initializing-client'; }

  async open() {
    if (!fs.existsSync(SOCKET)) throw new Fail('app-not-running', `no IPC socket at ${SOCKET}; start the Codex desktop app`);
    this.sock = net.createConnection(SOCKET);
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Fail('connect-timeout')), this.timeoutMs);
      this.sock.once('connect', () => { clearTimeout(t); resolve(); });
      this.sock.once('error', e => { clearTimeout(t); reject(new Fail('connect-error', e.message, { cause: e })); });
    });
    this.sock.on('data', d => this.receive(d));
    this.sock.on('error', () => this.failAll(new Fail('connection-error')));
    this.sock.on('close', () => this.failAll(new Fail('disconnected')));
    const res = await this.request('initialize', { clientType: 'claude-code-orchestrator' });
    if (typeof res.result?.clientId !== 'string') throw new Fail('invalid-initialize-response');
    this.clientId = res.result.clientId;
    return this;
  }

  receive(data) {
    this.buf = Buffer.concat([this.buf, data]);
    while (this.buf.length >= 4) {
      const size = this.buf.readUInt32LE(0);
      if (this.buf.length < size + 4) return;
      const msg = JSON.parse(this.buf.subarray(4, size + 4).toString('utf8'));
      this.buf = this.buf.subarray(size + 4);
      this.handle(msg);
    }
  }

  handle(msg) {
    if (msg.type === 'client-discovery-request') {
      // We never own threads; tell the router to ask someone else.
      this.write({ type: 'client-discovery-response', requestId: msg.requestId, response: { canHandle: false } });
      return;
    }
    if (msg.type !== 'response') return;
    const p = this.pending.get(msg.requestId);
    if (!p) return;
    this.pending.delete(msg.requestId);
    clearTimeout(p.timer);
    if (msg.resultType !== 'success') p.reject(new Fail(typeof msg.error === 'string' ? msg.error : 'request-failed'));
    else if (p.target && msg.handledByClientId !== p.target) p.reject(new Fail('response-owner-mismatch'));
    else p.resolve(msg);
  }

  write(obj) {
    const body = Buffer.from(JSON.stringify(obj));
    const head = Buffer.allocUnsafe(4);
    head.writeUInt32LE(body.length);
    this.sock.write(Buffer.concat([head, body]));
  }

  request(method, params, target) {
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(requestId); reject(new Fail('request-timeout', method)); }, this.timeoutMs);
      this.pending.set(requestId, { resolve, reject, timer, target });
      this.write({ type: 'request', requestId, sourceClientId: this.clientId, version: PROTOCOL[method], method, params, targetClientId: target, timeoutMs: this.timeoutMs });
    });
  }

  failAll(err) {
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(err); }
    this.pending.clear();
  }

  close() { this.sock?.destroy(); }
}

// The desktop server and terminal daemon speak the same app-server protocol.
// Only use a server that already holds the thread. Resuming it in a second
// process can detach live work from the client that started it.
const DAEMON_SOCKET = path.join(CODEX_HOME, 'app-server-control', 'app-server-control.sock');
const DESKTOP_DIR = path.join(CODEX_HOME, 'codex-app-link');

class AppServer {
  constructor(timeoutMs) { this.timeoutMs = timeoutMs; this.pending = new Map(); this.nextId = 1; }

  async open(endpoint) {
    if (!fs.existsSync(endpoint)) throw new Fail('daemon-not-running', `no app-server socket at ${endpoint}`);
    try { this.sock = await connect(endpoint, this.timeoutMs); }
    catch (e) { throw new Fail('daemon-connect-error', e.message, { cause: e }); }
    this.receive();
    const res = await this.request('initialize', {
      clientInfo: { name: 'codex-app-link', title: 'codex-app-link', version: '0' },
      ...(endpoint === DAEMON_SOCKET ? {} : { capabilities: { experimentalApi: true } }),
    });
    if (endpoint !== DAEMON_SOCKET && fs.realpathSync(res.codexHome) !== fs.realpathSync(CODEX_HOME)) {
      throw new Fail('wrong-desktop-home', endpoint);
    }
    this.notify('initialized');
  }

  async receive() {
    try {
      for await (const body of messages(this.sock)) this.handle(JSON.parse(body.toString('utf8')));
      this.failAll(new Fail('daemon-disconnected'));
    } catch (e) { this.failAll(new Fail('daemon-connection-error', e.message)); }
  }

  handle(msg) {
    if (msg.method || msg.id === undefined || !this.pending.has(msg.id)) return; // notifications and server requests
    const p = this.pending.get(msg.id);
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new Fail('daemon-request-failed', `${p.method}: ${msg.error.message || JSON.stringify(msg.error)}`));
    else p.resolve(msg.result);
  }

  notify(method, params) { writeFrame(this.sock, Buffer.from(JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) }))); }

  request(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Fail('daemon-request-timeout', method)); }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      writeFrame(this.sock, Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, method, params })));
    });
  }

  failAll(err) {
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(err); }
    this.pending.clear();
  }

  close() { this.sock?.destroy(); }
}

async function withServer(fn, timeoutMs = 8000, endpoint = DAEMON_SOCKET) {
  const d = new AppServer(timeoutMs);
  try { await d.open(endpoint); return await fn(d); } finally { d.close(); }
}

async function loaded(d, threadId) {
  for (let cursor = null; ;) {
    const r = await d.request('thread/loaded/list', cursor ? { cursor } : {});
    if (r.data.includes(threadId)) return true;
    if (!r.nextCursor) return false;
    cursor = r.nextCursor;
  }
}

async function daemonHolds(threadId) {
  if (!fs.existsSync(DAEMON_SOCKET)) return false;
  try { return await withServer(d => loaded(d, threadId), 3000); }
  catch { return false; }
}

function desktopSockets() {
  if (!fs.existsSync(DESKTOP_DIR)) return [];
  return fs.readdirSync(DESKTOP_DIR).filter(name => /^desktop-\d+\.sock$/.test(name))
    .map(name => path.join(DESKTOP_DIR, name)).filter(file => fs.existsSync(file));
}

async function findDesktop(threadId) {
  let available = null;
  for (const endpoint of desktopSockets()) {
    try {
      const hasThread = await withServer(d => threadId ? loaded(d, threadId) : true, 3000, endpoint);
      if (hasThread) return { endpoint, loaded: !!threadId };
      available = endpoint;
    } catch (e) {
      if (!['ENOENT', 'ECONNREFUSED'].includes(e.cause?.code) && e.code !== 'daemon-not-running') throw e;
    }
  }
  return available && { endpoint: available, loaded: false };
}

// Steering must match the server's active turn even when the rollout lags.
async function serverLatestTurn(d, threadId) {
  const r = await d.request('thread/turns/list', { threadId, limit: 1, sortDirection: 'desc' });
  return (r.data || [])[0] || null;
}

async function withIpc(fn, timeoutMs = 8000) {
  const ipc = await new Ipc(timeoutMs).open();
  try { return await fn(ipc); } finally { ipc.close(); }
}

async function owner(ipc, threadId) {
  const res = await ipc.request('thread-owner-discovery', { hostId: 'local', conversationId: threadId });
  if (typeof res.handledByClientId !== 'string') throw new Fail('invalid-owner-response');
  return res.handledByClientId;
}

// ---------- Local thread state ----------

function locate(threadId) {
  if (!/^[0-9a-f-]{36}$/i.test(threadId)) throw new Fail('invalid-thread-id', threadId);
  let rows;
  try { rows = query('SELECT id, rollout_path, cwd, model, title, archived FROM threads WHERE id = ?', threadId); }
  catch (e) { throw new Fail('thread-index-unavailable', e.message.split('\n')[0]); }
  if (!rows.length) throw new Fail('thread-not-indexed', threadId);
  const row = rows[0];
  row.rollout_path = readableRollout(row.rollout_path);
  return row;
}

// Codex zstd-compresses idle rollouts in place (`<path>.zst`) and restores the
// plain file when the thread resumes. When only the compressed copy exists,
// decompress it once into a private cache file that carries the compressed
// file's mtime, so reads and stall checks behave as they do on the original.
function readableRollout(rolloutPath) {
  if (!rolloutPath || fs.existsSync(rolloutPath)) return rolloutPath;
  const zst = `${rolloutPath}.zst`;
  if (!fs.existsSync(zst)) return rolloutPath;
  const zlib = process.getBuiltinModule('node:zlib');
  if (typeof zlib.zstdDecompressSync !== 'function') throw new Fail('zstd-unsupported', `Node ${process.version} cannot read ${zst}`);
  const dir = path.join(os.tmpdir(), 'codex-app-link-rollouts');
  const cached = path.join(dir, path.basename(rolloutPath));
  const src = fs.statSync(zst);
  // utimes stores the time in whole milliseconds, so the copy's mtime differs from the
  // source's by a fraction of one: an exact comparison never matched, and every call
  // decompressed the file again (3.39 GB written per 75 s by one watcher, 2026-12-01).
  const current = fs.existsSync(cached) && Math.abs(fs.statSync(cached).mtimeMs - src.mtimeMs) < 1;
  if (!current) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    removeAbandonedCopies(dir, path.basename(cached));
    const tmp = `${cached}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmp, zlib.zstdDecompressSync(fs.readFileSync(zst)), { mode: 0o600 });
      fs.utimesSync(tmp, src.atime, src.mtime);
      fs.renameSync(tmp, cached);
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* renamed, or never written */ }
    }
  }
  return cached;
}

// A caller's time limit can end a call while it writes its copy; the unfinished
// `<name>.<pid>.tmp` then stays (32 files, 8.75 GB in 26 hours, 2026-12-01).
// Remove those whose writing process no longer exists.
function removeAbandonedCopies(dir, name) {
  for (const entry of fs.readdirSync(dir)) {
    const match = entry.startsWith(`${name}.`) && /^(\d+)\.tmp$/.exec(entry.slice(name.length + 1));
    if (!match) continue;
    try { process.kill(Number(match[1]), 0); continue; } catch (error) { if (error.code !== 'ESRCH') continue; }
    try { fs.unlinkSync(path.join(dir, entry)); } catch { /* another call removed it */ }
  }
}

// Rollout files grow without bound (long threads pass hundreds of MB), and every
// question this script asks is about recent history. Read them backwards from
// the end, a chunk at a time, and stop as soon as the answer is known. Lines are
// split on the newline byte and decoded individually, so multi-byte characters
// never straddle a chunk boundary.
function* linesFromEnd(rolloutPath, start = 0) {
  const fd = fs.openSync(rolloutPath, 'r');
  const size = 1024 * 1024;
  let pos = fs.fstatSync(fd).size;
  let carry = Buffer.alloc(0); // start of a line whose beginning is in an earlier chunk
  try {
    while (pos > start) {
      const len = Math.min(size, pos - start);
      pos -= len;
      const chunk = Buffer.alloc(len);
      fs.readSync(fd, chunk, 0, len, pos);
      const buf = carry.length ? Buffer.concat([chunk, carry]) : chunk;
      let end = buf.length;
      for (let i = buf.lastIndexOf(10, end - 1); i !== -1; i = end > 0 ? buf.lastIndexOf(10, end - 1) : -1) {
        if (end > i + 1) yield buf.toString('utf8', i + 1, end);
        end = i;
      }
      carry = Buffer.from(buf.subarray(0, end));
    }
    if (carry.length) yield carry.toString('utf8');
  } finally { fs.closeSync(fd); }
}

function parseRecord(line) { try { return JSON.parse(line); } catch { return null; } } // tolerate a partial last line

// Turn state from the rollout: task_started => busy; task_complete/turn_aborted => idle.
// Scanning backwards, the most recent task_started decides: the thread is idle if
// that turn already ended (an end event for it appeared later), active otherwise.
function turnState(rolloutPath) {
  const state = { status: 'unknown', turnId: null, lastTurnId: null, lastTurnStatus: null, lastAgentMessage: null };
  const ended = new Map(); // turnId -> end event, collected from the end of the file
  let latestEnd = null;
  let fork = false;
  for (const line of linesFromEnd(rolloutPath)) {
    if (line.includes('"forked_from_ordinal_exclusive"')) {
      const rec = parseRecord(line);
      if (rec?.type === 'session_meta' && Number.isInteger(rec.payload?.forked_from_ordinal_exclusive)) fork = true;
    }
    if (!line.includes('"task_') && !line.includes('"turn_aborted"')) continue; // cheap prefilter
    const rec = parseRecord(line);
    if (!rec || rec.type !== 'event_msg') continue;
    const p = rec.payload || {};
    if (p.type === 'task_complete' || p.type === 'turn_aborted') {
      latestEnd ??= p;
      if (p.turn_id) ended.set(p.turn_id, p);
    } else if (p.type === 'task_started') {
      state.startedAt = Date.parse(rec.timestamp) || null;
      const end = ended.get(p.turn_id);
      if (end) {
        state.status = 'idle'; state.lastTurnId = p.turn_id;
        state.lastTurnStatus = end.type === 'task_complete' ? 'completed' : 'aborted';
      } else {
        state.status = 'active'; state.turnId = p.turn_id; state.lastTurnId = p.turn_id; state.lastTurnStatus = 'inProgress';
      }
      break;
    }
  }
  if (state.status === 'unknown' && latestEnd) { // an end with no start in the file
    state.status = 'idle'; state.lastTurnId = latestEnd.turn_id ?? null;
    state.lastTurnStatus = latestEnd.type === 'task_complete' ? 'completed' : 'aborted';
  }
  if (state.status === 'unknown' && fork) {
    // A fresh fork inherits completed history, never its parent's running turn.
    const [last] = completedTurns(rolloutPath);
    return { ...state, status: 'idle', lastTurnId: last?.turnId ?? null,
      lastTurnStatus: last?.status ?? null, lastAgentMessage: last?.message ?? null };
  }
  const lastComplete = latestEnd?.type === 'task_complete' ? latestEnd : [...ended.values()].find(e => e.type === 'task_complete');
  state.lastAgentMessage = lastComplete?.last_agent_message ?? null;
  return state;
}

// Paginated forks store only their own suffix. The parent's ordinal at the
// branch point excludes every subsequent turn, including sibling work.
function* completionsFromEnd(rolloutPath) {
  let before = Infinity;
  const seen = new Set();
  while (!seen.has(rolloutPath)) {
    seen.add(rolloutPath);
    let parent;
    for (const line of linesFromEnd(rolloutPath)) {
      if (line.includes('"forked_from_ordinal_exclusive"')) {
        const rec = parseRecord(line);
        if (rec?.type === 'session_meta') parent = rec.payload;
      }
      if (!line.includes('"task_complete"') && !line.includes('"turn_aborted"')) continue;
      if (before === Infinity || parseRecord(line)?.ordinal < before) yield line;
    }
    if (!parent?.forked_from_id || !Number.isInteger(parent.forked_from_ordinal_exclusive)) return;
    before = Math.min(before, parent.forked_from_ordinal_exclusive);
    rolloutPath = locate(parent.forked_from_id).rollout_path;
  }
}

// The last `limit` completed or aborted turns, oldest first.
function completedTurns(rolloutPath, limit = 1) {
  const turns = [];
  for (const line of completionsFromEnd(rolloutPath)) {
    const rec = parseRecord(line);
    const p = rec?.payload || {};
    if (rec?.type === 'event_msg' && (p.type === 'task_complete' || p.type === 'turn_aborted')) {
      turns.push({ turnId: p.turn_id, status: p.type === 'task_complete' ? 'completed' : 'aborted', completedAt: p.completed_at ?? rec.timestamp, message: p.last_agent_message ?? null });
      if (turns.length >= limit) break;
    }
  }
  return turns.reverse();
}

// Formal questions. Codex asks through request_user_input / request_user_input_async
// tool calls. The async form is accepted at once and the turn keeps running, so
// "wait" never sees the thread go idle: a manager must look for questions directly.
// The rollout never links an answer to its question. A question counts as answered
// once a user message (a send or steer) arrives after it; injected context such as
// AGENTS.md, environment blocks or a configured automation prompt doesn't count.
const INJECTED_USER = /^\s*(# AGENTS\.md|<environment_context>|<user_instructions>|<INSTRUCTIONS>)/;

// Optional context-maintenance controllers (for example Jevpact) send their own user
// messages: a pause request before compaction and a resume after it. Their wording is
// configurable, so nothing is built in. A project sets regexes in its registry
// ("automation": {"pause": ..., "resume": ...}) or passes --pause-pattern/--resume-pattern.
// Matching messages become MAINTENANCE events and never count as answers.
const AUTOMATION = { pause: null, resume: null };
function configureAutomation(reg, opt) {
  const pick = (flag, key) => (typeof opt[flag] === 'string' ? opt[flag] : reg.automation?.[key]);
  for (const [flag, key] of [['pause-pattern', 'pause'], ['resume-pattern', 'resume']]) {
    const src = pick(flag, key);
    if (!src) continue;
    try { AUTOMATION[key] = new RegExp(src, 'i'); } catch (e) { throw new Fail('invalid-pattern', `${key}: ${e.message}`); }
  }
}
function automationKind(text) {
  if (AUTOMATION.pause?.test(text)) return 'pause';
  if (AUTOMATION.resume?.test(text)) return 'resume';
  return null;
}

function userText(p) {
  return (p.content || []).map(c => c.text || '').join('').trim();
}

// Questions asked at or after sinceMs, oldest first. Scans backwards and stops at
// sinceMs, once every collected question knows the turn it was asked in.
function questionsIn(rolloutPath, sinceMs = 0) {
  const asked = [];
  const replies = []; // qualifying user messages, newest first
  for (const line of linesFromEnd(rolloutPath)) {
    // Only three kinds of record matter here; skip parsing everything else (turns can be tens of MB).
    if (!line.includes('request_user_input') && !line.includes('"role":"user"') && !line.includes('"role": "user"')
      && !line.includes('task_started')) continue;
    const rec = parseRecord(line);
    if (!rec) continue;
    const p = rec.payload || {};
    if (rec.type === 'event_msg' && p.type === 'task_started') {
      for (const q of asked) if (q.turnId === undefined) q.turnId = p.turn_id;
      if (Date.parse(rec.timestamp) < sinceMs) break;
      continue;
    }
    if (Date.parse(rec.timestamp) < sinceMs && asked.every(q => q.turnId !== undefined)) break;
    if (rec.type !== 'response_item') continue;
    if (p.type === 'function_call' && String(p.name || '').startsWith('request_user_input')) {
      if (Date.parse(rec.timestamp) < sinceMs) continue;
      let args = {};
      try { args = JSON.parse(p.arguments || '{}'); } catch { /* keep empty */ }
      const items = (args.questions || []).map(q => ({
        title: q.title ?? q.question ?? '',
        options: (q.options || []).map(o => (typeof o === 'string' ? o : o.label ?? o.title ?? JSON.stringify(o))),
      }));
      asked.push({ callId: p.call_id, askedAt: rec.timestamp, turnId: undefined, async: p.name.endsWith('_async'),
        questions: items, answeredAt: null, answer: null });
    } else if (p.type === 'message' && p.role === 'user') {
      const text = userText(p);
      if (!text || INJECTED_USER.test(text) || automationKind(text)) continue;
      replies.push({ at: rec.timestamp, text: text.slice(0, MESSAGE_LIMIT) });
    }
  }
  for (const q of asked) if (q.turnId === undefined) q.turnId = null;
  // The transcript doesn't link a reply to a question. Each question takes the earliest reply after it;
  // when one reply follows two or more open questions, each is marked sharedReply so the caller checks
  // that the reply really covers it.
  const ordered = asked.reverse();
  const inOrder = replies.reverse();
  for (const q of ordered) {
    const r = inOrder.find(x => Date.parse(x.at) > Date.parse(q.askedAt));
    if (r) { q.answeredAt = r.at; q.answer = r.text; }
  }
  const byReply = {};
  for (const q of ordered) if (q.answeredAt) (byReply[q.answeredAt] ??= []).push(q);
  for (const group of Object.values(byReply)) if (group.length > 1) for (const q of group) q.sharedReply = true;
  return ordered;
}

function pendingQuestions(rolloutPath, sinceMs = 0) {
  return questionsIn(rolloutPath, sinceMs).filter(q => !q.answeredAt);
}

// Current desktop builds can hold the thread without listening on ipc.sock.
// Lock files survive app exits. Check the live writer before queueing anything.
function desktopWriter(threadId, error) {
  if (error.code !== 'app-not-running' && error.cause?.code !== 'ECONNREFUSED') return false;
  const lock = path.join(CODEX_HOME, 'thread-writer-locks', `${threadId}.lock`);
  if (!fs.existsSync(lock)) return false;
  const pid = spawnSync('lsof', ['-t', lock], { encoding: 'utf8' }).stdout?.trim();
  if (!/^\d+$/.test(pid)) return false;
  const cmd = spawnSync('ps', ['-ww', '-p', pid, '-o', 'command='], { encoding: 'utf8' }).stdout;
  return !!cmd?.startsWith('/Applications/ChatGPT.app/Contents/Resources/codex-cli/') && cmd.includes(' app-server --analytics-default-enabled');
}

function desktopRoute(endpoint) {
  return { via: 'desktop', ownerId: path.basename(endpoint, '.sock'), endpoint };
}

async function route(threadId) {
  const desktop = await findDesktop(threadId);
  if (desktop?.loaded) return desktopRoute(desktop.endpoint);
  let error;
  try { return { via: 'ipc', ownerId: await withIpc(ipc => owner(ipc, threadId), 3000) }; }
  catch (e) { error = e; }
  if (await daemonHolds(threadId)) return { via: 'daemon' };
  const ternOwner = await tern.owner(threadId);
  if (ternOwner) return { via: 'tern', ownerId: ternOwner };
  if (desktopWriter(threadId, error)) return { via: 'codex-queue' };
  return { endpoint: desktop?.endpoint, error };
}

async function status(threadId) {
  const t = locate(threadId);
  const s = turnState(t.rollout_path);
  const target = await route(threadId).catch(error => ({ error }));
  const ownerClientId = target.ownerId ?? null;
  const ownerError = target.endpoint ? null : target.error?.code ?? null;
  const loadedInTern = target.via === 'tern';
  const loadedInApp = (!!ownerClientId && !loadedInTern) || target.via === 'codex-queue';
  const loadedInDaemon = target.via === 'daemon';
  const queued = readQueue(threadId).length;
  const runningFor = s.status === 'active' && s.startedAt ? `${Math.round((Date.now() - s.startedAt) / 60_000)}m` : null;
  return { threadId, title: t.title, cwd: t.cwd, model: t.model, archived: !!t.archived, rolloutPath: t.rollout_path,
    ...s, runningFor, queued: queued || null, loadedInApp, ownerClientId, ownerError, loadedInDaemon, loadedInTern, via: target.via,
    rule: s.status === 'active' ? RULES.active : null };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

function formatQuestions(list) {
  return list.map(q => {
    const head = `[${q.askedAt}${q.answeredAt ? ` answered ${q.answeredAt}${q.sharedReply ? ' SHARED-REPLY' : ''}` : ' PENDING'}]`;
    const body = q.questions.map(x => `Q: ${x.title}${x.options.length ? `\n  options: ${x.options.join(' | ')}` : ''}`).join('\n');
    return `${head}\n${body}${q.answer ? `\n  answer: ${q.answer.replace(/\s+/g, ' ').slice(0, MESSAGE_LIMIT)}` : ''}`;
  }).join('\n---\n');
}

// Wait until the THREAD is done, not a particular turn. Codex often chains turns
// (compaction, auto-continue), and a turn can end without a normal completion
// event, so pinning to a turn ID can hang forever. Rules:
// - done   = thread idle continuously for `settleMs` (absorbs chained turns);
//            if `turnId` is given, any later turn also counts as that turn done.
// - stalled = thread claims active but its rollout file has not been written
//            for `stallMs` (dead or wedged turn): return instead of hanging.
// - timeout = overall deadline reached.
// - question = (with untilQuestion) the thread asked a formal question that no user
//              message has answered yet. Only questions asked after the wait began
//              count, so an old unanswered one can't end every wait at once.
// Always returns a result object (never throws on timeout) so callers see state.
async function waitIdle(threadId, { turnId = null, timeoutMs = 3 * 3600_000, pollMs = 15_000,
  settleMs = 45_000, stallMs = 45 * 60_000, untilQuestion = false, forDelivery = false } = {}) {
  const t = locate(threadId);
  const started = Date.now();
  const deadline = started + timeoutMs;
  let idleSince = null, idleTurnId;
  for (;;) {
    const s = turnState(t.rollout_path);
    const now = Date.now();
    if (untilQuestion) {
      const pending = pendingQuestions(t.rollout_path, started);
      if (pending.length) {
        return { threadId, result: 'question', waitedSeconds: Math.round((now - started) / 1000), ...s,
          pendingQuestions: pending.length, message: formatQuestions(pending) };
      }
    }
    const pastTurn = !turnId || s.lastTurnId !== turnId || s.status === 'idle';
    // The deliverer waits for the current turn. Other callers wait through
    // pending follow-ups, including the gap before the deliverer sends one.
    if (s.status === 'idle' && pastTurn && (forDelivery || !readQueue(threadId).length)) {
      // A whole turn can run between polls.
      if (idleSince === null || idleTurnId !== s.lastTurnId) {
        idleSince = now;
        idleTurnId = s.lastTurnId;
      }
      if (now - idleSince >= settleMs) {
        return { threadId, result: 'done', waitedSeconds: Math.round((now - started) / 1000), ...s };
      }
    } else {
      idleSince = null;
      const lastWrite = fs.statSync(t.rollout_path).mtimeMs;
      if (s.status === 'active' && now - lastWrite >= stallMs) {
        return { threadId, result: 'stalled', waitedSeconds: Math.round((now - started) / 1000),
          rolloutIdleSeconds: Math.round((now - lastWrite) / 1000), ...s };
      }
    }
    if (now >= deadline) {
      return { threadId, result: 'timeout', waitedSeconds: Math.round((now - started) / 1000), ...s };
    }
    await sleep(Math.min(pollMs, Math.max(1000, deadline - now)));
  }
}

// Electron's profile lock is a hostname-PID symlink and can outlive a crash.
// A different profile running the same app must not block this one.
function profileRunning(profile) {
  const dir = profile || path.join(os.homedir(), 'Library', 'Application Support', 'Codex');
  let lock;
  try { lock = fs.readlinkSync(path.join(dir, 'SingletonLock')); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  const pid = /-(\d+)$/.exec(lock)?.[1];
  if (!pid) return false;
  const app = spawnSync('ps', ['-ww', '-p', pid, '-o', 'comm='], { encoding: 'utf8' });
  return app.stdout?.trim() === '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT';
}

async function launch() {
  if (await findDesktop()) return { connected: true, launched: false };
  const profile = process.env.CODEX_ELECTRON_USER_DATA_PATH;
  if (!IS_DEFAULT_HOME && !profile) throw new Fail('missing-user-data-path', 'set CODEX_ELECTRON_USER_DATA_PATH for this instance');
  const cli = fileURLToPath(new URL('./desktop-cli', import.meta.url));
  fs.accessSync(cli, fs.constants.X_OK);
  if (profileRunning(profile)) throw new Fail('restart-required', 'quit this desktop profile when safe, then run launch again');
  const args = ['-n', '-g', '--env', `CODEX_CLI_PATH=${cli}`, '--env', `CODEX_APP_LINK_NODE=${process.execPath}`,
    '--env', `CODEX_HOME=${path.resolve(CODEX_HOME)}`];
  if (profile) args.push('--env', `CODEX_ELECTRON_USER_DATA_PATH=${path.resolve(profile)}`);
  args.push('/Applications/ChatGPT.app');
  if (profile) args.push('--args', `--user-data-dir=${path.resolve(profile)}`);
  const result = spawnSync('/usr/bin/open', args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Fail('open-failed', result.error?.message || result.stderr.trim());
  const deadline = Date.now() + 30_000;
  do {
    await sleep(2000);
    if (await findDesktop()) return { connected: true, launched: true };
  } while (Date.now() < deadline);
  throw new Fail('desktop-not-connected', 'the app did not open an App Link connection within 30s');
}

// The app only answers for threads it has loaded (opened at least once since it
// started). There is no IPC request to load one, so we open its deep link in the
// background (`open -g`); the app loads it and becomes the owner. This can switch
// the thread shown in the app window. Opening also delivers any `codex queue`d
// messages, which may start a turn immediately.
// A second instance runs the same app bundle (with its own user-data dir), so
// `open` cannot choose it. Send the link as a GetURL Apple Event addressed to
// the process that owns this instance's socket instead.
const GURL_JXA = `ObjC.import('Foundation');
function run(a) {
  const c = s => (s.charCodeAt(0) << 24) | (s.charCodeAt(1) << 16) | (s.charCodeAt(2) << 8) | s.charCodeAt(3);
  const ev = $.NSAppleEventDescriptor.appleEventWithEventClassEventIDTargetDescriptorReturnIDTransactionID(
    c('GURL'), c('GURL'), $.NSAppleEventDescriptor.descriptorWithProcessIdentifier(parseInt(a[0], 10)), -1, 0);
  ev.setParamDescriptorForKeyword($.NSAppleEventDescriptor.descriptorWithString(a[1]), c('----'));
  const err = Ref();
  const reply = ev.sendEventWithOptionsTimeoutError(3, 10, err);
  return reply && !reply.isNil() ? 'sent' : 'error: ' + (err[0] ? ObjC.unwrap(err[0].localizedDescription) : 'unknown');
}`;

function desktopPid(endpoint) {
  let pid = /^desktop-(\d+)\.sock$/.exec(path.basename(endpoint))?.[1];
  while (/^\d+$/.test(pid) && Number(pid) > 1) {
    const row = spawnSync('ps', ['-ww', '-p', pid, '-o', 'ppid=,command='], { encoding: 'utf8' }).stdout?.trim();
    const match = /^(\d+)\s+(\/Applications\/ChatGPT\.app\/Contents\/\S+)/.exec(row);
    if (!match) break;
    if (match[2] === '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT') return pid;
    pid = match[1];
  }
  throw new Fail('not-loaded-in-instance', 'could not identify the desktop owning this server');
}

function openInInstance(threadId, endpoint) {
  const pid = endpoint ? desktopPid(endpoint)
    : spawnSync('lsof', ['-t', SOCKET], { encoding: 'utf8' }).stdout?.trim().split('\n')[0];
  if (!/^\d+$/.test(pid)) {
    throw new Fail('not-loaded-in-instance', `no running app owns ${SOCKET}; start the app instance for CODEX_HOME=${CODEX_HOME}, `
      + 'or open the thread in it, then retry');
  }
  const r = spawnSync('osascript', ['-l', 'JavaScript', '-e', GURL_JXA, pid, `codex://threads/${threadId}`], { encoding: 'utf8' });
  if (r.status !== 0 || String(r.stdout).trim() !== 'sent') {
    throw new Fail('open-failed', `could not send the thread link to pid ${pid}: ${String(r.stderr || r.stdout).trim()}`);
  }
}

async function ensureLoaded(threadId, { open = true } = {}, target) {
  target ??= await route(threadId);
  if (target.via === 'daemon') throw new Fail('daemon-thread', 'this thread is held by the terminal daemon');
  if (target.via) return { ...target, opened: false };
  if (!open) throw new Fail('not-loaded-in-app', 'the thread is not open and --no-open was specified');
  if (!target.endpoint && !['request-timeout', 'no-client-found'].includes(target.error?.code)) {
    throw new Fail('desktop-not-connected', 'start the desktop with codex-thread launch to control unloaded threads');
  }
  // With multiple GUI instances, Launch Services may choose a different
  // window from the one whose server answered our probe.
  const multiple = target.endpoint && spawnSync('pgrep', ['-x', 'ChatGPT'], { encoding: 'utf8' }).stdout?.trim().includes('\n');
  if (IS_DEFAULT_HOME && !multiple && !process.env.CODEX_ELECTRON_USER_DATA_PATH) {
    const r = spawnSync('open', ['-g', `codex://threads/${threadId}`]);
    if (r.status !== 0) throw new Fail('open-failed', String(r.stderr || '').trim());
  } else {
    openInInstance(threadId, target.endpoint);
  }
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    await sleep(2000);
    if (target.endpoint) {
      if (await withServer(d => loaded(d, threadId), 3000, target.endpoint)) {
        return { ...desktopRoute(target.endpoint), opened: true };
      }
    } else {
      try { return { via: 'ipc', ownerId: await withIpc(ipc => owner(ipc, threadId), 3000), opened: true }; }
      catch { /* still loading */ }
    }
  }
  throw new Fail('not-loaded-in-app', 'opened the thread link but the app did not take ownership within 30s');
}

// ---------- Commands ----------

// Sets a thread's access the way the composer's selector does. The app reloads
// threads under a restricted profile after a restart (workspace write, network
// off), which breaks builds, the Simulator and localhost services until access
// is restored. With no turn running, the setting applies from the next turn.
async function access(threadId, mode, { open = true } = {}) {
  const threadSettings = ACCESS_PRESETS[mode];
  if (!threadSettings) throw new Fail('invalid-access-mode', `${mode}; expected one of: ${Object.keys(ACCESS_PRESETS).join(', ')}`);
  const t = locate(threadId);
  const { ownerId, opened, endpoint, via } = await ensureLoaded(threadId, { open });
  if (via === 'tern') throw new Fail('tern-thread', 'set permissions in the Tern composer');
  if (via === 'codex-queue') throw new Fail('restart-required', 'use codex-thread launch for desktop access changes');
  if (endpoint) {
    return withServer(async d => {
      const turn = await serverLatestTurn(d, threadId);
      await d.request('thread/settings/update', { threadId, ...threadSettings });
      // Like the composer, only publish the reviewer to an already-running turn.
      const result = { threadId, mode, applied: true, appliedTo: 'next-turn', openedInApp: opened, via };
      if (turn?.status === 'inProgress') {
        try {
          await d.request('turn/settings/update', { threadId, turnId: turn.id, approvalsReviewer: threadSettings.approvalsReviewer });
          result.reviewerAppliedTo = turn.id;
        } catch (error) {
          throw new Fail('reviewer-update-unconfirmed', `Full access applied to subsequent turns. Reviewer update for ${turn.id} unconfirmed. ${error.message}`);
        }
      }
      return result;
    }, START_TIMEOUT_MS, endpoint);
  }
  const s = turnState(t.rollout_path);
  return withIpc(async ipc => {
    const res = await ipc.request('thread-follower-update-thread-settings', {
      conversationId: threadId, threadSettings, activeTurnId: s.status === 'active' ? s.turnId : null, condition: null,
    }, ownerId);
    const applied = res.result?.result?.applied ?? res.result?.applied;
    return { threadId, mode, applied: applied === true, appliedTo: s.status === 'active' ? 'current-turn' : 'next-turn', openedInApp: opened };
  }, 15000);
}

async function sendViaServer(threadId, text, { steer, wait, timeoutMs, startIfEnded, rollout }, { endpoint, via, opened, ownerId }) {
  let result = await withServer(async d => {
    const turn = await serverLatestTurn(d, threadId);
    const input = [{ type: 'text', text, text_elements: [] }];
    if (turn?.status === 'inProgress') {
      if (!steer) throw new Fail('thread-busy', busyHint(turn.id));
      const r = await d.request('turn/steer', { threadId, expectedTurnId: turn.id, input, clientUserMessageId: randomUUID() });
      if (r.turnId !== turn.id && (endpoint || r.turnId != null)) throw new Fail('invalid-steer-response', 'server did not confirm the expected turn');
      return { mode: 'steer', turnId: r.turnId ?? turn.id };
    }
    if (endpoint && !startIfEnded) {
      if (steer) throw new Fail('turn-ended', 'there is no running turn to steer');
      const recorded = fs.existsSync(rollout) && turnState(rollout);
      if (recorded?.status === 'active') throw new Fail('thread-busy', 'the log still shows a running turn. Use --start-if-ended to accept the server’s idle state.');
    }
    const r = await d.request('turn/start', { threadId, input, clientUserMessageId: randomUUID() });
    if (typeof r.turn?.id !== 'string') throw new Fail('invalid-start-turn-response', JSON.stringify(r).slice(0, 300));
    return { mode: 'start', turnId: r.turn.id };
  }, START_TIMEOUT_MS, endpoint);
  result = { accepted: true, threadId, via, ownerClientId: ownerId, openedInApp: opened, ...result };
  if (wait && result.turnId) {
    const done = await waitIdle(threadId, { turnId: result.turnId, timeoutMs });
    result = { ...result, turnStatus: done.lastTurnStatus, lastAgentMessage: done.lastAgentMessage };
  }
  return result;
}

const START_TIMEOUT_MS = 15000; // Same start acknowledgement window as desktop IPC.
const tern = new Tern(CODEX_HOME, START_TIMEOUT_MS);

async function dispatchTern(t, ownerClientId, state, method, params) {
  const rolloutPath = t.rollout_path;
  return tern.dispatch({ threadId: t.id, ownerClientId, rolloutPath, lastTurnId: state.lastTurnId }, method, params, () => {
    const now = turnState(rolloutPath);
    return now.lastTurnId === state.lastTurnId && now.status === state.status;
  });
}

async function sendViaTern(t, ownerClientId, text, { steer, startIfEnded, wait, timeoutMs }) {
  const s = turnState(t.rollout_path);
  if (s.status === 'unknown') throw new Fail('thread-state-unknown');
  if (s.turnId && !steer) throw new Fail('thread-busy', busyHint(s.turnId));
  if (!s.turnId && steer && !startIfEnded) throw new Fail('turn-ended', 'there is no running turn to steer');
  const mode = s.turnId ? 'steer' : 'start';
  const reply = await dispatchTern(t, ownerClientId, s, 'turn/' + mode, {
    expectedTurnId: s.turnId, input: [{ type: 'text', text }],
  });
  const turnId = reply.turnId ?? reply.turn.id;
  const result = { accepted: true, threadId: t.id, via: 'tern', ownerClientId, openedInApp: false, mode, turnId };
  if (wait) {
    const done = await waitIdle(t.id, { turnId, timeoutMs });
    result.turnStatus = done.lastTurnStatus;
    result.lastAgentMessage = done.lastAgentMessage;
  }
  return result;
}

async function sendViaDesktopQueue(threadId, rollout, text, { steer, wait, timeoutMs }) {
  const state = turnState(rollout);
  if (steer) throw new Fail('steer-unavailable', 'use codex-thread launch for same-turn steering');
  if (state.status === 'active') throw new Fail('thread-busy', busyHint(state.turnId));
  if (state.status !== 'idle') throw new Fail('thread-state-unknown');
  const offset = fs.statSync(rollout).size;
  const result = spawnSync(CODEX_BIN, ['queue', '--thread', threadId, '--message', text], { encoding: 'utf8' });
  if (result.status !== 0) throw new Fail('queue-failed', result.error?.message || result.stderr?.trim());

  // The CLI acknowledges storage. Only the new user message proves delivery.
  const receipt = { accepted: true, threadId, via: 'codex-queue' };
  const deadline = Date.now() + START_TIMEOUT_MS;
  for (;;) {
    for (const line of linesFromEnd(rollout, offset)) {
      if (!line.includes('"UserMessage"')) continue;
      const p = parseRecord(line)?.payload;
      if (p?.type !== 'item_completed' || p.item?.type !== 'UserMessage' || !p.turn_id ||
          !p.item.content?.some(c => c.type === 'text' && c.text === text)) continue;
      const started = { ...receipt, mode: 'start', turnId: p.turn_id };
      if (!wait) return started;
      const done = await waitIdle(threadId, { turnId: p.turn_id, timeoutMs });
      return { ...started, turnStatus: done.lastTurnStatus, lastAgentMessage: done.lastAgentMessage };
    }
    if (Date.now() >= deadline) return { ...receipt, mode: 'pending', message: 'Codex queued the message. Delivery is unconfirmed. Do not resend.' };
    await sleep(2000);
  }
}

async function send(threadId, text, { steer = false, wait = false, timeoutMs, open = true, startIfEnded = false, ternOnly = false } = {}) {
  if (!text || !text.trim()) throw new Fail('empty-message');
  const t = locate(threadId);
  const target = await route(threadId);
  if (ternOnly && target.via !== 'tern') throw new Fail('tern-pane-gone');
  const dest = target.via === 'daemon' ? target : await ensureLoaded(threadId, { open }, target);
  if (dest.via === 'tern') {
    try { return await sendViaTern(t, dest.ownerId, text, { steer, startIfEnded, wait, timeoutMs }); }
    catch (e) { e.via = 'tern'; throw e; }
  }
  if (dest.via === 'codex-queue') return sendViaDesktopQueue(threadId, t.rollout_path, text, { steer, wait, timeoutMs });
  if (dest.via !== 'ipc') return sendViaServer(threadId, text, { steer, wait, timeoutMs, startIfEnded, rollout: t.rollout_path }, dest);
  const { ownerId, opened } = dest;
  // Read state only after loading: opening can start a turn for queued messages.
  // Codex has been seen to lose a large thread's session file while the thread keeps running
  // in the app. The app still accepts messages by thread id, so without the file, --steer
  // means "steer the running turn" and its absence means "start a turn".
  const s = fs.existsSync(t.rollout_path) ? turnState(t.rollout_path) : { status: steer ? 'active' : 'idle', turnId: '(session file missing)' };
  return withIpc(async ipc => {
    let result;
    // The session file can show a turn as running that the app has already ended, for
    // example after the machine crashed mid-turn: the file never got the turn's end. With
    // --start-if-ended, the app's own answer decides: if it says the turn ended, start one.
    let ended = false;
    if (s.status === 'active') {
      if (!steer && !startIfEnded) throw new Fail('thread-busy', busyHint(s.turnId));
      const id = randomUUID();
      try {
        const res = await ipc.request('thread-follower-steer-turn', {
          conversationId: threadId, clientUserMessageId: id,
          input: [{ type: 'text', text, text_elements: [] }],
          restoreMessage: { id, text, context: {} },
        }, ownerId);
        if (!steer) throw new Fail('thread-busy', busyHint(s.turnId));
        result = { mode: 'steer', turnId: res.result?.result?.turnId ?? null };
      } catch (e) {
        if (!(startIfEnded && /already ended/.test(String(e?.message ?? e)))) throw e;
        ended = true;
      }
    }
    if (s.status === 'active' && !ended) {
      // steered above
    } else {
      const res = await ipc.request('thread-follower-start-turn', {
        conversationId: threadId,
        turnStart: {
          request: { threadId, clientUserMessageId: randomUUID(), input: [{ type: 'text', text, text_elements: [] }] },
          context: { inheritThreadSettings: true },
        },
      }, ownerId);
      const turnId = res.result?.result?.turn?.id;
      if (typeof turnId !== 'string') throw new Fail('invalid-start-turn-response', JSON.stringify(res.result).slice(0, 300));
      result = { mode: 'start', turnId };
    }
    result = { accepted: true, threadId, ownerClientId: ownerId, openedInApp: opened, ...result };
    if (wait && result.turnId) {
      ipc.close();
      const done = await waitIdle(threadId, { turnId: result.turnId, timeoutMs });
      result = { ...result, turnStatus: done.lastTurnStatus, lastAgentMessage: done.lastAgentMessage };
    }
    return result;
  }, START_TIMEOUT_MS);
}

// Protocol reminders printed with command output (as `rule: ...`), so the rule that governs
// what to do next is in front of the caller at the moment it acts.
const RULES = {
  start: 'new turn: one handoff or follow-up per turn; the RESULT ends it. New work for a busy thread: send --queue.',
  steer: "steer is input for THIS turn's work only (answer its question, correct it). New follow-up work: send --queue, never --steer.",
  queued: 'queued: delivered as a new turn when the running turn ends; `queue <thread>` lists it, `queue <thread> rm <id>` removes it.',
  active: 'active turn: queue new work (send --queue); steer only to answer or correct it. Past its timebox: act on it now.',
  questions: 'answer with send --steer: an answer is input for this turn.',
  done: 'read the full reply and RESULT before acting, and check its claims against the evidence.',
  stalled: "stalled: inspect and act in this turn; don't just wait again.",
  created: 'new thread: track it with a name, and give it one handoff with its timebox.',
  result: 'read the full RESULT before acting and check its claims against the evidence; then send the next work as a new turn (send --queue).',
  idle: 'turn ended: read the reply in full; send the next work as a new turn (send --queue).',
  broken: 'broken session: the coordinator replaces it in this turn (up to the 7-session limit) and moves its jobs to healthy sessions; never just exclude it.',
  stranded: 'stranded: tell the coordinator to send that job once to its free session now (a new turn), then check it starts.',
  shared: 'SHARED-REPLY: one reply followed several open questions; check it answers each one, and answer any it does not, one reply per question.',
  overdue: 'overdue: act in this turn. Judge liveness (no output past the expected time is a stall), correct it by steer or stop it, and queue any new work; never carry it forward.',
};
const busyHint = turnId => `turn ${turnId} is running. New work: --queue (delivered when it ends). --steer only to answer or correct this turn.`;

// A per-thread follow-up queue. A message queued for a busy thread is delivered as a new turn
// when the running turn ends, one message per turn, by a detached deliverer (one per thread).
const QUEUE_DIR = path.join(CODEX_HOME, 'codex-app-link-queue');
const queueFile = id => path.join(QUEUE_DIR, `${id}.json`);
function readQueue(id) {
  try { return JSON.parse(fs.readFileSync(queueFile(id), 'utf8')); } catch { return []; }
}
function writeQueue(id, items) {
  fs.mkdirSync(QUEUE_DIR, { recursive: true });
  const tmp = `${queueFile(id)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(items, null, 1));
  fs.renameSync(tmp, queueFile(id));
}
function delivererAlive(id) {
  try { const pid = Number(fs.readFileSync(`${queueFile(id)}.lock`, 'utf8')); process.kill(pid, 0); return pid; } catch { return 0; }
}
function startDeliverer(id) {
  if (delivererAlive(id)) return;
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'deliver', id],
    { detached: true, stdio: 'ignore' });
  child.unref();
}
function enqueue(threadId, text, turnId, via, open) {
  const items = readQueue(threadId);
  const item = { id: randomUUID().slice(0, 8), queuedAt: new Date().toISOString(), afterTurn: turnId, text };
  if (via === 'tern') item.ternOnly = true;
  if (!open) item.open = false;
  items.push(item);
  writeQueue(threadId, items);
  startDeliverer(threadId);
  return { accepted: true, threadId, mode: 'queued', queueId: item.id, position: items.length, afterTurn: turnId };
}
async function deliver(threadId) {
  const lock = `${queueFile(threadId)}.lock`;
  if (delivererAlive(threadId)) return;
  fs.mkdirSync(QUEUE_DIR, { recursive: true });
  fs.writeFileSync(lock, String(process.pid));
  try {
    for (;;) {
      if (!readQueue(threadId).length) return;
      const w = await waitIdle(threadId, { settleMs: 20_000, timeoutMs: 24 * 3600_000, forDelivery: true });
      if (w.result !== 'done') continue;
      const items = readQueue(threadId);
      if (!items.length) return;
      const item = items[0];
      // Claim before sending: the app can start the turn and still fail or time out its reply, and
      // an item left queued would then be delivered twice.
      const before = turnState(locate(threadId).rollout_path).turnId;
      writeQueue(threadId, items.slice(1));
      try { await send(threadId, item.text, { open: item.open, ternOnly: item.ternOnly }); }
      catch (e) {
        if (e.ambiguous) throw e; // A late Tern receipt must not cause a second delivery.
        const started = !item.ternOnly && turnState(locate(threadId).rollout_path).turnId !== before;
        if (!started) writeQueue(threadId, [item, ...readQueue(threadId)]);
        if (e.code === 'thread-busy' || started) continue;
        throw e;
      }
    }
  } finally { try { if (Number(fs.readFileSync(lock, 'utf8')) === process.pid) fs.unlinkSync(lock); } catch { /* gone */ } }
}

// New thread via the CLI. The CLI runs the first turn and exits, which releases
// the thread so the desktop app can load it.
async function create({ cwd, prompt, extra = [], timeoutMs }) {
  if (!cwd || !fs.existsSync(cwd)) throw new Fail('invalid-cwd', cwd);
  if (!prompt || !prompt.trim()) throw new Fail('empty-prompt');
  const args = ['exec', '--json', '-C', cwd, ...extra, prompt];
  return new Promise((resolve, reject) => {
    const child = spawn(CODEX_BIN, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let threadId = null, finalMessage = null, err = '', out = '';
    const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Fail('create-timeout')); }, timeoutMs ?? 30 * 60_000);
    child.stdout.on('data', d => {
      out += d.toString();
      let i;
      while ((i = out.indexOf('\n')) >= 0) {
        const line = out.slice(0, i); out = out.slice(i + 1);
        try {
          const ev = JSON.parse(line);
          if (ev.type === 'thread.started') threadId = ev.thread_id;
          if (ev.type === 'item.completed' && ev.item?.type === 'agent_message') finalMessage = ev.item.text;
        } catch { /* non-JSON noise */ }
      }
    });
    child.stderr.on('data', d => { err += d.toString(); });
    child.on('close', code => {
      clearTimeout(timer);
      if (!threadId) return reject(new Fail('no-thread-id', err.trim().split('\n').slice(-3).join(' | ')));
      resolve({ threadId, exitCode: code, cwd, finalMessage });
    });
  });
}

// ---------- Manager kit: registry, results, watch ----------

// A per-project registry names the threads a manager tracks, so commands take
// `sol-b` instead of a UUID and `watch --tracked` knows what to follow. It lives
// at the git root as .codex-app-link.json (override: --registry or
// CODEX_APP_LINK_REGISTRY), so every manager of the project shares it.
function registryPath(opt = {}) {
  if (opt.registry) return path.resolve(String(opt.registry));
  if (process.env.CODEX_APP_LINK_REGISTRY) return path.resolve(process.env.CODEX_APP_LINK_REGISTRY);
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  return path.join(r.status === 0 ? r.stdout.trim() : process.cwd(), '.codex-app-link.json');
}

function loadRegistry(file) {
  try {
    const reg = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { ...reg, threads: Array.isArray(reg.threads) ? reg.threads : [] };
  } catch { return { threads: [] }; }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveRef(ref, reg) {
  if (ref === undefined) throw new Fail('missing-thread', 'pass a thread ID or a tracked name');
  if (UUID.test(ref)) return ref;
  const hit = reg.threads.find(t => t.name.toLowerCase() === String(ref).toLowerCase());
  if (!hit) throw new Fail('unknown-thread-name', `${ref} is not in the registry; run "track list"`);
  return hit.id;
}

const nameOf = (id, reg) => reg.threads.find(t => t.id === id)?.name ?? id.slice(0, 8);

function track(action, pos, opt, file) {
  const reg = loadRegistry(file);
  if (action === 'add') {
    const id = pos[0];
    if (!UUID.test(id || '')) throw new Fail('invalid-thread-id', id);
    if (!opt.name || opt.name === true) throw new Fail('missing-name', 'track add <id> --name NAME [--role ROLE] [--note TEXT]');
    locate(id);
    const entry = { id, name: String(opt.name), role: opt.role ? String(opt.role) : null, note: opt.note ? String(opt.note) : null,
      added: new Date().toISOString() };
    reg.threads = reg.threads.filter(t => t.id !== id && t.name.toLowerCase() !== entry.name.toLowerCase());
    reg.threads.push(entry);
  } else if (action === 'rm') {
    const before = reg.threads.length;
    reg.threads = reg.threads.filter(t => t.name.toLowerCase() !== String(pos[0]).toLowerCase() && t.id !== pos[0]);
    if (reg.threads.length === before) throw new Fail('unknown-thread-name', pos[0]);
  } else if (action !== 'list') {
    throw new Fail('invalid-track-action', 'track add|rm|list');
  }
  if (action !== 'list') fs.writeFileSync(file, JSON.stringify(reg, null, 2) + '\n');
  return reg.threads.map(t => {
    let s = { status: 'unknown' };
    try { s = turnState(locate(t.id).rollout_path); } catch (e) { s = { status: e.code || 'error' }; }
    return { name: t.name, id: t.id, role: t.role, status: s.status, note: t.note };
  });
}

// RESULT blocks: the line that starts with the marker, plus the key=value lines
// and indented continuations after it, inside or outside a code fence. A space
// followed by `key=` starts a new field, so `branch=x head=y` splits in two.
const KEY_START = /\s+(?=[A-Za-z_][\w.-]*=)/;

function extractResult(text, marker = 'RESULT') {
  if (!text) return null;
  const lines = String(text).split('\n');
  const starts = l => { const t = l.trim(); return t === marker || t.startsWith(`${marker} `); };
  let start = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (starts(lines[i])) { start = i; break; }
  if (start < 0) return null;
  const block = [];
  for (let i = start; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*```/.test(l)) break;
    if (i > start && !l.trim()) {
      if (/^\s*[A-Za-z_][\w.-]*=/.test(lines[i + 1] || '')) continue;
      break;
    }
    block.push(l);
  }
  const fields = {};
  let last = null;
  const add = (k, v) => { fields[k] = fields[k] === undefined ? v : `${fields[k]}\n${v}`; last = k; };
  block.forEach((l, n) => {
    const body = n === 0 ? l.trim().slice(marker.length).trim() : l;
    if (n > 0 && !/^\s*[A-Za-z_][\w.-]*=/.test(body)) {
      if (last && body.trim()) fields[last] += `\n${body.trim()}`;
      return;
    }
    for (const part of body.trim().split(KEY_START)) {
      const eq = part.indexOf('=');
      if (eq > 0) add(part.slice(0, eq), part.slice(eq + 1).trim());
    }
  });
  return { raw: block.join('\n'), fields };
}

function latestResult(rolloutPath, marker, turns = 10) {
  const done = completedTurns(rolloutPath, turns).filter(t => t.message);
  for (const t of done.reverse()) {
    const r = extractResult(t.message, marker);
    if (r) return { turnId: t.turnId, completedAt: t.completedAt, ...r };
  }
  return null;
}

// watch: one event stream for many threads, one line per event, for a
// background monitor. Events:
//   STARTED   a turn began (also after compaction or a resume)
//   QUESTION  a formal request_user_input* question, with options; answer with send --steer.
//             Also found by re-checking the running turn for pending questions whenever the file grows.
//   APPROVAL  an approval-request event
//   COMPACTED the thread compacted its context
//   MAINTENANCE a configured maintenance controller paused or resumed the worker (see AUTOMATION)
//   RESULT    a reply matching --expect, reported when it is written (mid-turn too), one line per match
//   PAUSED    the thread settled idle WITHOUT matching --expect: it stopped short, so resume it
//   DONE      the thread settled idle (no --expect given)
//   STALLED   active, but no session write for --stall seconds (verify before acting)
//   MISSING   the thread's session file is gone (reported once; other threads keep being watched)
//   FOUND     a missing session file is available again; read the thread for anything missed
//   UNPARSED  a complete session line failed to parse; an event may be lost, so read the thread
// --cursor FILE saves offsets and turn state after every poll, so a re-armed watch
// continues exactly where the last one stopped and misses nothing in between.
async function watch(ids, reg, { expect = null, settleMs = 45_000, stallMs = 45 * 60_000, pollMs = 5_000,
  timeoutMs = null, cursorFile = null } = {}) {
  const expectRe = expect ? new RegExp(expect, 'm') : null;
  if (cursorFile) {
    // Two watches sharing a cursor each advance it past events the other then never reports.
    const lock = `${cursorFile}.lock`;
    let holder = null;
    try { holder = Number(fs.readFileSync(lock, 'utf8')); } catch { /* no lock */ }
    if (holder && holder !== process.pid) {
      let alive = false;
      try { process.kill(holder, 0); alive = true; } catch { /* stale lock */ }
      if (alive) throw new Fail('cursor-in-use', `another watch (pid ${holder}) is using ${cursorFile}; stop it first`);
    }
    fs.writeFileSync(lock, String(process.pid));
    const release = () => { try { if (Number(fs.readFileSync(lock, 'utf8')) === process.pid) fs.unlinkSync(lock); } catch { /* gone */ } };
    process.on('exit', release);
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { release(); process.exit(130); });
  }
  const saved = cursorFile && fs.existsSync(cursorFile) ? JSON.parse(fs.readFileSync(cursorFile, 'utf8')) : {};
  const threads = ids.map(id => {
    const file = locate(id).rollout_path;
    const prev = saved[id];
    if (!fs.existsSync(file)) {
      // The session file is gone (seen when Codex dropped a large rollout). Keep watching the
      // other threads; MISSING is reported once and FOUND if the file comes back.
      return { id, file, offset: 0, active: false, lastMessage: null, idleSince: null,
        classified: true, stallWarned: false, missing: true, missingWarned: false };
    }
    if (prev && prev.file === file && prev.offset <= fs.statSync(file).size) return { id, ...prev };
    const s = turnState(file);
    return { id, file, offset: fs.statSync(file).size, active: s.status === 'active', lastMessage: s.lastAgentMessage,
      idleSince: null, classified: true, stallWarned: false };
  });
  const WATCH_RULES = { QUESTION: RULES.questions, STALLED: RULES.stalled, DONE: RULES.done, PAUSED: RULES.done };
  const emit = (t, kind, detail = '') => {
    const ts = new Date().toISOString().slice(11, 19);
    const rule = WATCH_RULES[kind] ? ` | rule: ${WATCH_RULES[kind]}` : '';
    console.log(`${ts} ${kind} ${nameOf(t.id, reg)}${detail ? ` ${String(detail).replace(/\s+/g, ' ').slice(0, MESSAGE_LIMIT)}` : ''}${rule}`);
  };
  // Every matching line is a result: one reply can close several pieces of work.
  const emitResults = (t, msg) => {
    const lines = msg.split('\n').filter(l => expectRe.test(l));
    for (const line of lines.length ? lines : [msg.slice(0, MESSAGE_LIMIT)]) emit(t, 'RESULT', line);
  };
  const deadline = timeoutMs ? Date.now() + timeoutMs : Infinity;
  for (;;) {
    for (const t of threads) {
      if (!fs.existsSync(t.file)) {
        let relocated = null;
        try { relocated = locate(t.id).rollout_path; } catch { /* index unavailable */ }
        if (relocated && relocated !== t.file && fs.existsSync(relocated)) {
          t.file = relocated;
        } else {
          if (!t.missingWarned) {
            t.missingWarned = true; t.missing = true;
            emit(t, 'MISSING', `session file not found: ${t.file}; check the thread in the app`);
          }
          continue;
        }
      }
      if (t.missing) {
        // Read from the file's current end: replaying a rebuilt history would repeat old events.
        t.missing = false; t.missingWarned = false; t.offset = fs.statSync(t.file).size;
        emit(t, 'FOUND', `session file available again: ${t.file}; read the thread for anything missed`);
      }
      const size = fs.statSync(t.file).size;
      if (size > t.offset) {
        const fd = fs.openSync(t.file, 'r');
        const want = Buffer.alloc(size - t.offset);
        const got = fs.readSync(fd, want, 0, want.length, t.offset);
        fs.closeSync(fd);
        const buf = want.subarray(0, got); // a read can return fewer bytes than the size reported
        // offset always marks the end of the last complete line, so a line still being written
        // is simply read again next poll, as after a restart. Only complete lines are decoded:
        // a read can also end inside a multi-byte character.
        const end = buf.lastIndexOf(0x0a) + 1;
        t.offset += end;
        const lines = buf.subarray(0, end).toString('utf8').split('\n');
        for (const line of lines) {
          if (!line.trim()) continue;
          let rec;
          try { rec = JSON.parse(line); } catch (e) {
            // A complete line that fails to parse means a lost event: never drop it silently.
            emit(t, 'UNPARSED', `${line.length} chars at offset ${t.offset}: ${e.message}`);
            continue;
          }
          const p = rec.payload || {};
          if (rec.type === 'compacted') emit(t, 'COMPACTED');
          if (rec.type === 'event_msg' && p.type === 'task_started') {
            t.active = true; t.classified = false; t.idleSince = null; t.stallWarned = false; t.reported = [];
            t.turnStartedAt = Date.parse(rec.timestamp) || Date.now();
            emit(t, 'STARTED', `turn=${p.turn_id}`);
          } else if (rec.type === 'event_msg' && (p.type === 'task_complete' || p.type === 'turn_aborted')) {
            // Every completion is classified once, even for a turn that began before this watch.
            t.active = false; t.idleSince = Date.now(); t.classified = false;
            if (p.type === 'task_complete') t.lastMessage = p.last_agent_message ?? t.lastMessage;
            // A reply that matches --expect is reported at once: a maintenance or chained turn
            // starting inside the settle window would otherwise hide it. Settle still applies
            // to replies that don't match, where a following turn may yet finish the work.
            t.lastSeenEnd = p.turn_id ?? t.lastSeenEnd;
            if (expectRe && p.type === 'task_complete' && typeof p.last_agent_message === 'string'
              && expectRe.test(p.last_agent_message)) {
              t.classified = true;
              // Already reported when it was written mid-turn (below): don't repeat it.
              if (!(t.reported || []).includes(p.last_agent_message)) {
                emitResults(t, p.last_agent_message);
                t.reported = [...(t.reported || []), p.last_agent_message];
              }
            }
          } else if (rec.type === 'response_item' && p.type === 'message' && p.role === 'assistant'
            && expectRe && expectRe.test(userText(p))) {
            // A worker can finish one piece of work and carry on in the same turn (for example,
            // queued work steered into it). Its result is reported the moment it is written,
            // not only when the turn ends.
            const text = userText(p);
            t.reported = [...(t.reported || []), text];
            emitResults(t, text);
          } else if (rec.type === 'response_item' && p.type === 'message' && p.role === 'user'
            && automationKind(userText(p))) {
            // A maintenance controller normally resumes after its own pause, but it may decide the work
            // is done and skip the resume. PAUSED then catches a wrong call.
            emit(t, 'MAINTENANCE', automationKind(userText(p)) === 'pause' ? 'pause requested' : 'resume sent');
          } else if (rec.type === 'event_msg' && String(p.type || '').toLowerCase().includes('approval')) {
            emit(t, 'APPROVAL', p.type);
          } else if (rec.type === 'response_item' && p.type === 'function_call' && String(p.name || '').startsWith('request_user_input')) {
            let qs = [];
            try { qs = JSON.parse(p.arguments || '{}').questions || []; } catch { /* malformed */ }
            t.askedIds = [...(t.askedIds || []), p.call_id];
            for (const q of qs) {
              const opts = (q.options || []).map(o => (typeof o === 'string' ? o : o.label ?? JSON.stringify(o)));
              emit(t, 'QUESTION', `${q.title ?? ''}${opts.length ? ` [options: ${opts.join(' | ')}]` : ''}`);
            }
          }
        }
      }
      // Safety net: the incremental read has been seen to pass records without reporting them
      // (a replay of the same file reports them). Whenever the file grows, ask it directly what
      // the current turn is, which questions are pending and how the last turn ended, exactly as
      // the status and questions commands do, and report anything not yet reported.
      if (size !== t.checkedAt) {
        t.checkedAt = size;
        const st = turnState(t.file);
        if (st.status === 'active') {
          t.turnStartedAt = st.startedAt ?? t.turnStartedAt ?? 0;
          for (const q of pendingQuestions(t.file, t.turnStartedAt)) {
            if ((t.askedIds || []).includes(q.callId)) continue;
            t.askedIds = [...(t.askedIds || []), q.callId];
            for (const item of q.questions) {
              emit(t, 'QUESTION', `${item.title}${item.options.length ? ` [options: ${item.options.join(' | ')}]` : ''}`);
            }
          }
        } else if (st.status === 'idle' && st.lastTurnId && st.lastTurnId !== t.lastSeenEnd) {
          t.lastSeenEnd = st.lastTurnId;
          const msg = st.lastAgentMessage || '';
          if (t.active) { t.active = false; t.idleSince = Date.now(); t.classified = false; t.lastMessage = msg; }
          if (expectRe && expectRe.test(msg) && !(t.reported || []).includes(msg)) {
            emitResults(t, msg);
            t.reported = [...(t.reported || []), msg];
            t.classified = true;
          }
        }
      }
      const now = Date.now();
      if (!t.active && t.idleSince && !t.classified && now - t.idleSince >= settleMs) {
        t.classified = true;
        const msg = t.lastMessage || '';
        if (!expectRe) emit(t, 'DONE', msg.slice(0, MESSAGE_LIMIT));
        else if (expectRe.test(msg)) { if (!(t.reported || []).includes(msg)) emitResults(t, msg); }
        else emit(t, 'PAUSED', msg.slice(0, MESSAGE_LIMIT));
      }
      if (t.active && !t.stallWarned && now - fs.statSync(t.file).mtimeMs >= stallMs) {
        t.stallWarned = true;
        emit(t, 'STALLED', `no session write for ${Math.round((now - fs.statSync(t.file).mtimeMs) / 1000)}s; verify before acting`);
      }
    }
    if (cursorFile) {
      const state = Object.fromEntries(threads.map(({ id, reported, ...rest }) => [id, rest]));
      fs.writeFileSync(cursorFile, JSON.stringify(state));
    }
    if (Date.now() >= deadline) return;
    await sleep(pollMs);
  }
}

// ---------- CLI ----------

function parse(argv) {
  const pos = [], opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { opt._rest = argv.slice(i + 1); break; }
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) opt[k] = true; else { opt[k] = v; i++; }
    } else pos.push(a);
  }
  return { pos, opt };
}

function textArg(opt) {
  if (opt.file) return fs.readFileSync(opt.file, 'utf8');
  if (typeof opt.text === 'string') return opt.text;
  if (opt.stdin) return fs.readFileSync(0, 'utf8');
  return null;
}

const USAGE = `codex-thread <command>     (<thread> = a thread ID or a name from "track")
  launch                                   start ChatGPT.app with local App Link control
  status  <thread>                         turn state, last reply, whether the app has it loaded
  read    <thread> [--last N]              last N completed turns' final replies (default 1)
  wait    <thread> [--timeout SEC=10800] [--settle SEC=45] [--stall SEC=2700] [--poll SEC=15] [--turn ID]
          [--until-question] [--expect REGEX]
                                           block until the THREAD is idle for --settle seconds; prints
                                           result done|stalled|timeout (exit 0|3|4) plus lastAgentMessage.
                                           --until-question: also return result=question (exit 5) when the
                                           thread asks a new formal question; answer it with send --steer.
                                           --expect: a finish whose last reply doesn't match REGEX is
                                           result=paused (exit 6), meaning it stopped short and needs a resume
  questions <thread> [--all] [--since ISO] formal questions (request_user_input*); unanswered by default.
                                           Exit 5 if any are pending
  result  <thread> [--marker RESULT] [--turns N]
                                           the latest RESULT block in the last N replies (default 10),
                                           parsed into key=value fields. Exit 6 if there is none
  watch   (<thread>... | --tracked) [--expect REGEX] [--settle SEC=45] [--stall SEC=2700] [--poll SEC=5]
          [--cursor FILE] [--timeout SEC] [--pause-pattern RE] [--resume-pattern RE]
                                           one line per event across threads: STARTED QUESTION APPROVAL
                                           COMPACTED MAINTENANCE RESULT PAUSED DONE STALLED. --cursor resumes exactly
                                           where the last watch stopped
  track   add <id> --name NAME [--role ROLE] [--note TEXT] | rm <name> | list   [--registry FILE]
                                           the project's thread registry (<git root>/.codex-app-link.json)
  send    <thread> (--text T | --file F | --stdin) [--queue | --steer] [--wait] [--timeout SEC] [--no-open]
                                           [--start-if-ended]: the session file shows a running turn the app
                                           already ended (a crash mid-turn): start a new turn
  new     --cwd DIR (--text T | --file F) [--no-open] [--timeout SEC] [-- <extra codex exec args>]
  open    <thread>                         make the app load the thread (background deep link)
  access  <thread> full [--no-open]        set the thread's access like the composer's selector (Full access);
                                           current desktop updates the live reviewer and next turn’s profile
  list    [--limit N] [--cwd DIR]          recent threads from the local index
  queue   <thread> [rm QUEUE_ID | clear]   queued follow-ups for a busy thread (send --queue adds one)
  interrupt <thread>                       stop the running turn (as the app's stop button)
  fork    <thread>                         new thread with this one's history (app-server thread/fork)
  rules   [--json]                         the protocol reminders commands print as rule: lines
  version                                  plugin version and this script's path`;

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { pos, opt } = parse(rest);
  const timeoutMs = opt.timeout ? Number(opt.timeout) * 1000 : undefined;
  const regFile = registryPath(opt);
  const reg = loadRegistry(regFile);
  configureAutomation(reg, opt);
  if (['status', 'read', 'wait', 'questions', 'result', 'send', 'open', 'access', 'queue', 'deliver', 'fork', 'interrupt'].includes(cmd)) pos[0] = resolveRef(pos[0], reg);
  let out;
  switch (cmd) {
    case 'launch': out = await launch(); break;
    case 'status': out = await status(pos[0]); break;
    case 'read': {
      const t = locate(pos[0]);
      out = { threadId: pos[0], turns: completedTurns(t.rollout_path, Number(opt.last || 1)) };
      break;
    }
    case 'wait': {
      const sec = k => (opt[k] !== undefined ? Number(opt[k]) * 1000 : undefined);
      out = await waitIdle(pos[0], { turnId: opt.turn || null, timeoutMs, settleMs: sec('settle'), stallMs: sec('stall'),
        pollMs: sec('poll'), untilQuestion: !!opt['until-question'] });
      if (out.result === 'done' && typeof opt.expect === 'string' && !new RegExp(opt.expect, 'm').test(out.lastAgentMessage || '')) {
        out = { ...out, result: 'paused' };
      }
      // exit codes: 0 done, 3 stalled, 4 timeout, 5 question, 6 paused (output is printed in every case)
      process.exitCode = { stalled: 3, timeout: 4, question: 5, paused: 6 }[out.result] ?? 0;
      out = { ...out, rule: { done: RULES.done, paused: RULES.done, stalled: RULES.stalled, question: RULES.questions }[out.result] ?? null };
      break;
    }
    case 'result': {
      const marker = typeof opt.marker === 'string' ? opt.marker : 'RESULT';
      const r = latestResult(locate(pos[0]).rollout_path, marker, Number(opt.turns || 10));
      if (!r) { out = { result: 'none', marker }; process.exitCode = 6; break; }
      out = opt.json ? r : `${Object.entries(r.fields).map(([k, v]) => `${k}=${v}`).join('\n')}\nrule: ${RULES.done}`;
      break;
    }
    case 'watch': {
      const ids = opt.tracked ? reg.threads.map(t => t.id) : pos.map(r => resolveRef(r, reg));
      if (!ids.length) throw new Fail('nothing-to-watch', 'pass thread IDs or names, or --tracked with a registry');
      const sec = k => (opt[k] !== undefined ? Number(opt[k]) * 1000 : undefined);
      await watch(ids, reg, { expect: typeof opt.expect === 'string' ? opt.expect : null, settleMs: sec('settle'),
        stallMs: sec('stall'), pollMs: sec('poll'), timeoutMs, cursorFile: typeof opt.cursor === 'string' ? path.resolve(opt.cursor) : null });
      return;
    }
    case 'track': out = track(pos[0], pos.slice(1), opt, regFile); break;
    case 'version': {
      const here = path.dirname(fileURLToPath(import.meta.url));
      let version = 'unknown';
      try { version = JSON.parse(fs.readFileSync(path.join(here, '../../../.claude-plugin/plugin.json'), 'utf8')).version; } catch { /* not in a plugin */ }
      out = { version, script: fileURLToPath(import.meta.url), registry: regFile };
      break;
    }
    case 'questions': {
      const t = locate(pos[0]);
      const since = opt.since ? Date.parse(opt.since) : 0;
      if (opt.since && Number.isNaN(since)) throw new Fail('invalid-since', opt.since);
      const all = questionsIn(t.rollout_path, since);
      const shown = opt.all ? all : all.filter(q => !q.answeredAt);
      const pending = all.filter(q => !q.answeredAt).length;
      out = opt.json ? { threadId: pos[0], pending, sharedReplies: all.filter(q => q.sharedReply).length, questions: shown }
        : { pending, asked: all.length, sharedReplies: all.filter(q => q.sharedReply).length || null,
          message: shown.length ? formatQuestions(shown) : null,
          rule: pending ? RULES.questions : all.some(q => q.sharedReply) ? RULES.shared : null };
      process.exitCode = pending ? 5 : 0;
      break;
    }
    case 'send': {
      if (opt.queue && opt.steer) throw new Fail('queue-or-steer', 'pass --queue (new work) or --steer (input for this turn), not both');
      const text = textArg(opt);
      try { out = await send(pos[0], text, { steer: !!opt.steer, wait: !!opt.wait, timeoutMs, open: !opt['no-open'], startIfEnded: !!opt['start-if-ended'] }); }
      catch (e) {
        if (!(opt.queue && e.code === 'thread-busy')) throw e;
        out = enqueue(pos[0], text, turnState(locate(pos[0]).rollout_path).turnId, e.via, !opt['no-open']);
      }
      out = { ...out, rule: RULES[out.mode === 'start' ? 'start' : out.mode] ?? null };
      break;
    }
    case 'queue': {
      const items = readQueue(pos[0]);
      if (pos[1] === 'rm') {
        const kept = items.filter(x => x.id !== pos[2]);
        writeQueue(pos[0], kept);
        out = kept.length < items.length ? { removed: pos[2], queued: kept.length }
          : { removed: null, reason: 'not queued (already delivered or never queued)', queued: kept.length };
        break;
      }
      if (pos[1] === 'clear') { writeQueue(pos[0], []); out = { cleared: items.length }; break; }
      if (items.length) startDeliverer(pos[0]);
      out = items.length ? items.map(x => ({ queueId: x.id, queuedAt: x.queuedAt, afterTurn: x.afterTurn,
        message: x.text.replace(/\s+/g, ' ').slice(0, 160) })) : { queued: 0 };
      break;
    }
    case 'deliver': await deliver(pos[0]); return;
    case 'interrupt': {
      // Stop the running turn, as the app's stop button does. Only the expected (current) turn is stopped.
      const tt = locate(pos[0]);
      const s = turnState(tt.rollout_path);
      if (s.status !== 'active') { out = { interrupted: false, reason: 'no running turn', turnId: s.turnId }; break; }
      const target = await route(pos[0]);
      const appOwner = target.ownerId;
      if (target.via === 'ipc') {
        const r = await withIpc(ipc => ipc.request('thread-follower-interrupt-turn',
          { conversationId: pos[0], mode: 'user-stop', expectedTurnId: s.turnId }, appOwner), 15000);
        out = { interrupted: true, turnId: r.result?.result?.interruptedTurnId ?? s.turnId };
      } else if (target.via === 'tern') {
        await dispatchTern(tt, appOwner, s, 'turn/interrupt', {});
        out = { interrupted: true, turnId: s.turnId, via: target.via };
      } else if (target.via === 'daemon' || target.via === 'desktop') {
        await withServer(d => d.request('turn/interrupt', { threadId: pos[0], turnId: s.turnId }), START_TIMEOUT_MS, target.endpoint);
        out = { interrupted: true, turnId: s.turnId, via: target.via };
      } else if (target.via === 'codex-queue') {
        throw new Fail('restart-required', 'use codex-thread launch for interruption');
      } else throw new Fail('not-loaded', 'neither the app nor the daemon holds this thread');
      out.rule = 'interrupted: say why in your next message to the thread, sent as a new turn.';
      break;
    }
    case 'fork': {
      // A fork is a new thread with the source's history, started by a process that reads the current
      // config (model, context window, auto-compaction limit). The source keeps running until stopped.
      const target = await route(pos[0]);
      const r = await withServer(d => d.request('thread/fork', { threadId: pos[0], excludeTurns: true }), 60000, target.endpoint);
      const forkId = r.thread?.id ?? r.threadId ?? null;
      out = { source: pos[0], fork: forkId, raw: forkId ? undefined : JSON.stringify(r).slice(0, 400),
        rule: 'fork: archive or stop the source so two threads never do the same work; track the fork under the old name.' };
      break;
    }
    case 'rules': out = opt.json ? RULES : Object.entries(RULES).map(([k, v]) => `${k}: ${v}`).join('\n'); break;
    case 'open': {
      locate(pos[0]);
      const { via, ownerId, opened } = await ensureLoaded(pos[0]);
      out = { threadId: pos[0], via, ownerId, opened };
      break;
    }
    case 'access': out = await access(pos[0], pos[1], { open: !opt['no-open'] }); break;
    case 'new': {
      const created = await create({ cwd: opt.cwd, prompt: textArg(opt), extra: opt._rest || [], timeoutMs });
      let loaded = { ownerId: null, opened: false }, loadError = null;
      if (!opt['no-open']) {
        try { loaded = await ensureLoaded(created.threadId); } catch (e) { loadError = e.code || e.message; }
      }
      out = { ...created, loadedInApp: !!loaded.ownerId || loaded.via === 'codex-queue', ownerClientId: loaded.ownerId, loadError, rule: RULES.created };
      break;
    }
    case 'list': {
      const sql = `SELECT id, title, cwd, datetime(updated_at,'unixepoch') AS updated FROM threads
        WHERE archived = 0 ${opt.cwd ? 'AND cwd = ?' : ''} ORDER BY updated_at DESC LIMIT ?`;
      out = query(sql, ...(opt.cwd ? [String(opt.cwd)] : []), Number(opt.limit || 10));
      if (!opt.json) out = out.map(r => ({ id: r.id, updated: r.updated, name: JSON.stringify(String(r.title || '').replace(/\s+/g, ' ').slice(0, 70)) }));
      break;
    }
    default: console.error(USAGE); process.exit(2);
  }
  console.log(opt.json ? JSON.stringify(out) : toText(out));
}

// Compact default output (token-cheap for agents): scalar fields as one
// `key=value` line, then any agent message / reply text raw, unescaped.
// Bulky or rarely needed fields are dropped; use --json for everything.
const OMIT = new Set(['rolloutPath', 'title', 'cwd', 'model', 'archived', 'ownerClientId', 'threadId']);
const TEXT_FIELDS = ['lastAgentMessage', 'finalMessage', 'message'];
function toText(out) {
  if (Array.isArray(out)) return out.map(r => toText(r)).join('\n');
  if (out === null || typeof out !== 'object') return String(out);
  const kv = [], texts = [];
  for (const [k, v] of Object.entries(out)) {
    if (k === 'rule' || OMIT.has(k) || v === null || v === undefined || v === '') continue;
    if (TEXT_FIELDS.includes(k)) { texts.push(String(v)); continue; }
    if (Array.isArray(v)) { texts.push(v.map(x => (typeof x === 'object' ? toText(x) : String(x))).join('\n---\n')); continue; }
    kv.push(`${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`);
  }
  return [kv.join(' '), ...texts, out.rule ? `rule: ${out.rule}` : null].filter(Boolean).join('\n');
}

main().catch(e => { console.error(JSON.stringify({ error: e.code || 'error', message: e.message })); process.exit(1); });
