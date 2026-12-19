// Runtime smoke test of the built package on the oldest supported Node (20), which has no
// global WebSocket: loads dist/ through both ESM and CJS, talks to a local `ws` server
// through RealtimeClient, and to a fake fetch through CortadisClient.

import { createRequire } from 'node:module';
import { WebSocketServer, WebSocket } from 'ws';
import * as esm from '../dist/index.js';

const cjs = createRequire(import.meta.url)('../dist/index.cjs');
if (typeof cjs.Agent !== 'function' || typeof esm.Agent !== 'function') throw new Error('exports missing');

const ROOM = 'room_01JF8Z7K2C3D4E5F6G7H8J9K0M';
const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
await new Promise((r) => server.once('listening', r));
server.on('connection', (socket, req) => {
  if (req.headers.authorization !== 'Bearer cta_smoke') socket.close(4401);
  socket.on('message', (data) => {
    const frame = JSON.parse(String(data));
    if (frame.op === 'subscribe') {
      socket.send(JSON.stringify({ op: 'event', message: { v: 1, id: 'msg_01JF8Z9Q3W6M2T4N5P7R8S9V01', room: ROOM, from: 'usr_01JF8Z5A1B2C3D4E5F6G7H8J9K', type: 'text', trust: 'connected', seq: 1, at: new Date().toISOString(), summary: 'hi', body: { text: 'hi' } } }));
      socket.send(JSON.stringify({ op: 'subscribed', room: ROOM, seq: 1 }));
    }
  });
});

const rt = new esm.RealtimeClient({ token: 'cta_smoke', url: `ws://127.0.0.1:${server.address().port}`, WebSocket });
const got = new Promise((resolve) => rt.onFrame((f) => f.op === 'subscribed' && resolve(f)));
await rt.connect();
rt.subscribe(esm.RoomId.parse(ROOM));
await got;
if (rt.lastSeq(ROOM) !== 1) throw new Error('seq not tracked');
rt.close();
server.close();

const client = new cjs.CortadisClient({
  token: 'cta_smoke',
  fetch: async () => new Response(JSON.stringify({ rooms: [{ id: ROOM, name: 'eng', topic: '', owner_handle: '@ada', personal: false, unread: 0 }] }), { status: 200, headers: { 'content-type': 'application/json' } }),
});
const rooms = await client.rooms.list();
if (rooms[0]?.id !== ROOM) throw new Error('rooms not decoded');
console.log(`smoke ok on Node ${process.versions.node}`);
