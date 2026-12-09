// ELEVEN — match sessions (single player + practice) and the online session.

import { Match, fixedSteps } from './shared/sim.js';
import { teamById, FORMATIONS, STEP } from './shared/data.js';

const $ = (sel) => document.querySelector(sel);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function stSlot(formation) {
  const slots = FORMATIONS[formation] || FORMATIONS['4-3-3'];
  const i = slots.findIndex((s) => s.role === 'ST' || s.role === 'CF');
  return i >= 0 ? i : 9;
}

function possessionPct(stats) {
  const total = (stats.possession?.[0] || 0) + (stats.possession?.[1] || 0);
  if (!total) return [50, 50];
  const a = Math.round((stats.possession[0] / total) * 100);
  return [a, 100 - a];
}

export class MatchSession {
  constructor({ ui, input, world, settings, onExit }) {
    this.ui = ui;
    this.input = input;
    this.world = world;
    this.settings = settings;
    this.onExit = onExit;
    this.mode = 'single';
    this.paused = false;
    this.active = false;
    this.ended = false;
    this.hudT = 0;
    this.autoSwitchT = 0;
    this.prevOwnerTeam = null;
    this.halfShown = false;
    this.fullShown = false;
    this.cameraMode = settings.camera || 'broadcast';
    this.practice = null;
    this.drillResetAt = 0;
    this.drillCount = 0;
    this.drillAttempts = 0;
  }

  /* =============================================================== single */
  start(config) {
    this.mode = 'single';
    this.config = config;
    const teamA = teamById(config.userTeam);
    const teamB = teamById(config.opponent);
    this.teamA = teamA;
    this.teamB = teamB;
    this.match = new Match({
      teamA: teamA.id,
      teamB: teamB.id,
      formationA: config.formation || teamA.formation,
      formationB: teamB.formation,
      tacticsA: config.tactics || 'Balanced',
      difficulty: config.difficulty || 'Professional',
      durationReal: config.duration || 300,
      humans: [{ id: 'you', team: 0, slot: stSlot(config.formation || teamA.formation), name: this.settings.name || 'YOU' }],
      localId: 'you',
    });
    this.controlled = this.match.controlled('you');
    this.paused = false;
    this.ended = false;
    this.active = true;
    this.halfShown = false;
    this.fullShown = false;
    this.ui.setHudMeta({ home: teamA, away: teamB, online: false });
    this.ui.showHUD();
    this.ui.showScreen('match');
    this.ui.hideBreak();
    this.ui.hidePause();
    this.ui.setOnlineStatus('', 'SOLO');
    this.world.setCameraMode(this.cameraMode);
    this.world.kickoffFx();
    this.ui.feed(`${teamA.name} vs ${teamB.name} — kick off`, '');
    this.ui.setHints('WASD MOVE · SHIFT SPRINT · E PASS · R THROUGH · Q CROSS · SPACE SHOOT · Z POWER · T FINESSE · Y CHIP · V SWITCH · C SLIDE · ESC PAUSE');
    this.input.enabled = true;
    this.ui.on.pause = () => this.togglePause();
    this.ui.on.camera = () => this.toggleCamera();
    this.ui.on.resume = () => this.resume();
    this.ui.on.quit = () => this.exit();
    this.ui.on.matchSettings = () => { this.resume(); this.ui.toast('Settings are available from the main menu.'); };
    this.ui.on.resultRematch = () => { this.restart(); };
    this.ui.on.resultExit = () => this.exit();
    this.ui.on.resetBindings = () => {};
  }

  restart() {
    if (this.mode === 'practice') { this.startPractice(this.drill); return; }
    this.ui.hideHUD();
    this.start(this.config);
  }

  exit() {
    this.active = false;
    this.ended = true;
    this.paused = false;
    this.input.enabled = false;
    this.input.reset();
    this.ui.hideHUD();
    this.ui.hideBreak();
    this.ui.hidePause();
    if (this.practice) { $('#ticker')?.classList.add('hidden'); }
    this.practice = null;
    this.match = null;
    this.onExit?.();
  }

  togglePause() {
    if (!this.active || this.ended) return;
    if (this.mode === 'online') return;
    if (this.paused) this.resume();
    else this.pause();
  }

  pause() {
    if (this.mode === 'online' || this.ended) return;
    this.paused = true;
    this.input.enabled = false;
    this.input.reset();
    const m = this.match;
    this.ui.showPause(m ? m.score : [0, 0], m ? m.clock : 0, m ? m.half : 1);
  }

  resume() {
    if (this.ended) return;
    this.paused = false;
    this.input.enabled = true;
    this.ui.hidePause();
    this.ui.hideBreak();
  }

  toggleCamera() {
    this.cameraMode = this.cameraMode === 'broadcast' ? 'follow' : 'broadcast';
    this.world.setCameraMode(this.cameraMode);
    this.ui.toast(`Camera: ${this.cameraMode === 'broadcast' ? 'Broadcast' : 'Closer follow'}`);
  }

  /* ============================================================== practice */
  startPractice(kind) {
    this.mode = 'practice';
    this.drill = kind;
    const teamA = teamById(this.settings.userTeam || 'aurelia');
    const teamB = teamById(this.settings.opponent || 'northgate');
    this.teamA = teamA;
    this.teamB = teamB;
    this.match = new Match({
      teamA: teamA.id,
      teamB: teamB.id,
      formationA: '4-3-3',
      formationB: '4-3-3',
      difficulty: 'Professional',
      durationReal: 7200,
      humans: [{ id: 'you', team: 0, slot: stSlot('4-3-3'), name: this.settings.name || 'YOU' }],
      localId: 'you',
    });
    this.controlled = this.match.controlled('you');
    this.paused = false;
    this.ended = false;
    this.active = true;
    this.halfShown = true;
    this.fullShown = true;
    this.drillCount = 0;
    this.drillAttempts = 0;
    this.drillResetAt = 0;
    this.ui.setHudMeta({ home: teamA, away: teamB, online: false });
    this.ui.showHUD();
    this.ui.showScreen('match');
    this.ui.hideBreak();
    this.ui.hidePause();
    this.world.setCameraMode('broadcast');
    this.world.kickoffFx();
    this.input.enabled = true;
    this.ui.on.pause = () => this.togglePause();
    this.ui.on.camera = () => this.toggleCamera();
    this.ui.on.resume = () => this.resume();
    this.ui.on.quit = () => this.exit();
    this.ui.on.matchSettings = () => { this.resume(); this.ui.toast('Practice reset.'); };
    this.ui.on.resultRematch = () => this.startPractice(kind);
    this.ui.on.resultExit = () => this.exit();
    this.setupDrill(kind);
  }

  setupDrill(kind) {
    const m = this.match;
    this.drill = kind;
    this.drillCount = 0;
    this.drillAttempts = 0;
    this.drillResetAt = 0;
    this.drillState = { lastShot: 0, nextShot: 0, lastPass: 0 };
    // Put every player back on the pitch, then trim for the drill.
    m.players.forEach((p) => { p.sentOff = false; p.anim = { kick: 0, tackle: 0, slide: 0, dive: 0, celebrate: 0, jump: 0 }; });
    const you = this.controlled || m.controlled('you');
    this.controlled = you;
    const gkA = m.players.find((p) => p.team === 0 && p.gk);
    const gkB = m.players.find((p) => p.team === 1 && p.gk);
    if (!you) return;

    const bench = (keep) => {
      for (const p of m.players) if (!keep.includes(p)) p.sentOff = true;
    };

    const placeBallOwner = (owner, x, z) => {
      const b = m.ball;
      b.x = x; b.z = z; b.y = 0.11; b.vx = 0; b.vz = 0; b.vy = 0; b.spin = 0;
      b.owner = owner; b.lastTouch = owner; b.lastTeam = owner.team; b.noTouch = 0; b.kickerLock = 0; b.intended = null;
      owner.x = x - Math.cos(owner.facing) * 0.6;
      owner.z = z - Math.sin(owner.facing) * 0.6;
      owner.vx = 0; owner.vz = 0;
      m.phase = 'play'; m.phaseT = 0; m.restart = null; m.offside = null; m.clock = 0;
    };

    if (kind === 'shooting' || kind === 'penalties' || kind === 'freekicks') {
      const keeper = gkB;
      const targets = kind === 'freekicks' ? m.players.filter((p) => p.team === 1 && p.group === 'def' && !p.gk).slice(0, 3) : [];
      const extras = m.players.filter((p) => p.team === 0 && p !== you && p.role === 'CM').slice(0, 1);
      bench([you, keeper, ...targets, ...extras]);
      you.x = 34; you.z = 0; you.facing = 0;
      keeper.x = 50.2; keeper.z = 0; keeper.facing = Math.PI;
      if (kind === 'shooting') {
        placeBallOwner(you, 35, 0);
        this.drillText = 'SHOOTING · beat the keeper from the edge of the box';
      } else if (kind === 'penalties') {
        you.x = 39.6; you.z = 0;
        m.ball.x = 41.5; m.ball.z = 0; m.ball.y = 0.11; m.ball.owner = null;
        m.ball.lastTeam = 0; m.ball.noTouch = 0;
        m.phase = 'penalty'; m.phaseT = 30;
        m.restart = { type: 'penalty', team: 0, x: 41.5, z: 0, taker: you };
        this.drillText = 'PENALTIES · pick your spot, hold shoot for power';
      } else {
        you.x = 25.5; you.z = 0; you.facing = 0;
        targets.forEach((p, i) => { p.x = 31.5; p.z = -3 + i * 3; p.facing = Math.PI; p.sentOff = false; });
        m.ball.x = 30; m.ball.z = 0; m.ball.y = 0.11; m.ball.vx = 0; m.ball.vz = 0; m.ball.owner = null; m.ball.lastTeam = 0;
        m.phase = 'freekick'; m.phaseT = 30;
        m.restart = { type: 'freekick', team: 0, x: 30, z: 0, taker: you };
        this.drillText = 'FREE KICKS · finesse over the wall';
      }
    } else if (kind === 'goalkeeper') {
      const shooters = m.players.filter((p) => p.team === 1 && p.group === 'att').slice(0, 2);
      bench([gkA, gkB, ...shooters]);
      m.setLocalPlayer('you', gkA.id);
      this.controlled = m.controlled('you');
      this.controlled.x = -49.4; this.controlled.z = 0; this.controlled.facing = Math.PI;
      const shooter = shooters[0];
      shooter.x = -32; shooter.z = 2; shooter.facing = Math.PI;
      placeBallOwner(shooter, -33.5, 2);
      this.drillState.nextShot = 1.4;
      this.drillText = 'GOALKEEPER · move across your line, shots incoming';
    } else if (kind === 'passing') {
      bench(m.players.filter((p) => p.team === 0 || p.team === 1).slice(0, 22)); // keep all (full drill)
      m.players.forEach((p) => { p.sentOff = false; });
      this.drillState.lastPass = m.stats.passes[0];
      this.drillText = 'PASSING · complete 20 passes with your team';
    } else {
      // Dribbling: three defenders, carry it into the final third.
      const defenders = m.players.filter((p) => p.team === 1 && p.group === 'def' && !p.gk).slice(0, 3);
      const mates = m.players.filter((p) => p.team === 0 && p !== you && p.group === 'mid').slice(0, 2);
      bench([you, gkA, gkB, ...defenders, ...mates]);
      placeBallOwner(you, 0, 0);
      this.controlled.facing = 0;
      defenders.forEach((p, i) => { p.x = 14 + i * 4; p.z = -9 + i * 9; p.facing = Math.PI; });
      this.drillText = 'DRIBBLING · beat the defenders into the final third';
    }

    if (kind !== 'penalties' && kind !== 'freekicks') {
      m.kickoffTaker = you;
      m.ball.owner = kind === 'goalkeeper' ? m.ball.owner : you;
    }
    this.practice = { kind };
    this.ui.feed(this.drillText, '');
    this.updatePracticeStatus();
  }

  updatePracticeStatus() {
    let text = this.drillText || '';
    if (this.drill === 'shooting') text = `SHOOTING · ${this.drillCount} GOALS / ${this.drillAttempts} SHOTS`;
    else if (this.drill === 'penalties') text = `PENALTIES · ${this.drillCount} SCORED / ${this.drillAttempts} TAKEN`;
    else if (this.drill === 'freekicks') text = `FREE KICKS · ${this.drillCount} SCORED / ${this.drillAttempts} TAKEN`;
    else if (this.drill === 'goalkeeper') text = `GOALKEEPER · ${this.drillCount} SAVES`;
    else if (this.drill === 'passing') text = `PASSING · ${this.drillCount}/20 COMPLETED`;
    else if (this.drill === 'dribbling') text = `DRIBBLING · ${this.drillCount}/5 TARGETS`;
    const bar = $('#ticker');
    if (bar) {
      bar.classList.remove('hidden');
      bar.innerHTML = `<span style="animation:none;margin:0 auto;color:var(--volt);font-weight:600;">${text}</span>`;
    }
  }

  /* ================================================================ update */
  update(dt) {
    if (!this.active || !this.match) return;
    const delta = clamp(dt || 0.016, 0.001, 0.05);
    if (!this.paused && !this.ended) {
      this.stepInput(delta);
      fixedSteps(this.match, delta, 5);
      this.maybeAutoSwitch();
      this.handleEvents();
      this.handlePhases();
      if (this.mode === 'practice') this.stepDrill(delta);
      this.match.clock = this.mode === 'practice' ? 0 : this.match.clock;
    }
    const view = this.buildView(delta);
    this.world.setView(view, delta);
    this.hudT += delta;
    if (this.hudT > 0.1) {
      this.hudT = 0;
      this.updateHud();
    }
    if (this.mode === 'practice') this.updatePracticeStatus();
  }

  stepInput(dt) {
    this.input.update(dt);
    const owner = this.match.ball.owner;
    const ownerTeam = owner ? owner.team : -1;
    const defending = ownerTeam === 1 || (ownerTeam === -1 && this.match.ball.x > 0);
    this.ui.setControlMode(defending);

    const packet = this.input.consume();
    if (!packet) return;
    if (packet.kick && packet.kick.type === 'switchPlayer') {
      packet.kick = null;
      this.switchPlayer();
    }
    this.match.setInput('you', packet);
  }

  // Context-aware automatic switching: a challenger when defending, the
  // intended receiver after a pass, and the closest player to a loose ball.
  // The simulation decides when a switch is clearly better, so this cannot
  // flip between players every frame.
  maybeAutoSwitch() {
    if (!this.settings.autoSwitch || this.mode === 'practice') return;
    const m = this.match;
    if (m.phase !== 'play' || m.t < (this.autoSwitchLock || 0)) return;
    const target = m.autoSwitchTarget('you');
    if (!target || target === this.controlled) return;
    m.setLocalPlayer('you', target.id);
    this.controlled = target;
    this.autoSwitchLock = m.t + 0.9;
    this.hudT = 1;
  }

  switchPlayer() {
    if (this.mode === 'online') return;
    const p = this.match.switchControlled('you');
    if (p) {
      this.controlled = p;
      // Give the user time on the new player before an automatic switch.
      this.autoSwitchLock = this.match.t + 1.5;
      this.ui.feed(`Switched to ${p.name} · ${p.role}`, '');
      this.hudT = 1;
    }
  }

  handleEvents() {
    for (const e of this.match.drainEvents()) {
      switch (e.type) {
        case 'goal': {
          const team = e.team === 1 ? this.teamB : this.teamA;
          this.ui.goalFlash(team.name, team.colors.primary);
          this.world.goalFx(e.team);
          this.ui.feed(e.message || 'GOAL!', 'goal');
          if (this.mode === 'practice' && e.team === 0 && ['shooting', 'penalties', 'freekicks'].includes(this.drill)) {
            this.drillCount++;
            this.drillResetAt = this.match.t + 2.2;
          }
          break;
        }
        case 'save':
          if (this.mode === 'practice' && this.drill === 'goalkeeper') this.drillCount++;
          this.ui.feed(e.message || 'Save!', '');
          break;
        case 'shot':
          if (this.mode === 'practice' && ['shooting', 'penalties', 'freekicks'].includes(this.drill)) {
            this.drillAttempts++;
            this.drillState.lastShot = this.match.t;
          }
          if (this.mode !== 'practice') this.ui.feed(e.message || 'Shot!', '');
          break;
        case 'yellow': this.ui.feed(e.message || 'Yellow card', 'card'); break;
        case 'red': this.ui.feed(e.message || 'Red card', 'red'); break;
        case 'foul': this.ui.feed(e.message || 'Foul', ''); break;
        case 'offside': this.ui.feed(e.message || 'Offside', ''); break;
        case 'penalty': this.ui.feed(e.message || 'Penalty!', 'card'); break;
        case 'corner': this.ui.feed(e.message || 'Corner', ''); break;
        case 'goal_kick': break;
        case 'whistle':
          this.ui.feed(e.message || '', '');
          break;
        case 'kickoff':
          this.world.kickoffFx();
          break;
        case 'post': this.ui.feed(e.message || 'Off the woodwork!', 'card'); break;
        case 'leave': this.ui.feed(e.message || '', ''); break;
        default: break;
      }
    }
  }

  handlePhases() {
    const m = this.match;
    if (this.mode === 'practice') return;
    if (m.phase === 'halftime' && !this.halfShown) {
      this.halfShown = true;
      const poss = possessionPct(m.stats);
      this.ui.showBreak({
        kind: 'halftime',
        homeName: this.teamA.name,
        awayName: this.teamB.name,
        score: m.score,
        poss,
        stats: m.stats,
        actions: [{ key: 'second', label: 'SECOND HALF', primary: true, run: () => { m.resume(); this.ui.hideBreak(); this.world.kickoffFx(); this.input.enabled = true; } }],
      });
      this.input.enabled = false;
    }
    if (m.phase === 'fulltime' && !this.fullShown) {
      this.fullShown = true;
      this.active = false;
      this.ended = true;
      this.input.enabled = false;
      const poss = possessionPct(m.stats);
      this.world.setCameraMode('orbit');
      this.ui.showResult({
        teamA: this.teamA.id,
        teamB: this.teamB.id,
        score: m.score,
        poss,
        stats: m.stats,
        label: 'FULL TIME · SINGLE PLAYER',
        rematchLabel: 'PLAY AGAIN',
      });
      this.world.resetFx();
    }
  }

  stepDrill(dt) {
    const m = this.match;
    const now = m.t;
    const shotDrill = this.drill === 'shooting' || this.drill === 'penalties' || this.drill === 'freekicks';
    if (shotDrill && !this.drillResetAt && this.drillAttempts > 0) {
      const dead = m.phase === 'goal' || m.phase === 'goalkick' || m.phase === 'corner' || m.phase === 'penalty'
        || (m.phase === 'play' && !m.ball.owner && Math.hypot(m.ball.vx, m.ball.vz) < 0.8)
        || (m.ball.owner && m.ball.owner.gk);
      if (dead) this.drillResetAt = now + 1.2;
    }
    if (this.drill === 'shooting' && !this.drillResetAt && this.drillAttempts > 0 && now - this.drillState.lastShot > 4.2) {
      this.drillResetAt = now + 0.8;
    }
    if (this.drillResetAt && now > this.drillResetAt) {
      this.drillResetAt = 0;
      this.setupDrill(this.drill);
    }
    if (this.drill === 'goalkeeper') {
      this.drillState.nextShot = (this.drillState.nextShot || 0) - dt;
      const shooter = m.players.find((p) => p.team === 1 && !p.sentOff && !p.gk && p.group === 'att' && p.id !== this.controlled?.id);
      if (shooter) {
        const gk = this.controlled;
        if (this.drillState.nextShot <= 0) {
          if (m.ball.owner === shooter) {
            this.drillState.nextShot = 3.2;
            m.humanKick(shooter, { type: 'shoot', power: 0.85 });
          } else {
            // Return the ball to the shooter for the next attempt.
            m.ball.owner = shooter;
            m.ball.vx = 0; m.ball.vz = 0; m.ball.vy = 0; m.ball.y = 0.11;
            m.ball.x = shooter.x + 0.4; m.ball.z = shooter.z;
            m.ball.noTouch = 0; m.ball.kickerLock = 0;
            shooter.x = -32 - Math.random() * 4; shooter.z = (Math.random() - 0.5) * 10; shooter.facing = Math.PI;
            gk.x = -49.4; gk.z = 0;
            m.phase = 'play'; m.phaseT = 0;
            this.drillState.nextShot = 1.1;
          }
        }
      }
    }
    if (this.drill === 'passing') {
      const passes = m.stats.passes[0];
      if (passes !== this.drillState.lastPass) {
        this.drillState.lastPass = passes;
        this.drillCount = Math.min(20, this.drillCount + 1);
        if (this.drillCount >= 20 && !this.drillResetAt) {
          this.ui.toast('Drill complete — 20 passes. Resetting.', '');
          this.drillResetAt = now + 1.5;
        }
      }
    }
    if (this.drill === 'dribbling') {
      const me = this.controlled;
      if (me && m.ball.owner === me && me.x > 22 && !this.drillResetAt) {
        this.drillCount++;
        this.ui.toast('Zone reached!', '');
        this.drillResetAt = now + 1.2;
        if (this.drillCount >= 5) {
          this.ui.toast('Drill complete — five carries.', '');
        }
      }
    }
  }

  buildView(dt) {
    const m = this.match;
    const online = this.mode === 'online';
    const players = [];
    for (const p of m.players) {
      if (p.sentOff) continue;
      players.push({
        id: p.id,
        team: p.team,
        x: p.x,
        z: p.z,
        y: p.anim.jump > 0 ? 0.35 : 0,
        facing: p.facing,
        speed: p.speed || 0,
        kick: p.anim.kick,
        touch: p.anim.touch || 0,
        touchFoot: p.anim.touchFoot || 0,
        plant: p.anim.plant || 0,
        lean: p.lean || 0,
        lateral: p.lateral || 0,
        motion: p.motion || 'stand',
        tackle: Math.max(p.anim.tackle, p.anim.slide),
        dive: p.anim.dive,
        celebrate: p.anim.celebrate,
        isHuman: !!p.humanId,
        isControlled: p === this.controlled,
        kit: p.kit,
      });
    }
    return {
      players,
      ball: { x: m.ball.x, y: m.ball.y, z: m.ball.z, vx: m.ball.vx, vy: m.ball.vy, vz: m.ball.vz, spin: m.ball.spin, topSpin: m.ball.topSpin || 0 },
      phase: m.phase,
      score: m.score,
      clock: m.clock,
    };
  }

  updateHud() {
    const m = this.match;
    const me = this.controlled || m.controlled('you');
    const owner = m.ball.owner;
    this.ui.updateHud({
      clock: m.clock,
      half: m.half,
      score: m.score,
      stamina: me ? me.stamina : 100,
      player: me ? { id: me.id, name: me.humanName || me.name, number: me.number, role: me.role } : null,
      charge: this.input.charge.active ? this.input.charge.power : 0,
      defending: owner ? owner.team === 1 : false,
    });
    if (me && me.sentOff) this.ui.hideHUD();
  }
}

/* ==================================================================== online */
export class OnlineSession {
  constructor({ ui, input, world, net, settings, onExit }) {
    this.ui = ui;
    this.input = input;
    this.world = world;
    this.net = net;
    this.settings = settings;
    this.onExit = onExit;
    this.active = false;
    this.paused = false;
    this.hudT = 0;
    this.cameraMode = settings.camera || 'broadcast';
  }

  start(started) {
    const config = started.config || {};
    this.config = config;
    this.teamA = teamById(config.teamA);
    this.teamB = teamById(config.teamB);
    this.active = true;
    this.ended = false;
    this.ui.setHudMeta({ home: this.teamA, away: this.teamB, online: true });
    this.ui.setHints('WASD MOVE · SHIFT SPRINT · E PASS · R THROUGH · SPACE SHOOT · X TACKLE · V SWITCH · ONLINE: ONE PLAYER');
    this.ui.showHUD();
    this.ui.showScreen('match');
    this.ui.hideBreak();
    this.ui.hidePause();
    this.world.setCameraMode(this.cameraMode);
    this.world.kickoffFx();
    this.input.enabled = true;
    this.ui.on.pause = () => this.ui.toast('Online matches cannot be paused.');
    this.ui.on.camera = () => {
      this.cameraMode = this.cameraMode === 'broadcast' ? 'follow' : 'broadcast';
      this.world.setCameraMode(this.cameraMode);
    };
    this.ui.on.quit = () => this.exit();
    this.ui.on.resultExit = () => this.exit();
    this.me = this.net.me;
    this.ui.feed('Online match — 3 humans per side maximum. AI fills the rest.', '');
  }

  update(dt) {
    if (!this.active) return;
    const delta = Math.min(dt, 0.05);
    this.input.update(delta);
    const packet = this.input.consume();
    if (packet.kick && packet.kick.type === 'switchPlayer') { packet.kick = null; this.ui.toast('Online: you control one player only.'); }
    this.net.sendInput(packet);
    const view = this.net.update(delta, packet);
    if (view) {
      this.world.setView(view, delta);
      this.hudT += delta;
      if (this.hudT > 0.1) {
        this.hudT = 0;
        const me = this.net.roster?.[this.net.localIndex];
        const state = this.net.states?.[this.net.localIndex];
        const defending = view.players.find((p) => p.isControlled) ? view.players.find((p) => p.team !== view.players.find((p) => p.isControlled)?.team) : null;
        const controlled = view.players.find((p) => p.isControlled);
        this.ui.updateHud({
          clock: view.clock,
          half: view.clock > 2700 ? 2 : 1,
          score: view.score,
          stamina: 100,
          player: controlled ? { id: controlled.id, name: controlled.kit?.name || me?.name || 'YOU', number: controlled.kit?.number || me?.number, role: me?.role || '' } : null,
          charge: this.input.charge.active ? this.input.charge.power : 0,
          ping: this.net.rtt,
          defending: !!(controlled && this.net.ballOwnerTeam != null && this.net.ballOwnerTeam !== controlled.team),
        });
      }
    }
  }

  handleEvent(events) {
    for (const e of events || []) {
      if (e.type === 'goal') {
        const team = e.team === 1 ? this.teamB : this.teamA;
        this.ui.goalFlash(team.name, team.colors.primary);
        this.world.goalFx(e.team);
        this.ui.feed(e.message || 'GOAL!', 'goal');
      } else if (e.message) {
        this.ui.feed(e.message, e.type === 'red' || e.type === 'yellow' ? 'card' : e.type === 'save' || e.type === 'post' ? 'card' : '');
      }
    }
  }

  onSnapshotEnd() {}

  exit() {
    this.active = false;
    this.input.enabled = false;
    this.input.reset();
    this.net.leave();
    this.ui.hideHUD();
    this.onExit?.();
  }
}
