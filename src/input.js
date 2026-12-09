// ELEVEN — unified keyboard, mouse and touch controls.
// Produces the input packet consumed by the simulation:
//   { mx, mz, sprint, kick: {type, power, ax, az} | null }

import { clamp } from './shared/data.js';

export const DEFAULT_BINDINGS = {
  up: 'KeyW',
  down: 'KeyS',
  left: 'KeyA',
  right: 'KeyD',
  sprint: 'ShiftLeft',
  pass: 'KeyE',
  through: 'KeyR',
  shoot: 'Space',
  powerShot: 'KeyZ',
  finesseShot: 'KeyT',
  chipShot: 'KeyY',
  cross: 'KeyQ',
  lob: 'KeyF',
  tackle: 'KeyX',
  slide: 'KeyC',
  switch: 'KeyV',
  pressure: 'KeyG',
  skill: 'KeyB',
  pause: 'Escape',
};

const STORAGE_KEY = 'eleven.settings.v1';

export function loadSettings() {
  const fallback = {
    bindings: { ...DEFAULT_BINDINGS },
    quality: 'high',
    camera: 'broadcast',
    autoSwitch: true,
    buttonScale: 1,
    userTeam: 'aurelia',
    opponent: 'northgate',
    difficulty: 'Professional',
    duration: 300,
    formation: '4-3-3',
    tactics: 'Balanced',
    name: '',
    serverUrl: '',
  };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const saved = JSON.parse(raw);
    return {
      ...fallback,
      ...saved,
      bindings: { ...fallback.bindings, ...(saved.bindings || {}) },
    };
  } catch {
    return fallback;
  }
}

export function saveSettings(settings) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch { /* private mode */ }
}

export class InputManager {
  constructor(settings) {
    this.settings = settings || loadSettings();
    this.bindings = { ...DEFAULT_BINDINGS, ...(this.settings.bindings || {}) };
    this.keys = new Set();
    this.touchVec = { x: 0, y: 0 };
    this.touchSprint = false;
    this.actions = [];
    this.charge = { active: false, power: 0, type: 'shoot' };
    this.enabled = false;
    this.onPause = null;
    this.onToggleCamera = null;
    this.capture = null;
    this.usedTouch = false;
    this._stickPointer = null;
    this._onKeyDown = this._onKeyDown.bind(this);
    this._onKeyUp = this._onKeyUp.bind(this);
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
  }

  attachTouch({ stick, knob, shootButton, buttons }) {
    this.stickEl = stick;
    this.knobEl = knob;
    if (stick) {
      stick.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.usedTouch = true;
        this._stickPointer = e.pointerId;
        stick.setPointerCapture?.(e.pointerId);
        this._updateStick(e);
      });
      stick.addEventListener('pointermove', (e) => {
        if (this._stickPointer !== e.pointerId) return;
        this._updateStick(e);
      });
      const end = (e) => {
        if (this._stickPointer !== e.pointerId) return;
        this._stickPointer = null;
        this.touchVec = { x: 0, y: 0 };
        if (knob) knob.style.transform = 'translate(-50%, -50%)';
      };
      stick.addEventListener('pointerup', end);
      stick.addEventListener('pointercancel', end);
      stick.addEventListener('lostpointercapture', end);
    }
    for (const el of buttons || []) {
      const action = el.dataset.action;
      if (!action) continue;
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.usedTouch = true;
        el.classList.add('is-down');
        if (action === 'shoot') this.beginCharge('shoot');
        else if (action === 'sprint_skill') {
          el._sprintStart = performance.now();
          this.touchSprint = true;
        } else if (action === 'sprint_tackle') {
          el._sprintStart = performance.now();
          this.touchSprint = true;
        } else if (action === 'pass') this.queue('pass');
        else if (action === 'through') this.queue('through');
        else if (action === 'switch') this.queue('switchPlayer');
        else if (action === 'pressure') this.queue('pressure');
        else if (action === 'tackle') this.queue('tackle');
        else if (action === 'slide') this.queue('slide');
      });
      const up = (ev) => {
        el.classList.remove('is-down');
        if (action === 'shoot') this.releaseCharge();
        else if (action === 'sprint_skill') {
          const held = performance.now() - (el._sprintStart || 0);
          this.touchSprint = false;
          if (held < 200) this.queue('skill');
        } else if (action === 'sprint_tackle') {
          const held = performance.now() - (el._sprintStart || 0);
          this.touchSprint = false;
          if (held < 260) this.queue('tackle');
          else if (held > 650) this.queue('slide');
        }
      };
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
      el.addEventListener('pointerleave', (e) => { if (el.classList.contains('is-down') && e.buttons === 0) up(e); });
    }
    if (shootButton) {
      shootButton.addEventListener('contextmenu', (e) => e.preventDefault());
    }
  }

  _updateStick(e) {
    const rect = this.stickEl.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const radius = rect.width * 0.36;
    let dx = (e.clientX - cx) / radius;
    let dy = (e.clientY - cy) / radius;
    const m = Math.hypot(dx, dy);
    if (m > 1) { dx /= m; dy /= m; }
    this.touchVec = { x: dx, y: dy };
    if (this.knobEl) this.knobEl.style.transform = `translate(calc(-50% + ${dx * radius}px), calc(-50% + ${dy * radius}px))`;
  }

  _onKeyDown(e) {
    if (this.capture) {
      e.preventDefault();
      const cb = this.capture;
      this.capture = null;
      cb(e.code);
      return;
    }
    if (e.code === 'Tab') return;
    if (e.code === this.bindings.pause) {
      e.preventDefault();
      this.onPause?.();
      return;
    }
    if (e.repeat) return;
    this.keys.add(e.code);
    if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
    if (!this.enabled) return;
    if (e.code === this.bindings.shoot) this.beginCharge('shoot');
    else if (e.code === this.bindings.pass) this.queue('pass');
    else if (e.code === this.bindings.through) this.queue('through');
    else if (e.code === this.bindings.cross) this.queue('cross');
    else if (e.code === this.bindings.lob) this.queue('lob');
    else if (e.code === this.bindings.powerShot) this.queue('power', 1);
    else if (e.code === this.bindings.finesseShot) this.queue('finesse', 0.8);
    else if (e.code === this.bindings.chipShot) this.queue('chip', 0.75);
    else if (e.code === this.bindings.tackle) this.queue('tackle');
    else if (e.code === this.bindings.slide) this.queue('slide');
    else if (e.code === this.bindings.switch) this.queue('switchPlayer');
    else if (e.code === this.bindings.pressure) this.queue('pressure');
    else if (e.code === this.bindings.skill) this.queue('skill');
  }

  _onKeyUp(e) {
    this.keys.delete(e.code);
    if (!this.enabled) return;
    if (e.code === this.bindings.shoot) this.releaseCharge();
  }

  beginCharge(type = 'shoot') {
    if (this.charge.active) return;
    this.charge = { active: true, power: 0, type };
  }

  releaseCharge() {
    if (!this.charge.active) return;
    const power = clamp(0.42 + this.charge.power * 1.6, 0.42, 1);
    this.charge.active = false;
    this.charge.power = 0;
    this.queue(this.charge.type || 'shoot', power);
  }

  queue(type, power = 0.8) {
    const move = this.moveVector();
    if (this.actions.length > 2) this.actions.shift();
    this.actions.push({ type, power, ax: move.x, az: move.z });
  }

  moveVector() {
    let x = 0, z = 0;
    if (this.keys.has(this.bindings.left)) x -= 1;
    if (this.keys.has(this.bindings.right)) x += 1;
    if (this.keys.has(this.bindings.up)) z -= 1;
    if (this.keys.has(this.bindings.down)) z += 1;
    x += this.touchVec.x;
    z += this.touchVec.y;
    const m = Math.hypot(x, z);
    if (m > 1) { x /= m; z /= m; }
    return { x, z };
  }

  isSprint() {
    return !!(this.keys.has(this.bindings.sprint) || this.touchSprint);
  }

  update(dt) {
    if (this.charge.active) {
      this.charge.power = Math.min(1, this.charge.power + dt * 1.15);
      if (this.charge.power >= 1) this.releaseCharge();
    }
  }

  consume() {
    const move = this.moveVector();
    const kick = this.actions.shift() || null;
    return { mx: move.x, mz: move.z, sprint: this.isSprint(), kick };
  }

  reset() {
    this.keys.clear();
    this.actions = [];
    this.charge.active = false;
    this.charge.power = 0;
    this.touchSprint = false;
    this.touchVec = { x: 0, y: 0 };
  }

  setBindings(bindings) {
    this.bindings = { ...this.bindings, ...bindings };
    this.settings.bindings = { ...this.bindings };
    saveSettings(this.settings);
  }

  captureNextKey(cb) { this.capture = cb; }

  destroy() {
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
  }
}

export function prettyKey(code) {
  if (!code) return '—';
  return code
    .replace('Key', '')
    .replace('Digit', '')
    .replace('Arrow', '')
    .replace('ShiftLeft', 'SHIFT')
    .replace('ShiftRight', 'RSHIFT')
    .replace('Space', 'SPACE')
    .replace('ControlLeft', 'CTRL')
    .replace('ControlRight', 'CTRL')
    .toUpperCase();
}
