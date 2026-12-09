// ELEVEN — authoritative football simulation.
// This module is pure JavaScript (no DOM, no rendering) so that the exact same
// rules, physics and AI run in single player and on the multiplayer server.

import {
  PITCH, BALL_R, STEP, FORMATIONS, DIFFICULTY, teamById, buildSquad,
  clamp, lerp, dist2, norm, wrapAngle, angleTo,
} from './data.js';

const G = 9.81;
const HALF_L = PITCH.halfL;
const HALF_W = PITCH.halfW;

const ROLE_GROUP = {
  GK: 'gk', CB: 'def', LB: 'def', RB: 'def', LWB: 'def', RWB: 'def',
  CDM: 'mid', CM: 'mid', CAM: 'mid', LM: 'mid', RM: 'mid',
  LW: 'att', RW: 'att', CF: 'att', ST: 'att',
};

const TAKER_PREF = {
  corner: ['LW', 'RW', 'LM', 'RM', 'LB', 'RB', 'CAM', 'CM'],
  freekick: ['CAM', 'CM', 'ST', 'LW', 'RW', 'CF'],
  throwin: ['LB', 'RB', 'LWB', 'RWB', 'LM', 'RM', 'CM'],
};

export const PHASES = ['kickoff', 'play', 'throwin', 'corner', 'goalkick', 'freekick', 'penalty', 'goal', 'halftime', 'fulltime'];

export class Match {
  constructor(opts = {}) {
    this.opts = opts;
    this.difficultyName = opts.difficulty || 'Professional';
    this.diff = DIFFICULTY[this.difficultyName] || DIFFICULTY.Professional;
    this.durationReal = Math.max(45, opts.durationReal || 300);
    this.clockRate = 5400 / this.durationReal;

    const a = teamById(opts.teamA || 'aurelia');
    const b = teamById(opts.teamB || 'northgate');
    this.teamMeta = [a, b];
    this.formations = [
      FORMATIONS[opts.formationA] ? opts.formationA : a.formation,
      FORMATIONS[opts.formationB] ? opts.formationB : b.formation,
    ];
    this.tactics = [opts.tacticsA || 'Balanced', opts.tacticsB || 'Balanced'];
    this.localId = opts.localId || null;

    this.players = [];
    this.byId = new Map();
    this.humanPlayers = new Map();
    const seeds = [17, 41];
    for (let team = 0; team < 2; team++) {
      const squad = buildSquad(this.teamMeta[team], this.formations[team], seeds[team] + (opts.seed || 0));
      const slots = FORMATIONS[this.formations[team]];
      const dir = team === 0 ? 1 : -1;
      for (let i = 0; i < 11; i++) {
        const sd = slots[i];
        const meta = squad[i];
        const p = {
          id: (team === 0 ? 'A' : 'B') + i,
          idx: this.players.length,
          team,
          dir,
          slot: i,
          slotDef: sd,
          role: sd.role,
          gk: sd.role === 'GK',
          group: ROLE_GROUP[sd.role] || 'mid',
          name: meta.name,
          number: meta.number,
          skin: meta.skin,
          attrs: meta.attrs,
          kit: {
            primary: this.teamMeta[team].colors.primary,
            secondary: this.teamMeta[team].colors.secondary,
            shorts: this.teamMeta[team].colors.shorts || this.teamMeta[team].colors.secondary,
            socks: this.teamMeta[team].colors.socks || this.teamMeta[team].colors.primary,
            number: meta.number,
            name: meta.name,
          },
          x: 0, z: 0, y: 0, vx: 0, vz: 0, facing: dir > 0 ? 0 : Math.PI, speed: 0,
          stamina: 100,
          humanId: null,
          humanName: null,
          input: null,
          anim: { kick: 0, tackle: 0, slide: 0, dive: 0, celebrate: 0, jump: 0 },
          cooldown: 0,
          think: Math.random() * 0.2,
          sentOff: false,
          cards: 0,
          offside: false,
          diveTarget: 0,
          hold: 0,
        };
        this.players.push(p);
        this.byId.set(p.id, p);
      }
    }

    // Attach humans (validated slots).
    for (const h of opts.humans || []) {
      const team = h.team === 1 ? 1 : 0;
      let slot = Number.isInteger(h.slot) ? h.slot : 9;
      if (slot < 0 || slot > 10) slot = 9;
      const p = this.players.find((q) => q.team === team && q.slot === slot && !q.humanId);
      if (!p) continue;
      p.humanId = h.id || 'h' + team;
      p.humanName = h.name || 'Player';
      p.kit.name = h.name || p.kit.name;
      this.humanPlayers.set(p.humanId, p);
      if (h.id === this.localId) this.localHumanId = h.id;
    }
    if (!this.localHumanId && this.humanPlayers.size) this.localHumanId = [...this.humanPlayers.keys()][0];

    this.ball = { x: 0, z: 0, y: BALL_R, vx: 0, vz: 0, vy: 0, spin: 0, owner: null, lastTouch: null, lastTeam: null, noTouch: 0 };
    this.score = [0, 0];
    this.clock = 0;
    this.t = 0;
    this.half = 1;
    this.phase = 'kickoff';
    this.phaseT = 1.5;
    this.restart = null;
    this.firstKick = opts.firstKick === 1 ? 1 : 0;
    this.added = [60 + Math.floor(Math.random() * 90), 90 + Math.floor(Math.random() * 120)];
    this.offside = null;
    this.events = [];
    this.eventId = 0;
    this.feed = [];
    this.marks = [{}, {}];
    this.markT = 0;
    this.pressureUntil = [0, 0];
    this.defLine = [-30, -30];
    this.looseChaser = [null, null];
    this.pendingCardCheck = null;
    this.stats = {
      possession: [0, 0], shots: [0, 0], onTarget: [0, 0], passes: [0, 0], passesOk: [0, 0],
      tackles: [0, 0], fouls: [0, 0], corners: [0, 0], offsides: [0, 0], saves: [0, 0],
      yellow: [0, 0], red: [0, 0],
    };
    this.debug = { goals: 0, saved: 0, blocked: 0, wide: 0, post: 0 };
    this.kickoff(this.firstKick);
  }

  // ---------------------------------------------------------------- utilities
  opponent(team) { return team === 0 ? 1 : 0; }
  activePlayers(team = null) {
    return this.players.filter((p) => !p.sentOff && (team === null || p.team === team));
  }
  attackDir(team) { return team === 0 ? 1 : -1; }

  emit(type, data = {}) {
    const ev = { id: ++this.eventId, type, t: this.t, clock: this.clock, ...data };
    this.events.push(ev);
    if (this.events.length > 120) this.events.splice(0, 60);
    if (data.message) {
      this.feed.unshift({ text: data.message, clock: this.clock, kind: type });
      if (this.feed.length > 8) this.feed.pop();
    }
    return ev;
  }
  drainEvents() { const e = this.events; this.events = []; return e; }

  setInput(humanId, input) {
    const p = this.humanPlayers.get(humanId);
    if (!p) return null;
    p.input = input || null;
    return p;
  }

  controlled(humanId = this.localHumanId) {
    return this.humanPlayers.get(humanId) || null;
  }

  setLocalPlayer(humanId, playerId) {
    const from = this.humanPlayers.get(humanId);
    const to = this.byId.get(playerId);
    if (!to || to.sentOff) return from;
    if (from && from !== to) {
      from.humanId = null;
      from.humanName = null;
      from.input = null;
    }
    to.humanId = humanId;
    to.humanName = 'You';
    this.humanPlayers.set(humanId, to);
    return to;
  }

  releaseHuman(humanId) {
    const p = this.humanPlayers.get(humanId);
    if (!p) return;
    p.humanId = null;
    p.humanName = null;
    p.input = null;
    this.humanPlayers.delete(humanId);
  }

  switchControlled(humanId = this.localHumanId) {
    const me = this.humanPlayers.get(humanId);
    if (!me) return null;
    const b = this.ball;
    let best = null, bestD = Infinity;
    for (const p of this.players) {
      if (p.team !== me.team || p.sentOff || p.humanId || p.role === 'GK') continue;
      const d = dist2(p.x, p.z, b.x, b.z);
      if (d < bestD) { bestD = d; best = p; }
    }
    if (!best || best === me) return me;
    if (me.input) best.input = me.input;
    this.setLocalPlayer(humanId, best.id);
    return best;
  }

  // ---------------------------------------------------------------- setup
  kickoff(team = 0) {
    this.phase = 'kickoff';
    this.phaseT = 1.5;
    this.restart = null;
    this.offside = null;
    this.kickoffTeam = team;
    this.ball = { x: 0, z: 0, y: BALL_R, vx: 0, vz: 0, vy: 0, spin: 0, owner: null, lastTouch: null, lastTeam: null, noTouch: 0 };

    for (const p of this.players) {
      const dir = p.dir;
      if (p.gk) {
        p.x = -dir * (HALF_L - 3.2);
        p.z = 0;
      } else {
        const nx = clamp(p.slotDef.x, -0.94, -0.1);
        p.x = dir * nx * (HALF_L - 3);
        p.z = dir * p.slotDef.z * (HALF_W - 5);
      }
      p.y = 0; p.vx = 0; p.vz = 0; p.facing = dir > 0 ? 0 : Math.PI;
      p.anim = { kick: 0, tackle: 0, slide: 0, dive: 0, celebrate: 0, jump: 0 };
      p.offside = false;
      p.input = null;
    }
    const taker = this.activePlayers(team).find((p) => p.role === 'ST') ||
      this.activePlayers(team).find((p) => p.role === 'CF') ||
      this.activePlayers(team).find((p) => p.group === 'att') ||
      this.activePlayers(team)[0];
    if (taker) {
      taker.x = -taker.dir * 1.1;
      taker.z = 0;
      taker.facing = taker.dir > 0 ? 0 : Math.PI;
      this.kickoffTaker = taker;
      this.ball.x = 0; this.ball.z = 0;
      this.ball.owner = taker;
      this.ball.lastTouch = taker;
      this.ball.lastTeam = team;
    }
  }

  resume() {
    if (this.phase === 'halftime') {
      this.half = 2;
      this.phase = 'play';
      this.clock = Math.max(this.clock, 2700);
      this.kickoff(this.opponent(this.firstKick));
      this.phase = 'kickoff';
      this.phaseT = 1.2;
      this.emit('whistle', { message: 'Second half under way' });
    } else if (this.phase === 'fulltime') {
      // no-op
    }
  }

  // ---------------------------------------------------------------- core step
  step(dt = STEP) {
    if (this.phase === 'fulltime') return;
    this.t += dt;
    this.ball.noTouch = Math.max(0, this.ball.noTouch - dt);
    this.ball.kickerLock = Math.max(0, (this.ball.kickerLock || 0) - dt);
    this.markT -= dt;
    for (const p of this.players) {
      if (p.anim.kick > 0) p.anim.kick = Math.max(0, p.anim.kick - dt * 2.6);
      if (p.anim.tackle > 0) p.anim.tackle = Math.max(0, p.anim.tackle - dt * 2.4);
      if (p.anim.slide > 0) p.anim.slide = Math.max(0, p.anim.slide - dt * 1.7);
      if (p.anim.dive > 0) p.anim.dive = Math.max(0, p.anim.dive - dt * 1.6);
      if (p.anim.celebrate > 0) p.anim.celebrate = Math.max(0, p.anim.celebrate - dt * 0.55);
      if (p.anim.jump > 0) p.anim.jump = Math.max(0, p.anim.jump - dt * 2);
      if (p.cooldown > 0) p.cooldown -= dt;
      if (p.shootLock > 0) p.shootLock -= dt;
      if (p.hold > 0) p.hold -= dt;
      const sprinting = p.speed > 5.6 && p.stamina > 0;
      if (sprinting) p.stamina = Math.max(0, p.stamina - dt * 2.1);
      else p.stamina = Math.min(100, p.stamina + dt * 1.6);
    }

    if (this.phase !== 'halftime' && this.phase !== 'fulltime') this.clock += dt * this.clockRate;
    if (this.half === 1 && this.clock >= 2700 + this.added[0]) {
      this.phase = 'halftime';
      this.ball.owner = null;
      this.emit('whistle', { kind: 'halftime', message: 'Half-time' });
      return;
    }
    if (this.half === 2 && this.clock >= 5400 + this.added[1]) {
      this.phase = 'fulltime';
      this.ball.owner = null;
      this.emit('whistle', { kind: 'fulltime', message: 'Full-time' });
      return;
    }

    if (this.phase === 'halftime' || this.phase === 'goal') {
      if (this.phase === 'goal') {
        this.phaseT -= dt;
        this.ballPhysics(dt, true);
        if (this.phaseT <= 0) this.kickoff(this.opponent(this.scoringTeam || 0));
      }
      return;
    }

    if (this.phase === 'kickoff') {
      this.phaseT -= dt;
      this.movePlayers(dt);
      if (this.phaseT <= 0) {
        const t = this.kickoffTaker;
        if (t && !t.sentOff) this.ball.owner = t;
        this.phase = 'play';
        this.emit('kickoff', { message: 'Kick-off' });
      }
      return;
    }

    if (this.phase === 'throwin' || this.phase === 'corner' || this.phase === 'goalkick' || this.phase === 'freekick' || this.phase === 'penalty') {
      this.phaseT -= dt;
      this.setPieceStep(dt);
      return;
    }

    // ------------------------------------------------------------ live play
    const owner = this.ball.owner;
    if (owner && !owner.sentOff) this.stats.possession[owner.team] += dt;

    if (this.markT <= 0) {
      this.markT = 0.45;
      computeMarks(this, 0);
      computeMarks(this, 1);
    }

    this.movePlayers(dt);
    this.playerCollisions();
    this.dribble(dt);
    this.ballPhysics(dt, false);
    if (!Number.isFinite(this.ball.x) || !Number.isFinite(this.ball.z) || !Number.isFinite(this.ball.y)) {
      // Never let a bad collision poison the whole match.
      this.ball.x = 0; this.ball.z = 0; this.ball.y = BALL_R;
      this.ball.vx = 0; this.ball.vz = 0; this.ball.vy = 0; this.ball.spin = 0;
      this.ball.owner = null; this.ball.noTouch = 0.2;
    }
    this.checkRules();
    this.checkOffside();
    this.claimBall();
  }

  // ---------------------------------------------------------------- movement
  movePlayers(dt) {
    for (const p of this.players) {
      if (p.sentOff) continue;
      if (p.anim.slide > 0) {
        // Sliding players keep their momentum and do not steer.
        p.vx *= Math.exp(-2.6 * dt);
        p.vz *= Math.exp(-2.6 * dt);
        p.x += p.vx * dt;
        p.z += p.vz * dt;
        p.speed = Math.hypot(p.vx, p.vz);
        continue;
      }
      if (p.humanId && p.input) this.humanMove(p, dt);
      else aiUpdate(this, p, dt);
      p.x += p.vx * dt;
      p.z += p.vz * dt;
      p.speed = Math.hypot(p.vx, p.vz);
      const speedLimit = this.maxSpeed(p, true);
      if (p.speed > speedLimit) { const f = speedLimit / p.speed; p.vx *= f; p.vz *= f; p.speed = speedLimit; }
      if (p.speed > 0.35) p.facing = wrapAngle(lerp(p.facing, Math.atan2(p.vz, p.vx), 1 - Math.exp(-9 * dt)));
      // Keep bodies near the field, keepers close to their box.
      p.x = clamp(p.x, -HALF_L - 3.5, HALF_L + 3.5);
      p.z = clamp(p.z, -HALF_W - 3.5, HALF_W + 3.5);
      if (p.gk) {
        p.x = clamp(p.x, -HALF_L + 0.6, HALF_L - 0.6);
        p.z = clamp(p.z, -PITCH.boxHalfW, PITCH.boxHalfW);
      }
    }
  }

  playerCollisions() {
    const ps = this.activePlayers();
    for (let i = 0; i < ps.length; i++) {
      const a = ps[i];
      for (let j = i + 1; j < ps.length; j++) {
        const b = ps[j];
        const dx = b.x - a.x, dz = b.z - a.z;
        const d2 = dx * dx + dz * dz;
        const min = 1.05;
        if (d2 >= min * min || d2 < 1e-6) continue;
        const d = Math.sqrt(d2);
        const push = (min - d) * 0.5;
        const ux = dx / d, uz = dz / d;
        a.x -= ux * push; a.z -= uz * push;
        b.x += ux * push; b.z += uz * push;
        const rel = (a.vx - b.vx) * ux + (a.vz - b.vz) * uz;
        if (rel > 0) {
          const imp = rel * 0.42;
          a.vx -= ux * imp; a.vz -= uz * imp;
          b.vx += ux * imp; b.vz += uz * imp;
        }
      }
    }
    const ball = this.ball;
    if (ball.owner || ball.y > 1.9 || ball.noTouch > 0) return;
    for (const p of ps) {
      const dx = ball.x - p.x, dz = ball.z - p.z;
      const d2 = dx * dx + dz * dz;
      const r = p.gk ? 0.75 : 0.3;
      if (d2 > r * r || d2 < 1e-6) continue;
      if (ball.y > 0.5) continue;
      if (ball.noTouch <= 0 && ball.y < 1.35 && Math.hypot(ball.vx, ball.vz) < 9) {
        this.claimBallFor(p, 1.5);
        return;
      }
      const d = Math.sqrt(d2);
      const ux = dx / d, uz = dz / d;
      const vn = ball.vx * ux + ball.vz * uz;
      if (vn < 0) {
        ball.vx -= 1.55 * vn * ux;
        ball.vz -= 1.55 * vn * uz;
        ball.vx *= 0.6; ball.vz *= 0.6;
        ball.lastTouch = p;
        ball.lastTeam = p.team;
        ball.noTouch = 0.05;
        if (this.t - (this.lastShotT || -9) < 0.9) this.debug.blocked++;
      }
      ball.x = p.x + ux * (r + 0.02);
      ball.z = p.z + uz * (r + 0.02);
      return;
    }
  }

  maxSpeed(p, allowSprint = true) {
    const base = 5.25 + (p.attrs.pace / 100) * 2.55;
    const tactic = this.tactics[p.team] === 'Attacking' ? 1.02 : 1;
    const stamina = 0.82 + (p.stamina / 100) * 0.18;
    const diff = p.humanId ? 1 : this.diff.speed;
    const sprint = allowSprint ? 1.16 : 1;
    return base * sprint * stamina * diff * tactic;
  }

  humanMove(p, dt) {
    const inp = p.input || {};
    let mx = inp.mx || 0, mz = inp.mz || 0;
    const m = Math.hypot(mx, mz);
    if (m > 1) { mx /= m; mz /= m; }
    const sprint = !!inp.sprint && p.stamina > 5;
    const speed = this.maxSpeed(p, sprint) * (m > 0.05 ? 1 : 0);
    const accel = 14 + p.attrs.dribbling * 0.06;
    const t = 1 - Math.exp(-accel * dt);
    p.vx = lerp(p.vx, mx * speed, t);
    p.vz = lerp(p.vz, mz * speed, t);
    p.faceGoal = false;
    if (inp.kick) {
      const k = inp.kick;
      inp.kick = null;
      this.humanAction(p, k);
    }
    if (inp.jockey) {
      p.vx *= 0.55; p.vz *= 0.55;
    }
  }

  humanAction(p, k) {
    const b = this.ball;
    if (!k || !k.type) return;
    const type = k.type;
    if (type === 'tackle') { this.tryTackle(p, false); return; }
    if (type === 'slide') { this.tryTackle(p, true); return; }
    if (type === 'pressure') { this.pressureUntil[p.team] = this.t + 2.2; this.emit('pressure', { team: p.team }); return; }
    if (type === 'switchPlayer') return; // handled by session
    if (b.owner === p) {
      if (type === 'skill') { this.skillMove(p, k); return; }
      this.humanKick(p, k);
      return;
    }
    if (type === 'shoot' || type === 'power' || type === 'volley') {
      if (b.noTouch <= 0 && dist2(p.x, p.z, b.x, b.z) < 4 && b.y > 0.55 && b.y < 2.6) {
        this.headerOrVolley(p, b.y > 1.45);
      } else if (dist2(p.x, p.z, b.x, b.z) < 4) {
        this.tryTackle(p, false);
      }
      return;
    }
    if (dist2(p.x, p.z, b.x, b.z) < 5) this.tryTackle(p, false);
  }

  humanKick(p, k) {
    const b = this.ball;
    const type = k.type;
    const aimX = k.ax || 0, aimZ = k.az || 0;
    const hasAim = Math.hypot(aimX, aimZ) > 0.12;
    const power = clamp(k.power == null ? 0.75 : k.power, 0.15, 1);
    const goalZ = 0;
    if (type === 'pass' || type === 'lob') {
      const mate = this.pickAimMate(p, aimX, aimZ, hasAim);
      if (!mate) { this.clearBall(p, 0.7); return; }
      this.doPass(p, mate, { loft: type === 'lob' ? 1 : 0, power, lead: 0.55 });
      return;
    }
    if (type === 'through') {
      const mate = this.pickAimMate(p, aimX, aimZ, hasAim, true);
      if (!mate) { this.doPass(p, this.bestPassOption(p)?.mate || null, { power }); return; }
      this.doThrough(p, mate, power);
      return;
    }
    if (type === 'cross') {
      const targetZ = hasAim ? clamp(b.z + aimZ * 18, -10, 10) : 0;
      this.kickBall(p, 'cross', 20 + power * 5, p.dir * (HALF_L - 8), targetZ, 6.5 + power * 2, p.dir * 6);
      return;
    }
    if (type === 'shoot' || type === 'power' || type === 'finesse' || type === 'chip') {
      if (b.y > 1.35 && dist2(p.x, p.z, b.x, b.z) < 3.4) { this.headerOrVolley(p, true); return; }
      if (b.y > 0.45 && b.y < 1.35 && dist2(p.x, p.z, b.x, b.z) < 3.4) { this.headerOrVolley(p, false); return; }
      const goalX = p.dir * HALF_L;
      const dist = Math.hypot(goalX - b.x, goalZ - b.z);
      const keeper = this.activePlayers(1 - p.team).find((o) => o.gk);
      const farPost = keeper ? (keeper.z >= 0 ? -3.05 : 3.05) : (p.z > 0 ? -2.7 : 2.7);
      let tz = hasAim ? clamp(b.z + aimZ * (12 + dist * 0.35), -3.4, 3.4) : farPost;
      if (type === 'finesse') tz = p.z > 0 ? -3.1 : 3.1;
      let speed = 23 + power * 12;
      let loft = 0.35;
      let spin = 0;
      if (type === 'power') { speed = 28 + power * 9; loft = 0.25; }
      if (type === 'finesse') { speed = 21 + power * 7; spin = (tz > b.z ? 1 : -1) * 26; loft = 1.1; }
      if (type === 'chip') { speed = 15 + power * 7; loft = 7.5 + power * 3; }
      // Accuracy falls with distance and pressure.
      const pressure = this.nearestOpponentDist(p);
      const spread = (3.2 + dist * 0.17) * clamp(1.12 - p.attrs.shooting / 200, 0.25, 1) * (pressure < 2.5 ? 1.3 : 1) * this.diff.error;
      tz = clamp(tz + (Math.random() - 0.5) * spread, -8, 8);
      this.kickBall(p, type, speed, goalX, tz, loft, spin);
      return;
    }
    this.clearBall(p, 0.8);
  }

  skillMove(p, k = {}) {
    const b = this.ball;
    const dir = k.ax || Math.cos(p.facing);
    const sideZ = (k.az || 0) >= 0 ? 1 : -1;
    const chance = 0.55 + p.attrs.dribbling / 260;
    p.anim.kick = 0.35;
    if (Math.random() > chance) {
      b.owner = null;
      b.noTouch = 0.28;
      b.vx = dir * 5.2;
      b.vz = sideZ * 5.6;
      this.emit('skill', { player: p.name, ok: false });
      return;
    }
    b.owner = null;
    b.noTouch = 0.16;
    b.vx = dir * 4.6 + sideZ * 0.0;
    b.vz = sideZ * 5.0;
    b.lastTouch = p;
    b.lastTeam = p.team;
    p.vx += dir * 1.4;
    p.vz += sideZ * 2.2;
    this.emit('skill', { player: p.name, ok: true });
  }

  pickAimMate(p, ax, az, hasAim, through = false) {
    let best = null, bestScore = -Infinity;
    const aim = hasAim ? norm(ax, az) : [Math.cos(p.facing), Math.sin(p.facing)];
    for (const mate of this.players) {
      if (mate === p || mate.team !== p.team || mate.sentOff || mate.role === 'GK') continue;
      const dx = mate.x - p.x, dz = mate.z - p.z;
      const d = Math.hypot(dx, dz);
      if (d < 2.5 || d > 55) continue;
      const dot = (dx * aim[0] + dz * aim[1]) / (d || 1);
      let score = dot * 2.2 - d * 0.02 + p.dir * (mate.x - p.x) * 0.012;
      if (through) score += clamp(p.dir * (mate.x - p.x), -10, 25) * 0.05;
      if (mate.offside) score -= 4;
      if (dot < -0.15) score -= 3;
      if (score > bestScore) { bestScore = score; best = mate; }
    }
    return best;
  }

  doPass(p, mate, { loft = 0, power = 0.75, lead = 0.6 } = {}) {
    if (!mate) { this.clearBall(p, 0.6); return; }
    const b = this.ball;
    const d = Math.hypot(mate.x - b.x, mate.z - b.z);
    let tx = mate.x + mate.vx * clamp(d / 18, 0, 0.55) * lead;
    let tz = mate.z + mate.vz * clamp(d / 18, 0, 0.55) * lead;
    const errAmt = (1 - p.attrs.passing / 115) * (1.4 + d * 0.055) * this.diff.pass * (power < 0.5 ? 1.3 : 1);
    tx += (Math.random() - 0.5) * errAmt;
    tz += (Math.random() - 0.5) * errAmt;
    const speed = clamp(8.5 + d * 0.35, 9.5, 18.5) * (0.84 + power * 0.2);
    let vy = 0;
    if (loft === 1) vy = clamp(d * 0.16, 2.5, 7);
    this.kickBall(p, 'pass', speed, tx, tz, vy, 0);
    (this.passLog || (this.passLog = [])).push([p.team, Math.round(p.x), Math.round(tx), Math.round(tz)]);
    if (this.passLog.length > 200) this.passLog.shift();
    this.ball.intended = mate.id;
    this.stats.passes[p.team]++;
    if (mate.humanId) mate.anim.jump = 0.01;
  }

  doThrough(p, mate, power = 0.8) {
    const b = this.ball;
    const ahead = 7 + power * 8;
    const tx = mate.x + p.dir * ahead * 0.8;
    const tz = mate.z + (Math.random() - 0.5) * 3;
    const d = Math.hypot(tx - b.x, tz - b.z);
    const speed = clamp(d * 0.7, 14, 23);
    this.kickBall(p, 'through', speed, tx, tz, 1.1, 0);
    this.ball.intended = mate.id;
    this.stats.passes[p.team]++;
  }

  clearBall(p, power = 0.8) {
    const b = this.ball;
    const tz = (Math.random() - 0.5) * 40;
    this.kickBall(p, 'clear', 20 + power * 14, p.x + p.dir * 35, tz, 8, 0);
  }

  headerOrVolley(p, header) {
    const b = this.ball;
    const goalX = p.dir * HALF_L;
    const tz = clamp(b.z * 0.3 + (Math.random() - 0.5) * 3.5, -3.4, 3.4);
    const dist = Math.hypot(goalX - b.x, 0 - b.z);
    const power = header ? 0.75 : 0.9;
    this.kickBall(p, header ? 'header' : 'volley', 17 + power * 9, goalX, tz, header ? 1.6 : 0.7, 0);
    if (header) { p.anim.jump = 1; p.y = 0.45; }
    this.stats.shots[p.team]++;
    if (Math.abs(tz) < PITCH.goalHalf) this.stats.onTarget[p.team]++;
    if (dist < 0) this.emit('save', {});
  }

  kickBall(p, type, speed, aimX, aimZ, loft = 0, spin = 0) {
    const b = this.ball;
    const dx = aimX - b.x, dz = aimZ - b.z;
    const d = Math.max(0.3, Math.hypot(dx, dz));
    b.owner = null;
    b.vx = (dx / d) * speed;
    b.vz = (dz / d) * speed;
    b.vy = loft;
    b.spin = spin;
    b.noTouch = 0.2;
    b.lastKickType = type;
    b.lastTouch = p;
    b.lastTeam = p.team;
    p.anim.kick = 0.55;
    p.hold = 0;
    b.kickerId = p.id;
    b.kickerLock = 0.55;
    for (const q of this.players) q.saveLock = 0;
    if (type === 'shoot' || type === 'power' || type === 'finesse' || type === 'chip' || type === 'penalty') {
      this.lastShotT = this.t;
      this.stats.shots[p.team]++;
      const goalX = p.dir * HALF_L;
      const t = Math.abs(goalX - b.x) / Math.max(1, Math.abs(b.vx));
      const zAt = b.z + b.vz * t;
      if (Math.abs(zAt) < PITCH.goalHalf + 0.2) this.stats.onTarget[p.team]++;
      this.emit('shot', { team: p.team, player: p.name, message: `${p.name} shoots!` });
    }
    if (type === 'pass' || type === 'through' || type === 'cross') {
      markOffside(this, p);
    }
  }

  nearestOpponentDist(p) {
    let d = Infinity;
    for (const o of this.players) {
      if (o.team === p.team || o.sentOff) continue;
      const dd = dist2(o.x, o.z, p.x, p.z);
      if (dd < d) d = dd;
    }
    return Math.sqrt(d);
  }

  // ---------------------------------------------------------------- tackles
  tryTackle(p, slide) {
    if (p.cooldown > 0 || p.anim.slide > 0.1) return;
    const b = this.ball;
    const owner = b.owner;
    p.cooldown = slide ? 1.6 : 1.1;
    if (slide) {
      p.anim.slide = 1;
      p.vx = Math.cos(p.facing) * 8.2;
      p.vz = Math.sin(p.facing) * 8.2;
    } else {
      p.anim.tackle = 1;
    }
    if (!owner || owner.team === p.team) {
      if (!owner && dist2(p.x, p.z, b.x, b.z) < 6) {
        // poke at a loose ball
        this.claimBallFor(p, 1.6);
      }
      return;
    }
    const d = Math.sqrt(dist2(p.x, p.z, owner.x, owner.z));
    const reach = slide ? 3.9 : 1.9;
    if (d > reach) return;
    this.stats.tackles[p.team]++;
    const def = p.attrs.defending + (slide ? 4 : 0);
    const dri = owner.attrs.dribbling;
    const skill = clamp(0.44 + (def - dri) / 280 + (slide ? 0.1 : 0), 0.12, 0.85);
    const behind = Math.cos(wrapAngle(p.facing - owner.facing)) > 0.2;
    const foulChance = clamp((slide ? 0.17 : 0.04) + (behind ? 0.07 : 0) - p.attrs.defending / 800, 0.015, 0.36);
    if (Math.random() < foulChance) {
      this.foul(p, owner, slide);
      return;
    }
    if (Math.random() < skill) {
      // Won the ball cleanly.
      owner.anim.tackle = Math.max(owner.anim.tackle, 0.3);
      b.owner = null;
      const ang = Math.atan2(owner.z - p.z, owner.x - p.x) + (Math.random() - 0.5) * 1.1;
      b.vx = Math.cos(ang) * 3.4; b.vz = Math.sin(ang) * 3.4;
      b.lastTouch = p; b.lastTeam = p.team; b.noTouch = 0.05;
      p.anim.tackle = 1;
      this.emit('tackle', { team: p.team, player: p.name, message: `${p.name} wins the ball` });
    } else if (slide) {
      // Mistimed slide -> foul more often.
      if (Math.random() < 0.55) this.foul(p, owner, true);
    }
  }

  foul(p, victim, slide) {
    p.cooldown = 2;
    this.stats.fouls[p.team]++;
    const b = this.ball;
    b.owner = null;
    b.noTouch = 0.1;
    const inBox = this.inOwnBox(victim.team, victim.x, victim.z);
    let card = 0;
    const reckless = slide && Math.random() < 0.3;
    // Last defender denial or reckless challenge adds a card.
    const goalSide = Math.abs(victim.x) < HALF_L && Math.abs(victim.z) < 24;
    if (reckless || (goalSide && Math.random() < 0.22)) card = 1;
    p.cards = (p.cards || 0) + (card ? 1 : 0);
    if (p.cards >= 2) { p.sentOff = true; this.stats.red[p.team]++; this.stats.yellow[p.team]++; }
    else if (card) this.stats.yellow[p.team]++;
    if (p.sentOff) {
      this.emit('red', { team: p.team, player: p.name, message: `RED CARD — ${p.name} is sent off` });
    } else if (card) {
      this.emit('yellow', { team: p.team, player: p.name, message: `Yellow card — ${p.name}` });
    } else {
      this.emit('foul', { team: p.team, player: p.name, message: `Foul by ${p.name}` });
    }
    victim.anim.tackle = Math.max(victim.anim.tackle, 0.4);
    if (inBox) {
      const gx = victim.team === 0 ? -HALF_L + PITCH.boxDepth : HALF_L - PITCH.boxDepth;
      this.beginRestart('penalty', victim.team, this.ownGoalX(victim.team) + this.attackDir(victim.team) * PITCH.penSpot, 0);
      this.emit('penalty', { team: victim.team, message: 'Penalty!' });
    } else {
      this.beginRestart('freekick', victim.team, victim.x, victim.z);
      this.emit('freekick', { team: victim.team, message: `Free kick to ${this.teamMeta[victim.team].name}` });
    }
  }

  ownGoalX(team) { return team === 0 ? -HALF_L : HALF_L; }
  inOwnBox(team, x, z) {
    const gx = this.ownGoalX(team);
    return Math.abs(x - gx) <= PITCH.boxDepth && Math.abs(z) <= PITCH.boxHalfW;
  }

  // ---------------------------------------------------------------- ball
  claimBall() {
    const b = this.ball;
    if (b.owner || b.noTouch > 0 || b.y > 1.9) return;
    const speed = Math.hypot(b.vx, b.vz);
    const isShot = b.lastKickType === 'shoot' || b.lastKickType === 'power' || b.lastKickType === 'finesse' || b.lastKickType === 'chip' || b.lastKickType === 'penalty';
    const isPass = b.lastKickType === 'pass' || b.lastKickType === 'through' || b.lastKickType === 'cross' || b.lastKickType === 'header' || b.lastKickType === 'volley';
    let best = null, bestD = Infinity, bestReach = 0;
    for (const p of this.activePlayers()) {
      if (p.anim.slide > 0) continue;
      if (b.kickerLock > 0 && p.id === b.kickerId) continue;
      // A fast shot can only be stopped by the keeper or a body in the way.
      // Once it slows down (parry, rebound) anyone can pounce on it.
      if (isShot && !p.gk && speed > 13) continue;
      const d = Math.sqrt(dist2(p.x, p.z, b.x, b.z));
      let reach;
      if (p.gk) reach = isShot ? 1.1 : 2.0;
      else if (isPass) reach = b.lastTeam === p.team ? (b.intended === p.id ? 2.1 : 1.45) : 1.0;
      else reach = 1.25;
      if (b.intended === p.id) reach = Math.max(reach, 2.1);
      if (speed > 20 && !p.gk) reach = Math.min(reach, 1.0);
      if (d < reach && d < bestD) { bestD = d; best = p; bestReach = reach; }
    }
    if (!best) return;
    const trapChance = speed < 14 ? 0.94 : clamp(0.5 + best.attrs.dribbling / 260, 0.45, 0.92);
    if (Math.random() > trapChance) {
      const ang = Math.atan2(best.z - b.z, best.x - b.x) + (Math.random() - 0.5) * 1.2;
      b.vx = Math.cos(ang) * Math.min(speed, 6);
      b.vz = Math.sin(ang) * Math.min(speed, 6);
      b.noTouch = 0.12;
      b.intended = null;
      b.lastTouch = best; b.lastTeam = best.team;
      return;
    }
    b.intended = null;
    this.claimBallFor(best, bestReach + 0.15);
  }

  claimBallFor(p, radius = 1.4) {
    const b = this.ball;
    if (b.owner || b.y > 2.0) return false;
    if (b.noTouch > 0) return false;
    if (b.kickerLock > 0 && b.kickerId === p.id) return false;
    if (this.phase !== 'play' && this.phase !== 'penalty') return false;
    if (Math.sqrt(dist2(p.x, p.z, b.x, b.z)) > radius) return false;
    if (this.offside && this.offside.team === p.team && p.offside) {
      const spot = { x: p.x, z: p.z };
      this.offside = null;
      this.stats.offsides[p.team]++;
      this.emit('offside', { team: p.team, player: p.name, message: `Offside — ${p.name}` });
      this.beginRestart('freekick', this.opponent(p.team), spot.x, spot.z);
      return false;
    }
    b.owner = p;
    b.lastTouch = p;
    b.lastTeam = p.team;
    b.noTouch = 0;
    if (this.offside && this.offside.team !== p.team) this.offside = null;
    return true;
  }

  dribble(dt) {
    const b = this.ball;
    let o = b.owner;
    if (!o) return;
    if (o.sentOff) { b.owner = null; return; }
    const sp = o.speed;
    const lead = 0.42 + sp * 0.045;
    const tx = o.x + Math.cos(o.facing) * lead;
    const tz = o.z + Math.sin(o.facing) * lead;
    const dx = tx - b.x, dz = tz - b.z;
    b.vx += (dx * 46 - b.vx * 9.5) * dt;
    b.vz += (dz * 46 - b.vz * 9.5) * dt;
    const bs = Math.hypot(b.vx, b.vz);
    const maxBall = sp + 4.2;
    if (bs > maxBall) { b.vx = (b.vx / bs) * maxBall; b.vz = (b.vz / bs) * maxBall; }
    b.x += b.vx * dt;
    b.z += b.vz * dt;
    b.y = BALL_R;
    b.vy = 0;
    b.spin *= 0.9;
    if (Math.hypot(o.x - b.x, o.z - b.z) > 3.1) {
      b.owner = null;
      b.noTouch = 0.12;
    }
    if (o.anim.slide > 0 && Math.random() < 0.4) { b.owner = null; b.noTouch = 0.1; }
  }

  ballPhysics(dt, inGoalPhase) {
    const b = this.ball;
    if (b.owner) return;
    this._prevBall = { x: b.x, z: b.z };
    const speed = Math.hypot(b.vx, b.vz);
    // Magnus effect from spin, horizontal curve.
    if (Math.abs(b.spin) > 0.5 && speed > 0.5) {
      const nx = -b.vz / speed, nz = b.vx / speed;
      b.vx += nx * b.spin * 0.085 * dt;
      b.vz += nz * b.spin * 0.085 * dt;
      b.spin *= (1 - 0.55 * dt);
    }
    b.vy -= G * dt;
    const drag = 0.0068 * speed * speed;
    if (speed > 0.1) {
      b.vx -= (b.vx / speed) * drag * dt * Math.sign(1);
      b.vz -= (b.vz / speed) * drag * dt * Math.sign(1);
    }
    b.x += b.vx * dt;
    b.z += b.vz * dt;
    b.y += b.vy * dt;

    if (b.y <= BALL_R) {
      b.y = BALL_R;
      if (b.vy < -0.8) {
        b.vy = -b.vy * 0.56;
        b.vx *= 0.86; b.vz *= 0.86; b.spin *= 0.7;
        if (Math.abs(b.vy) < 0.8) b.vy = 0;
      } else {
        b.vy = 0;
        const sp = Math.hypot(b.vx, b.vz);
        if (sp > 0) {
          const dec = Math.min(sp, (1.15 + sp * 0.035) * dt);
          b.vx -= (b.vx / sp) * dec;
          b.vz -= (b.vz / sp) * dec;
        }
      }
    }
    // Goal frame collisions (posts + crossbar) for drama.
    for (const side of [-1, 1]) {
      const gx = side * HALF_L;
      if (Math.abs(b.x - gx) < 0.35 && Math.abs(b.z) < PITCH.goalHalf + 0.15 && b.y < PITCH.goalH + 0.2) {
        for (const pz of [-PITCH.goalHalf, PITCH.goalHalf]) {
          if (dist2(b.x, b.z, gx, pz) < 0.032) {
            b.vx *= -0.65; b.vz += (b.z > pz ? 1 : -1) * 1.6;
            this.emit('post', { message: 'Off the post!' });
          }
        }
        if (Math.abs(b.y - PITCH.goalH) < 0.18 && Math.abs(b.z) < PITCH.goalHalf) {
          b.vy = -Math.abs(b.vy) * 0.5;
          b.vx *= 0.7;
          this.emit('post', { message: 'Off the crossbar!' });
        }
      }
    }
    if (inGoalPhase) return;

    // Goalkeeper saves.
    for (const gk of this.activePlayers()) {
      if (!gk.gk) continue;
      const own = this.ownGoalX(gk.team);
      const toward = (own - b.x) * b.vx > 0;
      if (!toward) continue;
      const d = Math.sqrt(dist2(gk.x, gk.z, b.x, b.z));
      if (d < 1.3 && b.y < 2.6 && (!gk.saveLock || this.t > gk.saveLock)) {
        gk.saveLock = this.t + 0.75;
        const saveChance = d < 0.6 ? 0.5 : clamp(0.1 + gk.attrs.goalkeeping / 700, 0.1, 0.26);
        if (Math.random() < saveChance) {
          this.debug.saved++;
          this.stats.saves[gk.team]++;
          gk.anim.dive = 1;
          if (Math.random() < 0.4) {
            b.owner = gk; b.noTouch = 0; b.vx = 0; b.vz = 0; b.vy = 0; b.y = BALL_R;
            gk.hold = 1.0;
            this.emit('save', { team: gk.team, player: gk.name, message: `Save! ${gk.name} claims it` });
          } else {
            b.vx *= -0.16; b.vz = (b.z - gk.z) * 2.2 + (Math.random() - 0.5) * 4;
            b.vy = 1.2;
            b.lastTouch = gk;
            b.lastTeam = gk.team;
            this.emit('save', { team: gk.team, player: gk.name, message: `Big save by ${gk.name}!` });
          }
          break;
        }
      }
    }
  }

  // ---------------------------------------------------------------- rules
  checkRules() {
    const b = this.ball;
    // Goals.
    if (b.x > HALF_L + BALL_R && b.x < HALF_L + 2.4 && Math.abs(b.z) < PITCH.goalHalf && b.y < PITCH.goalH) {
      this.goal(0); return;
    }
    if (b.x < -HALF_L - BALL_R && b.x > -HALF_L - 2.4 && Math.abs(b.z) < PITCH.goalHalf && b.y < PITCH.goalH) {
      this.goal(1); return;
    }
    // Goal lines.
    if (Math.abs(b.x) > HALF_L + BALL_R) {
      const side = Math.sign(b.x);
      const defendingTeam = side > 0 ? 1 : 0;
      const attackingTeam = 1 - defendingTeam;
      if (b.lastTeam === attackingTeam) {
        if (this.t - (this.lastShotT || -9) < 1.5) this.debug.wide++;
        this.beginRestart('goalkick', defendingTeam, this.ownGoalX(defendingTeam) + this.attackDir(defendingTeam) * PITCH.sixDepth, (Math.random() - 0.5) * 8);
      } else {
        this.stats.corners[attackingTeam]++;
        this.beginRestart('corner', attackingTeam, side * (HALF_L - 0.4), Math.sign(b.z || 1) * (HALF_W - 0.4));
      }
      return;
    }
    if (Math.abs(b.z) > HALF_W + BALL_R) {
      const side = Math.sign(b.z);
      const team = b.lastTeam === null ? 0 : 1 - b.lastTeam;
      const spotX = clamp(b.x, -HALF_L + 1.5, HALF_L - 1.5);
      this.beginRestart('throwin', team, spotX, side * (HALF_W + 0.2));
      return;
    }
  }

  goal(team) {
    this.debug.goals++;
    this.score[team]++;
    this.scoringTeam = team;
    const scorer = this.ball.lastTouch && this.ball.lastTouch.team === team ? this.ball.lastTouch : null;
    this.phase = 'goal';
    this.phaseT = 3.4;
    this.ball.owner = null;
    for (const p of this.activePlayers(team)) p.anim.celebrate = 1;
    if (scorer) this.emit('goal', { team, player: scorer.name, ownGoal: scorer.team !== team, message: `GOAL! ${scorer.name} scores for ${this.teamMeta[team].name}` });
    else this.emit('goal', { team, player: this.teamMeta[team].name, message: `GOAL! ${this.teamMeta[team].name}` });
  }

  beginRestart(type, team, x, z) {
    const b = this.ball;
    if (this.phase === 'goal') return;
    this.phase = type;
    this.phaseT = type === 'penalty' ? 3.6 : type === 'goal' ? 2.2 : type === 'corner' ? 1.7 : type === 'goalkick' ? 1.6 : 1.25;
    this.offside = null;
    x = clamp(x, -HALF_L + 0.6, HALF_L - 0.6);
    z = clamp(z, -HALF_W + 0.6, HALF_W - 0.6);
    if (type === 'penalty') {
      z = 0;
      x = -this.ownGoalX(team) - this.attackDir(team) * PITCH.penSpot;
    }
    b.x = x; b.z = z; b.y = BALL_R; b.vx = 0; b.vz = 0; b.vy = 0; b.spin = 0;
    b.owner = null; b.noTouch = 0.4; b.lastTouch = null; b.lastTeam = team;
    let taker = null;
    if (type === 'goalkick') taker = this.activePlayers(team).find((p) => p.gk);
    else if (type === 'penalty') taker = this.bestShooter(team);
    else {
      const prefs = TAKER_PREF[type] || TAKER_PREF.freekick;
      const ranked = this.activePlayers(team).filter((p) => !p.gk).map((p) => {
        const idx = prefs.indexOf(p.role);
        const d = Math.hypot(p.x - x, p.z - z);
        return { p, score: (idx < 0 ? 9 : idx) + d * 0.12 };
      }).sort((a, c) => a.score - c.score);
      taker = ranked[0] ? ranked[0].p : this.activePlayers(team)[0];
    }
    if (!taker) { this.phase = 'play'; return; }
    this.restart = { type, team, x, z, taker };
    // Place the taker just behind the ball.
    const goal = this.ownGoalX(this.opponent(team));
    const ang = Math.atan2(0 - z, goal - x);
    const back = type === 'throwin' ? 1.3 : 1.1;
    taker.x = x - Math.cos(ang) * back * (type === 'corner' ? 0.4 : 1);
    taker.z = z - Math.sin(ang) * back * (type === 'corner' ? 0.4 : 1);
    if (type === 'throwin') taker.z = z - Math.sign(z) * 1.1;
    taker.vx = 0; taker.vz = 0;
    taker.facing = ang;
    taker.input = null;
    // Keep 9.15m away for free kicks, outside the box for goal kicks.
    for (const p of this.activePlayers(this.opponent(team))) {
      if (type === 'penalty') {
        if (!p.gk) {
          p.x = this.ownGoalX(team) + this.attackDir(team) * (PITCH.boxDepth + 6 + Math.random() * 6);
          p.z = (Math.random() - 0.5) * 26;
        }
        continue;
      }
      const d = Math.hypot(p.x - x, p.z - z);
      const minD = type === 'freekick' ? PITCH.circleR : 3.5;
      if (d < minD && d > 0.01) {
        const ux = (p.x - x) / d, uz = (p.z - z) / d;
        p.x = x + ux * minD;
        p.z = z + uz * minD;
      }
    }
    if (type === 'penalty') {
      const gk = this.activePlayers(this.opponent(team)).find((p) => p.gk);
      if (gk) {
        gk.x = this.ownGoalX(this.opponent(team)) + this.attackDir(this.opponent(team)) * 0.8;
        gk.z = 0;
        gk.facing = gk.team === 0 ? 0 : Math.PI;
      }
    }
    this.emit(type === 'throwin' ? 'throwin' : type, { team, message: restartMessage(type, this.teamMeta[team].name) });
  }

  bestShooter(team) {
    return this.activePlayers(team).filter((p) => !p.gk).sort((a, b) => b.attrs.shooting - a.attrs.shooting)[0];
  }

  setPieceStep(dt) {
    const r = this.restart;
    if (!r) { this.phase = 'play'; return; }
    const b = this.ball;
    const taker = r.taker;
    if (!taker || taker.sentOff) { this.phase = 'play'; this.restart = null; return; }
    // Taker walks to the ball and faces the target.
    const gx = this.ownGoalX(this.opponent(r.team));
    const ang = Math.atan2(0 - b.z, gx - b.x);
    taker.facing = ang;
    if (r.type === 'penalty') {
      taker.x = b.x - this.attackDir(r.team) * 1.6;
      taker.z = b.z;
      taker.anim.kick = Math.max(taker.anim.kick, 0.1);
    }
    // Human taker may take it early.
    if (taker.humanId && taker.input && taker.input.kick) {
      const k = taker.input.kick;
      taker.input.kick = null;
      this.phase = 'play';
      this.restart = null;
      if (k.type === 'tackle' || k.type === 'slide') { /* ignore */ }
      else if (r.type === 'throwin') this.throwBall(r, k);
      else if (r.type === 'penalty') this.takePenalty(r, k);
      else if (r.type === 'corner') this.crossCorner(r, k);
      else if (r.type === 'goalkick') this.goalKick(r, k);
      else this.freeKick(r, k);
      return;
    }
    // Others reposition.
    for (const p of this.activePlayers()) {
      if (p === taker) continue;
      const target = r.type === 'penalty'
        ? { x: this.ownGoalX(r.team) + this.attackDir(r.team) * (PITCH.boxDepth + 8), z: p.z }
        : aiTarget(this, p);
      moveTo(this, p, target.x, target.z, 0.5, dt, false);
      p.x += p.vx * dt; p.z += p.vz * dt;
      p.speed = Math.hypot(p.vx, p.vz);
      if (p.speed > 0.3) p.facing = wrapAngle(lerp(p.facing, Math.atan2(p.vz, p.vx), 1 - Math.exp(-7 * dt)));
    }
    if (r.type === 'penalty' && taker.humanId) {
      // Give the human a moment; auto-take when the clock runs out.
    }
    if (this.phaseT <= 0) {
      this.phase = 'play';
      this.restart = null;
      if (r.type === 'throwin') this.throwBall(r);
      else if (r.type === 'penalty') this.takePenalty(r);
      else if (r.type === 'corner') this.crossCorner(r);
      else if (r.type === 'goalkick') this.goalKick(r);
      else this.freeKick(r);
    }
  }

  throwBall(r, k = {}) {
    const taker = r.taker;
    let best = null, bestScore = -Infinity;
    for (const mate of this.activePlayers(r.team)) {
      if (mate === taker || mate.sentOff) continue;
      const d = Math.hypot(mate.x - r.x, mate.z - r.z);
      if (d > 32) continue;
      const fm = r.type === 'throwin' ? 1 : 1;
      const score = -Math.abs(d - 12) * 0.2 + this.attackDir(r.team) * (mate.x - r.x) * 0.05 + Math.random() * 2;
      if (score > bestScore) { bestScore = score; best = mate; }
    }
    if (!best) { this.phase = 'play'; return; }
    const b = this.ball;
    const speed = 8;
    const dx = best.x - b.x, dz = best.z - b.z, d = Math.max(1, Math.hypot(dx, dz));
    b.vx = (dx / d) * speed; b.vz = (dz / d) * speed; b.vy = 4.4;
    b.owner = null; b.noTouch = 0.1; b.lastTouch = taker; b.lastTeam = r.team;
    taker.anim.kick = 0.5;
    this.stats.passes[r.team]++;
    this.emit('throwin', { team: r.team, message: 'Throw-in' });
  }

  goalKick(r, k = {}) {
    const gk = r.taker;
    const dir = this.attackDir(r.team);
    let target = null, best = -Infinity;
    for (const mate of this.activePlayers(r.team)) {
      if (mate === gk || mate.role === 'GK') continue;
      const score = dir * mate.x * 0.05 + (mate.group === 'mid' ? 2 : 0) + Math.random();
      if (score > best) { best = score; target = mate; }
    }
    if (!target) { target = { x: 0, z: (Math.random() - 0.5) * 20 }; }
    const b = this.ball;
    const dx = target.x - b.x, dz = target.z - b.z, d = Math.max(1, Math.hypot(dx, dz));
    const speed = clamp(16 + d * 0.3, 20, 29);
    b.vx = (dx / d) * speed; b.vz = (dz / d) * speed; b.vy = 7.5;
    b.owner = null; b.noTouch = 0.4; b.lastTouch = gk; b.lastTeam = r.team;
    gk.anim.kick = 0.7;
  }

  crossCorner(r, k = {}) {
    const taker = r.taker;
    const b = this.ball;
    const tx = this.ownGoalX(this.opponent(r.team)) + this.attackDir(r.team) * 7.5;
    const tz = (Math.random() - 0.5) * 9;
    this.kickBall(taker, 'cross', 19, tx, tz, 6.2, taker.dir * 12);
    this.emit('corner', { team: r.team, message: `Corner for ${this.teamMeta[r.team].name}` });
  }

  freeKick(r, k = {}) {
    const taker = r.taker;
    const b = this.ball;
    const goalX = this.ownGoalX(this.opponent(r.team));
    const dist = Math.hypot(goalX - b.x, 0 - b.z);
    if (dist < 30 && Math.abs(b.z) < 22) {
      const tz = b.z > 0 ? -2.8 : 2.8;
      this.kickBall(taker, 'finesse', 20, goalX, tz, 2.2, b.z > 0 ? 18 : -18);
    } else {
      const mate = this.bestPassOption(taker)?.mate || null;
      if (mate && dist >= 30) this.doPass(taker, mate, { loft: 1, power: 0.9 });
      else this.clearBall(taker, 0.9);
    }
  }

  takePenalty(r, k = {}) {
    const taker = r.taker;
    const b = this.ball;
    const goalX = this.ownGoalX(this.opponent(r.team));
    let tz = taker.z > 0 ? -2.9 : 2.9;
    if (Math.random() < 0.12) tz = (Math.random() - 0.5) * 6;
    this.kickBall(taker, 'penalty', 26 + Math.random() * 4, goalX, tz, 0.4, 0);
    const gk = this.activePlayers(this.opponent(r.team)).find((p) => p.gk);
    if (gk) { gk.anim.dive = 1; gk.diveTarget = tz; gk.z = lerp(gk.z, tz * 0.4, 0.5); }
    this.emit('penalty', { team: r.team, message: 'Penalty taken' });
  }

  // ---------------------------------------------------------------- offside
  checkOffside() {
    if (!this.offside) return;
    // Flagged players cannot receive without punishment; handled in claimBallFor.
  }
}

// -------------------------------------------------------------------- helpers
function restartMessage(type, teamName) {
  switch (type) {
    case 'throwin': return `Throw-in to ${teamName}`;
    case 'corner': return `Corner for ${teamName}`;
    case 'goalkick': return `Goal kick — ${teamName}`;
    case 'freekick': return `Free kick for ${teamName}`;
    case 'penalty': return `PENALTY — ${teamName}`;
    default: return '';
  }
}

export function fixedSteps(match, dtReal, maxSteps = 5) {
  if (!match._acc) match._acc = 0;
  match._acc += Math.min(dtReal, 0.25);
  let steps = 0;
  while (match._acc >= STEP && steps < maxSteps) {
    match.step(STEP);
    match._acc -= STEP;
    steps++;
  }
  return steps;
}

function moveTo(m, p, tx, tz, urgency = 0.8, dt = STEP, sprint = false) {
  const dx = tx - p.x, dz = tz - p.z;
  const d = Math.hypot(dx, dz);
  const stop = p.gk ? 0.4 : 0.7;
  let desired = 0;
  if (d > stop) {
    const top = m.maxSpeed(p, sprint);
    desired = Math.min(top * urgency, d * 3.2);
    const ux = dx / (d || 1), uz = dz / (d || 1);
    const accel = 10 + p.attrs.pace * 0.04;
    p.vx = lerp(p.vx, ux * desired, 1 - Math.exp(-accel * dt));
    p.vz = lerp(p.vz, uz * desired, 1 - Math.exp(-accel * dt));
  } else {
    p.vx = lerp(p.vx, 0, 1 - Math.exp(-8 * dt));
    p.vz = lerp(p.vz, 0, 1 - Math.exp(-8 * dt));
  }
  if (p.speed > 0.4) p.facing = wrapAngle(lerp(p.facing, Math.atan2(p.vz, p.vx), 1 - Math.exp(-8 * dt)));
}

function markOffside(m, kicker) {
  const b = m.ball;
  const team = kicker.team;
  const dir = kicker.dir;
  if (m.phase !== 'play') { m.offside = null; return; }
  const defs = m.activePlayers(1 - team).map((p) => p.x * dir).sort((a, c) => c - a);
  if (defs.length < 2) return;
  const secondLast = defs[1];
  const ids = [];
  let spot = null;
  for (const p of m.activePlayers(team)) {
    if (p === kicker || p.gk) continue;
    const ax = p.x * dir;
    if (ax <= 0.5) continue;
    if (ax <= b.x * dir + 0.3) continue;
    if (ax <= secondLast + 0.35) continue;
    p.offside = true;
    ids.push(p.id);
    if (!spot) spot = { x: p.x, z: p.z };
  }
  m.offside = ids.length ? { team, ids, spot } : null;
}

function computeMarks(m, team) {
  const opponents = m.activePlayers(1 - team);
  if (!opponents.length) return;
  const b = m.ball;
  const marks = {};
  // Presser: closest outfield player to the ball.
  let presser = null, pd = Infinity;
  for (const p of m.activePlayers(team)) {
    if (p.gk) continue;
    const d = dist2(p.x, p.z, b.x, b.z);
    if (d < pd) { pd = d; presser = p; }
  }
  m.looseChaser[team] = presser ? presser.id : null;
  const claimed = new Set();
  if (presser) {
    marks[presser.id] = { press: true, opp: b.owner && b.owner.team !== team ? b.owner.id : null };
    if (b.owner && b.owner.team !== team) claimed.add(b.owner.id);
  }
  // Second presser = closest team-mate to the presser.
  let second = null, sd = Infinity;
  for (const p of m.activePlayers(team)) {
    if (p.gk || p === presser) continue;
    const d = presser ? dist2(p.x, p.z, presser.x, presser.z) : 0;
    if (d < sd) { sd = d; second = p; }
  }
  if (second) marks[second.id] = { press: true, opp: null };
  // Keep a coherent back line for the defensive shape.
  const backs = m.activePlayers(team).filter((p) => p.group === 'def').map((p) => p.x * p.dir).sort((a, c) => c - a);
  m.defLine[team] = backs.length ? clamp(backs[Math.min(3, backs.length - 1)], -45, 5) : -28;
  // Everyone else marks the nearest unclaimed opponent near their zone.
  // Forwards stay high as counter outlets instead of tracking all the way back.
  for (const p of m.activePlayers(team)) {
    if (p.gk || marks[p.id]) continue;
    if (p.group === 'att') { marks[p.id] = { opp: null, press: false, outlet: true }; continue; }
    let best = null, bestScore = Infinity;
    for (const o of opponents) {
      if (o.gk) continue;
      const score = dist2(p.x, p.z, o.x, o.z) + (claimed.has(o.id) ? 900 : 0) + (p.role === 'CB' && o.group === 'att' ? -30 : 0);
      if (score < bestScore) { bestScore = score; best = o; }
    }
    // Midfielders hold their zone if their nearest opponent is far away.
    if (p.group === 'mid' && bestScore > 15 * 15) { marks[p.id] = { opp: null, press: false }; continue; }
    if (best) { marks[p.id] = { opp: best.id, press: false }; claimed.add(best.id); }
    else marks[p.id] = { opp: null, press: false };
  }
  m.marks[team] = marks;
}

function attackTarget(m, p) {
  const dir = p.dir;
  const b = m.ball;
  const s = p.slotDef;
  // Work in the team's attacking frame: positive x is towards the opponent goal.
  const ballAdv = b.x * dir;
  const ballZ = b.z * dir;
  const side = clamp(ballZ / HALF_W, -1, 1);
  const tactics = m.tactics[p.team];
  const push = tactics === 'Attacking' ? 5 : tactics === 'Defensive' ? -5 : 0;
  const defs = m.activePlayers(1 - p.team).map((o) => o.x * dir).sort((a, c) => c - a);
  const line = defs.length > 1 ? defs[1] : 45;

  let adv; // metres forward of the halfway line, in our attacking frame
  let lat; // lateral metres, positive = right in our attacking frame
  if (p.group === 'att') {
    const run = p.role === 'ST' || p.role === 'CF' ? 14 : 9;
    adv = Math.max(ballAdv + run + push, p.role === 'ST' || p.role === 'CF' ? 7 : 3);
    adv = Math.min(adv, line - 1.2);
    lat = p.role === 'LW' || p.role === 'RW' || p.role === 'LM' || p.role === 'RM'
      ? s.z * 27
      : clamp(ballZ * 0.22 + s.z * 7, -9, 9);
  } else if (p.group === 'mid') {
    const lead = p.role === 'CAM' ? 9 : p.role === 'CDM' ? -10 : 2;
    adv = clamp(ballAdv + lead + push * 0.7, -42, line - 3);
    lat = s.z * 26 + ballZ * 0.26;
    if (p.role === 'CDM') lat = s.z * 22 + ballZ * 0.2;
  } else {
    adv = clamp(ballAdv - 14 + push * 0.5, -40, line - 6);
    lat = s.z * 30 + ballZ * 0.18;
    const wide = p.role === 'LB' || p.role === 'RB' || p.role === 'LWB' || p.role === 'RWB';
    if (wide && ballAdv > 0 && Math.abs(ballZ) > 8 && Math.sign(ballZ) === Math.sign(s.z)) {
      adv = Math.max(adv, ballAdv + 2);
      lat = s.z * 30;
    }
  }
  // Keep spacing: do not crowd the ball carrier.
  if (b.owner && b.owner.team === p.team && b.owner !== p) {
    const dx = p.x - b.owner.x, dz = p.z - b.owner.z;
    const dd = Math.hypot(dx, dz);
    if (dd < 6) {
      const ux = dx / (dd || 1), uz = dz / (dd || 1);
      const awayX = (b.owner.x + ux * 8) * dir;
      const awayZ = (b.owner.z + uz * 8) * dir;
      adv = clamp(awayX, -HALF_L + 3, HALF_L - 3);
      lat = awayZ;
    }
  }
  const x = dir * adv;
  const z = dir * (lat + side * 0.6);
  return { x: clamp(x, -HALF_L + 2, HALF_L - 2), z: clamp(z, -HALF_W + 2, HALF_W - 2) };
}

function defendTarget(m, p) {
  const dir = p.dir;
  const b = m.ball;
  const info = m.marks[p.team] && m.marks[p.team][p.id];
  const tactics = m.tactics[p.team];
  if (m.pressureUntil && m.pressureUntil[p.team] > m.t) {
    // A human asked for a second defender: the closest AI team-mate pressures.
    const bOwner = m.ball.owner;
    if (bOwner && bOwner.team !== p.team) {
      let nearest = null, nd = Infinity;
      for (const q of m.activePlayers(p.team)) {
        if (q === p || q.gk || q.humanId) continue;
        const d = Math.hypot(q.x - bOwner.x, q.z - bOwner.z);
        if (d < nd) { nd = d; nearest = q; }
      }
      if (nearest === p) {
        return { x: bOwner.x, z: bOwner.z, urgency: 1, sprint: true };
      }
    }
  }
  if (info && info.press) {
    const speedOut = 0.95;
    let tx = b.x + (b.vx || 0) * 0.12;
    let tz = b.z + (b.vz || 0) * 0.12;
    // Approach from the goal side.
    const gx = m.ownGoalX(p.team);
    const dx = gx - tx, dz = 0 - tz;
    const d = Math.hypot(dx, dz) || 1;
    tx += (dx / d) * 0.35;
    tz += (dz / d) * 0.35;
    return { x: tx, z: tz, urgency: speedOut, sprint: p.stamina > 25 };
  }
  // Strikers stay on the shoulder of the last defender as a counter outlet.
  if (p.group === 'att') {
    const defs = m.activePlayers(1 - p.team).map((o) => o.x * dir).sort((a, c) => c - a);
    const oppLine = defs.length > 1 ? defs[1] : 18;
    let outlet = clamp(oppLine - 10, 4, 26);
    if (b.x * dir < -20) outlet = clamp(oppLine - 18, 0, 20);
    const side = clamp((b.z * dir) / HALF_W, -1, 1);
    const z = dir * clamp(p.slotDef.z * 0.7 + side * 0.25, -0.85, 0.85) * (HALF_W - 5);
    return { x: clamp(dir * outlet, -HALF_L + 4, HALF_L - 4), z: clamp(z, -HALF_W + 3, HALF_W - 3), urgency: 0.72, sprint: false };
  }
  if (info && info.opp) {
    const opp = m.byId.get(info.opp);
    if (opp && !opp.sentOff) {
      const gx = m.ownGoalX(p.team);
      const gdx = gx - opp.x, gdz = -opp.z;
      const gd = Math.hypot(gdx, gdz) || 1;
      return {
        x: opp.x + (gdx / gd) * 2.4 + (b.x - opp.x) * 0.03,
        z: opp.z + (gdz / gd) * 2.4,
        urgency: 0.85,
        sprint: false,
      };
    }
  }
  // Shape: block between the ball and our goal, compressed towards the ball side.
  const s = p.slotDef;
  const adv = clamp((b.x * dir) / HALF_L, -1, 1);
  const side = clamp((b.z * dir) / HALF_W, -1, 1);
  let nx = s.x * (tactics === 'Defensive' ? 0.96 : 1) + 0.42 * adv;
  let nz = s.z + 0.32 * side;
  if (p.group === 'def') nz = s.z + 0.18 * side;
  // Back line: drop with the ball but never camp on the halfway line. Keeping
  // the line deep opens the space that makes end-to-end football possible.
  if (p.group === 'def' || p.role === 'CDM') {
    const line = clamp(s.x + 0.3 * adv, -0.92, -0.26);
    nx = Math.min(nx, line);
  }
  const x = dir * nx * (HALF_L - 3);
  const z = dir * nz * (HALF_W - 5);
  return { x: clamp(x, -HALF_L + 2, HALF_L - 2), z: clamp(z, -HALF_W + 2, HALF_W - 2), urgency: 0.8 };
}

function aiTarget(m, p) {
  const owner = m.ball.owner;
  if (owner && owner.team === p.team) return attackTarget(m, p);
  return defendTarget(m, p);
}

function aiUpdate(m, p, dt) {
  p.think -= dt;
  if (p.think <= 0) p.think = m.diff.reaction * (0.7 + Math.random() * 0.7);
  if (m.phase === 'kickoff') {
    p.vx *= Math.exp(-6 * dt);
    p.vz *= Math.exp(-6 * dt);
    return;
  }
  if (p.gk) { gkUpdate(m, p, dt); return; }
  const b = m.ball;
  const owner = b.owner;
  if (owner === p) { carryAI(m, p, dt); return; }
  if (!owner && (m.looseChaser[p.team] === p.id || b.intended === p.id)) {
    const bspeed = Math.hypot(b.vx, b.vz);
    const toBall = Math.hypot(b.x - p.x, b.z - p.z);
    // Receivers intercept the ball where it will be when they get there; a big
    // lead makes them run away from a pass that is coming straight at them.
    const lead = b.intended === p.id
      ? clamp(toBall / (bspeed + 7), 0.04, 0.35)
      : clamp(0.15 + bspeed * 0.03, 0.15, 0.6);
    moveTo(m, p, b.x + b.vx * lead, b.z + b.vz * lead, 1, dt, true);
    const reach = b.intended === p.id ? 2.3 : 2.0;
    if (toBall < reach + 0.7) m.claimBallFor(p, reach);
    return;
  }
  const teamHasBall = owner && owner.team === p.team;
  const target = teamHasBall ? attackTarget(m, p) : defendTarget(m, p);
  const d = Math.hypot(target.x - p.x, target.z - p.z);
  const urgency = target.urgency != null ? target.urgency : (d > 16 ? 1 : 0.78);
  moveTo(m, p, target.x, target.z, urgency, dt, !!target.sprint || d > 22);
  // Defensive actions when close to the ball carrier.
  if (!teamHasBall && owner && owner.team !== p.team && p.cooldown <= 0) {
    const dd = Math.hypot(p.x - owner.x, p.z - owner.z);
    const isPresser = m.marks[p.team] && m.marks[p.team][p.id] && m.marks[p.team][p.id].press;
    if (dd < 1.5 && Math.random() < (isPresser ? 0.055 : 0.02) * m.diff.aggression) m.tryTackle(p, false);
    else if (dd < 3.2 && dd > 1.9 && Math.random() < 0.006 * m.diff.aggression) m.tryTackle(p, true);
  }
  if (!teamHasBall && !owner && dist2(p.x, p.z, b.x, b.z) < 3) {
    m.claimBallFor(p, 1.3);
  }
}

function carryAI(m, p, dt) {
  const b = m.ball;
  const dir = p.dir;
  const goalX = dir * HALF_L;
  const distGoal = Math.hypot(goalX - b.x, 0 - b.z);
  const pressure = m.nearestOpponentDist(p);
  p.decision = (p.decision || 0) - dt;
  if (p.decision <= 0) {
    p.decision = 0.16 + Math.random() * 0.24;
    // Shoot?
    if (distGoal < 40 && Math.abs(b.z) < 25 && p.cooldown <= 0 && !(p.shootLock > 0)) {
      let prob = clamp((40 - distGoal) / 28, 0, 1) * (0.9 + p.attrs.shooting / 120) * (pressure < 2 ? 0.7 : 1);
      if (distGoal < 24) prob *= 1.7;
      if (distGoal < 10) prob = Math.max(prob, 0.82);
      if (Math.random() < prob) { p.shootLock = 1.1; m.humanKick(p, { type: 'shoot', power: 0.6 + Math.random() * 0.35 }); return; }
    }
    // Cross from wide areas.
    if (Math.abs(b.z) > 18 && dir * b.x > HALF_L * 0.4 && Math.random() < 0.55) {
      const tx = goalX - dir * 7, tz = (Math.random() - 0.5) * 8;
      m.kickBall(p, 'cross', 19 + Math.random() * 5, tx, tz, 6.4, dir * 8);
      return;
    }
    // Pass? Carry the ball unless a team-mate is clearly a better option.
    const opt = m.bestPassOption(p);
    const threshold = pressure < 2.4 ? 0.05 : 0.35;
    const wantPass = (opt && opt.score > threshold) || Math.random() < 0.18;
    if (opt && opt.mate && wantPass) {
      if (pressure < 3.5 && Math.random() < 0.3 + m.diff.support * 0.12 && opt.through) {
        m.doThrough(p, opt.mate, 0.85);
      } else if (opt.mate) {
        m.doPass(p, opt.mate, { power: 0.72, loft: Math.random() < 0.1 ? 1 : 0 });
      }
      return;
    }
    if (pressure < 1.4 && Math.random() < 0.25) { m.clearBall(p, 0.8); return; }
    p.dribbleTarget = null;
  }
  // Dribble toward goal / into space.
  let tx = goalX - dir * 4;
  let tz = b.z * 0.85;
  // Avoid the nearest defender by curving around them.
  let nearest = null, nd = Infinity;
  for (const o of m.activePlayers(1 - p.team)) {
    if (o.gk) continue;
    const d = Math.hypot(o.x - p.x, o.z - p.z);
    if (d < nd) { nd = d; nearest = o; }
  }
  if (nearest && nd < 7) {
    const side = p.z > nearest.z ? 1 : -1;
    if (Math.abs(p.z) < HALF_W - 8) tz = p.z + side * 6;
    else tz = p.z - side * 5;
    if (Math.abs(b.z) > 20) tz = b.z * 0.9;
  }
  if (p.role === 'GK') {
    tx = dir * (HALF_L * 0.4);
  }
  moveTo(m, p, tx, tz, pressure < 5 ? 1 : 0.85, dt, pressure < 4 || m.tactics[p.team] === 'Attacking');
}

function gkUpdate(m, p, dt) {
  const b = m.ball;
  const dir = p.dir;
  const goalX = -dir * HALF_L;              // own goal line
  const owner = b.owner;
  if (owner === p) {
    // Distribution.
    if (p.hold <= 0.35 || p.think <= 0) {
      p.think = 0.5;
      const mates = m.activePlayers(p.team).filter((q) => q.role !== 'GK' && !q.sentOff);
      const target = mates.sort((a, c) => (c.x * dir) - (a.x * dir))[0] || { x: 0, z: 0 };
      const throwOut = Math.random() < 0.3;
      if (throwOut) m.doPass(p, mates.find((q) => Math.abs(q.x - p.x) < 30) || target, { power: 0.8 });
      else m.kickBall(p, 'goalkick', 24, target.x, target.z + (Math.random() - 0.5) * 8, 6.5, 0);
      p.hold = 0;
    }
    return;
  }
  const ballDist = Math.hypot(b.x - p.x, b.z - p.z);
  const inBox = m.inOwnBox(p.team, b.x, b.z);
  const creditSave = () => {
    if (m.t - (m.lastShotT || -10) < 1.4) {
      m.stats.saves[p.team]++;
      m.emit('save', { team: p.team, player: p.name, message: `Save! ${p.name} keeps it out` });
    }
  };
  // Rush a loose ball in the box.
  if (!owner && inBox && (b.y < 1.2 || ballDist < 8) && ballDist < 17) {
    moveTo(m, p, b.x, b.z, 1, dt, true);
    if (ballDist < 1.35 && b.noTouch <= 0) {
      if (m.claimBallFor(p, 1.6)) creditSave();
    }
    return;
  }
  // Shot stopping: dive toward the projected line.
  const movingToGoal = (goalX - b.x) * b.vx > 0 && Math.abs(b.vx) > 6;
  if (!owner && movingToGoal) {
    const t = (goalX - b.x) / b.vx;
    if (t > -0.05 && t < 1.4) {
      // Read the shot, but keep a human margin of error: not every shot is read.
      if (!p.readShot || m.t > p.readShot) {
        p.readShot = m.t + 0.35;
        p.readError = (Math.random() - 0.5) * clamp(4.2 - p.attrs.goalkeeping / 34, 1.2, 3.4);
      }
      const zAt = clamp(b.z + b.vz * t + (t < 0.55 ? (p.readError || 0) : 0), -PITCH.goalHalf - 1, PITCH.goalHalf + 1);
      p.diveTarget = zAt;
      if (ballDist < 18) p.anim.dive = Math.max(p.anim.dive, clamp(1.2 - t, 0, 1));
      const gkSpeed = 5.4 + p.attrs.goalkeeping * 0.028;
      p.vx = 0;
      p.vz = clamp((zAt - p.z) * 4.6, -gkSpeed, gkSpeed);
      p.x = lerp(p.x, goalX + dir * (1.4 + clamp(ballDist * 0.05, 0, 2.2)), 1 - Math.exp(-5 * dt));
      p.z = clamp(p.z + p.vz * dt, -PITCH.goalHalf - 1.6, PITCH.goalHalf + 1.6);
      p.speed = Math.abs(p.vz);
      return;
    }
  }
  // Standard positioning on the arc between ball and goal centre.
  const angle = Math.atan2(b.z, Math.abs(b.x - goalX) + 12);
  let tz = Math.sin(angle) * (PITCH.goalHalf + 1.2) + (b.z * 0.08);
  tz = clamp(tz, -PITCH.goalHalf - 1.0, PITCH.goalHalf + 1.0);
  let tx = goalX + dir * clamp(1.6 + (HALF_L - Math.abs(b.x)) * 0.035, 1.2, 4.4);
  if (inBox && owner && owner.team !== p.team) {
    // Narrow the angle against a close attacker.
    tx = lerp(tx, b.x - dir * 1.2, 0.25);
    tz = lerp(tz, b.z, 0.25);
  }
  moveTo(m, p, tx, tz, 0.9, dt, false);
  if (!owner && ballDist < 1.45 && b.y < 2.4 && b.noTouch <= 0 && Math.hypot(b.vx, b.vz) < 16) {
    if (m.claimBallFor(p, 1.45)) creditSave();
  }
}

// Best passing option for an AI carrier.
Match.prototype.bestPassOption = function bestPassOption(p) {
  const b = this.ball;
  let best = null, bestScore = -Infinity;
  for (const mate of this.players) {
    if (mate === p || mate.team !== p.team || mate.sentOff) continue;
    if (mate.role === 'GK' && p.x * p.dir < 20) continue;
    const dx = mate.x - b.x, dz = mate.z - b.z;
    const d = Math.hypot(dx, dz);
    if (d < 4 || d > 46) continue;
    const forward = p.dir * dx;
    const openness = this.laneOpen(p, mate.x, mate.z, mate.team);
    const behindLine = forward > 6 && openness > 5;
    let score = forward * 0.058 + Math.min(openness, 12) * 0.16 - d * 0.012 + (behindLine ? 0.5 : 0);
    if (mate.offside) score -= 6;
    if (openness < 2.2) score -= 2.6;
    if (d > 36) score -= 0.8;
    if (mate.group === 'att') score += 0.25;
    if (score > bestScore) { bestScore = score; best = { mate, score, through: behindLine || (openness > 4 && forward > 10) }; }
  }
  return best;
};

Match.prototype.laneOpen = function laneOpen(from, tx, tz, team) {
  const b = this.ball;
  const dx = tx - b.x, dz = tz - b.z;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 0.01) return 10;
  let min = 30;
  for (const o of this.players) {
    if (o.team === team || o.sentOff) continue;
    const t = clamp(((o.x - b.x) * dx + (o.z - b.z) * dz) / lenSq, 0, 1);
    const px = b.x + dx * t, pz = b.z + dz * t;
    const d = Math.hypot(o.x - px, o.z - pz);
    if (d < min) min = d;
  }
  return min;
};

export function createMatch(opts) { return new Match(opts); }
