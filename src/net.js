// ELEVEN — browser multiplayer client.
// WebSocket transport, snapshot interpolation, local prediction + reconciliation.

const SNAP_DELAY_MS = 95;
const BASE_SPEED = 7.6;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const damp = (a, b, lambda, dt) => a + (b - a) * (1 - Math.exp(-lambda * dt));
function lerpAngle(a, b, t) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

function defaultUrl() {
  try {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    return `${proto}://${location.host}/ws`;
  } catch {
    return 'ws://localhost:3000/ws';
  }
}

export class NetClient {
  constructor(handlers = {}) {
    this.h = handlers;
    this.ws = null;
    this.connected = false;
    this.id = null;
    this.name = '';
    this.room = null;
    this.rooms = [];
    this.started = false;
    this.config = null;
    this.roster = null;
    this.snaps = [];
    this.states = [];
    this.localIndex = -1;
    this.pred = null;
    this.ball = { x: 0, y: 0, z: 0 };
    this.matchToken = '';
    this.rtt = 0;
    this.pendingInput = { mx: 0, mz: 0, sprint: false, kick: null };
    this.lastSendAt = 0;
    this._pingTimer = null;
    this._connectTimer = null;
    this._resolve = null;
    this._reject = null;
  }

  get me() {
    if (!this.room) return null;
    return this.room.users.find((u) => u.id === this.id) || null;
  }

  get isHost() {
    return !!(this.room && this.room.hostId === this.id);
  }

  get url() {
    return this.h.serverUrl || defaultUrl();
  }

  connect(name) {
    if (this.ws) this.close();
    const url = this.url;
    return new Promise((resolve, reject) => {
      this._resolve = resolve;
      this._reject = reject;
      let finite = false;
      const ws = new WebSocket(url);
      this.ws = ws;
      const timer = setTimeout(() => {
        if (finite) return;
        finite = true;
        try { ws.close(); } catch { /* ignore */ }
        reject(new Error('Could not reach the ELEVEN server.'));
      }, 9000);
      this._connectTimer = timer;
      ws.onopen = () => {
        this.connected = true;
        this._send({ t: 'hello', name: name || 'Player' });
      };
      ws.onmessage = (ev) => this._onMessage(ev.data);
      ws.onerror = () => {
        if (finite) return;
        finite = true;
        clearTimeout(timer);
        this._reject?.(new Error('Could not reach the ELEVEN server.'));
      };
      ws.onclose = () => {
        this.connected = false;
        clearTimeout(timer);
        if (this._pingTimer) clearInterval(this._pingTimer);
        this._pingTimer = null;
        if (!finite) {
          finite = true;
          this._reject?.(new Error('Connection closed.'));
        }
        this.h.onClose?.();
      };
    });
  }

  close() {
    if (this._pingTimer) clearInterval(this._pingTimer);
    this._pingTimer = null;
    try { this.ws?.close(); } catch { /* ignore */ }
    this.ws = null;
    this.connected = false;
  }

  _send(obj) {
    if (this.ws && this.ws.readyState === 1) {
      try { this.ws.send(JSON.stringify(obj)); } catch { /* ignore */ }
    }
  }

  _onMessage(raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || !msg.t) return;
    switch (msg.t) {
      case 'welcome':
        this.id = String(msg.id);
        this.name = msg.name || this.name;
        this.rooms = msg.rooms || [];
        clearTimeout(this._connectTimer);
        this._startPing();
        this._resolve?.({ id: this.id, name: this.name });
        this.h.onWelcome?.(msg);
        break;
      case 'rooms':
        this.rooms = msg.rooms || [];
        this.h.onRooms?.(this.rooms);
        break;
      case 'room': {
        const room = msg.room;
        if (room) {
          room.hostId = String(room.hostId);
          room.users = (room.users || []).map((u) => ({ ...u, id: String(u.id) }));
        }
        this.room = room;
        if (this.room && this.room.started === false && this.started) {
          this.started = false;
          this.roster = null;
        }
        this.h.onRoom?.(this.room);
        break;
      }
      case 'chat':
        this.h.onChat?.(msg.msg);
        break;
      case 'started':
        this._beginMatch(msg);
        break;
      case 'snap':
        this._onSnapshot(msg);
        break;
      case 'ev':
        this.h.onEvent?.(msg.e || []);
        break;
      case 'end':
        this.h.onEnd?.(msg);
        break;
      case 'err':
        this.h.onError?.(msg.msg || 'Server error.');
        break;
      case 'pong': {
        if (typeof msg.ts === 'number') {
          const rtt = Math.max(1, Math.round(performance.now() - msg.ts));
          this.rtt = rtt;
          this._send({ t: 'rtt', v: rtt });
          this.h.onPong?.(rtt);
        }
        break;
      }
      default:
        break;
    }
  }

  _startPing() {
    if (this._pingTimer) clearInterval(this._pingTimer);
    const ping = () => {
      if (!this.connected) return;
      this._send({ t: 'ping', ts: performance.now() });
    };
    ping();
    this._pingTimer = setInterval(ping, 2500);
  }

  _beginMatch(msg) {
    this.config = msg.config;
    this.localId = String(msg.localId || this.id);
    this.roster = Array.isArray(msg.roster) ? msg.roster : [];
    this.started = true;
    this.matchToken = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    this.snaps = [];
    this.states = this.roster.map(() => this._emptyState());
    this.localIndex = this.roster.findIndex((p) => p.humanId && String(p.humanId) === this.localId);
    this.ballOwnerTeam = null;
    this.pred = null;
    this.ball = { x: 0, y: 0, z: 0 };
    this.h.onStarted?.(msg);
  }

  _emptyState() {
    return { init: false, x: 0, z: 0, f: 0, speed: 0, kick: 0, tackle: 0, dive: 0, celebrate: 0, sentOff: false };
  }

  _onSnapshot(msg) {
    if (!this.roster) return;
    if (typeof msg.o === 'number' && msg.o >= 0 && this.roster[msg.o]) this.ballOwnerTeam = this.roster[msg.o].team;
    else this.ballOwnerTeam = null;
    this.snaps.push({ at: performance.now(), data: msg });
    if (this.snaps.length > 40) this.snaps.splice(0, this.snaps.length - 40);
    // Authoritative local position for reconciliation.
    if (this.localIndex >= 0 && msg.p && msg.p[this.localIndex]) {
      this._authLocal = msg.p[this.localIndex];
      this._authAt = performance.now();
    }
  }

  listRooms() { this._send({ t: 'rooms' }); }
  createRoom(opts = {}) { this._send({ t: 'create', ...opts }); }
  joinRoom(code) { this._send({ t: 'join', code: String(code || '').trim().toUpperCase() }); }
  leave() {
    this._send({ t: 'leave' });
    this.room = null;
    this.started = false;
    this.roster = null;
    this.snaps = [];
    this.pred = null;
  }
  setSide(side) { this._send({ t: 'side', side: side === 1 ? 1 : 0 }); }
  setPosition(position) { this._send({ t: 'position', position }); }
  setReady(ready) { this._send({ t: 'ready', ready: !!ready }); }
  sendChat(text) { if (text) this._send({ t: 'chat', text: String(text).slice(0, 160) }); }
  updateSettings(settings) { this._send({ t: 'settings', ...settings }); }
  start() { this._send({ t: 'start' }); }

  sendInput(input) {
    this.pendingInput = input || { mx: 0, mz: 0, sprint: false, kick: null };
    const now = performance.now();
    const hasKick = !!(input && input.kick);
    if (hasKick || now - this.lastSendAt > 45) {
      this.lastSendAt = now;
      this._send({
        t: 'in',
        mx: clamp(this.pendingInput.mx || 0, -1, 1),
        mz: clamp(this.pendingInput.mz || 0, -1, 1),
        sprint: !!this.pendingInput.sprint,
        kick: hasKick ? this.pendingInput.kick : null,
      });
    }
  }

  // Build the renderer view. Call once per frame after start.
  update(dt, localInput) {
    if (!this.started || !this.roster) return null;
    const delta = clamp(dt || 1 / 60, 0, 0.05);
    if (!this.snaps.length) {
      return {
        players: [],
        ball: { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, spin: 0 },
        phase: 'kickoff',
        score: [0, 0],
        clock: 0,
      };
    }

    const now = performance.now();
    const targetTime = now - SNAP_DELAY_MS;
    let older = this.snaps[0];
    let newer = null;
    for (let i = 0; i < this.snaps.length; i++) {
      if (this.snaps[i].at <= targetTime) {
        older = this.snaps[i];
        newer = this.snaps[i + 1] || null;
      }
    }
    if (!newer) {
      older = this.snaps[Math.max(0, this.snaps.length - 2)];
      newer = this.snaps[this.snaps.length - 1];
    }
    const span = Math.max(1, newer.at - older.at);
    const t = clamp((targetTime - older.at) / span, 0, 1);
    const a = older.data;
    const b = newer.data;

    for (let i = 0; i < this.roster.length; i++) {
      const pa = a.p && a.p[i];
      const pb = (b.p && b.p[i]) || pa;
      if (!pa) continue;
      const st = this.states[i];
      const tx = pa[0] + (pb[0] - pa[0]) * t;
      const tz = pa[1] + (pb[1] - pa[1]) * t;
      const tf = lerpAngle(pa[2], pb[2], t);
      const speed = pa[3] + (pb[3] - pa[3]) * t;
      if (!st.init) {
        st.init = true;
        st.x = tx; st.z = tz; st.f = tf; st.speed = speed;
      } else if (i !== this.localIndex) {
        st.x = damp(st.x, tx, 22, delta);
        st.z = damp(st.z, tz, 22, delta);
        st.f = lerpAngle(st.f, tf, 1 - Math.exp(-20 * delta));
        st.speed = damp(st.speed, speed, 12, delta);
      }
      st.kick = Math.max(pb[4] || 0, pa[4] || 0);
      st.tackle = Math.max(pb[5] || 0, pa[5] || 0);
      st.dive = Math.max(pb[6] || 0, pa[6] || 0);
      st.celebrate = Math.max(pb[7] || 0, pa[7] || 0);
      st.sentOff = !!(pb[8] || pa[8]);
    }

    this._updateLocalPrediction(delta, localInput, b);

    // Ball: authoritative, smooth, with a short extrapolation.
    const ballNow = b.b || a.b || [0, 0, 0, 0, 0, 0, 0, 0];
    const age = clamp((now - newer.at) / 1000, 0, 0.09);
    let bx = ballNow[0] + (ballNow[3] || 0) * age * 0.55;
    let bz = ballNow[2] + (ballNow[4] || 0) * age * 0.55;
    let by = Math.max(0.11, (ballNow[1] || 0) + (ballNow[5] || 0) * age * 0.5 - 4.9 * age * age);
    if (!this.ball.init) { this.ball = { init: true, x: bx, y: by, z: bz }; }
    else {
      this.ball.x = damp(this.ball.x, bx, 26, delta);
      this.ball.y = damp(this.ball.y, by, 26, delta);
      this.ball.z = damp(this.ball.z, bz, 26, delta);
    }

    const phase = b.ph || 'play';
    const players = [];
    for (let i = 0; i < this.roster.length; i++) {
      const st = this.states[i];
      const rp = this.roster[i];
      if (st.sentOff) continue;
      players.push({
        id: `${rp.id}-${this.matchToken}`,
        team: rp.team,
        x: st.x,
        z: st.z,
        y: 0,
        facing: st.f,
        speed: st.speed,
        kick: st.kick,
        tackle: st.tackle,
        dive: st.dive,
        celebrate: st.celebrate,
        isHuman: !!rp.humanId,
        isControlled: !!rp.humanId && String(rp.humanId) === this.localId,
        kit: rp.kit,
      });
    }
    return {
      players,
      ball: { x: this.ball.x, y: this.ball.y, z: this.ball.z, vx: ballNow[3] || 0, vy: ballNow[5] || 0, vz: ballNow[4] || 0, spin: ballNow[6] || 0, topSpin: ballNow[7] || 0 },
      phase,
      score: (b.sc || [0, 0]).slice(),
      clock: b.k || 0,
      cameraBall: { x: this.ball.x, z: this.ball.z },
    };
  }

  _updateLocalPrediction(dt, localInput, snap) {
    if (this.localIndex < 0 || !this.snaps.length) return;
    const st = this.states[this.localIndex];
    const auth = this._authLocal;
    if (!auth) return;
    if (!this.pred) {
      this.pred = { x: auth[0], z: auth[1], vx: 0, vz: 0, f: auth[2] };
    }
    const inp = localInput || this.pendingInput || { mx: 0, mz: 0, sprint: false };
    let mx = Number(inp.mx) || 0;
    let mz = Number(inp.mz) || 0;
    const mag = Math.hypot(mx, mz);
    if (mag > 1) { mx /= mag; mz /= mag; }
    const phase = snap.ph || 'play';
    const canMove = phase === 'play' || phase === 'kickoff';
    const speedTarget = canMove && mag > 0.08 ? BASE_SPEED * (inp.sprint ? 1.17 : 0.86) : 0;
    // Match the simulation's momentum: limited acceleration, faster braking.
    const dvx = mx * speedTarget - this.pred.vx;
    const dvz = mz * speedTarget - this.pred.vz;
    const dv = Math.hypot(dvx, dvz);
    const limit = (speedTarget > 0.1 ? 5.2 : 8.6) * dt;
    if (dv > limit && dv > 1e-6) {
      this.pred.vx += (dvx / dv) * limit;
      this.pred.vz += (dvz / dv) * limit;
    } else {
      this.pred.vx = mx * speedTarget;
      this.pred.vz = mz * speedTarget;
    }
    this.pred.x += this.pred.vx * dt;
    this.pred.z += this.pred.vz * dt;
    if (Math.hypot(this.pred.vx, this.pred.vz) > 0.4) {
      this.pred.f = lerpAngle(this.pred.f, Math.atan2(this.pred.vz, this.pred.vx), 1 - Math.exp(-10 * dt));
    }

    // Reconcile with the authoritative position, allowing for snapshot age.
    const snapAge = clamp((performance.now() - (this._authAt || 0)) / 1000, 0, 0.3);
    const ahead = auth[3] * (snapAge + SNAP_DELAY_MS / 1000);
    const ax = auth[0] + Math.cos(auth[2]) * ahead;
    const az = auth[1] + Math.sin(auth[2]) * ahead;
    const err = Math.hypot(ax - this.pred.x, az - this.pred.z);
    if (!canMove) {
      this.pred.x = damp(this.pred.x, auth[0], 14, dt);
      this.pred.z = damp(this.pred.z, auth[1], 14, dt);
      this.pred.vx = 0;
      this.pred.vz = 0;
    } else if (err > 3.2) {
      this.pred.x = ax;
      this.pred.z = az;
    } else if (err > 0.12) {
      const correct = Math.min(0.16, dt * 5.5);
      this.pred.x += (ax - this.pred.x) * correct;
      this.pred.z += (az - this.pred.z) * correct;
    }
    st.x = this.pred.x;
    st.z = this.pred.z;
    st.f = this.pred.f;
    st.speed = Math.hypot(this.pred.vx, this.pred.vz);
    st.init = true;
  }
}
