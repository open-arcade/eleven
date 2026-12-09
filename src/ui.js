// ELEVEN — interface controller. Owns every DOM screen except the 3D canvas.

import {
  TEAMS, FORMATIONS, FORMATION_NAMES, TACTICS, DIFFICULTY, teamById,
} from './shared/data.js';
import { prettyKey } from './input.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function hexRgb(hex) {
  const h = String(hex || '#ffffff').replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
}
function readable(hex) {
  const [r, g, b] = hexRgb(hex).split(',').map(Number);
  return (r * 0.299 + g * 0.587 + b * 0.114) > 150 ? '#0a0f04' : '#ffffff';
}
export function formatClock(clock, half) {
  const c = Number(clock) || 0;
  if (half === 1 && c > 2700) return `45+${Math.max(1, Math.ceil((c - 2700) / 60))}'`;
  if (half === 2 && c > 5400) return `90+${Math.max(1, Math.ceil((c - 5400) / 60))}'`;
  return `${Math.min(90, Math.floor(c / 60))}'`;
}
const BINDING_LABELS = {
  up: 'MOVE UP', down: 'MOVE DOWN', left: 'MOVE LEFT', right: 'MOVE RIGHT', sprint: 'SPRINT',
  pass: 'SHORT PASS', through: 'THROUGH BALL', shoot: 'SHOOT', powerShot: 'POWER SHOT',
  finesseShot: 'FINESSE SHOT', chipShot: 'CHIP SHOT', cross: 'CROSS', lob: 'LOB PASS',
  tackle: 'TACKLE', slide: 'SLIDE', switch: 'SWITCH PLAYER', pressure: 'SECOND DEFENDER',
  skill: 'SKILL MOVE', pause: 'PAUSE',
};

export class UI {
  constructor(settings) {
    this.settings = settings;
    this.on = {};
    this.el = {
      screens: $$('.screen'),
      menu: $('#screen-menu'),
      setup: $('#screen-setup'),
      online: $('#screen-online'),
      lobby: $('#screen-lobby'),
      practice: $('#screen-practice'),
      settings: $('#screen-settings'),
      result: $('#screen-result'),
      hud: $('#hud'),
      feed: $('#hud-feed'),
      toast: $('#toasts'),
      goal: $('#goal-flash'),
      pause: $('#overlay-pause'),
      break: $('#overlay-break'),
      breakCard: $('#break-card'),
      loading: $('#overlay-loading'),
      loadMsg: $('#load-msg'),
      teamA: $('#team-a-col'),
      teamB: $('#team-b-col'),
      rooms: $('#rooms-list'),
      lobbyRoot: $('#lobby-root'),
      resultBody: $('#result-body'),
    };
    this.meta = null;
    this.hudCache = {};
    this.screen = 'menu';
    this.pendingBreak = null;
    this._bindStatic();
  }

  /* ---------------------------------------------------------------- static bindings */
  _bindStatic() {
    $$('[data-go]').forEach((b) => b.addEventListener('click', () => this.on.nav?.(b.dataset.go)));
    $$('[data-back]').forEach((b) => b.addEventListener('click', () => this.on.nav?.(b.dataset.back)));
    $$('[data-practice]').forEach((b) => b.addEventListener('click', () => this.on.practice?.(b.dataset.practice)));

    $('#btn-start-single')?.addEventListener('click', () => this.on.startSingle?.(this.readSetup()));
    $$('#team-a-col, #team-b-col').forEach((col) => col.addEventListener('click', (e) => {
      const card = e.target.closest('[data-team]');
      if (!card) return;
      const side = col.id === 'team-a-col' ? 0 : 1;
      this.on.pickTeam?.(side, card.dataset.team);
    }));

    $('#opt-difficulty')?.addEventListener('change', () => this.on.setupChanged?.(this.readSetup()));
    $('#opt-duration')?.addEventListener('change', () => this.on.setupChanged?.(this.readSetup()));
    $('#opt-formation')?.addEventListener('change', () => { this.renderSetup(this.settings); this.on.setupChanged?.(this.readSetup()); });
    $('#opt-tactics')?.addEventListener('change', () => this.on.setupChanged?.(this.readSetup()));

    $('#btn-online-connect')?.addEventListener('click', () => {
      const name = $('#online-name').value.trim() || this.settings.name || 'PLAYER';
      const server = $('#server-url').value.trim();
      this.settings.name = name;
      this.settings.serverUrl = server;
      this.on.settings?.(this.settings);
      this.on.connect?.(name, server);
    });
    $('#btn-create-public')?.addEventListener('click', () => this.on.createRoom?.(true));
    $('#btn-create-private')?.addEventListener('click', () => this.on.createRoom?.(false));
    $('#btn-join-code')?.addEventListener('click', () => {
      const code = $('#join-code').value.trim().toUpperCase();
      if (code) this.on.joinRoom?.(code);
    });
    $('#join-code')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btn-join-code').click(); });
    $('#btn-refresh-rooms')?.addEventListener('click', () => this.on.refreshRooms?.());
    this.el.rooms.addEventListener('click', (e) => {
      const row = e.target.closest('[data-code]');
      if (row) this.on.joinRoom?.(row.dataset.code);
    });

    const lobby = this.el.lobbyRoot;
    lobby.addEventListener('click', (e) => {
      const join = e.target.closest('[data-join-side]');
      if (join) { this.on.lobbySide?.(Number(join.dataset.joinSide)); return; }
      const leaveSlot = e.target.closest('[data-leave-slot]');
      if (leaveSlot) { this.on.lobbyLeave?.(); return; }
      if (e.target.closest('[data-lobby-leave]')) { this.on.lobbyLeave?.(); return; }
      if (e.target.closest('[data-ready]')) { this.on.lobbyReady?.(); return; }
      if (e.target.closest('[data-start]')) { this.on.lobbyStart?.(); return; }
      if (e.target.closest('[data-copy-code]')) {
        const code = this.showingRoom?.code;
        if (code) navigator.clipboard?.writeText(code).then(() => this.toast(`Room code ${code} copied`)).catch(() => {});
      }
    });
    lobby.addEventListener('change', (e) => {
      const pos = e.target.closest('[data-my-position]');
      if (pos) { this.on.lobbyPosition?.(pos.value); return; }
      if (e.target.closest('[data-host-setting]')) {
        const s = {};
        $$('[data-host-setting]', lobby).forEach((f) => { s[f.dataset.hostSetting] = f.value; });
        this.on.lobbySettings?.(s);
      }
    });
    lobby.addEventListener('submit', (e) => {
      const form = e.target.closest('#lobby-chat-form');
      if (!form) return;
      e.preventDefault();
      const input = $('#lobby-chat-input', form);
      const text = input.value.trim();
      if (text) { this.on.chat?.(text); input.value = ''; }
    });

    $('#btn-pause')?.addEventListener('click', () => this.on.pause?.());
    $('#btn-camera')?.addEventListener('click', () => this.on.camera?.());
    $('#btn-resume')?.addEventListener('click', () => this.on.resume?.());
    $('#btn-quit')?.addEventListener('click', () => this.on.quit?.());
    $('#btn-match-settings')?.addEventListener('click', () => this.on.matchSettings?.());

    $('#btn-fullscreen')?.addEventListener('click', () => {
      if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
      else document.exitFullscreen?.().catch(() => {});
    });

    $('#btn-reset-bindings')?.addEventListener('click', () => {
      this.settings.bindings = {};
      this.on.resetBindings?.();
      this.renderSettings();
    });
    $('#set-camera')?.addEventListener('change', () => this._pushSettings());
    $('#set-quality')?.addEventListener('change', () => this._pushSettings());
    $('#set-autoswitch')?.addEventListener('change', () => this._pushSettings());
    $('#set-scale')?.addEventListener('input', () => {
      $('#scale-value').textContent = `${Math.round(Number($('#set-scale').value) * 100)}%`;
      this._pushSettings();
    });
    $('#set-name')?.addEventListener('change', () => this._pushSettings());
    $('#set-server')?.addEventListener('change', () => this._pushSettings());
    $('#bindings-list')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-bind]');
      if (!btn) return;
      btn.classList.add('listening');
      btn.textContent = 'PRESS…';
      this.on.captureKey?.((code) => {
        this.settings.bindings = { ...(this.settings.bindings || {}), [btn.dataset.bind]: code };
        this.on.settings?.(this.settings);
        this.renderSettings();
      });
    });
  }

  _pushSettings() {
    const s = this.settings;
    s.camera = $('#set-camera').value;
    s.quality = $('#set-quality').value;
    s.autoSwitch = $('#set-autoswitch').checked;
    s.buttonScale = Number($('#set-scale').value);
    s.name = $('#set-name').value.trim();
    s.serverUrl = $('#set-server').value.trim();
    this.on.settings?.(s);
  }

  /* ---------------------------------------------------------------- screens */
  showScreen(name) {
    if (this.screen === name) return;
    this.screen = name;
    this.el.screens.forEach((s) => s.classList.toggle('is-active', s.id === `screen-${name}`));
    if (name !== 'result') this.el.resultBody.innerHTML = '';
  }

  showHUD() {
    this.el.hud.classList.remove('hidden');
    document.body.classList.add('in-match');
  }
  hideHUD() {
    this.el.hud.classList.add('hidden');
    document.body.classList.remove('in-match');
    this.hidePause();
    this.hideBreak();
  }

  toast(text, kind = '') {
    if (!text) return;
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = text;
    this.el.toast.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transform = 'translateX(12px)'; el.style.transition = 'all .3s'; }, 2600);
    setTimeout(() => el.remove(), 3000);
  }

  loading(show, text) {
    this.el.loading.classList.toggle('hidden', !show);
    if (text) this.el.loadMsg.textContent = text;
  }

  /* ---------------------------------------------------------------- setup */
  renderSetup(settings) {
    const a = teamById(settings.userTeam);
    const b = teamById(settings.opponent && settings.opponent !== a.id ? settings.opponent : TEAMS.find((t) => t.id !== a.id).id);
    this._renderTeamCol(this.el.teamA, a.id, 'YOUR CLUB');
    this._renderTeamCol(this.el.teamB, b.id, 'OPPONENT');
    const diff = $('#opt-difficulty');
    if (diff) diff.value = settings.difficulty || 'Professional';
    const dur = $('#opt-duration');
    if (dur) dur.value = String(settings.duration || 300);
    const formation = $('#opt-formation');
    if (formation && !formation.options.length) {
      formation.innerHTML = FORMATION_NAMES.map((f) => `<option value="${f}">${f}</option>`).join('');
    }
    if (formation) formation.value = FORMATIONS[settings.formation] ? settings.formation : '4-3-3';
    const tactics = $('#opt-tactics');
    if (tactics && !tactics.options.length) {
      tactics.innerHTML = TACTICS.map((t) => `<option>${t}</option>`).join('');
    }
    if (tactics) tactics.value = settings.tactics || 'Balanced';
  }

  _renderTeamCol(el, selectedId, label) {
    const cards = TEAMS.map((t) => `
      <button class="team-card ${t.id === selectedId ? 'is-selected' : ''}" data-team="${t.id}" style="--tc:${t.colors.primary}">
        <span class="tc-badge" style="background:${t.colors.primary};color:${readable(t.colors.primary)}">${esc(t.short)}</span>
        <span class="tc-info">
          <span class="tc-name">${esc(t.name)}</span>
          <span class="tc-meta">${esc(t.city)} · ${t.formation}</span>
        </span>
        <span class="tc-ovr">${t.rating}</span>
      </button>`).join('');
    el.innerHTML = `<div class="side-label"><span>${label}</span><span>OVR</span></div>${cards}`;
  }

  readSetup() {
    const a = this.settings.userTeam;
    const b = this.settings.opponent;
    return {
      userTeam: a,
      opponent: b,
      difficulty: $('#opt-difficulty')?.value || 'Professional',
      duration: Number($('#opt-duration')?.value || 300),
      formation: $('#opt-formation')?.value || '4-3-3',
      tactics: $('#opt-tactics')?.value || 'Balanced',
    };
  }

  /* ---------------------------------------------------------------- online hub */
  setOnlineStatus(state, text) {
    const pill = $('#online-status');
    if (!pill) return;
    pill.className = `status-pill ${state}`;
    pill.innerHTML = `<i></i>${esc(text)}`;
    const menu = $('#net-status');
    if (menu) {
      if (state === 'online') { menu.className = 'status-pill online'; menu.innerHTML = '<i></i>ONLINE'; }
      else if (state === 'busy') { menu.className = 'status-pill busy'; menu.innerHTML = '<i></i>CONNECTING'; }
      else { menu.className = 'status-pill'; menu.innerHTML = '<i></i>SOLO'; }
    }
  }
  setOnlineMsg(text) { const el = $('#online-msg'); if (el) el.textContent = text; }

  renderRooms(rooms) {
    const list = this.el.rooms;
    if (!list) return;
    const count = $('#rooms-count');
    if (count) count.textContent = `${rooms.length} OPEN`;
    if (!rooms.length) {
      list.innerHTML = '<p class="empty-state">No public rooms yet. Create one and invite friends.</p>';
      return;
    }
    list.innerHTML = rooms.map((r) => {
      const a = teamById(r.teamA || 'aurelia');
      const b = teamById(r.teamB || 'northgate');
      return `<button class="room-row" data-code="${esc(r.code)}">
        <span class="rr-main"><span class="rr-name">${esc(r.name || 'ELEVEN ROOM')}</span><span class="rr-sub">${esc(a.name)} vs ${esc(b.name)}</span></span>
        <span class="rr-code">${esc(r.code)}</span>
        <span class="rr-players"><b>${r.players}</b>/6</span>
        <span class="rr-state ${r.started ? 'live' : ''}">${r.started ? 'LIVE' : 'OPEN'}</span>
      </button>`;
    }).join('');
  }

  /* ---------------------------------------------------------------- FC-style lobby */
  renderLobby(room, myId, ping) {
    if (!room) return;
    this.showingRoom = room;
    this.showingMyId = myId;
    const me = room.users.find((u) => u.id === myId);
    const isHost = room.hostId === myId;
    const a = teamById(room.teamA);
    const b = teamById(room.teamB);
    const all = room.users;
    const readyEnough = [0, 1].every((side) => all.some((u) => u.side === side));
    const allReady = all.filter((u) => u.side >= 0).every((u) => u.ready);
    const canStart = readyEnough && allReady && all.filter((u) => u.side >= 0).length >= 2;

    const sidePanel = (side, team) => {
      const members = all.filter((u) => u.side === side).sort((x, y) => x.slotIndex - y.slotIndex);
      const roles = [...new Set(FORMATIONS[side === 0 ? room.formationA : room.formationB].map((s) => s.role))];
      const slots = [0, 1, 2].map((i) => {
        const u = members.find((m) => m.slotIndex === i);
        if (!u) {
          return `<div class="slot empty">
            <span class="slot-num">${i + 1}</span>
            <span class="slot-info"><span class="slot-name">AVAILABLE</span><span class="slot-meta">AI WILL NOT FILL · HUMAN SLOT</span></span>
            <span class="slot-actions">${!me || me.side !== side ? `<button class="slot-join" data-join-side="${side}">JOIN</button>` : ''}</span>
          </div>`;
        }
        const isMe = u.id === myId;
        const used = members.filter((m) => m.id !== u.id).map((m) => m.position);
        const posOptions = roles.filter((r) => !used.includes(r) || r === u.position);
        const posCell = isMe
          ? `<select class="slot-pos select" data-my-position title="Choose your position">${posOptions.map((r) => `<option ${r === u.position ? 'selected' : ''}>${r}</option>`).join('')}</select>`
          : `<span class="slot-pos">${esc(u.position || '—')}</span>`;
        return `<div class="slot ${isMe ? 'me' : ''} ${u.ready ? 'ready' : ''}">
          <span class="slot-num">${i + 1}</span>
          ${posCell}
          <span class="slot-info">
            <span class="slot-name">${esc(u.name)}${u.id === room.hostId ? ' <span style="color:var(--volt);font-size:9px;letter-spacing:.1em">HOST</span>' : ''}</span>
            <span class="slot-meta">
              <span class="slot-ping ${u.ping > 160 ? 'bad' : u.ping > 80 ? 'warn' : ''}"><i></i>${u.ping || '—'} MS</span>
              <span>${u.ready ? 'READY' : 'NOT READY'}</span>
            </span>
          </span>
          <span class="slot-actions">
            ${isMe ? '<span class="ready-tick">' + (u.ready ? '✓' : '') + '</span>' : ''}
            ${isMe ? '<button class="slot-leave" data-leave-slot="1">LEAVE</button>' : ''}
          </span>
        </div>`;
      }).join('');
      return `<div class="team-panel ${side === 1 ? 'right' : ''}" style="--team-rgb:${hexRgb(team.colors.primary)};--team-color:${team.colors.primary}">
        <div class="tp-head">
          <span class="tp-badge" style="background:linear-gradient(160deg, ${team.colors.primary}, ${team.colors.secondary});">${esc(team.short)}</span>
          <span class="tp-title"><span class="tp-name">${esc(team.name)}</span><span class="tp-sub">${side === 0 ? 'LEFT TEAM' : 'RIGHT TEAM'} · ${esc(room.formationA && side === 0 ? room.formationA : room.formationB)}</span></span>
          <span class="tp-side">${members.length}/3 HUMAN</span>
        </div>
        <div class="slots">${slots}</div>
      </div>`;
    };

    const chat = (room.chat || []).slice(-20).map((c) => `<div class="chat-row ${c.name === 'ELEVEN' ? 'system' : ''}"><b>${esc(c.name)}</b>${esc(c.text)}</div>`).join('')
      || '<div class="chat-row system">Say hello while you wait for players.</div>';

    const hostSettings = isHost && !room.started ? `
      <label class="field"><span>LEFT CLUB</span><select class="input" data-host-setting="teamA">${TEAMS.map((t) => `<option value="${t.id}" ${t.id === room.teamA ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
      <label class="field"><span>RIGHT CLUB</span><select class="input" data-host-setting="teamB">${TEAMS.map((t) => `<option value="${t.id}" ${t.id === room.teamB ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
      <label class="field"><span>LEFT FORMATION</span><select class="input" data-host-setting="formationA">${FORMATION_NAMES.map((f) => `<option ${f === room.formationA ? 'selected' : ''}>${f}</option>`).join('')}</select></label>
      <label class="field"><span>RIGHT FORMATION</span><select class="input" data-host-setting="formationB">${FORMATION_NAMES.map((f) => `<option ${f === room.formationB ? 'selected' : ''}>${f}</option>`).join('')}</select></label>
      <label class="field"><span>MATCH LENGTH</span><select class="input" data-host-setting="duration">
        <option value="180" ${room.duration === 180 ? 'selected' : ''}>3 MIN</option>
        <option value="300" ${room.duration === 300 ? 'selected' : ''}>5 MIN</option>
        <option value="480" ${room.duration === 480 ? 'selected' : ''}>8 MIN</option>
      </select></label>
      <label class="field"><span>DIFFICULTY (AI)</span><select class="input" data-host-setting="difficulty">${Object.keys(DIFFICULTY).map((d) => `<option ${d === room.difficulty ? 'selected' : ''}>${d}</option>`).join('')}</select></label>
    ` : `
      <div class="field"><span>${esc(a.short)} FORMATION</span><div class="micro">${esc(room.formationA)} · ${esc(room.duration / 60)} MIN MATCH</div></div>
      <div class="field"><span>${esc(b.short)} FORMATION</span><div class="micro">${esc(room.formationB)} · ${room.difficulty}</div></div>
    `;

    const myAction = me && me.side >= 0
      ? `<button class="btn wide ${me.ready ? 'ghost' : 'accent'}" data-ready="1">${me.ready ? 'UNREADY' : 'READY UP'}</button>`
      : '<p class="spectate-note">JOIN A TEAM TO PLAY</p>';

    this.el.lobbyRoot.innerHTML = `
      <div class="lobby-wrap">
        <div class="lobby-top">
          <div class="lobby-brand">ELEVEN <span style="color:var(--volt)">ONLINE</span></div>
          <div class="lobby-room"><span>ROOM</span><button class="lobby-code" data-copy-code title="Copy code">${esc(room.code)}</button></div>
          <span class="status-pill online"><i></i>${room.started ? 'MATCH LIVE' : 'LOBBY'}</span>
          <div class="lobby-top-right">
            <span class="ping-pill ${ping > 160 ? 'bad' : ping > 80 ? 'warn' : ''}"><i></i><b>${ping || '—'}</b> MS</span>
            <button class="btn small ghost" data-lobby-leave="1">LEAVE</button>
          </div>
        </div>
        <div class="lobby-stage">
          ${sidePanel(0, a)}
          <div class="vs-core"><span class="vs-text">VS</span><span class="vs-sub">MAX 3 PER SIDE<br>AI FILLS THE REST</span></div>
          ${sidePanel(1, b)}
        </div>
        <div class="lobby-bottom">
          <div class="chat-panel">
            <div class="chat-head"><span>LOBBY CHAT</span><span>${room.public ? 'PUBLIC ROOM' : 'PRIVATE ROOM'}</span></div>
            <div class="chat-log" id="lobby-chat-log">${chat}</div>
            <form class="chat-input-row" id="lobby-chat-form">
              <input class="input" id="lobby-chat-input" maxlength="160" placeholder="Type a message" autocomplete="off" />
              <button class="btn small" type="submit">SEND</button>
            </form>
          </div>
          <div class="lobby-settings">
            ${hostSettings}
            <div class="lobby-actions">
              ${myAction}
              ${isHost ? `<button class="btn wide accent" data-start="1" ${canStart ? '' : 'disabled'}>START MATCH</button>` : ''}
            </div>
            <div class="lobby-hint">${room.started ? 'KICK-OFF…' : !readyEnough ? 'BOTH TEAMS NEED AT LEAST ONE HUMAN' : !allReady ? 'WAITING FOR EVERYONE TO READY UP' : isHost ? 'ALL SET — START WHEN READY' : 'WAITING FOR THE HOST TO START'}</div>
          </div>
        </div>
      </div>`;
    this._scrollLobbyChat();
    if (room.chat && room.chat.length) {
      const mine = room.chat[room.chat.length - 1];
      if (mine && mine.name !== 'ELEVEN') this.lastChatKey = `${mine.t}`;
    }
  }

  appendLobbyChat(entry) {
    const log = $('#lobby-chat-log');
    if (!log || !entry) return;
    const div = document.createElement('div');
    div.className = `chat-row ${entry.name === 'ELEVEN' ? 'system' : ''}`;
    div.innerHTML = `<b>${esc(entry.name)}</b>${esc(entry.text)}`;
    log.appendChild(div);
    while (log.children.length > 40) log.firstChild.remove();
    log.scrollTop = log.scrollHeight;
  }

  setPracticeStatus(text) {
    const bar = $('#ticker');
    if (!bar) return;
    bar.classList.toggle('hidden', !text);
    bar.innerHTML = text ? `<span style="animation:none;margin:0 auto;color:var(--volt);font-weight:600;">${esc(text)}</span>` : '';
  }

  _scrollLobbyChat() {
    const log = $('#lobby-chat-log');
    if (log) log.scrollTop = log.scrollHeight;
  }

  /* ---------------------------------------------------------------- settings */
  renderSettings() {
    const s = this.settings;
    const cam = $('#set-camera'); if (cam) cam.value = s.camera || 'broadcast';
    const q = $('#set-quality'); if (q) q.value = s.quality || 'high';
    const auto = $('#set-autoswitch'); if (auto) auto.checked = s.autoSwitch !== false;
    const scale = $('#set-scale'); if (scale) { scale.value = String(s.buttonScale || 1); $('#scale-value').textContent = `${Math.round((s.buttonScale || 1) * 100)}%`; }
    const nm = $('#set-name'); if (nm) nm.value = s.name || '';
    const sv = $('#set-server'); if (sv) sv.value = s.serverUrl || '';
    const list = $('#bindings-list');
    if (list) {
      const current = { ...s.bindings };
      list.innerHTML = Object.entries(BINDING_LABELS).map(([key, label]) => `
        <div class="binding-row"><span>${label}</span><button class="key-btn" data-bind="${key}">${esc(prettyKey(current[key] || ''))}</button></div>
      `).join('');
    }
    const onlineName = $('#online-name'); if (onlineName) onlineName.value = s.name || '';
    const server = $('#server-url'); if (server) server.value = s.serverUrl || '';
  }

  /* ---------------------------------------------------------------- HUD */
  setHudMeta(meta) {
    this.meta = meta;
    const home = meta.home;
    const away = meta.away;
    $('#sb-home-badge').textContent = home.short;
    $('#sb-home-badge').style.setProperty('--hc', home.colors.primary);
    $('#sb-home-name').textContent = home.name.toUpperCase();
    $('#sb-away-badge').textContent = away.short;
    $('#sb-away-badge').style.setProperty('--hc', away.colors.primary);
    $('#sb-away-name').textContent = away.name.toUpperCase();
    const sb = $('.scorebug');
    if (sb) {
      sb.style.setProperty('--home-rgb', hexRgb(home.colors.primary));
      sb.style.setProperty('--away-rgb', hexRgb(away.colors.primary));
    }
    $('#hud-ping').classList.toggle('hidden', !meta.online);
    this.hudCache = {};
  }

  updateHud(state) {
    const c = this.hudCache;
    const clockText = formatClock(state.clock, state.half);
    if (c.clock !== clockText) { $('#sb-clock').textContent = clockText; c.clock = clockText; }
    if (c.home !== state.score[0]) { $('#sb-home-score').textContent = state.score[0]; c.home = state.score[0]; }
    if (c.away !== state.score[1]) { $('#sb-away-score').textContent = state.score[1]; c.away = state.score[1]; }
    const player = state.player;
    if (player) {
      const key = `${player.id}-${player.name}-${player.number}-${player.role}`;
      if (c.player !== key) {
        c.player = key;
        $('#player-name').textContent = (player.name || '').toUpperCase();
        $('#player-num').textContent = player.number || '—';
        $('#player-role').textContent = player.role || '';
      }
      const pct = Math.round(clamp(state.stamina ?? 100, 0, 100));
      if (c.stamina !== pct) {
        c.stamina = pct;
        const fill = $('#stamina-fill');
        fill.style.width = `${pct}%`;
        fill.style.background = pct < 25 ? 'var(--red)' : pct < 55 ? 'var(--amber)' : 'var(--volt)';
      }
    }
    const chargeEl = $('#charge-fill');
    if (chargeEl) {
      const power = state.charge || 0;
      const deg = Math.round(power * 360);
      chargeEl.style.background = `conic-gradient(rgba(200,255,51,.7) ${deg}deg, transparent ${deg}deg)`;
      chargeEl.classList.toggle('active', power > 0);
    }
    if (state.ping != null && c.ping !== state.ping) {
      c.ping = state.ping;
      const pill = $('#hud-ping');
      pill.className = `ping-pill ${state.ping > 160 ? 'bad' : state.ping > 80 ? 'warn' : ''}${this.meta?.online ? '' : ' hidden'}`;
      $('b', pill).textContent = state.ping;
    }
    const defending = state.defending;
    if (c.defending !== defending) {
      c.defending = defending;
      document.body.classList.toggle('is-defending', !!defending);
    }
  }

  setHints(text) {
    const el = $('#hud-hints');
    if (el) el.innerHTML = text;
  }

  setControlMode(defending) {
    $('#attack-controls')?.classList.toggle('hidden', !!defending);
    $('#defend-controls')?.classList.toggle('hidden', !defending);
  }

  feed(text, kind = '') {
    if (!text) return;
    const el = document.createElement('div');
    el.className = `feed-item ${kind}`;
    el.textContent = text;
    this.el.feed.prepend(el);
    while (this.el.feed.children.length > 4) this.el.feed.lastChild.remove();
    setTimeout(() => { el.style.transition = 'opacity .4s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 400); }, 4200);
  }

  goalFlash(teamName, color) {
    const el = this.el.goal;
    el.querySelector('.gf-team').textContent = teamName;
    el.querySelector('.gf-word').style.color = '#fff';
    el.querySelector('.gf-word').style.textShadow = `0 0 90px ${color}, 0 16px 60px rgba(0,0,0,.6)`;
    el.classList.remove('hidden', 'out');
    clearTimeout(this._goalTimer);
    this._goalTimer = setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.classList.add('hidden'), 420);
    }, 2400);
  }

  /* ---------------------------------------------------------------- overlays */
  showPause(score, clock, half) {
    $('#pause-home').textContent = score[0];
    $('#pause-away').textContent = score[1];
    $('#pause-clock').textContent = formatClock(clock, half);
    this.el.pause.classList.remove('hidden');
  }
  hidePause() { this.el.pause.classList.add('hidden'); }

  showBreak(data) {
    this.pendingBreak = data;
    const home = data.homeName, away = data.awayName;
    const stats = data.stats || {};
    const stat = (label, a, b) => `<div class="stat-cell"><b>${a} <span style="color:var(--dim)">·</span> ${b}</b><span>${label}</span></div>`;
    const actions = data.actions || [];
    this.el.breakCard.innerHTML = `
      <span class="eyebrow">${data.kind === 'fulltime' ? 'FULL TIME' : 'HALF TIME'}</span>
      <h2>${data.kind === 'fulltime' ? 'THE FINAL WHISTLE' : 'TAKE A BREATHER'}</h2>
      <div class="break-score">
        <div class="break-team"><span>${esc(home)}</span></div>
        <div class="break-num">${data.score[0]} <span style="color:var(--dim);font-size:.55em">:</span> ${data.score[1]}</div>
        <div class="break-team"><span>${esc(away)}</span></div>
      </div>
      <div class="break-stats">
        ${stat('POSSESSION', `${data.poss?.[0] ?? 50}%`, `${data.poss?.[1] ?? 50}%`)}
        ${stat('SHOTS', stats.shots?.[0] ?? 0, stats.shots?.[1] ?? 0)}
        ${stat('ON TARGET', stats.onTarget?.[0] ?? 0, stats.onTarget?.[1] ?? 0)}
        ${stat('PASSES', stats.passes?.[0] ?? 0, stats.passes?.[1] ?? 0)}
        ${stat('TACKLES', stats.tackles?.[0] ?? 0, stats.tackles?.[1] ?? 0)}
        ${stat('FOULS', stats.fouls?.[0] ?? 0, stats.fouls?.[1] ?? 0)}
      </div>
      <div class="break-actions" id="break-actions">
        ${actions.map((a) => `<button class="btn ${a.primary ? 'accent' : 'ghost'}" data-break-action="${a.key}">${esc(a.label)}</button>`).join('')}
      </div>`;
    this.el.break.classList.remove('hidden');
    $$('[data-break-action]', this.el.break).forEach((b) => b.addEventListener('click', () => {
      const action = actions.find((x) => x.key === b.dataset.breakAction);
      action?.run?.();
    }));
  }
  hideBreak() { this.el.break.classList.add('hidden'); this.pendingBreak = null; }

  showResult(data) {
    this.hideHUD();
    const stats = data.stats || {};
    const home = teamById(data.teamA);
    const away = teamById(data.teamB);
    const w = data.score[0] > data.score[1] ? 0 : data.score[1] > data.score[0] ? 1 : -1;
    const stat = (label, a, b) => `<div class="stat-cell"><b>${a} <span style="color:var(--dim)">·</span> ${b}</b><span>${label}</span></div>`;
    this.el.resultBody.innerHTML = `
      <div class="result-wrap">
        <span class="eyebrow">${esc(data.label || 'MATCH RESULT')}</span>
        <h2>${w === -1 ? 'HONOURS EVEN' : `${esc((w === 0 ? home : away).name.toUpperCase())} WIN`}</h2>
        <div class="result-score">
          <div class="result-team"><span class="tc-badge" style="background:${home.colors.primary};color:${readable(home.colors.primary)}">${home.short}</span><span>${esc(home.name)}</span></div>
          <div class="result-nums"><span class="${w === 0 ? 'win' : ''}">${data.score[0]}</span><span style="color:var(--dim)">:</span><span class="${w === 1 ? 'win' : ''}">${data.score[1]}</span></div>
          <div class="result-team"><span class="tc-badge" style="background:${away.colors.primary};color:${readable(away.colors.primary)}">${away.short}</span><span>${esc(away.name)}</span></div>
        </div>
        <div class="result-stats">
          ${stat('POSSESSION', `${data.poss?.[0] ?? 50}%`, `${data.poss?.[1] ?? 50}%`)}
          ${stat('SHOTS', stats.shots?.[0] ?? 0, stats.shots?.[1] ?? 0)}
          ${stat('ON TARGET', stats.onTarget?.[0] ?? 0, stats.onTarget?.[1] ?? 0)}
          ${stat('PASSES', stats.passes?.[0] ?? 0, stats.passes?.[1] ?? 0)}
          ${stat('TACKLES', stats.tackles?.[0] ?? 0, stats.tackles?.[1] ?? 0)}
          ${stat('FOULS', stats.fouls?.[0] ?? 0, stats.fouls?.[1] ?? 0)}
        </div>
        <div class="result-actions">
          <button class="btn accent" data-result="rematch">${esc(data.rematchLabel || 'PLAY AGAIN')}</button>
          <button class="btn ghost" data-result="exit">MAIN MENU</button>
        </div>
      </div>`;
    this.showScreen('result');
    $$('[data-result]', this.el.resultBody).forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.result === 'rematch') this.on.resultRematch?.();
      else this.on.resultExit?.();
    }));
  }

  updateOnlinePing(ping) {
    const l = this.showingRoom ? $('.lobby-top-right .ping-pill') : null;
    if (l) {
      l.className = `ping-pill ${ping > 160 ? 'bad' : ping > 80 ? 'warn' : ''}`;
      $('b', l).textContent = ping;
    }
  }
}
