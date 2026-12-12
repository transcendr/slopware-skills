import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { messages, writeFrame } from '../skills/codex-app-link/scripts/app-server-socket.mjs';
import { receipt } from '../skills/codex-app-link/scripts/tern.mjs';

const cli = fileURLToPath(new URL('../skills/codex-app-link/scripts/codex-thread.mjs', import.meta.url));
const run = promisify(execFile);

function fixture(t, userHome) {
  const home = fs.mkdtempSync('/tmp/app-link-');
  const db = new DatabaseSync(path.join(home, 'state_5.sqlite'));
  db.exec("CREATE TABLE threads(id TEXT, rollout_path TEXT, cwd TEXT, model TEXT, title TEXT, archived INTEGER, source TEXT DEFAULT 'vscode')");
  t.after(() => { db.close(); fs.rmSync(home, { recursive: true }); });
  const thread = (records, id = randomUUID()) => {
    const log = path.join(home, id + '.jsonl');
    db.prepare('INSERT INTO threads (id,rollout_path,cwd,archived) VALUES(?,?,?,0)').run(id, log, home);
    fs.writeFileSync(log, records.map(r => JSON.stringify(r)).join('\n') + '\n');
    return id;
  };
  const env = { ...process.env, HOME: userHome ?? home, CODEX_HOME: home };
  async function invoke(...args) {
    const { stdout } = await run(process.execPath, [cli, ...args, '--json'], {
      env, cwd: home,
    });
    return JSON.parse(stdout);
  }
  return { home, thread, invoke, env, db };
}

const event = (ordinal, type, turn_id, last_agent_message) =>
  ({ ordinal, type: 'event_msg', payload: { type, turn_id, last_agent_message } });

test('paginated forks inherit only completions before the branch point', async t => {
  const { thread, invoke } = fixture(t);
  const parent = thread([event(1, 'task_complete', 'prior', 'inherited'), event(2, 'task_complete', 'later', 'private to parent')]);
  const child = thread([{ type: 'session_meta', payload: { forked_from_id: parent, forked_from_ordinal_exclusive: 2 } }]);
  const status = await invoke('status', child);
  assert.equal(status.status, 'idle');
  assert.equal(status.lastAgentMessage, 'inherited');
  const { turns } = await invoke('read', child, '--last', '2');
  assert.deepEqual(turns.map(t => t.turnId), ['prior']);
});

test('wait cannot finish in the idle gap before a queued follow-up', async t => {
  const { home, thread, invoke } = fixture(t);
  const id = thread([event(0, 'task_complete', 'prior', 'previous result')]);
  const dir = path.join(home, 'codex-app-link-queue');
  fs.mkdirSync(dir, { recursive: true });
  const queue = path.join(dir, id + '.json');
  fs.writeFileSync(queue, JSON.stringify([{ text: 'next' }]));
  const check = () => invoke('wait', id, '--settle', '0', '--timeout', '0');
  await assert.rejects(check(), e => e.code === 4 && JSON.parse(e.stdout).result === 'timeout');
  fs.writeFileSync(queue, '[]');
  assert.equal((await check()).result, 'done');
});

// A local protocol peer. No real app, credentials, or model calls.
async function fixtureServer(t, home, reply, terminal = false) {
  const dir = path.join(home, terminal ? 'app-server-control' : 'codex-app-link');
  fs.mkdirSync(dir);
  const server = http.createServer();
  server.on('upgrade', (req, socket) => {
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    let buf = Buffer.alloc(0);
    socket.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const len = buf[1] & 127;
        const offset = len === 126 ? 4 : len === 127 ? 10 : 2;
        if (buf.length < offset) return;
        const n = offset === 2 ? len : offset === 4 ? buf.readUInt16BE(2) : Number(buf.readBigUInt64BE(2));
        if (buf.length < offset + 4 + n) return;
        const payload = buf.subarray(offset + 4, offset + 4 + n);
        for (let i = 0; i < n; i++) payload[i] ^= buf[offset + (i % 4)];
        buf = buf.subarray(offset + 4 + n);
        const { method, params, id } = JSON.parse(payload);
        if (method === 'initialized') continue;
        const result = method === 'initialize' ? { codexHome: home } : reply(method, params);
        const body = Buffer.from(JSON.stringify({ id, result }));
        assert.ok(body.length < 126);
        socket.write(Buffer.concat([Buffer.from([129, body.length]), body]));
      }
    });
  });
  server.listen(path.join(dir, terminal ? 'app-server-control.sock' : 'desktop-123.sock'));
  await once(server, 'listening');
  t.after(() => server.close());
}

test('desktop commands address the active turn and never replace steering with a new turn', async t => {
  const { home, thread, invoke } = fixture(t);
  const id = thread([event(0, 'task_started', 'running')]);
  const actions = [];
  let active = true;
  await fixtureServer(t, home, (method, params) => {
    if (method === 'thread/loaded/list') return { data: [id] };
    assert.equal(params.threadId, id);
    if (method === 'thread/turns/list') return { data: [{ id: 'running', status: active ? 'inProgress' : 'completed' }] };
    actions.push({ method, params });
    if (method === 'turn/steer') return { turnId: 'running' };
    if (method === 'turn/start') return { turn: { id: 'next' } };
    if (method === 'thread/fork') return { thread: { id: 'fork-id' } };
    return {};
  });
  const send = (...flags) => invoke('send', id, '--text', 'correction', '--no-open', ...flags);
  await assert.rejects(send(), e => JSON.parse(e.stderr).error === 'thread-busy');
  assert.equal((await send('--steer')).turnId, 'running');
  assert.equal((await invoke('access', id, 'full')).reviewerAppliedTo, 'running');
  assert.equal((await invoke('interrupt', id)).interrupted, true);
  assert.deepEqual(actions.map(a => a.method), ['turn/steer', 'thread/settings/update', 'turn/settings/update', 'turn/interrupt']);
  assert.equal(actions[0].params.expectedTurnId, 'running');
  assert.equal(actions[0].params.input[0].text, 'correction');
  assert.equal(actions[1].params.permissions, ':danger-full-access');
  assert.deepEqual(actions[2].params, { threadId: id, turnId: 'running', approvalsReviewer: 'user' });
  assert.equal(actions[3].params.turnId, 'running');
  active = false;
  await assert.rejects(send('--steer'), e => JSON.parse(e.stderr).error === 'turn-ended');
  await assert.rejects(send(), e => JSON.parse(e.stderr).error === 'thread-busy');
  assert.equal((await send('--start-if-ended')).turnId, 'next');
  assert.equal(actions.filter(a => a.method === 'turn/start').length, 1);
  assert.equal((await invoke('fork', id)).fork, 'fork-id');
});

test('two Codex homes under one user isolate steering and queued work even for the same thread ID', async t => {
  const first = fixture(t);
  const second = fixture(t, first.home);
  const id = randomUUID();
  for (const profile of [first, second]) {
    const turnId = randomUUID();
    profile.thread([event(0, 'task_started', turnId)], id);
    const dir = path.join(profile.home, 'codex-app-link-queue');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify([{ id: 'queued', text: turnId }]));
    await fixtureServer(t, profile.home, (method, params) => {
      if (method === 'thread/loaded/list') return { data: [id] };
      assert.equal(params.threadId, id);
      if (method === 'thread/turns/list') return { data: [{ id: turnId, status: 'inProgress' }] };
      assert.equal(method, 'turn/steer');
      assert.equal(params.expectedTurnId, turnId);
      assert.equal(params.input[0].text, profile.home);
      return { turnId };
    });
  }
  await Promise.all([first, second].map(async profile => {
    const result = await profile.invoke('send', id, '--steer', '--text', profile.home);
    assert.equal(result.mode, 'steer');
  }));
  assert.equal((await second.invoke('queue', id, 'clear')).cleared, 1);
  assert.equal((await second.invoke('status', id)).queued, null);
  assert.equal((await first.invoke('status', id)).queued, 1);
});

test('a connected desktop leaves a terminal-owned thread on its own server', async t => {
  const { home, thread, invoke } = fixture(t);
  const id = thread([event(0, 'task_started', 'terminal')]);
  await fixtureServer(t, home, method => {
    assert.equal(method, 'thread/loaded/list');
    return { data: [] };
  });
  await fixtureServer(t, home, (method, params) => {
    if (method === 'thread/loaded/list') return { data: [id] };
    if (method === 'thread/turns/list') return { data: [{ id: 'terminal', status: 'inProgress' }] };
    assert.equal(method, 'turn/steer');
    assert.equal(params.expectedTurnId, 'terminal');
    return { turnId: 'terminal' };
  }, true);
  assert.equal((await invoke('send', id, '--steer', '--text', 'input')).via, 'daemon');
  await assert.rejects(invoke('access', id, 'full'), e => JSON.parse(e.stderr).error === 'daemon-thread');
});

test('Tern routes by writer and foreground ACP process, preserving busy and draft refusals', async t => {
  const { home, thread, invoke, env, db } = fixture(t);
  const id = thread([event(0, 'task_started', 'running')]);
  const log = path.join(home, id + '.jsonl');
  const locks = path.join(home, 'thread-writer-locks');
  fs.mkdirSync(locks);
  fs.writeFileSync(path.join(locks, id + '.lock'), '');
  const sockets = path.join(home, '.local/share/codex-app-link/tern');
  fs.mkdirSync(sockets, { recursive: true, mode: 0o700 });
  env.PATH = home + path.delimiter + env.PATH;
  for (const [command, body] of Object.entries({
    lsof: 'if [ "$2" = -t ]; then echo 33; else printf "n%s\\n" "$HOME"/thread-writer-locks/*.lock; fi',
    ps: 'case "$3" in 33) echo "22 /bin/codex";; 22) echo "11 /bin/node";; 11) echo "1 /bin/tern";; esac',
    tern: 'echo "{\\"pane\\":$2,\\"foreground\\":{\\"pid\\":$2,\\"argv\\":[\\"tern\\",\\"acp\\"]}}"',
  })) fs.writeFileSync(path.join(home, command), '#!/bin/sh\n' + body + '\n', { mode: 0o700 });

  const watcher = fs.watch(sockets);
  const ready = once(watcher, 'change');
  const child = spawn(process.execPath, [path.join(path.dirname(cli), '../tern/bridge.mjs')], { env, cwd: home });
  t.after(() => { watcher.close(); child.stdin.end(); });
  await Promise.race([ready, once(child, 'exit').then(() => assert.fail('bridge exited before listening'))]);
  watcher.close();
  const sent = [];
  createInterface({ input: child.stdout }).on('line', line => {
    const r = JSON.parse(line);
    const reply = data => child.stdin.write(JSON.stringify({ id: r.id, ...data }) + '\n');
    if (r.op === 'list') return reply({ panes: [44, 11] });
    assert.equal(r.pane, 11);
    sent.push(r.op);
    if (r.text === 'draft') return reply({ error: 'tern-draft-present' });
    const record = r.op === 'interrupt' ? event(2, 'turn_aborted', 'running')
      : event(r.op === 'start' ? 4 : 1, 'item_completed', r.op === 'start' ? 'next' : 'running');
    if (r.text) record.payload.item = { type: 'UserMessage', content: [{ type: 'text', text: r.text.trim() }] };
    if (r.op === 'start') fs.appendFileSync(log, JSON.stringify(event(3, 'task_started', 'next')) + '\n');
    fs.appendFileSync(log, JSON.stringify(record) + '\n');
    reply({ submitted: true });
  });
  const error = code => e => JSON.parse(e.stderr).error === code;
  const s = await invoke('status', id);
  assert.equal(s.via, 'tern');
  assert.equal(s.loadedInApp, false);
  assert.equal(s.loadedInTern, true);
  await assert.rejects(invoke('send', id, '--text', 'busy'), error('thread-busy'));
  await assert.rejects(invoke('send', id, '--steer', '--text', 'draft'), error('tern-draft-present'));
  const queue = path.join(home, 'codex-app-link-queue', id + '.json');
  fs.mkdirSync(path.dirname(queue));
  fs.writeFileSync(queue + '.lock', String(process.pid)); // Keep delivery under the test's control.
  await invoke('send', id, '--queue', '--no-open', '--text', 'later');
  const [item] = JSON.parse(fs.readFileSync(queue, 'utf8'));
  assert.equal(item.ternOnly, true);
  assert.equal(item.open, false);
  const r = await invoke('send', id, '--no-open', '--steer', '--text', 'line one\nπ\n');
  assert.equal(r.turnId, 'running');
  assert.equal((await invoke('interrupt', id)).interrupted, true);
  await assert.rejects(invoke('send', id, '--steer', '--text', 'late'), error('turn-ended'));
  await assert.rejects(invoke('send', id, '--text', '/logout'), error('tern-command'));
  assert.equal((await invoke('send', id, '--text', 'next')).turnId, 'next');
  const other = thread([event(0, 'task_started', 'other')]);
  fs.writeFileSync(path.join(locks, other + '.lock'), '');
  await assert.rejects(invoke('send', id, '--steer', '--text', 'uncertain'), error('ambiguous-thread-writer'));
  db.prepare('UPDATE threads SET source = ? WHERE id = ?').run('{"subagent":"review"}', other);
  assert.equal((await invoke('status', id)).via, 'tern');
  await assert.rejects(invoke('send', other, '--steer', '--text', 'wrong'), error('ambiguous-thread-writer'));
  assert.deepEqual(sent, ['steer', 'steer', 'interrupt', 'start']);
});

test('Tern accepts only matching native receipts and never retries a mismatched turn', () => {
  const r = event(1, 'item_completed', 'changed');
  r.payload.thread_id = 'chat';
  r.payload.item = { type: 'UserMessage', content: [{ type: 'text', text: 'message' }] };
  assert.equal(receipt(r, 'start', 'old', 'message', 'other'), undefined);
  assert.equal(receipt(r, 'start', 'old', 'other', 'chat'), undefined);
  assert.throws(() => receipt(r, 'steer', 'old', 'message', 'chat'), { code: 'tern-turn-mismatch', ambiguous: true });
  assert.throws(() => receipt(r, 'start', 'changed', 'message', 'chat'), { code: 'tern-turn-mismatch', ambiguous: true });
  assert.equal(receipt(event(2, 'turn_aborted', 'new'), 'interrupt', 'old'), undefined);
  assert.equal(receipt(event(3, 'task_started', 'old'), 'compact', 'old'), undefined);
  assert.deepEqual(receipt(event(4, 'task_started', 'new'), 'compact', 'old'), {});
});

test('desktop transport preserves split frames, Unicode, pings and extended lengths', async () => {
  const text = Buffer.from('✓'.repeat(65536));
  let sent;
  writeFrame({ write: b => { sent = b; } }, text);
  assert.equal(sent.readBigUInt64BE(2), BigInt(text.length));
  const body = sent.subarray(14);
  for (let i = 0; i < body.length; i++) body[i] ^= sent[10 + i % 4];
  assert.deepEqual(body, text);
  const header = Buffer.alloc(10);
  header[0] = 128;
  header[1] = 127;
  header.writeBigUInt64BE(BigInt(text.length - 1), 2);
  let pong;
  const socket = {
    write: frame => { pong = frame; },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from([1, 1, text[0], 137]);
      yield Buffer.from([1]);
      yield Buffer.from([42, ...header.subarray(0, 3)]);
      yield header.subarray(3);
      yield text.subarray(1, 4);
      yield text.subarray(4);
    },
  };
  const received = [];
  for await (const message of messages(socket)) received.push(message);
  assert.deepEqual(received, [text]);
  assert.equal(pong[0], 138);
  assert.equal(pong[6] ^ pong[2], 42);
});
