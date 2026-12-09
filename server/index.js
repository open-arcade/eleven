// ELEVEN — authoritative multiplayer server + static host.
// Node 18+, ESM. `npm start` (PORT=3000 by default).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Match } from '../src/shared/sim.js';
import { TEAMS, FORMATIONS, DIFFICULTY, teamById } from '../src/shared/data.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT) || 3000;
const MAX_ROOMS = 32;
const MAX_PER_SIDE = 3;
const TICK_MS = 50;
const SNAP_EVERY = 1;

const HUMAN_POSITIONS = ['ST', 'CM', 'CB', 'GK', 'LW', 'RW', 'CAM', 'CDM', 'LB', 'RB', 'CF', 'LM', 'RM', 'LWB', 'RWB'];
const KICK_TYPES = new Set(['pass', 'through', 'lob', 'cross', 'shoot', 'power', 'finesse', 'chip', 'skill', 'tackle', 'slide', 'pressure', 'switchPlayer']);
const CLUB_IDS = new Set(TEAMS.map((t) => t.id));
const FORMATION_IDS = new Set(Object.keys(FORMATIONS));

// ------------------------------------------------------------------ utilities
const clampNum = (v, a = -1, b = 1) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(a, Math.min(b, n)) : 0;
};
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const r3 = (v) => Math.round((Number(v) || 0) * 1000) / 1000;
const clean = (s, max = 24) => String(s == null ? '' : s)
  .replace(/[<>&"'`]/g, '')
  .replace(/[\u0000-\u001f]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, max);
const makeCode = () => {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 200; attempt++) {
    let code = '';
    for (let i = 0; i < 5; i++) code += alphabet[Math.floor(Math.random() * alphabet.length)];
    if (!rooms.has(code)) return code;
  }
  return 'R' + Date.now().toString(36).slice(-4).toUpperCase();
};
const rolesFor = (room, side) => FORMATIONS[side === 0 ? room.formationA : room.formationB].map((s) => s.role);
const availablePositions = (room, side) => {
  const roles = new Set(rolesFor(room, side));
  const used = new Set([...room.users.values()].filter((u) => u.side === side).map((u) => u.position));
  return HUMAN_POSITIONS.filter((p) => roles.has(p) && !used.has(p));
};
const firstFreeLobbySlot = (room, side, ignoreId = null) => {
  const used = new Set([...room.users.values()].filter((u) => u.side === side && u.id !== ignoreId).map((u) => u.slotIndex));
  for (let i = 0; i < MAX_PER_SIDE; i++) if (!used.has(i)) return i;
  return -1;
};
const pickDefaultPosition = (room, side) => availablePositions(room, side)[0] || null;

let nextClientId = 1;
let nextRoomId = 1;

// ------------------------------------------------------------------ state
/** @type {Map<number, {socket:import('ws').WebSocket, id:number, name:string, roomCode:string|null, rtt:number, lastMsgAt:number, msgWindow:number, msgCount:number, lastChatAt:number}>} */
const clients = new Map();
/** @type {Map<string, any>} */
const rooms = new Map();

class ProtocolError extends Error {}

// ------------------------------------------------------------------ static files
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(data), 'cache-control': 'no-store' });
  res.end(data);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch { return sendJson(res, 400, { error: 'bad path' }); }

  if (pathname === '/status' || pathname === '/health') {
    let players = 0;
    for (const room of rooms.values()) players += room.users.size;
    return sendJson(res, 200, { ok: true, rooms: rooms.size, players, uptime: Math.round(process.uptime()) });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method not allowed' });

  if (pathname === '/') pathname = '/index.html';
  const allowed = pathname === '/index.html' || pathname === '/styles.css' || pathname === '/favicon.ico' ||
    pathname.startsWith('/src/') || pathname.startsWith('/vendor/') || pathname.startsWith('/assets/');
  if (!allowed) return sendJson(res, 404, { error: 'not found' });

  const filePath = path.join(ROOT, pathname);
  if (!filePath.startsWith(ROOT + path.sep)) return sendJson(res, 403, { error: 'forbidden' });
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) return sendJson(res, 404, { error: 'not found' });
    const ext = path.extname(filePath).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    const cache = pathname.startsWith('/vendor/') ? 'public, max-age=86400' : 'no-cache';
    res.writeHead(200, { 'content-type': type, 'content-length': stat.size, 'cache-control': cache });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(filePath).on('error', () => { try { res.destroy(); } catch { /* ignore */ } }).pipe(res);
  });
});

// ------------------------------------------------------------------ websocket
const wss = new WebSocketServer({ server, maxPayload: 16 * 1024, perMessageDeflate: false });

function send(socket, obj) {
  if (!socket || socket.readyState !== 1) return;
  try { socket.send(JSON.stringify(obj)); } catch { /* socket gone */ }
}
function sendErr(socket, msg) { send(socket, { t: 'err', msg }); }

function roomsList() {
  return [...rooms.values()]
    .filter((r) => r.publicRoom)
    .map((r) => ({
      code: r.code,
      name: r.name,
      players: r.users.size,
      max: 6,
      public: true,
      started: r.started,
      teamA: r.teamA,
      teamB: r.teamB,
      teamAName: teamById(r.teamA).short,
      teamBName: teamById(r.teamB).short,
    }))
    .sort((a, b) => Number(a.started) - Number(b.started) || b.players - a.players);
}

function broadcastRooms() {
  const payload = { t: 'rooms', rooms: roomsList() };
  for (const c of clients.values()) {
    if (!c.roomCode) send(c.socket, payload);
  }
}

function roomUsers(room) {
  return [...room.users.values()].map((u) => ({
    id: u.id,
    name: u.name,
    side: u.side,
    slotIndex: u.slotIndex,
    position: u.position,
    ready: u.ready,
    ping: u.ping || 0,
  }));
}

function roomPublic(room) {
  return {
    code: room.code,
    name: room.name,
    public: !!room.publicRoom,
    hostId: room.hostId,
    started: room.started,
    teamA: room.teamA,
    teamB: room.teamB,
    formationA: room.formationA,
    formationB: room.formationB,
    duration: room.duration,
    difficulty: room.difficulty,
    users: roomUsers(room),
    chat: room.chat.slice(-40),
    match: room.match ? { score: room.match.score.slice(), clock: room.match.clock, phase: room.match.phase } : null,
  };
}

function broadcastRoom(room) {
  const payload = { t: 'room', room: roomPublic(room) };
  for (const u of room.users.values()) send(u.socket, payload);
}

function tellRoom(room, obj) {
  for (const u of room.users.values()) send(u.socket, obj);
}

function getClient(id) {
  for (const c of clients.values()) if (c.id === id) return c;
  return null;
}

function enterRoom(client, room) {
  leaveRoom(client, false);
  client.roomCode = room.code;
  const user = {
    id: client.id,
    name: client.name,
    socket: client.socket,
    side: -1,
    slotIndex: -1,
    position: null,
    ready: false,
    ping: client.rtt || 0,
    lastInputAt: 0,
    lastInput: null,
    lastChatAt: 0,
  };
  room.users.set(client.id, user);
  send(client.socket, { t: 'room', room: roomPublic(room) });
  broadcastRoom(room);
  broadcastRooms();
}

function leaveRoom(client, announce = true) {
  const room = client.roomCode ? rooms.get(client.roomCode) : null;
  if (!room) { client.roomCode = null; return; }
  const user = room.users.get(client.id);
  room.users.delete(client.id);
  client.roomCode = null;
  if (room.match && user) {
    try { room.match.releaseHuman(client.id); } catch { /* ignore */ }
    tellRoom(room, { t: 'ev', e: [{ type: 'leave', message: `${user.name} left — AI takes over`, t: 0 }] });
  }
  if (room.users.size === 0) {
    stopMatch(room);
    rooms.delete(room.code);
    broadcastRooms();
    return;
  }
  if (room.hostId === client.id) {
    room.hostId = room.users.keys().next().value;
    tellRoom(room, { t: 'chat', msg: { name: 'ELEVEN', text: 'Host left. Hosting has moved.', t: Date.now() } });
  }
  if (announce) broadcastRoom(room);
  else broadcastRoom(room);
  broadcastRooms();
}

function stopMatch(room) {
  room.match = null;
  room.started = false;
  room.endAt = 0;
  room.halftimeAt = 0;
  room.lastEndStats = null;
  for (const u of room.users.values()) { u.ready = false; u.matchSlot = undefined; u.lastInput = null; }
}

function resetToLobby(room) {
  stopMatch(room);
  broadcastRoom(room);
  broadcastRooms();
}

function validatePosition(room, side, position, userId) {
  const roles = new Set(rolesFor(room, side));
  if (!roles.has(position)) throw new ProtocolError(`That position is not in the ${side === 0 ? 'left' : 'right'} team formation.`);
  const taken = [...room.users.values()].some((u) => u.side === side && u.position === position && u.id !== userId);
  if (taken) throw new ProtocolError('That position is already taken on this team.');
}

function placeOnSide(room, user, side) {
  if (room.started) throw new ProtocolError('The match has already started.');
  if (side !== 0 && side !== 1) throw new ProtocolError('Pick a team side.');
  const count = [...room.users.values()].filter((u) => u.side === side && u.id !== user.id).length;
  if (count >= MAX_PER_SIDE) throw new ProtocolError('That team is full (3 players).');
  const freeSlot = firstFreeLobbySlot(room, side, user.id);
  if (freeSlot < 0) throw new ProtocolError('That team is full (3 players).');
  user.side = side;
  user.slotIndex = freeSlot;
  user.ready = false;
  const positions = availablePositions(room, side);
  if (!user.position || !positions.includes(user.position)) user.position = positions[0] || null;
}

function setUserPosition(room, user, position) {
  if (room.started) throw new ProtocolError('The match has already started.');
  if (user.side < 0) throw new ProtocolError('Join a team first.');
  if (!HUMAN_POSITIONS.includes(position)) throw new ProtocolError('Unknown position.');
  validatePosition(room, user.side, position, user.id);
  user.position = position;
  user.ready = false;
}

function applySettings(room, msg) {
  if (room.started) throw new ProtocolError('Cannot change settings during a match.');
  if (msg.teamA && CLUB_IDS.has(msg.teamA) && msg.teamA !== room.teamB) room.teamA = msg.teamA;
  if (msg.teamB && CLUB_IDS.has(msg.teamB) && msg.teamB !== room.teamA) room.teamB = msg.teamB;
  if (msg.formationA && FORMATION_IDS.has(msg.formationA)) room.formationA = msg.formationA;
  if (msg.formationB && FORMATION_IDS.has(msg.formationB)) room.formationB = msg.formationB;
  if (msg.duration != null) room.duration = Math.max(60, Math.min(900, Number(msg.duration) || 300));
  if (msg.difficulty && DIFFICULTY[msg.difficulty]) room.difficulty = msg.difficulty;
  if (typeof msg.publicRoom === 'boolean') room.publicRoom = msg.publicRoom;
  if (msg.name) room.name = clean(msg.name, 30) || room.name;
  // Re-validate every player's position against the new formations.
  for (const side of [0, 1]) {
    const users = [...room.users.values()].filter((u) => u.side === side).sort((a, b) => a.slotIndex - b.slotIndex);
    const used = new Set();
    const roles = new Set(rolesFor(room, side));
    for (const u of users) {
      if (!u.position || !roles.has(u.position) || used.has(u.position)) {
        u.position = HUMAN_POSITIONS.find((p) => roles.has(p) && !used.has(p)) || null;
        u.ready = false;
      }
      used.add(u.position);
    }
  }
  broadcastRoom(room);
  broadcastRooms();
}

function cleanKick(kick) {
  if (!kick || typeof kick !== 'object' || !KICK_TYPES.has(kick.type)) return null;
  return {
    type: kick.type,
    power: clampNum(kick.power ?? 0.75, 0, 1),
    ax: clampNum(kick.ax, -1, 1),
    az: clampNum(kick.az, -1, 1),
  };
}

function startMatch(room, user) {
  if (room.started) throw new ProtocolError('Already started.');
  if (room.hostId !== user.id) throw new ProtocolError('Only the host can start the match.');
  const humans = [...room.users.values()].filter((u) => u.side >= 0);
  const left = humans.filter((u) => u.side === 0);
  const right = humans.filter((u) => u.side === 1);
  if (left.length < 1 || right.length < 1) throw new ProtocolError('Both teams need at least one human player.');
  if (humans.length > 6) throw new ProtocolError('Too many players.');
  if (!humans.every((u) => u.ready)) throw new ProtocolError('All players must be ready.');
  if (!humans.every((u) => u.position)) throw new ProtocolError('Every player must choose a position.');

  const usedSlots = [new Set(), new Set()];
  for (const side of [0, 1]) {
    const roles = rolesFor(room, side);
    const sideUsers = humans.filter((u) => u.side === side);
    for (const u of sideUsers) {
      let idx = roles.indexOf(u.position);
      if (idx < 0 || usedSlots[side].has(idx)) {
        idx = HUMAN_POSITIONS.map((p) => roles.indexOf(p)).find((i) => i >= 0 && !usedSlots[side].has(i));
      }
      if (idx == null || idx < 0) throw new ProtocolError('Could not place a player in the formation.');
      usedSlots[side].add(idx);
      u.matchSlot = idx;
    }
  }

  const humansCfg = humans.map((u) => ({ id: String(u.id), team: u.side, slot: u.matchSlot, name: u.name }));
  const match = new Match({
    teamA: room.teamA,
    teamB: room.teamB,
    formationA: room.formationA,
    formationB: room.formationB,
    difficulty: room.difficulty,
    durationReal: room.duration,
    humans: humansCfg,
    seed: room.id,
  });
  room.match = match;
  room.started = true;
  room.endAt = 0;
  room.halftimeAt = 0;
  for (const u of room.users.values()) { u.lastInputAt = 0; u.lastInput = null; }
  room.chat.push({ name: 'ELEVEN', text: 'Kick-off. Good luck.', t: Date.now() });

  const roster = match.players.map((p, index) => ({
    index,
    id: p.id,
    team: p.team,
    slot: p.slot,
    role: p.role,
    name: p.name,
    humanId: p.humanId || null,
    kit: { ...p.kit },
  }));
  const config = {
    teamA: room.teamA,
    teamB: room.teamB,
    formationA: room.formationA,
    formationB: room.formationB,
    duration: room.duration,
    difficulty: room.difficulty,
    code: room.code,
  };
  for (const u of room.users.values()) {
    send(u.socket, { t: 'started', config, roster, localId: String(u.id), score: [0, 0] });
  }
  broadcastRoom(room);
  broadcastRooms();
}

function snapshot(room) {
  const m = room.match;
  if (!m) return null;
  const b = m.ball;
  const players = m.players.map((p) => [
    r2(p.x), r2(p.z), r3(p.facing), r2(p.speed),
    r2(p.anim.kick), r2(p.anim.tackle), r2(p.anim.dive), r2(p.anim.celebrate), p.sentOff ? 1 : 0,
  ]);
  const ownerIdx = b.owner ? b.owner.idx : -1;
  return { t: 'snap', k: r2(m.clock), ph: m.phase, sc: [m.score[0], m.score[1]], b: [r2(b.x), r2(b.y), r2(b.z), r2(b.vx), r2(b.vz), r2(b.vy), r2(b.spin || 0), r2(b.topSpin || 0)], o: ownerIdx, p: players };
}

function tickRoom(room) {
  const m = room.match;
  if (!m) return;
  if (m.phase === 'fulltime') {
    if (!room.endAt) room.endAt = Date.now();
    if (Date.now() - room.endAt > 12000) resetToLobby(room);
    return;
  }
  for (let i = 0; i < 3; i++) m.step(1 / 60);
  // Stop players who stopped sending input, so they do not run away.
  const now = Date.now();
  for (const u of room.users.values()) {
    if (u.side < 0) continue;
    if (now - (u.lastInputAt || 0) > 600 || !u.lastInput) {
      m.setInput(String(u.id), { mx: 0, mz: 0, sprint: false, kick: null });
    }
  }
  const events = m.drainEvents();
  if (events.length) {
    const trimmed = events.slice(-40).map((e) => {
      const { id, t, clock, ...rest } = e;
      return rest;
    });
    tellRoom(room, { t: 'ev', e: trimmed });
  }
  if (m.phase === 'halftime') {
    if (!room.halftimeAt) room.halftimeAt = now;
    else if (now - room.halftimeAt > 5000) { m.resume(); room.halftimeAt = 0; }
  }
  if (m.phase === 'fulltime' && !room.endAt) {
    room.endAt = now;
    tellRoom(room, { t: 'end', sc: [m.score[0], m.score[1]], stats: m.stats, message: 'Full time' });
    return;
  }
  const snap = snapshot(room);
  if (snap) tellRoom(room, snap);
}

setInterval(() => {
  for (const room of rooms.values()) {
    try { tickRoom(room); } catch (e) { console.error('[room]', room.code, e.message); }
  }
}, TICK_MS);

setInterval(broadcastRooms, 5000);

// ------------------------------------------------------------------ messages
wss.on('connection', (socket) => {
  const client = {
    socket,
    id: nextClientId++,
    name: 'Player',
    roomCode: null,
    rtt: 0,
    lastMsgAt: Date.now(),
    msgWindow: Date.now(),
    msgCount: 0,
    lastChatAt: 0,
  };
  clients.set(client.id, client);
  let greeted = false;

  socket.on('message', (raw) => {
    const now = Date.now();
    // Rate limit: 240 messages per second per socket.
    if (now - client.msgWindow > 1000) { client.msgWindow = now; client.msgCount = 0; }
    client.msgCount++;
    if (client.msgCount > 240) return;
    client.lastMsgAt = now;
    let msg;
    try { msg = JSON.parse(String(raw)); } catch { return sendErr(socket, 'Bad message.'); }
    if (!msg || typeof msg !== 'object') return;
    try { handleMessage(client, msg, () => greeted, (v) => { greeted = v; }); }
    catch (e) {
      if (e instanceof ProtocolError) sendErr(socket, e.message);
      else { console.error('[msg]', e); sendErr(socket, 'Server error.'); }
    }
  });

  socket.on('close', () => {
    const room = client.roomCode ? rooms.get(client.roomCode) : null;
    if (room) {
      const user = room.users.get(client.id);
      if (room.match && user) {
        try { room.match.releaseHuman(client.id); } catch { /* ignore */ }
        tellRoom(room, { t: 'ev', e: [{ type: 'leave', message: `${user.name} disconnected — AI takes over` }] });
      }
      room.users.delete(client.id);
      if (room.hostId === client.id && room.users.size) {
        room.hostId = room.users.keys().next().value;
      }
      if (room.users.size === 0) { stopMatch(room); rooms.delete(room.code); }
      else broadcastRoom(room);
      broadcastRooms();
    }
    clients.delete(client.id);
  });

  socket.on('error', () => { /* noop */ });
});

function handleMessage(client, msg, getGreeted, setGreeted) {
  const type = msg.t;
  if (type === 'ping') { send(client.socket, { t: 'pong', ts: msg.ts }); return; }

  if (type === 'hello') {
    client.name = clean(msg.name, 20) || 'Player ' + client.id;
    setGreeted(true);
    send(client.socket, { t: 'welcome', id: String(client.id), name: client.name, rooms: roomsList() });
    broadcastRooms();
    return;
  }
  if (!getGreeted()) throw new ProtocolError('Say hello first.');

  if (type === 'rtt') {
    client.rtt = Math.max(0, Math.min(999, Number(msg.v) || 0));
    const room = client.roomCode ? rooms.get(client.roomCode) : null;
    if (room && room.users.has(client.id)) room.users.get(client.id).ping = Math.round(client.rtt);
    return;
  }

  if (type === 'rooms') { send(client.socket, { t: 'rooms', rooms: roomsList() }); return; }

  if (type === 'create') {
    if (rooms.size >= MAX_ROOMS) throw new ProtocolError('Server is full. Try again shortly.');
    const code = makeCode();
    const teamA = CLUB_IDS.has(msg.teamA) ? msg.teamA : 'aurelia';
    const teamB = CLUB_IDS.has(msg.teamB) && msg.teamB !== teamA ? msg.teamB : (teamA === 'northgate' ? 'aurelia' : 'northgate');
    const room = {
      id: nextRoomId++,
      code,
      name: clean(msg.name, 30) || `${teamById(teamA).short} vs ${teamById(teamB).short}`,
      publicRoom: msg.publicRoom !== false,
      hostId: client.id,
      users: new Map(),
      teamA,
      teamB,
      formationA: FORMATION_IDS.has(msg.formationA) ? msg.formationA : teamById(teamA).formation,
      formationB: FORMATION_IDS.has(msg.formationB) ? msg.formationB : teamById(teamB).formation,
      duration: Math.max(60, Math.min(900, Number(msg.duration) || 300)),
      difficulty: DIFFICULTY[msg.difficulty] ? msg.difficulty : 'Professional',
      started: false,
      match: null,
      chat: [],
      halftimeAt: 0,
      endAt: 0,
    };
    rooms.set(code, room);
    enterRoom(client, room);
    broadcastRooms();
    return;
  }

  const room = client.roomCode ? rooms.get(client.roomCode) : null;
  if (type === 'join') {
    const code = clean(msg.code, 8).toUpperCase();
    const target = rooms.get(code);
    if (!target) throw new ProtocolError('Room not found.');
    if (target.started) throw new ProtocolError('That match already started.');
    if (target.users.size >= 6) throw new ProtocolError('That room is full.');
    enterRoom(client, target);
    return;
  }
  if (!room) throw new ProtocolError('You are not in a room.');
  const user = room.users.get(client.id);
  if (!user) throw new ProtocolError('You are not in this room.');

  if (type === 'leave') { leaveRoom(client); return; }

  if (type === 'side') { placeOnSide(room, user, msg.side === 1 ? 1 : 0); broadcastRoom(room); return; }
  if (type === 'position') { setUserPosition(room, user, clean(msg.position, 4)); broadcastRoom(room); return; }
  if (type === 'ready') {
    if (room.started) return;
    if (user.side < 0) throw new ProtocolError('Join a team first.');
    if (!user.position) throw new ProtocolError('Choose a position first.');
    user.ready = !!msg.ready;
    broadcastRoom(room);
    return;
  }
  if (type === 'chat') {
    const text = clean(msg.text, 160);
    if (!text) return;
    const now = Date.now();
    if (now - (user.lastChatAt || 0) < 350) return;
    user.lastChatAt = now;
    const entry = { name: user.name, text, t: now };
    room.chat.push(entry);
    if (room.chat.length > 80) room.chat.shift();
    tellRoom(room, { t: 'chat', msg: entry });
    return;
  }
  if (type === 'settings') {
    if (room.hostId !== client.id) throw new ProtocolError('Only the host can change match settings.');
    applySettings(room, msg);
    return;
  }
  if (type === 'start') { startMatch(room, user); return; }
  if (type === 'in') {
    if (!room.match || room.started === false || user.side < 0) return;
    const input = {
      mx: clampNum(msg.mx, -1, 1),
      mz: clampNum(msg.mz, -1, 1),
      sprint: !!msg.sprint,
      kick: cleanKick(msg.kick),
    };
    user.lastInput = input;
    user.lastInputAt = Date.now();
    room.match.setInput(String(client.id), input);
    return;
  }
  throw new ProtocolError('Unknown message.');
}

// ------------------------------------------------------------------ startup
server.listen(PORT, '0.0.0.0', () => {
  console.log(`ELEVEN server listening on http://0.0.0.0:${PORT} (multiplayer + static)`);
});

function shutdown() {
  console.log('ELEVEN server shutting down');
  for (const room of rooms.values()) stopMatch(room);
  wss.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('uncaughtException', (e) => console.error('[uncaught]', e));
process.on('unhandledRejection', (e) => console.error('[rejection]', e));
