// ELEVEN — application bootstrap and routing.

import { createWorld } from './render/world.js';
import { InputManager, loadSettings, saveSettings, DEFAULT_BINDINGS } from './input.js';
import { UI } from './ui.js';
import { MatchSession, OnlineSession } from './game.js';
import { NetClient } from './net.js';
import { TEAMS, teamById } from './shared/data.js';

const settings = loadSettings();
Object.assign(settings, settings);
const ui = new UI(settings);
const input = new InputManager(settings);

let world = null;
let session = null;
let onlineSession = null;
let connectPromise = null;
let roomsTimer = null;

/* ------------------------------------------------------------------ renderer */
try {
  world = createWorld(document.getElementById('stage'));
  world.setCameraMode('menu');
  world.setView({
    players: [],
    ball: { x: 0, y: 0.11, z: 0, vx: 0, vy: 0, vz: 0, spin: 0 },
    phase: 'menu',
    score: [0, 0],
    clock: 0,
  }, 0.016);
  world.resize(window.innerWidth, window.innerHeight);
} catch (err) {
  console.error('ELEVEN could not start the 3D engine', err);
  const msg = document.getElementById('load-msg');
  if (msg) msg.textContent = 'WEBGL IS NOT AVAILABLE IN THIS BROWSER';
}

window.addEventListener('resize', () => {
  world?.resize(window.innerWidth, window.innerHeight);
});
window.addEventListener('orientationchange', () => {
  setTimeout(() => world?.resize(window.innerWidth, window.innerHeight), 250);
});

/* ------------------------------------------------------------------ touch */
const isCoarse = window.matchMedia?.('(pointer: coarse)')?.matches;
if (isCoarse) document.body.classList.add('is-touch');
window.addEventListener('touchstart', () => document.body.classList.add('is-touch'), { once: true, passive: true });

const padButtons = [...document.querySelectorAll('.pad-btn')];
input.attachTouch({
  stick: document.getElementById('joystick'),
  knob: document.getElementById('stick'),
  shootButton: document.querySelector('.pad-btn[data-action="shoot"]'),
  buttons: padButtons,
});

/* ------------------------------------------------------------------ helpers */
function applySettings(next) {
  Object.assign(settings, next);
  if (!settings.bindings) settings.bindings = {};
  document.body.style.setProperty('--hud-scale', String(settings.buttonScale || 1));
  input.bindings = { ...DEFAULT_BINDINGS, ...(settings.bindings || {}) };
  input.settings = settings;
  saveSettings(settings);
  if (world) {
    const ratio = settings.quality === 'low' ? 0.7 : settings.quality === 'medium' ? 1 : 1.5;
    world.renderer.setPixelRatio(Math.min(ratio, window.devicePixelRatio || 1));
  }
}

function clearWorldView() {
  world?.setCameraMode('menu');
  world?.setView({
    players: [],
    ball: { x: 0, y: 0.11, z: 0, vx: 0, vy: 0, vz: 0, spin: 0 },
    phase: 'menu',
    score: [0, 0],
    clock: 0,
  }, 0.016);
}

function goMenu() {
  if (onlineSession) { onlineSession.active = false; onlineSession = null; }
  if (session) { session.active = false; session = null; }
  if (net.room && net.connected) net.leave();
  input.enabled = false;
  input.reset();
  ui.hideHUD();
  ui.hideBreak();
  ui.hidePause();
  ui.showScreen('menu');
  ui.setPracticeStatus('');
  clearWorldView();
  ui.setOnlineStatus(net.connected ? 'online' : '', net.connected ? 'ONLINE' : 'SOLO');
  stopRoomPolling();
}

function quickConfig() {
  const other = TEAMS.find((t) => t.id !== settings.userTeam) || TEAMS[1];
  const opp = settings.opponent && settings.opponent !== settings.userTeam ? settings.opponent : other.id;
  return {
    userTeam: settings.userTeam || 'aurelia',
    opponent: opp,
    formation: settings.formation || teamById(settings.userTeam).formation,
    difficulty: settings.difficulty || 'Professional',
    duration: settings.duration || 300,
    tactics: settings.tactics || 'Balanced',
  };
}

function startSingle(config) {
  if (!world) { ui.toast('3D engine unavailable', 'error'); return; }
  if (onlineSession) { onlineSession.active = false; onlineSession = null; }
  if (net.room) net.leave();
  if (session) session.active = false;
  stopRoomPolling();
  ui.showScreen('match');
  session = new MatchSession({ ui, input, world, settings, onExit: goMenu });
  session.start(config);
  applySettings(settings);
  ui.setPracticeStatus('');
}

function startPractice(kind) {
  if (!world) return;
  if (session) session.active = false;
  ui.showScreen('match');
  session = new MatchSession({ ui, input, world, settings, onExit: goMenu });
  session.startPractice(kind);
  input.enabled = true;
}

/* ------------------------------------------------------------------ online */
function setNetStatus() {
  if (net.connected) ui.setOnlineStatus('online', 'ONLINE');
  else ui.setOnlineStatus('', 'OFFLINE');
}

async function ensureConnected() {
  if (net.connected) return true;
  if (connectPromise) { await connectPromise; return net.connected; }
  ui.setOnlineStatus('busy', 'CONNECTING');
  ui.setOnlineMsg('Connecting to the ELEVEN server…');
  net.h.serverUrl = settings.serverUrl || '';
  connectPromise = net.connect(settings.name || 'PLAYER');
  try {
    await connectPromise;
    ui.setOnlineStatus('online', 'ONLINE');
    ui.setOnlineMsg('Connected. Create a room or join a public one.');
    net.listRooms();
    return true;
  } catch (e) {
    ui.setOnlineStatus('error', 'OFFLINE');
    ui.setOnlineMsg(`${e.message} Run the multiplayer server with "npm start", or set its URL in Settings.`);
    return false;
  } finally {
    connectPromise = null;
  }
}

function openOnline() {
  ui.showScreen('online');
  ui.renderRooms(net.rooms);
  ui.setOnlineStatus(net.connected ? 'online' : 'busy', net.connected ? 'ONLINE' : 'CONNECTING');
  ensureConnected();
  startRoomPolling();
}

function startRoomPolling() {
  if (roomsTimer) return;
  roomsTimer = setInterval(() => {
    if (ui.screen === 'online' && net.connected) net.listRooms();
  }, 5000);
}
function stopRoomPolling() {
  if (roomsTimer) { clearInterval(roomsTimer); roomsTimer = null; }
}

async function createRoom(isPublic) {
  if (!(await ensureConnected())) return;
  const a = teamById(settings.userTeam || 'aurelia');
  const b = teamById(settings.opponent && settings.opponent !== a.id ? settings.opponent : TEAMS.find((t) => t.id !== a.id).id);
  net.createRoom({
    publicRoom: !!isPublic,
    teamA: a.id,
    teamB: b.id,
    formationA: a.formation,
    formationB: b.formation,
    duration: settings.duration || 300,
    difficulty: settings.difficulty || 'Professional',
    name: `${a.short} vs ${b.short}`,
  });
}

async function joinRoom(code) {
  if (!(await ensureConnected())) return;
  net.joinRoom(code);
}

function showLobby() {
  if (!net.room) { openOnline(); return; }
  ui.showScreen('lobby');
  ui.renderLobby(net.room, net.id, net.rtt);
  stopRoomPolling();
}

function returnToOnline() {
  onlineSession = null;
  input.enabled = false;
  ui.hideHUD();
  ui.setPracticeStatus('');
  ui.showScreen('online');
  ui.renderRooms(net.rooms);
  net.listRooms();
  startRoomPolling();
  clearWorldView();
}

function onStarted(msg) {
  if (session) { session.active = false; session = null; }
  ui.loading(false);
  ui.hideBreak();
  ui.hidePause();
  ui.setPracticeStatus('');
  onlineSession = new OnlineSession({ ui, input, world, net, settings, onExit: returnToOnline });
  onlineSession.start(msg);
  input.enabled = true;
  applySettings(settings);
}

function onRoom(room) {
  if (!room) return;
  if (onlineSession && onlineSession.active && (room.started === false || !room.users.some((u) => u.id === net.id))) {
    onlineSession.active = false;
    onlineSession = null;
    ui.hideHUD();
    input.enabled = false;
    ui.showScreen('online');
    ui.renderRooms(net.rooms);
  }
  if (ui.screen === 'online' || ui.screen === 'lobby') {
    if (!onlineSession || !onlineSession.active) showLobby();
    else ui.renderLobby(room, net.id, net.rtt);
  }
  ui.setOnlineStatus('online', 'ONLINE');
}

function onChat(msg) {
  if (!msg) return;
  if (net.room) {
    net.room.chat = net.room.chat || [];
    net.room.chat.push(msg);
    if (net.room.chat.length > 80) net.room.chat.shift();
  }
  ui.appendLobbyChat(msg);
}

function onEvent(events) {
  onlineSession?.handleEvent(events);
}

function onEnd(data) {
  if (!onlineSession) return;
  const s = onlineSession;
  s.active = false;
  input.enabled = false;
  input.reset();
  ui.hideHUD();
  world?.setCameraMode('orbit');
  const stats = data.stats || {};
  const total = (stats.possession?.[0] || 0) + (stats.possession?.[1] || 0);
  const poss = total ? [Math.round((stats.possession[0] / total) * 100), 100 - Math.round((stats.possession[0] / total) * 100)] : [50, 50];
  ui.showResult({
    teamA: s.config.teamA,
    teamB: s.config.teamB,
    score: data.sc || [0, 0],
    poss,
    stats,
    label: 'FULL TIME · ONLINE',
    rematchLabel: 'BACK TO LOBBY',
  });
  ui.on.resultRematch = () => {
    ui.showScreen('lobby');
    if (net.room) ui.renderLobby(net.room, net.id, net.rtt);
    else returnToOnline();
  };
  ui.on.resultExit = () => {
    returnToOnline();
  };
}

const net = new NetClient({
  serverUrl: settings.serverUrl || '',
  onWelcome: () => {
    ui.setOnlineStatus('online', 'ONLINE');
    ui.setOnlineMsg('Connected. Create a room or join a public one.');
    ui.renderRooms(net.rooms);
  },
  onRooms: (rooms) => {
    ui.renderRooms(rooms);
    if (ui.screen === 'online' && net.connected) ui.setOnlineStatus('online', 'ONLINE');
  },
  onRoom,
  onChat,
  onStarted,
  onEvent,
  onEnd,
  onError: (msg) => ui.toast(msg, 'error'),
  onClose: () => {
    ui.setOnlineStatus('', 'OFFLINE');
    ui.setOnlineMsg('Disconnected from the server.');
    if (onlineSession) {
      onlineSession.active = false;
      onlineSession = null;
      input.enabled = false;
      ui.hideHUD();
      ui.showScreen('online');
      ui.toast('Connection lost.', 'error');
    }
    ui.renderRooms([]);
  },
  onPong: (rtt) => {
    ui.updateOnlinePing(rtt);
  },
});

/* ------------------------------------------------------------------ UI wiring */
ui.on.nav = (target) => {
  if (target === 'quick') { startSingle(quickConfig()); return; }
  if (target === 'single') {
    ui.renderSetup(settings);
    ui.showScreen('setup');
    return;
  }
  if (target === 'online') { openOnline(); return; }
  if (target === 'practice') { ui.showScreen('practice'); return; }
  if (target === 'settings') { ui.renderSettings(); ui.showScreen('settings'); return; }
  if (target === 'menu') { goMenu(); return; }
};

ui.on.startSingle = (setup) => {
  const cfg = { ...setup };
  if (cfg.opponent === cfg.userTeam) {
    cfg.opponent = (TEAMS.find((t) => t.id !== cfg.userTeam) || TEAMS[1]).id;
  }
  Object.assign(settings, cfg);
  saveSettings(settings);
  startSingle({
    userTeam: cfg.userTeam,
    opponent: cfg.opponent,
    formation: cfg.formation,
    difficulty: cfg.difficulty,
    duration: cfg.duration,
    tactics: cfg.tactics,
  });
};

ui.on.pickTeam = (side, id) => {
  if (side === 0) {
    settings.userTeam = id;
    if (settings.opponent === id) settings.opponent = (TEAMS.find((t) => t.id !== id) || TEAMS[1]).id;
  } else {
    settings.opponent = id;
    if (settings.userTeam === id) settings.userTeam = (TEAMS.find((t) => t.id !== id) || TEAMS[0]).id;
  }
  saveSettings(settings);
  ui.renderSetup(settings);
};

ui.on.setupChanged = (setup) => {
  Object.assign(settings, setup);
  if (settings.opponent === settings.userTeam) {
    settings.opponent = (TEAMS.find((t) => t.id !== settings.userTeam) || TEAMS[1]).id;
  }
  saveSettings(settings);
};

ui.on.practice = (kind) => startPractice(kind);
ui.on.settings = (next) => applySettings(next);
ui.on.captureKey = (cb) => input.captureNextKey(cb);
ui.on.resetBindings = () => {
  settings.bindings = { ...DEFAULT_BINDINGS };
  applySettings(settings);
  ui.renderSettings();
  ui.toast('Key bindings reset.');
};
ui.on.connect = async (name, server) => {
  settings.name = name;
  settings.serverUrl = server;
  saveSettings(settings);
  if (net.connected) net.close();
  await ensureConnected();
};
ui.on.createRoom = (isPublic) => createRoom(isPublic);
ui.on.joinRoom = (code) => joinRoom(code);
ui.on.refreshRooms = () => { if (net.connected) net.listRooms(); else ensureConnected(); };
ui.on.lobbySide = (side) => net.setSide(side);
ui.on.lobbyPosition = (pos) => net.setPosition(pos);
ui.on.lobbyReady = () => {
  const me = net.me;
  if (!me) return;
  if (me.side < 0) { ui.toast('Join a team first.'); return; }
  net.setReady(!me.ready);
};
ui.on.lobbyStart = () => net.start();
ui.on.lobbyLeave = () => {
  net.leave();
  onlineSession = null;
  input.enabled = false;
  ui.hideHUD();
  ui.showScreen('online');
  ui.renderRooms(net.rooms);
  startRoomPolling();
};
ui.on.lobbySettings = (s) => net.updateSettings(s);
ui.on.chat = (text) => net.sendChat(text);
ui.on.pause = () => session?.togglePause();
ui.on.resume = () => session?.resume();
ui.on.quit = () => session?.exit();
ui.on.camera = () => session?.toggleCamera() || onlineSession?.toggleCamera?.();
ui.on.matchSettings = () => ui.toast('Settings are available from the main menu.');
ui.on.resultRematch = () => session?.restart();
ui.on.resultExit = () => goMenu();
input.onPause = () => ui.on.pause?.();

/* ------------------------------------------------------------------ boot */
applySettings(settings);
ui.renderSetup(settings);
ui.renderSettings();
ui.renderRooms([]);
ui.setOnlineStatus('', 'SOLO');
input.enabled = false;

// Warm the renderer, then reveal the menu.
requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    ui.loading(false);
  });
});

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
  last = now;
  try {
    if (onlineSession && onlineSession.active) onlineSession.update(dt);
    else if (session && session.active) session.update(dt);
    world?.render(dt);
  } catch (e) {
    console.error('ELEVEN frame error', e);
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

window.addEventListener('beforeunload', () => {
  try { net.close(); } catch { /* ignore */ }
});

// Expose a tiny debug handle for manual QA in the console.
window.ELEVEN = { ui, input, get session() { return session; }, get online() { return onlineSession; }, net, world, settings };
