import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { connect, messages, writeFrame, writeLine } from './app-server-socket.mjs';

const [endpoint, server] = process.argv.slice(2);
const startupMs = 30_000; // App Link's desktop loading window.

function stop(code) {
  // A pipe closing is the GUI's shutdown signal. Never target a reused PID.
  if (process.ppid === Number(server) && process.ppid > 1) {
    try { process.kill(Number(server), 'SIGTERM'); } catch { /* already stopped */ }
  }
  process.exit(code);
}

function ready() {
  return new Promise((resolve, reject) => {
    const watch = fs.watch(path.dirname(endpoint), check);
    const timer = setTimeout(() => { watch.close(); reject(new Error('Desktop server did not start')); }, startupMs);
    function check() {
      if (!fs.existsSync(endpoint)) return;
      clearTimeout(timer);
      watch.close();
      resolve();
    }
    check();
  });
}

async function relay() {
  await ready();
  const socket = await connect(endpoint, startupMs);
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  async function toServer() {
    for await (const line of input) {
      if (line && !writeFrame(socket, Buffer.from(line))) await once(socket, 'drain');
    }
  }
  async function toDesktop() {
    for await (const message of messages(socket)) await writeLine(process.stdout, message);
  }
  await Promise.race([toServer(), toDesktop()]);
}

process.stdout.on('error', () => stop(1));
try { await relay(); }
catch (error) {
  console.error('Codex App Link transport failed', error.message);
  stop(1);
}
stop(0);
