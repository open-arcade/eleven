// ELEVEN — authoritative football simulation.
// This module is pure JavaScript (no DOM, no rendering) so that the exact same
// rules, physics and AI run in single player and on the multiplayer server.

import {
  PITCH, BALL_R, STEP, FORMATIONS, DIFFICULTY, teamById, buildSquad,
  clamp, lerp, dist2, norm, wrapAngle, angleTo,
} from './data.js';

const G = 9.81;
const AIR_DRAG = 0.0062;   // quadratic drag coefficient per metre
const HALF_L = PITCH.halfL;
const HALF_W = PITCH.halfW;

// Locomotion and ball-contact constants. These are gameplay values, tuned to
// real match research: acceleration falls with speed, braking is faster than
// acceleration, and turning gets slower the faster a player runs.
const LOCO = {
  accelBase: 3.15,      // m/s^2 at a standstill (plus attributes)
  accelAttr: 0.026,     // extra acceleration per point of pace/physicality
  brakeBase: 6.9,       // m/s^2 when the stick is released
  brakeAttr: 0.022,
  turnWalk: 9.0,        // rad/s at walking pace
  turnSprint: 2.4,      // rad/s at full sprint
  onBall: 0.88,         // ball carriers are slower
  onBallSprint: 0.82,
};

const TOUCH = {
  baseInterval: 0.42,   // seconds between touches while walking
  intervalPerSpeed: 0.026,
  minInterval: 0.21,
};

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

const SHOT_TYPES = new Set(['shoot', 'power', 'finesse', 'chip', 'penalty', 'header', 'volley']);
const PASS_TYPES = new Set(['pass', 'through', 'cross', 'throwin', 'goalkick']);
const isShotType = (type) => SHOT_TYPES.has(type);
const isPassType = (type) => PASS_TYPES.has(type);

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
          anim: { kick: 0, tackle: 0, slide: 0, dive: 0, celebrate: 0, jump: 0, touch: 0, touchFoot: 0, plant: 0 },
          cooldown: 0,
          think: Math.random() * 0.2,
          sentOff: false,
          cards: 0,
          offside: false,
          diveTarget: 0,
          hold: 0,
          // Physical state: touches are real impulses from the feet.
          touchT: 0,
          foot: 0,
          motion: 'stand',
          lean: 0,
          lateral: 0,
          plantT: 0,
          pendingKick: null,
          lastTouchT: -9,
          pokeCd: 0,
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

    this.ball = {
      x: 0, z: 0, y: BALL_R, vx: 0, vz: 0, vy: 0, spin: 0, topSpin: 0,
      owner: null, lastTouch: null, lastTeam: null, noTouch: 0, _px: 0, _pz: 0,
    };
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
      yellow: [0, 0], red: [0, 0], touches: [0, 0],
    };
    this.debug = { goals: 0, saved: 0, blocked: 0, wide: 0, post: 0, kicks: 0, canceled: 0 };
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

  // Rank the players the user could take over. The best choice is the player
  // who can affect the next action: a challenger when defending, a receiver
  // when attacking. It is not simply the closest body to the ball.
  switchRank(humanId = this.localHumanId) {
    const me = this.humanPlayers.get(humanId);
    if (!me) return [];
    const b = this.ball;
    const owner = b.owner;
    const defending = !owner || owner.team !== me.team;
    // Look a little ahead of the ball so the choice is stable.
    const px = b.x + (b.vx || 0) * 0.22;
    const pz = b.z + (b.vz || 0) * 0.22;
    const gx = this.ownGoalX(me.team);
    const gdx = gx - b.x, gdz = -b.z;
    const gd = Math.hypot(gdx, gdz) || 1;
    const ux = gdx / gd, uz = gdz / gd;
    const list = [];
    for (const p of this.players) {
      if (p.team !== me.team || p.sentOff || p.humanId || p.role === 'GK') continue;
      let score;
      if (defending) {
        const d = Math.hypot(p.x - px, p.z - pz);
        // Prefer a player between the ball and our goal.
        const goalSide = (p.x - b.x) * ux + (p.z - b.z) * uz;
        score = d - clamp(goalSide, -5, 7) * 0.9 + (p.group === 'att' ? 4 : 0);
      } else {
        const d = Math.hypot(p.x - b.x, p.z - b.z);
        const forward = (p.x - b.x) * p.dir;
        // Prefer a support option ahead of the ball, not a crowd behind it.
        score = d * 0.55 - clamp(forward, -10, 20) * 0.14 + (p.group === 'att' ? -1.2 : 0);
      }
      list.push({ p, score });
    }
    list.sort((a, c) => a.score - c.score);
    return list;
  }

  switchControlled(humanId = this.localHumanId) {
    const me = this.humanPlayers.get(humanId);
    if (!me) return null;
    const list = this.switchRank(humanId);
    // Manual switch always moves to a different player when one is available.
    const pick = list.find((e) => e.p !== me) || list[0];
    const best = pick ? pick.p : null;
    if (!best || best === me) return me;
    if (me.input) best.input = me.input;
    this.setLocalPlayer(humanId, best.id);
    return best;
  }

  // Automatic switch suggestion. It returns null when the current player is
  // still the right choice, so the user does not get pulled around the pitch.
  autoSwitchTarget(humanId = this.localHumanId) {
    const me = this.humanPlayers.get(humanId);
    if (!me || this.phase !== 'play') return null;
    const b = this.ball;
    const owner = b.owner;
    if (owner === me) return null;
    const team = me.team;

    if (owner && owner.team === team) {
      // Keep control while our team carries the ball. The pass case is below.
      return null;
    }

    if (!owner) {
      // Do not pull control away just because a shot is in the air.
      if (isShotType(b.lastKickType)) return null;
      // A pass from our team: take the intended receiver at once.
      const intended = b.intended ? this.byId.get(b.intended) : null;
      const ourPass = b.lastTeam === team &&
        (b.lastKickType === 'pass' || b.lastKickType === 'through' || b.lastKickType === 'cross' || b.lastKickType === 'header');
      if (intended && intended.team === team && !intended.sentOff && ourPass) {
        // Already the intended receiver: stay there until the ball arrives.
        // Without this, the next loose-ball check pulls control back to the
        // passer and the switch feels like a mistake.
        return intended === me ? null : intended;
      }
      // A loose ball: only switch when another team-mate is clearly closer.
      const best = this.switchRank(humanId)[0]?.p;
      if (!best || best === me) return null;
      const dm = Math.hypot(me.x - b.x, me.z - b.z);
      const db = Math.hypot(best.x - b.x, best.z - b.z);
      return db < dm - 5 ? best : null;
    }

    // Opponent on the ball: take the best challenger, but only when the
    // current player is clearly worse placed. This stops rapid flip-flopping.
    const best = this.switchRank(humanId)[0]?.p;
    if (!best || best === me) return null;
    const dm = Math.hypot(me.x - b.x, me.z - b.z);
    const db = Math.hypot(best.x - b.x, best.z - b.z);
    if (db > dm - 4) return null;
    const marks = this.marks[team] && this.marks[team][me.id];
    // If the user is already the presser, keep them there.
    if (marks && (marks.press || marks.cover)) return null;
    return best;
  }

  // ---------------------------------------------------------------- setup
  kickoff(team = 0) {
    this.phase = 'kickoff';
    this.phaseT = 1.5;
    this.restart = null;
    this.offside = null;
    this.kickoffTeam = team;
    this.ball = {
      x: 0, z: 0, y: BALL_R, vx: 0, vz: 0, vy: 0, spin: 0, topSpin: 0,
      owner: null, lastTouch: null, lastTeam: null, noTouch: 0, _px: 0, _pz: 0,
    };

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
      p.anim = { kick: 0, tackle: 0, slide: 0, dive: 0, celebrate: 0, jump: 0, touch: 0, touchFoot: 0, plant: 0 };
      p.touchT = 0; p.foot = 0; p.motion = 'stand'; p.lean = 0; p.lateral = 0;
      p.plantT = 0; p.pendingKick = null; p.speed = 0;
      p.offside = false;
      p.input = null;
    }
    const taker = this.activePlayers(team).find((p) => p.role === 'ST') ||
      this.activePlayers(team).find((p) => p.role === 'CF') ||
      this.activePlayers(team).find((p) => p.group === 'att') ||
      this.activePlayers(team)[0];
    if (taker) {
      // Stand next to the ball, not a metre away from it.
      taker.x = -taker.dir * 0.45;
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
      if (p.anim.touch > 0) p.anim.touch = Math.max(0, p.anim.touch - dt * 3.2);
      if (p.anim.plant > 0) p.anim.plant = Math.max(0, p.anim.plant - dt * 4.5);
      if (p.plantT > 0) p.plantT = Math.max(0, p.plantT - dt);
      if (p.touchT > 0) p.touchT = Math.max(0, p.touchT - dt);
      if (p.pokeCd > 0) p.pokeCd = Math.max(0, p.pokeCd - dt);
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
    this.resolvePendingKicks();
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
      const oldSpeed = p.speed || 0;
      if (p.anim.slide > 0) {
        // Sliding players keep their momentum and do not steer.
        p.vx *= Math.exp(-2.6 * dt);
        p.vz *= Math.exp(-2.6 * dt);
        p.x += p.vx * dt;
        p.z += p.vz * dt;
        p.speed = Math.hypot(p.vx, p.vz);
        p.motion = 'slide';
      } else {
        if (p.humanId && p.input) this.humanMove(p, dt);
        else aiUpdate(this, p, dt);
        p.x += p.vx * dt;
        p.z += p.vz * dt;
        p.speed = Math.hypot(p.vx, p.vz);
        const speedLimit = this.maxSpeed(p, true);
        if (p.speed > speedLimit) { const f = speedLimit / p.speed; p.vx *= f; p.vz *= f; p.speed = speedLimit; }
        const agility = p.attrs.dribbling * 0.4 + p.attrs.physicality * 0.3 + p.attrs.pace * 0.3;
        const sp = p.speed;
        p.motion = sp < 0.25 ? 'stand' : sp < 2.3 ? 'walk' : sp < 4.4 ? 'jog' : sp < 6.4 ? 'run' : 'sprint';
        if (sp > 0.3) {
          if (p.backpedal) {
            p.motion = 'back';
            p.backpedal = false;
          } else {
            const want = Math.atan2(p.vz, p.vx);
            const maxTurn = (LOCO.turnWalk - (LOCO.turnWalk - LOCO.turnSprint) * clamp(sp / 8.8, 0, 1)) * (0.72 + agility / 240);
            p.facing = wrapAngle(p.facing + clamp(wrapAngle(want - p.facing), -maxTurn * dt, maxTurn * dt));
          }
        }
        // Sideways momentum makes the body lean into the move.
        const sideV = p.vx * Math.sin(p.facing) - p.vz * Math.cos(p.facing);
        p.lateral = clamp(sideV * 0.09, -0.55, 0.55);
        p.lean = clamp(clamp((p.speed - oldSpeed) / dt, -8, 8) * 0.012, -0.1, 0.14);
      }
      // Keep bodies near the field, keepers close to their box.
      p.x = clamp(p.x, -HALF_L - 3.5, HALF_L + 3.5);
      p.z = clamp(p.z, -HALF_W - 3.5, HALF_W + 3.5);
      if (p.gk) {
        p.x = clamp(p.x, -HALF_L + 0.6, HALF_L - 0.6);
        p.z = clamp(p.z, -PITCH.boxHalfW, PITCH.boxHalfW);
      }
    }
  }

  // Turn velocity toward a desired velocity with a speed-dependent yaw limit.
  // This is what gives players weight: they cannot change direction instantly.
  steer(p, dvx, dvz, dt) {
    let targetSpeed = Math.hypot(dvx, dvz);
    let speed = Math.hypot(p.vx, p.vz);
    if (targetSpeed < 0.06) { this.brake(p, dt); return; }
    const desiredAngle = Math.atan2(dvz, dvx);
    let angle = speed > 0.35 ? Math.atan2(p.vz, p.vx) : desiredAngle;
    const diff = wrapAngle(desiredAngle - angle);
    const agility = p.attrs.dribbling * 0.45 + p.attrs.physicality * 0.25 + p.attrs.pace * 0.3;
    const top = Math.max(4, this.maxSpeed(p, true));
    const turnRate = (LOCO.turnWalk - (LOCO.turnWalk - LOCO.turnSprint) * clamp(speed / top, 0, 1)) * (0.72 + agility / 240);
    // A sharp cut at speed needs a foot plant and costs momentum.
    if (Math.abs(diff) > 1.15 && speed > 4.2) { p.plantT = Math.max(p.plantT, 0.13); p.anim.plant = 1; }
    const turn = clamp(diff, -turnRate * dt, turnRate * dt);
    angle = wrapAngle(angle + turn);
    if (Math.abs(diff) > 1.0) targetSpeed *= clamp(1 - (Math.abs(diff) - 1.0) * 0.42, 0.35, 1);
    const accelLimit = (LOCO.accelBase + p.attrs.physicality * LOCO.accelAttr + p.attrs.pace * 0.014) * (1 - 0.4 * clamp(speed / top, 0, 1));
    const brakeLimit = LOCO.brakeBase + p.attrs.physicality * LOCO.brakeAttr;
    const align = Math.max(0, Math.cos(diff));
    let next;
    if (targetSpeed >= speed) next = Math.min(targetSpeed, speed + accelLimit * (0.3 + 0.7 * align) * dt);
    else next = Math.max(targetSpeed, speed - brakeLimit * dt);
    next = Math.max(0, next);
    if (p.plantT > 0) next = Math.min(next, Math.max(speed * 0.93, speed - 2.2 * dt));
    p.vx = Math.cos(angle) * next;
    p.vz = Math.sin(angle) * next;
    p.speed = next;
  }

  brake(p, dt) {
    const sp = Math.hypot(p.vx, p.vz);
    if (sp < 0.06) { p.vx = 0; p.vz = 0; p.speed = 0; return; }
    const dec = (LOCO.brakeBase + p.attrs.physicality * LOCO.brakeAttr) * dt;
    const next = Math.max(0, sp - dec);
    p.vx = (p.vx / sp) * next;
    p.vz = (p.vz / sp) * next;
    p.speed = next;
  }

  playerCollisions() {
    const ps = this.activePlayers();
    for (let i = 0; i < ps.length; i++) {
      const a = ps[i];
      for (let j = i + 1; j < ps.length; j++) {
        const b = ps[j];
        const dx = b.x - a.x, dz = b.z - a.z;
        const d2 = dx * dx + dz * dz;
        const min = 1.06;
        if (d2 >= min * min || d2 < 1e-6) continue;
        const d = Math.sqrt(d2);
        const ux = dx / d, uz = dz / d;
        // Weight the separation by strength. Nobody teleports through a body.
        const sa = 55 + a.attrs.physicality * 0.6;
        const sb = 55 + b.attrs.physicality * 0.6;
        const invA = 1 / sa, invB = 1 / sb, inv = invA + invB;
        const pen = min - d;
        a.x -= ux * pen * (invA / inv); a.z -= uz * pen * (invA / inv);
        b.x += ux * pen * (invB / inv); b.z += uz * pen * (invB / inv);
        const rel = (a.vx - b.vx) * ux + (a.vz - b.vz) * uz;
        if (rel > 0) {
          const imp = rel * 0.5;
          a.vx -= ux * imp * (invA / inv); a.vz -= uz * imp * (invA / inv);
          b.vx += ux * imp * (invB / inv); b.vz += uz * imp * (invB / inv);
          if (rel > 3.4) {
            const stagger = clamp((rel - 3.4) * 0.06, 0, 0.22);
            if ((a.attrs.physicality || 50) < (b.attrs.physicality || 50)) a.anim.tackle = Math.max(a.anim.tackle, stagger);
            else b.anim.tackle = Math.max(b.anim.tackle, stagger);
          }
        }
      }
    }
  }

  // Ball against feet and bodies, swept so a fast shot cannot pass through.
  ballCollisions(ps, px, pz) {
    const b = this.ball;
    if (b.y > (b.owner ? 1.05 : 1.9)) return;
    const shotBall = isShotType(b.lastKickType);
    const fastBall = Math.hypot(b.vx, b.vz) > 12;
    let best = null, bestT = 1.01;
    for (const p of ps) {
      if (b.owner === p) continue;
      // A fast shot is the goalkeeper's to stop, with hands, not a body block.
      if (p.gk && shotBall && fastBall) continue;
      if (b.kickerLock > 0 && p.id === b.kickerId) continue;
      const r = (p.gk ? 0.62 : 0.48) + BALL_R;
      const hit = segmentCircle(px, pz, b.x, b.z, p.x, p.z, r);
      if (hit && hit.t < bestT) { best = { p, hit }; bestT = hit.t; }
    }
    if (!best) return;
    const { p, hit } = best;
    b.x = hit.cx + hit.nx * (0.49 + BALL_R);
    b.z = hit.cz + hit.nz * (0.49 + BALL_R);
    const vn = b.vx * hit.nx + b.vz * hit.nz;
    const speed = Math.hypot(b.vx, b.vz);
    // A carrier can shield the ball. Defenders must win it with a timed poke,
    // not by brushing against it every frame.
    if (b.owner && b.owner !== p) {
      if (p.pokeCd > 0) return;
      p.pokeCd = 0.42;
      const own = b.owner;
      const keep = clamp(0.26 + own.attrs.dribbling / 210 + own.attrs.physicality / 500 - speed / 45, 0.1, 0.84);
      if (Math.random() < keep) {
        b.vx += hit.nx * 0.8;
        b.vz += hit.nz * 0.8;
        b.noTouch = 0.06;
        p.anim.tackle = Math.max(p.anim.tackle, 0.1);
        return;
      }
      b.owner = null;
      b.noTouch = 0.06;
    }
    // A pass is received with a touch, not bounced off the body. Shots still
    // hit the body and deflect.
    const isShot = isShotType(b.lastKickType);
    if (vn < 0 && !isShot && b.noTouch <= 0 && speed < 17) {
      if (this.claimBallFor(p, 1.0)) return;
    }
    if (vn < 0) {
      // Body contact is inelastic: it absorbs most of the ball's speed.
      b.vx -= 1.35 * vn * hit.nx;
      b.vz -= 1.35 * vn * hit.nz;
      b.vx *= 0.55; b.vz *= 0.55;
      b.lastTouch = p; b.lastTeam = p.team; b.noTouch = 0.06;
      b.spin *= 0.5;
      p.anim.tackle = Math.max(p.anim.tackle, 0.12);
      if (this.t - (this.lastShotT || -9) < 0.9) this.debug.blocked++;
    } else if (speed < 9 && b.noTouch <= 0) {
      this.claimBallFor(p, 1.1);
    }
  }

  maxSpeed(p, allowSprint = true) {
    const base = 5.15 + (p.attrs.pace / 100) * 2.65;
    const tactic = this.tactics[p.team] === 'Attacking' ? 1.02 : 1;
    const stamina = 0.82 + (p.stamina / 100) * 0.18;
    const diff = p.humanId ? 1 : this.diff.speed;
    const sprint = allowSprint ? 1.17 : 1;
    return base * sprint * stamina * diff * tactic;
  }

  humanMove(p, dt) {
    const inp = p.input || {};
    let mx = inp.mx || 0, mz = inp.mz || 0;
    const m = Math.hypot(mx, mz);
    if (m > 1) { mx /= m; mz /= m; }
    const sprint = !!inp.sprint && p.stamina > 5;
    const onBall = this.ball.owner === p;
    const prevSpeed = Math.hypot(p.vx, p.vz);
    const top = this.maxSpeed(p, sprint);
    let target = top * (sprint ? 1 : 0.86);
    if (m < 0.35) target = top * 0.4;
    else if (m < 0.7) target = top * 0.7;
    if (onBall) target *= sprint ? LOCO.onBallSprint : LOCO.onBall;
    if (inp.jockey) target *= 0.5;
    const forwardDot = mx * Math.cos(p.facing) + mz * Math.sin(p.facing);
    const back = m > 0.2 && forwardDot < -0.45 && !onBall && prevSpeed < 6;
    if (back) { target *= 0.55; p.backpedal = true; }
    // Steer takes a velocity vector: normalise the stick first, then scale.
    const ux = m > 1e-4 ? mx / m : 0;
    const uz = m > 1e-4 ? mz / m : 0;
    this.steer(p, ux * target, uz * target, dt);
    if (back) {
      // Defenders keep their eyes on the ball while retreating.
      const threat = this.ball.owner && this.ball.owner.team !== p.team ? this.ball.owner : this.ball;
      const want = Math.atan2(threat.z - p.z, threat.x - p.x);
      const lim = 4.2 * dt;
      p.facing = wrapAngle(p.facing + clamp(wrapAngle(want - p.facing), -lim, lim));
    }
    // First step from a standstill is a real touch, not a magnet.
    if (onBall && prevSpeed < 0.3 && p.speed > 0.6) p.touchT = 0;
    p.faceGoal = false;
    if (inp.kick) {
      const k = inp.kick;
      inp.kick = null;
      this.humanAction(p, k);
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

  // A kick is an intent. The foot meets the ball a moment later, when the
  // swing animation reaches contact. This is shared by humans and AI.
  humanKick(p, k) {
    if (!p || !k || !k.type) return;
    if (p.pendingKick) return;
    const shot = isShotType(k.type);
    const delay = shot ? 0.115 : 0.075;
    this.debug.kicks++;
    p.pendingKick = { ...k, at: this.t + delay };
    p.anim.kick = 1;
    p.touchT = Math.max(p.touchT || 0, delay + 0.06);
  }

  executeKick(p, k) {
    const b = this.ball;
    const type = k.type;
    const aimX = k.ax || 0, aimZ = k.az || 0;
    const hasAim = Math.hypot(aimX, aimZ) > 0.12;
    const power = clamp(k.power == null ? 0.75 : k.power, 0.15, 1);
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
      const target = this.crossTarget(p, hasAim ? aimZ : 0);
      this.kickAt(p, 'cross', target.x, target.z, target.y, {
        hang: 1.35 + Math.random() * 0.3,
        spin: p.dir * (target.z > b.z ? 9 : -9),
        momentum: 0.03,
      });
      return;
    }
    if (type === 'shoot' || type === 'power' || type === 'finesse' || type === 'chip' || type === 'penalty') {
      if (b.y > 1.35 && dist2(p.x, p.z, b.x, b.z) < 3.4) { this.headerOrVolley(p, true); return; }
      if (b.y > 0.45 && b.y < 1.35 && dist2(p.x, p.z, b.x, b.z) < 3.4) { this.headerOrVolley(p, false); return; }
      const goalX = p.dir * HALF_L;
      const dist = Math.hypot(goalX - b.x, b.z);
      const keeper = this.activePlayers(1 - p.team).find((o) => o.gk);
      const farPost = keeper ? (keeper.z >= 0 ? -3.05 : 3.05) : (p.z > 0 ? -2.7 : 2.7);
      let tz = hasAim ? clamp(b.z + aimZ * (10 + dist * 0.3), -3.4, 3.4) : farPost;
      if (type === 'finesse') tz = p.z > 0 ? -3.15 : 3.15;
      let speed = 24 + power * 9;
      let spin = 0;
      let height;
      if (type === 'power') {
        speed = 29 + power * 8;
        height = 0.3 + Math.random() * 0.65;
      } else if (type === 'finesse') {
        speed = 21 + power * 7;
        spin = (tz > b.z ? 1 : -1) * 30;
        height = 1.2 + Math.random() * 0.8;
      } else if (type === 'chip') {
        speed = 14 + power * 6;
        height = 1.95 + Math.random() * 0.35;
      } else if (type === 'penalty') {
        speed = 27 + Math.random() * 3;
        height = 0.45 + Math.random() * 1.4;
      } else {
        height = Math.random() < 0.6 ? 0.3 + Math.random() * 0.75 : 1.1 + Math.random() * 0.8;
      }
      // Accuracy falls with distance and pressure. Height error is smaller
      // than side error: a mis-hit shot usually stays under the bar.
      const pressure = this.nearestOpponentDist(p);
      const spread = (1.25 + dist * 0.075) * clamp(1.12 - p.attrs.shooting / 200, 0.25, 1) * (pressure < 2.5 ? 1.25 : 1) * this.diff.error;
      tz = clamp(tz + (Math.random() - 0.5) * spread, -8, 8);
      height = clamp(height + (Math.random() - 0.5) * spread * 0.22, 0.18, PITCH.goalH - 0.12);
      this.kickAt(p, type, goalX + p.dir * 0.35, tz, height, { speed, spin, momentum: 0.08 });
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
    // A lofted pass hangs for a real flight time; lead the receiver by that
    // time, not by a fixed fraction of the distance.
    const hang = loft ? clamp(0.5 + d * 0.04, 0.75, 2.1) * (1.08 - power * 0.2) : 0;
    const leadT = loft ? hang : clamp(d / 18, 0, 0.55);
    let tx = mate.x + mate.vx * leadT * lead;
    let tz = mate.z + mate.vz * leadT * lead;
    const errAmt = (1 - p.attrs.passing / 115) * (1.4 + d * 0.055) * this.diff.pass * (power < 0.5 ? 1.3 : 1);
    tx += (Math.random() - 0.5) * errAmt;
    tz += (Math.random() - 0.5) * errAmt;
    if (loft) {
      this.kickAt(p, 'pass', tx, tz, 0.35, { hang, momentum: 0 });
    } else {
      const speed = clamp(8.5 + d * 0.43, 10, 22) * (0.88 + power * 0.16);
      this.kickBall(p, 'pass', speed, tx, tz, 0, 0);
    }
    (this.passLog || (this.passLog = [])).push([p.team, Math.round(p.x), Math.round(tx), Math.round(tz)]);
    if (this.passLog.length > 200) this.passLog.shift();
    this.ball.intended = mate.id;
    this.stats.passes[p.team]++;
    if (mate.humanId) mate.anim.jump = 0.01;
  }

  doThrough(p, mate, power = 0.8) {
    const b = this.ball;
    // Play the ball into the space the runner can reach, not 15 metres ahead.
    const ahead = 4.5 + power * 4.5;
    const tx = mate.x + p.dir * ahead + (mate.vx || 0) * 0.12;
    const tz = mate.z + (mate.vz || 0) * 0.12 + (Math.random() - 0.5) * 1.6;
    const d = Math.hypot(tx - b.x, tz - b.z);
    const speed = clamp(11 + d * 0.5, 14, 24);
    this.kickAt(p, 'through', tx, tz, 0.16, { speed, momentum: 0.02 });
    this.ball.intended = mate.id;
    this.stats.passes[p.team]++;
  }

  clearBall(p, power = 0.8) {
    const tz = clamp((Math.random() - 0.5) * 50, -HALF_W + 3, HALF_W - 3);
    const tx = clamp(p.x + p.dir * 38, -HALF_L + 2, HALF_L - 2);
    this.kickAt(p, 'clear', tx, tz, 0.4, { hang: 1.9 + Math.random() * 0.3, momentum: 0.05 });
  }

  headerOrVolley(p, header) {
    const b = this.ball;
    const goalX = p.dir * HALF_L;
    const tz = clamp(b.z * 0.25 + (Math.random() - 0.5) * 3.2, -3.4, 3.4);
    const height = header ? 0.9 + Math.random() * 0.8 : 0.45 + Math.random() * 0.8;
    this.kickAt(p, header ? 'header' : 'volley', goalX, tz, height, {
      speed: header ? 17 : 21,
      momentum: 0.12,
    });
    if (header) { p.anim.jump = 1; p.y = 0.45; }
  }

  // The shared kick launch: velocity, spin, stats and offside all in one place.
  launchBall(p, type, vx, vz, vy, spin = 0) {
    const b = this.ball;
    b.owner = null;
    b.vx = vx;
    b.vz = vz;
    b.vy = vy;
    b.spin = spin;
    b.noTouch = 0.2;
    b.topSpin = type === 'chip' ? 7 : type === 'finesse' ? 4 : type === 'shoot' || type === 'power' ? 1.4 : 0.5;
    b.lastKickType = type;
    b.lastTouch = p;
    b.lastTeam = p.team;
    b.passCredited = false;
    b.onTargetCounted = false;
    if (type === 'cross') this.stats.passes[p.team]++;
    p.anim.kick = 0.55;
    p.hold = 0;
    b.kickerId = p.id;
    b.kickerLock = 0.55;
    for (const q of this.players) q.saveLock = 0;
    if (isShotType(type)) {
      this.lastShotT = this.t;
      this.stats.shots[p.team]++;
      this.emit('shot', { team: p.team, player: p.name, message: `${p.name} shoots!` });
    }
    if (type === 'pass' || type === 'through' || type === 'cross') {
      markOffside(this, p);
    }
  }

  kickBall(p, type, speed, aimX, aimZ, loft = 0, spin = 0) {
    const b = this.ball;
    const dx = aimX - b.x, dz = aimZ - b.z;
    const d = Math.max(0.3, Math.hypot(dx, dz));
    let vx = (dx / d) * speed;
    let vz = (dz / d) * speed;
    // Carry some body momentum into the strike.
    if (type !== 'penalty' && type !== 'goalkick') {
      vx += (p.vx || 0) * 0.22;
      vz += (p.vz || 0) * 0.22;
    }
    this.launchBall(p, type, vx, vz, loft, spin);
  }

  // Aim a kick at a point and a height. The horizontal speed is solved for
  // quadratic drag, so the ball really arrives where it was aimed. The
  // vertical speed is solved from the flight time, so shots can hit a corner
  // instead of always skidding along the grass.
  kickAt(p, type, tx, tz, targetY = 0.2, opts = {}) {
    const b = this.ball;
    const dx = tx - b.x, dz = tz - b.z;
    const dist = Math.max(0.25, Math.hypot(dx, dz));
    let hang = opts.hang;
    if (hang == null) {
      const nominal = opts.speed != null ? Math.max(8, opts.speed) : 22;
      hang = dist / nominal;
    }
    hang = clamp(hang, 0.08, 3.4);
    const v0 = clamp((Math.exp(AIR_DRAG * dist) - 1) / (AIR_DRAG * hang), 4, 46);
    const ux = dx / dist, uz = dz / dist;
    const momentum = opts.momentum != null ? opts.momentum : 0.08;
    const vx = ux * v0 + (p.vx || 0) * momentum;
    const vz = uz * v0 + (p.vz || 0) * momentum;
    let vy = (targetY - b.y + 0.5 * G * hang * hang) / hang;
    vy = clamp(vy, -2, 17);
    this.launchBall(p, type, vx, vz, vy, opts.spin || 0);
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
    const skill = clamp(0.38 + (def - dri) / 280 + (slide ? 0.1 : 0), 0.12, 0.82);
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
      b.lastTouch = p; b.lastTeam = p.team; b.noTouch = 0.22;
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
    const isShot = isShotType(b.lastKickType);
    const isPass = isPassType(b.lastKickType);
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
    // Control needs contact. No claiming a ball from two metres away.
    const maxReach = p.gk ? 1.5 : 1.15;
    if (Math.sqrt(dist2(p.x, p.z, b.x, b.z)) > Math.min(radius, maxReach)) return false;
    if (this.offside && this.offside.team === p.team && p.offside) {
      const spot = { x: p.x, z: p.z };
      this.offside = null;
      this.stats.offsides[p.team]++;
      this.emit('offside', { team: p.team, player: p.name, message: `Offside — ${p.name}` });
      this.beginRestart('freekick', this.opponent(p.team), spot.x, spot.z);
      return false;
    }
    if (!b.passCredited && b.owner === null && b.lastTeam === p.team &&
        (b.lastKickType === 'pass' || b.lastKickType === 'through' || b.lastKickType === 'cross' ||
         b.lastKickType === 'throwin' || b.lastKickType === 'goalkick')) {
      this.stats.passesOk[p.team]++;
      b.passCredited = true;
    }
    b.owner = p;
    b.lastTouch = p;
    b.lastTeam = p.team;
    b.noTouch = 0;
    b.intended = null;
    if (this.offside && this.offside.team !== p.team) this.offside = null;
    // The foot controls the ball through a touch, not through a position lock.
    this.firstTouch(p);
    return true;
  }

  // A physical first touch: cushion, redirect, or let the ball run. The ball
  // never moves to the player. The player's foot changes its velocity only.
  firstTouch(p) {
    const b = this.ball;
    const speed = Math.hypot(b.vx, b.vz);
    const hasInput = p.input && Math.hypot(p.input.mx || 0, p.input.mz || 0) > 0.2;
    const want = hasInput ? Math.atan2(p.input.mz, p.input.mx) : (p.speed > 1.2 ? Math.atan2(p.vz, p.vx) : p.facing);
    const control = clamp((p.attrs.dribbling * 0.6 + p.attrs.physicality * 0.25 + p.attrs.passing * 0.15) / 100, 0.25, 1);
    const pressure = this.nearestOpponentDist(p);
    const sprinting = p.speed > 6.2;
    const err = clamp(0.08 + speed * 0.013 + pressure * 0.025 + (sprinting ? 0.1 : 0) - control * 0.16, 0.03, 0.6);
    const exitAngle = want + (Math.random() - 0.5) * err * 2.2;
    const quality = clamp(control - err * 0.8, 0.05, 1);
    let exitSpeed;
    if (b.y > 0.9) exitSpeed = speed * 0.18;
    else if (speed < 3) exitSpeed = speed * 0.25 + 0.2;
    // A good touch takes most of the pace out of the pass; a bad one lets it
    // run away. The receiver keeps the ball, it does not bounce off him.
    else exitSpeed = speed * (0.55 - quality * 0.42);
    if (speed > 11 && Math.random() < err * 0.55) exitSpeed *= 2.1;
    exitSpeed = clamp(exitSpeed, 0.35, 9.5);
    b.vx = Math.cos(exitAngle) * exitSpeed;
    b.vz = Math.sin(exitAngle) * exitSpeed;
    if (b.y < 0.5) b.y = BALL_R;
    // A high ball is taken on the chest and dropped; it is not driven into
    // the ground at the player's feet.
    b.vy = b.y > 0.9 ? -1.1 : 0;
    b.spin *= 0.35;
    b.topSpin = 0;
    b.noTouch = 0.14;
    b.lastTouch = p; b.lastTeam = p.team; b.lastKickType = 'touch';
    p.touchT = 0.2;
    p.lastTouchT = this.t;
    p.anim.touch = 1; p.anim.touchFoot = p.foot;
    p.foot = p.foot ? 0 : 1;
    this.stats.touches[p.team]++;
    b.owner = exitSpeed > 6.5 ? null : p;
  }

  // One foot contact while dribbling. Spacing changes with speed; a heavy
  // touch at speed or in a sharp turn lets the ball run away.
  dribble(dt) {
    const b = this.ball;
    const o = b.owner;
    if (!o) return;
    if (o.sentOff) { b.owner = null; return; }
    if (o.pendingKick) return;
    const dx = b.x - o.x, dz = b.z - o.z;
    const d = Math.hypot(dx, dz);
    const sp = o.speed;
    const maxDist = 2.05 + Math.min(1.5, sp * 0.19);
    if (d > maxDist || b.y > 1.9) {
      b.owner = null;
      b.noTouch = 0.06;
      o.touchT = 0.08;
      return;
    }
    const reach = 0.68 + Math.min(0.48, sp * 0.06);
    const rel = Math.hypot(b.vx - o.vx, b.vz - o.vz);
    // A sharp change of direction is a real touch. The next foot reaches for
    // the ball and drags it into the new line.
    let desiredAngle = o.facing;
    if (o.humanId && o.input) {
      const ix = o.input.mx || 0, iz = o.input.mz || 0;
      if (Math.hypot(ix, iz) > 0.2) desiredAngle = Math.atan2(iz, ix);
    }
    if (Math.abs(wrapAngle(desiredAngle - o.facing)) > 0.55 && d < 2.6 && o.touchT <= 0 && b.y < 0.7) {
      this.turnTouch(o, desiredAngle);
      o.touchT = 0.19;
      return;
    }
    // Coming to a stop: a sole touch settles the ball near the feet instead
    // of letting it roll away.
    const bSpeed = Math.hypot(b.vx, b.vz);
    // Sole on the ball while slowing: the carrier keeps the ball close instead
    // of letting it run away after the last push.
    const hasInput = o.humanId && o.input && Math.hypot(o.input.mx || 0, o.input.mz || 0) > 0.15;
    if (!hasInput && sp < 5.5 && d < 1.4 && bSpeed > 0.5) {
      const drag = Math.exp(-3.6 * dt);
      b.vx *= drag; b.vz *= drag;
      if (o.touchT <= 0) {
        o.anim.touch = 1; o.anim.touchFoot = o.foot;
        o.foot = o.foot ? 0 : 1;
        o.lastTouchT = this.t;
        o.touchT = 0.24;
        b.lastTouch = o; b.lastTeam = o.team; b.lastKickType = 'touch';
        this.stats.touches[o.team]++;
      }
    }
    if (sp < 2.2 && d < 1.45 && bSpeed > 0.45 && o.touchT <= 0) {
      b.vx = o.vx * 0.2 + Math.cos(o.facing) * 0.15;
      b.vz = o.vz * 0.2 + Math.sin(o.facing) * 0.15;
      b.noTouch = 0.05;
      b.lastTouch = o; b.lastTeam = o.team; b.lastKickType = 'touch';
      o.anim.touch = 1; o.anim.touchFoot = o.foot; o.foot = o.foot ? 0 : 1;
      o.lastTouchT = this.t;
      this.stats.touches[o.team]++;
      o.touchT = 0.22;
      return;
    }
    // Turning hard: reach for the ball with the next foot and drag it around.
    const vin = sp > 0.4 ? Math.atan2(o.vz, o.vx) : o.facing;
    const turning = Math.abs(wrapAngle(vin - o.facing)) > 0.5;
    if (o.touchT > 0 || d > reach + (turning ? 1.5 : 0.35) || b.y > 0.55) return;
    const ahead = dx * Math.cos(o.facing) + dz * Math.sin(o.facing);
    if (sp < 0.25 && rel < 1.2 && ahead < 0.45) { o.touchT = 0.08; return; }
    this.footTouch(o);
    o.touchT = clamp(TOUCH.baseInterval - sp * TOUCH.intervalPerSpeed, TOUCH.minInterval, 0.4)
      * (0.85 + Math.random() * 0.3);
  }

  turnTouch(o, angle) {
    const b = this.ball;
    const speed = Math.max(1.8, o.speed * 0.58);
    b.vx = Math.cos(angle) * speed;
    b.vz = Math.sin(angle) * speed;
    b.vy = 0;
    b.y = Math.max(BALL_R, b.y);
    b.spin = (o.foot ? 1 : -1) * (1.5 + o.speed * 0.2);
    b.topSpin = speed * 0.7;
    b.lastTouch = o; b.lastTeam = o.team; b.lastKickType = 'touch'; b.noTouch = 0.06;
    o.lastTouchT = this.t;
    o.anim.touch = 1; o.anim.touchFoot = o.foot;
    o.foot = o.foot ? 0 : 1;
    o.touchT = 0.19;
    this.stats.touches[o.team]++;
  }

  footTouch(o) {
    const b = this.ball;
    const sp = o.speed;
    const control = clamp((o.attrs.dribbling * 0.65 + o.attrs.passing * 0.15 + o.attrs.physicality * 0.2) / 100, 0.25, 1);
    const velAngle = sp > 0.4 ? Math.atan2(o.vz, o.vx) : o.facing;
    const turn = Math.abs(wrapAngle(velAngle - o.facing));
    const pressure = this.nearestOpponentDist(o);
    const err = clamp(0.035 + (sp / 9) * 0.11 + turn * 0.06 + (pressure < 2.5 ? 0.035 : 0) - control * 0.09, 0.01, 0.24);
    const footSide = o.foot ? 1 : -1;
    const angle = o.facing + (Math.random() - 0.5) * err * 2 + footSide * 0.06;
    let push = 1.0 + sp * 0.65;
    const incoming = b.vx * Math.cos(o.facing) + b.vz * Math.sin(o.facing);
    if (incoming < -0.4) push = Math.max(0.55, push + incoming * 0.35);
    const heavy = Math.random() < clamp(sp * 0.012 + turn * 0.08 - control * 0.08, 0.002, 0.16);
    if (heavy) push *= 1.6;
    const targetVx = o.vx * 0.45 + Math.cos(angle) * push;
    const targetVz = o.vz * 0.45 + Math.sin(angle) * push;
    if (turn > 0.5) {
      // A reaching touch drags the ball into the new direction instead of
      // letting its old momentum carry it away.
      b.vx = Math.cos(angle) * Math.max(push, o.speed * 0.7);
      b.vz = Math.sin(angle) * Math.max(push, o.speed * 0.7);
    } else {
      b.vx = b.vx * 0.18 + targetVx * 0.82;
      b.vz = b.vz * 0.18 + targetVz * 0.82;
    }
    b.y = Math.max(BALL_R, b.y);
    b.vy = 0;
    b.spin = footSide * (1.2 + sp * 0.3) * (heavy ? 1.8 : 1);
    b.topSpin = push * (0.8 + sp * 0.1);
    b.lastTouch = o; b.lastTeam = o.team; b.lastKickType = 'touch'; b.noTouch = 0.05;
    o.lastTouchT = this.t;
    o.foot = o.foot ? 0 : 1;
    o.anim.touch = 1;
    o.anim.touchFoot = o.foot;
    o.anim.kick = Math.max(o.anim.kick, 0.2);
    this.stats.touches[o.team]++;
  }

  resolvePendingKicks() {
    for (const p of this.players) {
      const pk = p.pendingKick;
      if (!pk || this.t < pk.at) continue;
      p.pendingKick = null;
      if (p.sentOff) continue;
      const b = this.ball;
      if (b.owner !== p) { this.debug.canceled++; continue; }
      if (Math.hypot(b.x - p.x, b.z - p.z) > 2.6 || b.y > 1.6) { this.debug.canceled++; continue; }
      this.executeKick(p, pk);
      p.touchT = 0.28;
    }
  }

  ballPhysics(dt, inGoalPhase) {
    const b = this.ball;
    const px0 = b.x, pz0 = b.z;
    const steps = Math.hypot(b.vx, b.vz) > 20 || Math.abs(b.vy) > 14 ? 2 : 1;
    const h = dt / steps;
    for (let s = 0; s < steps; s++) {
      const px = b.x, pz = b.z;
      const sp = Math.hypot(b.vx, b.vz);
      const air = b.y > BALL_R + 0.02 || b.vy > 0.4;
      // Magnus: side spin bends the flight, top/back spin lifts or dips it.
      if (sp > 0.4 && air) {
        const nx = -b.vz / sp, nz = b.vx / sp;
        b.vx += nx * b.spin * 0.075 * h;
        b.vz += nz * b.spin * 0.075 * h;
        if (Math.abs(b.topSpin) > 0.5) b.vy += b.topSpin * 0.004 * h;
      }
      if (sp > 0.05) {
        const dragC = air ? AIR_DRAG : 0.0014;
        const drag = dragC * sp * sp * h;
        b.vx -= (b.vx / sp) * drag;
        b.vz -= (b.vz / sp) * drag;
      }
      b.vy -= G * h;
      b.x += b.vx * h;
      b.z += b.vz * h;
      b.y += b.vy * h;
      b.spin *= (1 - 0.35 * h);
      b.topSpin *= (1 - 1.3 * h);

      if (b.y < BALL_R) {
        b.y = BALL_R;
        if (b.vy < -1.0) {
          const impact = Math.abs(b.vy);
          const e = clamp(0.7 - impact * 0.006, 0.52, 0.7);
          b.vy = -b.vy * e;
          b.vx *= 0.94; b.vz *= 0.94;
          const hs = Math.hypot(b.vx, b.vz);
          if (hs > 0.1 && Math.abs(b.topSpin) > 0.5) {
            b.vx += (b.vx / hs) * b.topSpin * 0.05;
            b.vz += (b.vz / hs) * b.topSpin * 0.05;
          }
          b.spin *= 0.8;
        } else {
          b.vy = 0;
          const hs = Math.hypot(b.vx, b.vz);
          if (hs > 0.02) {
            const roll = (1.7 + hs * 0.04 + Math.abs(b.topSpin) * 0.012) * h;
            const n = Math.max(0, hs - roll);
            b.vx = (b.vx / hs) * n;
            b.vz = (b.vz / hs) * n;
          } else { b.vx = 0; b.vz = 0; }
        }
      }
      this.collideGoalFrame(b, px, pz);
    }

    // Feet and bodies are swept so a fast ball cannot pass through them.
    this.ballCollisions(this.activePlayers(), px0, pz0);
    b._px = px0; b._pz = pz0;

    if (inGoalPhase) {
      if (Math.abs(b.x) > HALF_L + 0.25) { b.vx *= 0.55; b.vz *= 0.55; b.vy *= 0.5; }
      return;
    }

    // Goalkeeper: only real contact can stop a shot.
    const shotBall = b.lastKickType === 'shoot' || b.lastKickType === 'power' ||
      b.lastKickType === 'finesse' || b.lastKickType === 'chip' || b.lastKickType === 'penalty' ||
      b.lastKickType === 'header' || b.lastKickType === 'volley';
    for (const gk of this.activePlayers()) {
      if (!gk.gk || !shotBall) continue;
      const own = this.ownGoalX(gk.team);
      const toward = (own - b.x) * b.vx > 0;
      if (!toward) continue;
      const d = Math.sqrt(dist2(gk.x, gk.z, b.x, b.z));
      if (d < 1.7 && b.y < 2.65 && (!gk.saveLock || this.t > gk.saveLock)) {
        gk.saveLock = this.t + 0.28;
        const speed = Math.hypot(b.vx, b.vz);
        const reflex = gk.attrs.goalkeeping / 100;
        const proximity = 1 - clamp(d / 1.7, 0, 1);
        const lateral = Math.abs(b.z - gk.z);
        const high = Math.max(0, b.y - 1.9);
        let saveChance = 0.35 + proximity * 0.55 + reflex * 0.15 - speed * 0.003 - lateral * 0.14 - high * 0.18;
        if (b.lastKickType === 'penalty') saveChance *= 0.45;
        saveChance = clamp(saveChance, 0.04, 0.92);
        if (Math.random() < saveChance) {
          this.debug.saved++;
          this.stats.saves[gk.team]++;
          if (!b.onTargetCounted) {
            this.stats.onTarget[1 - gk.team]++;
            b.onTargetCounted = true;
          }
          gk.anim.dive = 1;
          if (d < 0.6 && speed < 16 && Math.random() < 0.6) {
            b.owner = gk; b.noTouch = 0; b.vx = 0; b.vz = 0; b.vy = 0; b.y = BALL_R;
            gk.hold = 1.0;
            this.emit('save', { team: gk.team, player: gk.name, message: `Save! ${gk.name} claims it` });
          } else {
            // Parry off the hands: the ball keeps a physical rebound.
            const nx = (b.x - gk.x), nz = (b.z - gk.z);
            const nl = Math.hypot(nx, nz) || 1;
            const ux = nx / nl, uz = nz / nl;
            // A hand parry pushes the ball away at a believable speed. It must
            // never add energy to the shot.
            const outSpeed = Math.min(8.5, Math.hypot(b.vx, b.vz) * 0.32);
            b.vx = ux * outSpeed + (Math.random() - 0.5) * 1.5;
            b.vz = uz * outSpeed + (Math.random() - 0.5) * 1.5;
            b.vy = 1.0;
            b.lastTouch = gk;
            b.lastTeam = gk.team;
            this.emit('save', { team: gk.team, player: gk.name, message: `Big save by ${gk.name}!` });
          }
          break;
        }
      }
    }
  }

  collideGoalFrame(b, px, pz) {
    for (const side of [-1, 1]) {
      const gx = side * HALF_L;
      for (const postZ of [-PITCH.goalHalf, PITCH.goalHalf]) {
        const hit = segmentCircle(px, pz, b.x, b.z, gx, postZ, 0.12 + BALL_R);
        if (!hit || b.y > PITCH.goalH + BALL_R) continue;
        b.x = hit.cx + hit.nx * (0.12 + BALL_R);
        b.z = hit.cz + hit.nz * (0.12 + BALL_R);
        const vn = b.vx * hit.nx + b.vz * hit.nz;
        if (vn < 0) {
          b.vx -= 1.6 * vn * hit.nx;
          b.vz -= 1.6 * vn * hit.nz;
          b.vx *= 0.87; b.vz *= 0.87;
          this.debug.post++;
          if (this.t - (this._lastPostT || -9) > 0.3) {
            this._lastPostT = this.t;
            this.emit('post', { message: 'Off the post!' });
          }
        }
      }
      // Crossbar as a horizontal cylinder.
      if (Math.abs(b.z) < PITCH.goalHalf + 0.1 && Math.abs(b.x - gx) < 0.4) {
        const dx = b.x - gx, dy = b.y - PITCH.goalH;
        const d = Math.hypot(dx, dy);
        if (d < 0.12 + BALL_R) {
          const nx = dx / (d || 1), ny = dy / (d || 1);
          b.x = gx + nx * (0.12 + BALL_R);
          b.y = PITCH.goalH + ny * (0.12 + BALL_R);
          const vn = b.vx * nx + b.vy * ny;
          if (vn < 0) {
            b.vx -= 1.6 * vn * nx;
            b.vy -= 1.6 * vn * ny;
            b.vx *= 0.86; b.vy *= 0.86;
            if (this.t - (this._lastPostT || -9) > 0.3) {
              this._lastPostT = this.t;
              this.emit('post', { message: 'Off the crossbar!' });
            }
          }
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
    if (isShotType(this.ball.lastKickType) && !this.ball.onTargetCounted) {
      this.stats.onTarget[team]++;
      this.ball.onTargetCounted = true;
    }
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
      const score = -Math.abs(d - 12) * 0.2 + this.attackDir(r.team) * (mate.x - r.x) * 0.05 + Math.random() * 2;
      if (score > bestScore) { bestScore = score; best = mate; }
    }
    if (!best) { this.phase = 'play'; return; }
    const b = this.ball;
    const d = Math.max(1, Math.hypot(best.x - b.x, best.z - b.z));
    this.kickAt(taker, 'throwin', best.x, best.z, 1.0, {
      hang: clamp(d / 11, 0.7, 1.4),
      momentum: 0,
    });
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
    const short = this.activePlayers(r.team).filter((q) => q.role !== 'GK' &&
      Math.hypot(q.x - b.x, q.z - b.z) < 30 && this.laneOpen(gk, q.x, q.z, r.team) > 3);
    if (short.length && Math.random() < 0.35) {
      this.doPass(gk, short[Math.floor(Math.random() * short.length)], { power: 0.7 });
      gk.anim.kick = 0.7;
      return;
    }
    this.kickAt(gk, 'goalkick', target.x, target.z, 0.5, {
      hang: 2.0 + Math.random() * 0.3,
      momentum: 0,
    });
    this.stats.passes[r.team]++;
    gk.anim.kick = 0.7;
  }

  crossCorner(r, k = {}) {
    const taker = r.taker;
    const goalX = this.ownGoalX(this.opponent(r.team));
    const dir = this.attackDir(r.team);
    // Aim back into the box, not past the goal line.
    const tx = goalX - dir * (6.8 + Math.random() * 2.2);
    const tz = (Math.random() - 0.5) * 9;
    this.kickAt(taker, 'cross', tx, tz, 1.35, {
      hang: 1.5 + Math.random() * 0.2,
      spin: taker.dir * 10,
      momentum: 0,
    });
    this.emit('corner', { team: r.team, message: `Corner for ${this.teamMeta[r.team].name}` });
  }

  freeKick(r, k = {}) {
    const taker = r.taker;
    const b = this.ball;
    const goalX = this.ownGoalX(this.opponent(r.team));
    const dist = Math.hypot(goalX - b.x, 0 - b.z);
    if (dist < 30 && Math.abs(b.z) < 22) {
      const tz = b.z > 0 ? -2.8 : 2.8;
      const height = Math.random() < 0.55 ? 0.45 + Math.random() * 0.5 : 1.4 + Math.random() * 0.65;
      this.kickAt(taker, 'finesse', goalX, tz, height, {
        speed: 22 + Math.random() * 4,
        spin: b.z > 0 ? 24 : -24,
        momentum: 0,
      });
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
    const height = 0.35 + Math.random() * 1.35;
    this.kickAt(taker, 'penalty', goalX, tz, height, {
      speed: 26 + Math.random() * 4,
      momentum: 0,
    });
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
// Closest point on a moving ball segment to a player circle. Returns the
// contact point and normal, so fast balls cannot tunnel through feet.
function segmentCircle(ax, az, bx, bz, cx, cz, r) {
  const dx = bx - ax, dz = bz - az;
  const len2 = dx * dx + dz * dz;
  const t = len2 > 1e-9 ? clamp(((cx - ax) * dx + (cz - az) * dz) / len2, 0, 1) : 0;
  const px = ax + dx * t, pz = az + dz * t;
  const ox = px - cx, oz = pz - cz;
  const d = Math.hypot(ox, oz);
  if (d > r + 1e-6) return null;
  const nx = d > 1e-6 ? ox / d : 1;
  const nz = d > 1e-6 ? oz / d : 0;
  return { t, nx, nz, cx, cz };
}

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
  if (d > stop) {
    const top = m.maxSpeed(p, sprint);
    const desired = Math.min(top * urgency, d * 3.2);
    const ux = dx / (d || 1), uz = dz / (d || 1);
    m.steer(p, ux * desired, uz * desired, dt);
  } else {
    m.brake(p, dt);
  }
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
  const active = m.activePlayers(team).filter((p) => !p.gk);

  // One presser: the nearest player to where the ball will be next.
  const bx = b.x + (b.vx || 0) * 0.18;
  const bz = b.z + (b.vz || 0) * 0.18;
  let presser = null, pd = Infinity;
  for (const p of active) {
    const d = dist2(p.x, p.z, bx, bz);
    if (d < pd) { pd = d; presser = p; }
  }
  m.looseChaser[team] = presser ? presser.id : null;
  const claimed = new Set();
  if (presser) {
    marks[presser.id] = { press: true, opp: b.owner && b.owner.team !== team ? b.owner.id : null };
    if (b.owner && b.owner.team !== team) claimed.add(b.owner.id);
  }

  // One cover defender, close enough to help the presser. A third chaser is
  // what made every attack look like a swarm around the ball.
  let cover = null, coverScore = Infinity;
  for (const p of active) {
    if (p === presser || p.group === 'att') continue;
    const dp = presser ? Math.hypot(p.x - presser.x, p.z - presser.z) : 0;
    const db = Math.hypot(p.x - b.x, p.z - b.z);
    if (dp > 11 || db > 17) continue;
    const s = dp + db * 0.3;
    if (s < coverScore) { coverScore = s; cover = p; }
  }
  if (cover) marks[cover.id] = { cover: true, press: false, opp: null };

  // Keep a coherent back line for the defensive shape.
  const backs = active.filter((p) => p.group === 'def').map((p) => p.x * p.dir).sort((a, c) => c - a);
  m.defLine[team] = backs.length ? clamp(backs[Math.min(3, backs.length - 1)], -45, 5) : -28;

  // Zonal marking: a player only picks up an opponent near the zone he is
  // responsible for. Far-away opponents are left to team-mates and the shape.
  for (const p of active) {
    if (marks[p.id]) continue;
    if (p.group === 'att') { marks[p.id] = { opp: null, press: false, outlet: true }; continue; }
    const hx = p.dir * (p.slotDef.x * (HALF_L - 3));
    const hz = p.dir * (p.slotDef.z * (HALF_W - 5));
    let best = null, bestScore = Infinity;
    for (const o of opponents) {
      if (o.gk) continue;
      const zone = Math.hypot(o.x - hx, o.z - hz);
      if (zone > 14) continue;
      const d = Math.hypot(o.x - p.x, o.z - p.z);
      if (d > 20) continue;
      let score = zone * 0.8 + d * 0.4 + (claimed.has(o.id) ? 60 : 0);
      if (p.group === 'def' && o.group === 'att') score -= 3;
      if (score < bestScore) { bestScore = score; best = o; }
    }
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
  const wide = p.role === 'LW' || p.role === 'RW' || p.role === 'LM' || p.role === 'RM';
  const wingBack = p.role === 'LWB' || p.role === 'RWB';

  let adv; // metres forward of the halfway line, in our attacking frame
  let lat; // lateral metres, positive = right in our attacking frame
  if (p.group === 'att') {
    if (p.role === 'ST') {
      // Central striker: highest line, stays in the middle channel.
      adv = Math.min(Math.max(ballAdv + 12 + push, 9), line - 1.2);
      lat = clamp(ballZ * 0.16 + s.z * 4, -7, 7);
    } else if (p.role === 'CF') {
      // Support striker: a few metres behind the point, between the lines.
      adv = Math.min(Math.max(ballAdv + 7 + push, 5), line - 3);
      lat = clamp(ballZ * 0.12 + s.z * 6, -11, 11);
    } else {
      // Wingers hold the touchline and attack the channel.
      adv = Math.min(Math.max(ballAdv + 9 + push * 0.8, 4), line - 1.5);
      lat = s.z * 27;
    }
  } else if (p.group === 'mid') {
    if (p.role === 'CAM') {
      adv = clamp(ballAdv + 7 + push, -34, line - 4);
      lat = s.z * 19 + ballZ * 0.12;
    } else if (p.role === 'CDM') {
      // Screen behind the ball and offer the safe backward pass.
      adv = clamp(ballAdv - 9 + push * 0.7, -40, line - 6);
      lat = s.z * 18 + ballZ * 0.12;
    } else if (wide) {
      adv = clamp(ballAdv + 2 + push * 0.7, -38, line - 4);
      lat = s.z * 27 + ballZ * 0.08;
    } else {
      adv = clamp(ballAdv + 1 + push * 0.7, -38, line - 4);
      lat = s.z * 18 + ballZ * 0.2;
    }
  } else {
    // Back four: hold the line and the width. Full-backs overlap only when
    // the ball is high on their side.
    adv = clamp(ballAdv - 15 + push * 0.5, -42, line - 6);
    lat = s.z * 31 + ballZ * 0.1;
    if ((p.role === 'LB' || p.role === 'RB' || wingBack) && ballAdv > 0 &&
        Math.abs(ballZ) > 8 && Math.sign(ballZ) === Math.sign(s.z)) {
      adv = Math.max(adv, ballAdv + 1);
      lat = s.z * 29;
    }
  }

  // When the ball is wide in the final third, occupy the box: the striker
  // attacks the near post and the far winger attacks the back post. This
  // gives crosses a target instead of one lonely body in the middle.
  const carrier = b.owner && b.owner.team === p.team && b.owner !== p ? b.owner : null;
  if (carrier && b.x * dir > 8 && Math.abs(b.z) > 13) {
    const crossSide = Math.sign(b.z * dir) || 1;
    const maxRun = line - 1.4;
    if (p.role === 'ST' || p.role === 'CF') {
      adv = Math.max(adv, Math.min(maxRun, b.x * dir + 3));
      lat = crossSide * 5.5;
    } else if ((p.role === 'LW' || p.role === 'LM') && crossSide > 0) {
      adv = Math.max(adv, Math.min(maxRun, b.x * dir + 1));
      lat = -13;
    } else if ((p.role === 'RW' || p.role === 'RM') && crossSide < 0) {
      adv = Math.max(adv, Math.min(maxRun, b.x * dir + 1));
      lat = 13;
    } else if (p.role === 'CAM') {
      adv = Math.max(adv, Math.min(maxRun, b.x * dir + 1));
      lat = -crossSide * 7;
    }
  }

  // Do not stand still. A small drift across the line and into the half-spaces
  // pulls markers around and opens passing lanes, as players do in a real
  // attacking unit. The offside line still clamps every forward run.
  const drift = Math.sin(m.t * 0.45 + p.idx * 1.9);
  if (p.group === 'att') {
    lat += drift * (p.role === 'ST' ? 6 : 4.5);
    adv += Math.cos(m.t * 0.33 + p.idx) * 1.4;
    adv = Math.min(adv, line - 1.2);
  } else if (p.group === 'mid') {
    lat += drift * 1.8;
  }

  let x = dir * adv;
  let z = dir * (lat + side * 0.45);

  // Do not stand on the ball carrier. Stay close enough for a pass, but keep
  // a real support angle instead of piling into the same square metre.
  if (b.owner && b.owner.team === p.team && b.owner !== p) {
    const dx = x - b.owner.x, dz = z - b.owner.z;
    const dd = Math.hypot(dx, dz);
    if (dd < 4.6) {
      const ux = dd > 0.01 ? dx / dd : 0;
      const uz = dd > 0.01 ? dz / dd : 1;
      x = b.owner.x + ux * 4.6;
      z = b.owner.z + uz * 4.6;
    }
  }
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
  if (info && info.cover) {
    // Cover sits between the ball and the goal, five metres behind the presser.
    const gx = m.ownGoalX(p.team);
    const dx = gx - b.x, dz = -b.z;
    const d = Math.hypot(dx, dz) || 1;
    return {
      x: clamp(b.x + (dx / d) * 5.5, -HALF_L + 2, HALF_L - 2),
      z: clamp(b.z + (dz / d) * 5.5, -HALF_W + 2, HALF_W - 2),
      urgency: 0.9,
      sprint: p.stamina > 25,
    };
  }
  // Strikers stay on the shoulder of the last defender as a counter outlet.
  if (p.group === 'att') {
    const defs = m.activePlayers(1 - p.team).map((o) => o.x * dir).sort((a, c) => c - a);
    const oppLine = defs.length > 1 ? defs[1] : 18;
    let outlet = clamp(oppLine - 10, 4, 26);
    if (b.x * dir < -20) outlet = clamp(oppLine - 18, 0, 20);
    const side = clamp((b.z * dir) / HALF_W, -1, 1);
    const wing = p.role === 'LW' || p.role === 'RW' || p.role === 'LM' || p.role === 'RM';
    // Wingers stay wide as outlets; the central striker stays central.
    const z = dir * clamp(p.slotDef.z * (wing ? 0.92 : 0.55) + side * 0.12, -0.9, 0.9) * (HALF_W - 5);
    return { x: clamp(dir * outlet, -HALF_L + 4, HALF_L - 4), z: clamp(z, -HALF_W + 3, HALF_W - 3), urgency: 0.72, sprint: false };
  }
  if (info && info.opp) {
    const opp = m.byId.get(info.opp);
    if (opp && !opp.sentOff && Math.hypot(opp.x - p.x, opp.z - p.z) < 19) {
      const gx = m.ownGoalX(p.team);
      const gdx = gx - opp.x, gdz = -opp.z;
      const gd = Math.hypot(gdx, gdz) || 1;
      return {
        x: opp.x + (gdx / gd) * 2.2 + (b.x - opp.x) * 0.03,
        z: opp.z + (gdz / gd) * 2.2,
        urgency: 0.85,
        sprint: false,
      };
    }
  }
  // Shape: block between the ball and our goal, compressed towards the ball side.
  const s = p.slotDef;
  const adv = clamp((b.x * dir) / HALF_L, -1, 1);
  const side = clamp((b.z * dir) / HALF_W, -1, 1);
  let nx = s.x * (tactics === 'Defensive' ? 0.96 : 1) + 0.32 * adv;
  let nz = s.z + 0.16 * side;
  if (p.group === 'def') nz = s.z + 0.08 * side;
  // Back line: drop with the ball but never camp on the halfway line. Keeping
  // the line deep opens the space that makes end-to-end football possible.
  if (p.group === 'def' || p.role === 'CDM') {
    const line = clamp(s.x + 0.25 * adv, -0.92, -0.26);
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

// Small side-step so two team-mates do not share the same target. Pressers and
// cover players are exempt: their job is to get to the ball, not to spread out.
function spreadTarget(m, p, t) {
  let ax = 0, az = 0;
  const min = p.group === 'def' ? 3.4 : 4.6;
  for (const q of m.activePlayers(p.team)) {
    if (q === p || q.gk || q === m.ball.owner) continue;
    const dx = p.x - q.x, dz = p.z - q.z;
    const d = Math.hypot(dx, dz);
    if (d > 0.05 && d < min) {
      const w = (min - d) / min;
      ax += (dx / d) * w;
      az += (dz / d) * w;
    }
  }
  if (Math.abs(ax) < 0.01 && Math.abs(az) < 0.01) return t;
  return { ...t, x: t.x + clamp(ax, -1, 1) * 2.2, z: t.z + clamp(az, -1, 1) * 2.2 };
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
  const mark = m.marks[p.team] && m.marks[p.team][p.id];
  const spaced = mark && (mark.press || mark.cover) ? target : spreadTarget(m, p, target);
  const d = Math.hypot(spaced.x - p.x, spaced.z - p.z);
  const urgency = spaced.urgency != null ? spaced.urgency : (d > 16 ? 1 : 0.78);
  moveTo(m, p, spaced.x, spaced.z, urgency, dt, !!spaced.sprint || d > 22);
  // Defensive actions when close to the ball carrier.
  if (!teamHasBall && owner && owner.team !== p.team && p.cooldown <= 0) {
    const dd = Math.hypot(p.x - owner.x, p.z - owner.z);
    const isPresser = m.marks[p.team] && m.marks[p.team][p.id] && m.marks[p.team][p.id].press;
    if (dd < 1.5 && Math.random() < (isPresser ? 0.036 : 0.015) * m.diff.aggression) m.tryTackle(p, false);
    else if (dd < 3.2 && dd > 1.9 && Math.random() < 0.004 * m.diff.aggression) m.tryTackle(p, true);
  }
  if (!teamHasBall && !owner && dist2(p.x, p.z, b.x, b.z) < 3) {
    m.claimBallFor(p, 1.3);
  }
}

function carryAI(m, p, dt) {
  const b = m.ball;
  const dir = p.dir;
  if (p.pendingKick) return;
  const goalX = dir * HALF_L;
  const distGoal = Math.hypot(goalX - b.x, 0 - b.z);
  const pressure = m.nearestOpponentDist(p);
  const justReceived = m.t - (p.lastTouchT || -9) < 0.4;
  p.decision = (p.decision || 0) - dt;
  if (p.decision <= 0) {
    p.decision = 0.12 + Math.random() * 0.2;
    // Shoot? Long-range attempts are rare; close chances are taken.
    if (distGoal < 40 && Math.abs(b.z) < 25 && p.cooldown <= 0 && !(p.shootLock > 0)) {
      let prob = clamp((40 - distGoal) / 22, 0, 1) * 0.5 * (0.6 + p.attrs.shooting / 100);
      if (distGoal < 18) prob = Math.max(prob, 0.62);
      if (distGoal < 10) prob = Math.max(prob, 0.9);
      if (pressure < 2) prob *= 0.85;
      if (Math.abs(b.z) > 17) prob *= 0.7;
      const aimZ = p.z >= 0 ? -2.7 : 2.7;
      const lane = m.laneOpen(p, goalX, aimZ, p.team);
      if (lane < 0.9) prob *= 0.45;
      prob = clamp(prob, 0, 0.92);
      if (Math.random() < prob) {
        p.shootLock = 1.2;
        const type = distGoal > 14 && Math.random() < 0.12 ? 'finesse' : 'shoot';
        m.humanKick(p, { type, power: 0.6 + Math.random() * 0.35 });
        return;
      }
    }
    // Cross from wide areas when there is a target in the box.
    if (Math.abs(b.z) > 17 && dir * b.x > HALF_L * 0.35 && Math.random() < 0.5) {
      const target = m.crossTarget(p);
      m.kickAt(p, 'cross', target.x, target.z, target.y, {
        hang: 1.35 + Math.random() * 0.25,
        spin: dir * 8,
        momentum: 0.03,
      });
      return;
    }
    // Pass? Carry the ball unless a team-mate is clearly a better option.
    const opt = m.bestPassOption(p);
    const threshold = pressure < 2.4 || justReceived ? 0.02 : 0.22;
    const wantPass = (opt && opt.score > threshold) || Math.random() < 0.12;
    if (opt && opt.mate && wantPass) {
      if (opt.through && Math.random() < 0.45 + m.diff.support * 0.1) {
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
      const short = mates.filter((q) => Math.hypot(q.x - p.x, q.z - p.z) < 28 && m.laneOpen(p, q.x, q.z, p.team) > 2.5);
      const throwOut = Math.random() < 0.3;
      if (short.length && Math.random() < 0.45) {
        m.doPass(p, short[Math.floor(Math.random() * short.length)], { power: 0.7 });
      } else if (throwOut) {
        m.doPass(p, mates.find((q) => Math.abs(q.x - p.x) < 30) || target, { power: 0.8 });
      } else {
        m.kickAt(p, 'goalkick', target.x, target.z + (Math.random() - 0.5) * 8, 0.5, { hang: 2.0 + Math.random() * 0.3, momentum: 0 });
      }
      p.hold = 0;
    }
    return;
  }
  const ballDist = Math.hypot(b.x - p.x, b.z - p.z);
  const inBox = m.inOwnBox(p.team, b.x, b.z);
  // Rush a loose ball in the box.
  if (!owner && inBox && (b.y < 1.2 || ballDist < 8) && ballDist < 17) {
    moveTo(m, p, b.x, b.z, 1, dt, true);
    if (ballDist < 1.35 && b.noTouch <= 0) m.claimBallFor(p, 1.6);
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
      const zAt = clamp(b.z + b.vz * t + (t < 0.55 ? (p.readError || 0) : 0), -PITCH.goalHalf - 0.2, PITCH.goalHalf + 0.2);
      p.diveTarget = zAt;
      if (ballDist < 18) p.anim.dive = Math.max(p.anim.dive, clamp(1.2 - t, 0, 1));
      const gkSpeed = 5.4 + p.attrs.goalkeeping * 0.028;
      p.vx = 0;
      p.vz = clamp((zAt - p.z) * 4.6, -gkSpeed, gkSpeed);
      p.x = lerp(p.x, goalX + dir * (1.4 + clamp(ballDist * 0.05, 0, 2.2)), 1 - Math.exp(-5 * dt));
      p.z = clamp(p.z + p.vz * dt, -PITCH.goalHalf - 0.6, PITCH.goalHalf + 0.6);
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
    m.claimBallFor(p, 1.45);
  }
}

// Best passing option for an AI carrier.
// Where a cross should go: the best-placed team-mate in the box, with the
// far post as the fallback. The aim input can pull it across the box.
Match.prototype.crossTarget = function crossTarget(p, aimZ = 0) {
  const dir = p.dir;
  const b = this.ball;
  const goalX = dir * HALF_L;
  let best = null, bestScore = -Infinity;
  for (const mate of this.activePlayers(p.team)) {
    if (mate === p || mate.gk) continue;
    const depth = mate.x * dir;
    if (depth < HALF_L - 20) continue;
    const score = depth * 0.08 + (mate.role === 'ST' || mate.role === 'CF' ? 6 : 0)
      + (Math.abs(mate.z) < 10 ? 1.5 : 0) - Math.abs(mate.x - b.x) * 0.01;
    if (score > bestScore) { bestScore = score; best = mate; }
  }
  const tx = goalX - dir * (6.5 + Math.random() * 2.5);
  let tz;
  if (best) tz = best.z + (best.vz || 0) * 0.45;
  else tz = Math.sign(b.z || 1) * -6.5;
  tz = clamp(tz + aimZ * 8, -12, 12);
  return { x: tx, z: tz, y: 1.35 };
};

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
    // Look for the space beyond the runner, not only at his feet. A pass into
    // that space turns a marked attacker into a chance.
    const runLane = this.laneOpen(p, mate.x + p.dir * 8, mate.z, p.team);
    const canRun = (mate.group === 'att' || mate.role === 'CAM') && forward > 1 && runLane > 3.0;
    let score = forward * 0.05 + Math.min(openness, 12) * 0.18 - d * 0.014 + (behindLine ? 0.55 : 0) + (canRun ? 0.55 : 0);
    const targetAdv = mate.x * p.dir;
    if (targetAdv > 22) score += 0.2;
    if (targetAdv > 32) score += 0.15;
    if (mate.offside) score -= 8;
    if (openness < 2.4) score -= 2.4;
    if (d > 36) score -= 0.8;
    if (d < 14) score += 0.1;
    if (mate.group === 'att') score += 0.25;
    // A switch to a free wide player beats a crowded middle.
    if (Math.abs(mate.z) > 17 && Math.abs(b.z) < 12 && d > 16) score += 0.25;
    if (score > bestScore) { bestScore = score; best = { mate, score, through: canRun || behindLine || (openness > 4 && forward > 10) }; }
  }
  return best;
};

Match.prototype.laneOpen = function laneOpen(from, tx, tz, team) {
  const dx = tx - from.x, dz = tz - from.z;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 0.01) return 10;
  let min = 30;
  for (const o of this.players) {
    if (o.team === team || o.sentOff || o.gk) continue;
    const t = clamp(((o.x - from.x) * dx + (o.z - from.z) * dz) / lenSq, 0, 1);
    const px = from.x + dx * t, pz = from.z + dz * t;
    const d = Math.hypot(o.x - px, o.z - pz);
    if (d < min) min = d;
  }
  return min;
};

export function createMatch(opts) { return new Match(opts); }
