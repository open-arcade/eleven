// ELEVEN — shared game data. Pure data + pure helpers, no DOM, no three.js.
// Pitch: x along the length (-52.5..52.5), z across the width (-34..34), y up.

export const PITCH = {
  length: 105,
  width: 68,
  halfL: 52.5,
  halfW: 34,
  goalHalf: 3.66,
  goalH: 2.44,
  boxHalfW: 20.16,
  boxDepth: 16.5,
  sixHalfW: 9.16,
  sixDepth: 5.5,
  penSpot: 11,
  circleR: 9.15,
  cornerR: 1,
};

export const BALL_R = 0.11;

export const STEP = 1 / 60;

export const POSITIONS = ['GK', 'LB', 'CB', 'RB', 'LWB', 'RWB', 'CDM', 'CM', 'CAM', 'LM', 'RM', 'LW', 'RW', 'CF', 'ST'];

// Slots are normalised: x = -1 (own goal line) .. +1 (opponent goal line), z = -1 (left) .. +1 (right).
export const FORMATIONS = {
  '4-3-3': [
    { role: 'GK', x: -0.94, z: 0 },
    { role: 'LB', x: -0.7, z: -0.62 },
    { role: 'CB', x: -0.8, z: -0.2 },
    { role: 'CB', x: -0.8, z: 0.2 },
    { role: 'RB', x: -0.7, z: 0.62 },
    { role: 'CDM', x: -0.42, z: 0 },
    { role: 'CM', x: -0.2, z: -0.32 },
    { role: 'CM', x: -0.2, z: 0.32 },
    { role: 'LW', x: 0.25, z: -0.68 },
    { role: 'ST', x: 0.43, z: 0 },
    { role: 'RW', x: 0.25, z: 0.68 },
  ],
  '4-2-3-1': [
    { role: 'GK', x: -0.94, z: 0 },
    { role: 'LB', x: -0.7, z: -0.63 },
    { role: 'CB', x: -0.8, z: -0.2 },
    { role: 'CB', x: -0.8, z: 0.2 },
    { role: 'RB', x: -0.7, z: 0.63 },
    { role: 'CDM', x: -0.4, z: -0.19 },
    { role: 'CDM', x: -0.4, z: 0.19 },
    { role: 'LW', x: 0.19, z: -0.64 },
    { role: 'CAM', x: 0.2, z: 0 },
    { role: 'RW', x: 0.19, z: 0.64 },
    { role: 'ST', x: 0.45, z: 0 },
  ],
  '4-4-2': [
    { role: 'GK', x: -0.94, z: 0 },
    { role: 'LB', x: -0.7, z: -0.63 },
    { role: 'CB', x: -0.8, z: -0.2 },
    { role: 'CB', x: -0.8, z: 0.2 },
    { role: 'RB', x: -0.7, z: 0.63 },
    { role: 'LM', x: -0.15, z: -0.64 },
    { role: 'CM', x: -0.22, z: -0.19 },
    { role: 'CM', x: -0.22, z: 0.19 },
    { role: 'RM', x: -0.15, z: 0.64 },
    { role: 'ST', x: 0.38, z: -0.16 },
    { role: 'ST', x: 0.38, z: 0.16 },
  ],
  '3-5-2': [
    { role: 'GK', x: -0.94, z: 0 },
    { role: 'CB', x: -0.82, z: -0.32 },
    { role: 'CB', x: -0.86, z: 0 },
    { role: 'CB', x: -0.82, z: 0.32 },
    { role: 'LWB', x: -0.34, z: -0.8 },
    { role: 'CM', x: -0.3, z: -0.25 },
    { role: 'CM', x: -0.2, z: 0 },
    { role: 'CM', x: -0.3, z: 0.25 },
    { role: 'RWB', x: -0.34, z: 0.8 },
    { role: 'ST', x: 0.4, z: -0.16 },
    { role: 'ST', x: 0.4, z: 0.16 },
  ],
  '4-1-2-1-2': [
    { role: 'GK', x: -0.94, z: 0 },
    { role: 'LB', x: -0.7, z: -0.63 },
    { role: 'CB', x: -0.8, z: -0.2 },
    { role: 'CB', x: -0.8, z: 0.2 },
    { role: 'RB', x: -0.7, z: 0.63 },
    { role: 'CDM', x: -0.43, z: 0 },
    { role: 'CM', x: -0.2, z: -0.33 },
    { role: 'CM', x: -0.2, z: 0.33 },
    { role: 'CAM', x: 0.2, z: 0 },
    { role: 'ST', x: 0.44, z: -0.15 },
    { role: 'ST', x: 0.44, z: 0.15 },
  ],
  '5-3-2': [
    { role: 'GK', x: -0.94, z: 0 },
    { role: 'LWB', x: -0.58, z: -0.74 },
    { role: 'CB', x: -0.84, z: -0.25 },
    { role: 'CB', x: -0.88, z: 0 },
    { role: 'CB', x: -0.84, z: 0.25 },
    { role: 'RWB', x: -0.58, z: 0.74 },
    { role: 'CM', x: -0.32, z: -0.3 },
    { role: 'CM', x: -0.24, z: 0 },
    { role: 'CM', x: -0.32, z: 0.3 },
    { role: 'ST', x: 0.4, z: -0.16 },
    { role: 'ST', x: 0.4, z: 0.16 },
  ],
};

export const FORMATION_NAMES = Object.keys(FORMATIONS);
export const TACTICS = ['Balanced', 'Attacking', 'Defensive', 'High Press', 'Counter'];

export const DIFFICULTY = {
  Beginner:     { reaction: 0.62, press: 0.55, error: 1.45, aggression: 0.45, speed: 0.92, support: 0.8, pass: 1.35 },
  Amateur:      { reaction: 0.46, press: 0.72, error: 1.2, aggression: 0.62, speed: 0.96, support: 0.9, pass: 1.15 },
  Professional: { reaction: 0.33, press: 0.88, error: 1.0, aggression: 0.8, speed: 1.0, support: 1.0, pass: 1.0 },
  'World Class':{ reaction: 0.24, press: 1.0, error: 0.84, aggression: 0.94, speed: 1.03, support: 1.1, pass: 0.9 },
  Legendary:    { reaction: 0.17, press: 1.14, error: 0.7, aggression: 1.08, speed: 1.05, support: 1.2, pass: 0.8 },
};

export const TEAMS = [
  {
    id: 'aurelia', name: 'Aurelia FC', short: 'AUR', city: 'Aurelia', rating: 86, formation: '4-3-3',
    colors: { primary: '#f0b81e', secondary: '#1b1a1f', third: '#ffffff', shorts: '#1b1a1f', socks: '#f0b81e' },
    names: ['Varese', 'Lombardi', 'Torres', 'Bianchi', 'Moretti', 'Costa', 'Ferrari', 'Neri', 'Almeida', 'Rossi', 'Marchetti'],
  },
  {
    id: 'northgate', name: 'Northgate United', short: 'NGU', city: 'Northgate', rating: 84, formation: '4-2-3-1',
    colors: { primary: '#c8102e', secondary: '#ffffff', third: '#111111', shorts: '#ffffff', socks: '#c8102e' },
    names: ['Hayes', 'Bennett', 'Whitmore', 'Cole', 'Doyle', 'Fletcher', 'Barlow', 'Sinclair', 'Harper', 'Vaughn', 'Ashford'],
  },
  {
    id: 'kingsbridge', name: 'Kingsbridge City', short: 'KBC', city: 'Kingsbridge', rating: 83, formation: '4-3-3',
    colors: { primary: '#7bd0f7', secondary: '#0d1b3e', third: '#ffffff', shorts: '#0d1b3e', socks: '#7bd0f7' },
    names: ['Sterling', 'Mackay', 'Olsen', 'Pryce', 'Duncan', 'Reeve', 'Kovac', 'Lindqvist', 'Barnes', 'Foster', 'Mercer'],
  },
  {
    id: 'riverton', name: 'Riverton Athletic', short: 'RIV', city: 'Riverton', rating: 81, formation: '4-4-2',
    colors: { primary: '#7d1f3b', secondary: '#2f6fa8', third: '#ffffff', shorts: '#2f6fa8', socks: '#7d1f3b' },
    names: ['Kingsley', 'Oduya', 'Ferreira', 'Mbeki', 'Sullivan', 'Randall', 'Pereira', 'Novak', 'Hughes', 'Cissé', 'Lang'],
  },
  {
    id: 'schwarzwald', name: 'Schwarzwald SV', short: 'SWD', city: 'Schwarzwald', rating: 84, formation: '4-1-2-1-2',
    colors: { primary: '#f5d000', secondary: '#121212', third: '#ffffff', shorts: '#121212', socks: '#f5d000' },
    names: ['Keller', 'Bauer', 'Hofmann', 'Kruger', 'Vogel', 'Sander', 'Reinhardt', 'Weiss', 'Brenner', 'Falk', 'Zimmer'],
  },
  {
    id: 'sanmarco', name: 'San Marco Calcio', short: 'SMC', city: 'San Marco', rating: 82, formation: '3-5-2',
    colors: { primary: '#163a7a', secondary: '#e8eef7', third: '#8e1c2b', shorts: '#e8eef7', socks: '#163a7a' },
    names: ['Gallo', 'Ricci', 'De Luca', 'Marino', 'Esposito', 'Greco', 'Russo', 'Giordano', 'Conti', 'Fabbri', 'Lodi'],
  },
  {
    id: 'lumen', name: 'Atlético Lumen', short: 'LUM', city: 'Lumen', rating: 85, formation: '4-3-3',
    colors: { primary: '#e7e3da', secondary: '#b3122f', third: '#1d1d1d', shorts: '#b3122f', socks: '#e7e3da' },
    names: ['Salazar', 'Reyes', 'Ortega', 'Vega', 'Molina', 'Cabrera', 'Navarro', 'Peralta', 'Ibarra', 'Sosa', 'Duarte'],
  },
  {
    id: 'portobello', name: 'Portobello Rovers', short: 'PBR', city: 'Portobello', rating: 79, formation: '5-3-2',
    colors: { primary: '#0e7a4f', secondary: '#ffffff', third: '#2a4d3c', shorts: '#ffffff', socks: '#0e7a4f' },
    names: ['Walsh', 'Brennan', 'Murphy', 'Quinn', 'Kavanagh', 'Doran', 'Sheehan', 'Byrne', 'Nolan', 'Fahey', 'Keane'],
  },
];

export const KIT_SKINS = ['#f2c9a4', '#dcae83', '#b98358', '#8a5a37', '#5f3a22', '#f6d7bd'];

export function teamById(id) {
  return TEAMS.find((t) => t.id === id) || TEAMS[0];
}

export const NUMBER_BY_ROLE = {
  GK: 1, LB: 3, CB: 4, RB: 2, LWB: 12, RWB: 22, CDM: 6, CM: 8, CAM: 10, LM: 11, RM: 7, LW: 11, RW: 7, CF: 9, ST: 9,
};

// Small deterministic PRNG so both client and server produce the same squads.
export function rng(seed) {
  let s = seed >>> 0 || 1;
  return function next() {
    s ^= s << 13; s >>>= 0;
    s ^= s >> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

const ROLE_ATTRS = {
  GK: { pace: 0.55, shooting: 0.2, passing: 0.62, dribbling: 0.4, defending: 0.5, physicality: 0.75, goalkeeping: 1.0 },
  CB: { pace: 0.72, shooting: 0.35, passing: 0.68, dribbling: 0.5, defending: 0.98, physicality: 0.94, goalkeeping: 0.05 },
  LB: { pace: 0.9, shooting: 0.42, passing: 0.75, dribbling: 0.68, defending: 0.85, physicality: 0.72, goalkeeping: 0.05 },
  RB: { pace: 0.9, shooting: 0.42, passing: 0.75, dribbling: 0.68, defending: 0.85, physicality: 0.72, goalkeeping: 0.05 },
  LWB: { pace: 0.93, shooting: 0.45, passing: 0.76, dribbling: 0.72, defending: 0.8, physicality: 0.7, goalkeeping: 0.05 },
  RWB: { pace: 0.93, shooting: 0.45, passing: 0.76, dribbling: 0.72, defending: 0.8, physicality: 0.7, goalkeeping: 0.05 },
  CDM: { pace: 0.75, shooting: 0.55, passing: 0.86, dribbling: 0.7, defending: 0.93, physicality: 0.9, goalkeeping: 0.05 },
  CM: { pace: 0.8, shooting: 0.7, passing: 0.94, dribbling: 0.82, defending: 0.75, physicality: 0.76, goalkeeping: 0.05 },
  CAM: { pace: 0.85, shooting: 0.85, passing: 0.92, dribbling: 0.94, defending: 0.45, physicality: 0.6, goalkeeping: 0.05 },
  LM: { pace: 0.92, shooting: 0.66, passing: 0.8, dribbling: 0.86, defending: 0.6, physicality: 0.6, goalkeeping: 0.05 },
  RM: { pace: 0.92, shooting: 0.66, passing: 0.8, dribbling: 0.86, defending: 0.6, physicality: 0.6, goalkeeping: 0.05 },
  LW: { pace: 0.97, shooting: 0.82, passing: 0.78, dribbling: 0.95, defending: 0.35, physicality: 0.55, goalkeeping: 0.05 },
  RW: { pace: 0.97, shooting: 0.82, passing: 0.78, dribbling: 0.95, defending: 0.35, physicality: 0.55, goalkeeping: 0.05 },
  CF: { pace: 0.88, shooting: 0.93, passing: 0.74, dribbling: 0.86, defending: 0.3, physicality: 0.75, goalkeeping: 0.05 },
  ST: { pace: 0.93, shooting: 0.97, passing: 0.66, dribbling: 0.85, defending: 0.25, physicality: 0.8, goalkeeping: 0.05 },
};

function attr(base, factor, variance) {
  return Math.round(Math.max(28, Math.min(99, base * factor + variance)));
}

export function buildSquad(team, formation, seed = 7) {
  const slots = FORMATIONS[formation];
  const rand = rng(seed + team.rating);
  return slots.map((slot, i) => {
    const weights = ROLE_ATTRS[slot.role];
    const base = team.rating;
    const attrs = {
      pace: attr(base, 0.88 + weights.pace * 0.26, (rand() - 0.5) * 14),
      shooting: attr(base, 0.74 + weights.shooting * 0.3, (rand() - 0.5) * 14),
      passing: attr(base, 0.8 + weights.passing * 0.24, (rand() - 0.5) * 14),
      dribbling: attr(base, 0.76 + weights.dribbling * 0.27, (rand() - 0.5) * 14),
      defending: attr(base, 0.74 + weights.defending * 0.3, (rand() - 0.5) * 14),
      physicality: attr(base, 0.78 + weights.physicality * 0.25, (rand() - 0.5) * 14),
      goalkeeping: attr(base, 0.6 + weights.goalkeeping * 0.4, (rand() - 0.5) * 16),
    };
    return {
      name: team.names[i % team.names.length],
      number: slot.role === 'GK' ? 1 : i + 1 === 1 ? 12 : i + 1,
      skin: KIT_SKINS[Math.floor(rand() * KIT_SKINS.length)],
      attrs,
    };
  });
}

// Random attribute helper shared by systems.
export function overall(attrs) {
  return Math.round((attrs.pace + attrs.shooting + attrs.passing + attrs.dribbling + attrs.defending + attrs.physicality + attrs.goalkeeping) / 7);
}

// Utility maths (kept here so client and server share identical rules).
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const dist2 = (ax, az, bx, bz) => { const dx = ax - bx, dz = az - bz; return dx * dx + dz * dz; };
export const len = (x, z) => Math.hypot(x, z);
export function norm(x, z) { const l = Math.hypot(x, z); return l > 1e-6 ? [x / l, z / l] : [0, 0]; }
export function angleTo(ax, az, bx, bz) { return Math.atan2(bz - az, bx - ax); }
export function wrapAngle(a) { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; }
export function damp(a, b, lambda, dt) { return lerp(a, b, 1 - Math.exp(-lambda * dt)); }
