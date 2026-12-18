import * as THREE from 'three';
import { io, Socket } from 'socket.io-client';
import './style.css';

type MapId = 'store' | 'supermarket' | 'motel' | 'facility';
type PlayerView = { id: string; name: string; ready: boolean; connected: boolean; x: number; z: number; yaw: number; color: string; dead: boolean };
type LobbyView = { code: string; hostId: string; started: boolean; map: MapId; night: number; players: PlayerView[] };
type TaskId = 'scan-1' | 'scan-2' | 'scan-3' | 'restock-1' | 'restock-2' | 'clean-1' | 'inspect-phone' | 'check-cameras' | 'lock-front-door';

const app = document.querySelector<HTMLDivElement>('#app')!;
const PLAYER_KEY = 'nightshift.playerId';
const SETTINGS_KEY = 'nightshift.settings';
const SAVE_KEY = 'nightshift.localSave';
const MAP_NAMES: Record<MapId, string> = { store: '24/7 MART', supermarket: 'THE SUPERMARKET', motel: 'THE MOTEL', facility: 'RESEARCH FACILITY' };
const NIGHTS = ['The Beginning', 'Something Is Wrong', 'The Disappearance', 'The Hunt', 'The Last Customer'];
const TASK_LABELS: Record<TaskId, string> = {
  'scan-1': 'Scan a customer purchase', 'scan-2': 'Scan the next customer purchase', 'scan-3': 'Finish the final purchase',
  'restock-1': 'Restock the drinks shelf', 'restock-2': 'Restock the snack shelf', 'clean-1': 'Clean the spill',
  'inspect-phone': 'Answer the telephone', 'check-cameras': 'Check the security cameras', 'lock-front-door': 'Lock the front door'
};

const storedSettings = safeJson(localStorage.getItem(SETTINGS_KEY), { sensitivity: 0.0022, fov: 76, volume: 0.55, invertY: false, quality: 'medium' });
const state = {
  settings: { sensitivity: storedSettings.sensitivity ?? 0.0022, fov: storedSettings.fov ?? 76, volume: storedSettings.volume ?? 0.55, invertY: storedSettings.invertY ?? false, quality: storedSettings.quality ?? 'medium' as 'super-low' | 'low' | 'medium' | 'high' },
  playerId: getPlayerId(), name: localStorage.getItem('nightshift.name') || 'Night Worker',
  completedNights: Number(safeJson(localStorage.getItem(SAVE_KEY), { completedNights: 0 }).completedNights) || 0,
  unlockedMaps: ['store'] as MapId[], achievements: [] as string[], cosmetics: { uniform: '#d8e1ec' },
  selectedNight: 1, currentNight: 1, selectedMap: 'store' as MapId, game: null as Game | null,
  socket: null as Socket | null, lobby: null as LobbyView | null, multiplayer: false, ready: false,
  health: 100, battery: 100, gameActive: false, chatOpen: false
};

function graphicsShadowMapSize() { return ({ 'super-low': 256, low: 256, medium: 512, high: 1024 } as Record<string, number>)[state.settings.quality || 'medium']; }
function safeJson(value: string | null, fallback: any) { try { return value ? JSON.parse(value) : fallback; } catch { return fallback; } }
function getPlayerId() {
  let id = localStorage.getItem(PLAYER_KEY);
  if (!id) { id = crypto.randomUUID(); localStorage.setItem(PLAYER_KEY, id); }
  return id;
}
function escapeHtml(value: string) { return value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!)); }
function saveLocal() { localStorage.setItem(SAVE_KEY, JSON.stringify({ completedNights: state.completedNights, unlockedMaps: state.unlockedMaps, achievements: state.achievements })); }
async function saveProgress(checkpoint: Record<string, unknown> = {}) {
  saveLocal();
  localStorage.setItem('nightshift.checkpoint', JSON.stringify({ map: state.selectedMap, night: state.currentNight, checkpoint, savedAt: new Date().toISOString() }));
  try {
    await fetch(`/api/save/${state.playerId}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: state.name, completedNights: state.completedNights, unlockedMaps: state.unlockedMaps, achievements: state.achievements, cosmetics: state.cosmetics, saveData: { lastMap: state.selectedMap, lastNight: state.currentNight, ...checkpoint } })
    });
  } catch { /* The local save remains available when offline. */ }
}
async function loadProgress() {
  try {
    const response = await fetch(`/api/save/${state.playerId}`);
    const payload = await response.json();
    if (payload.exists) {
      state.completedNights = Math.max(state.completedNights, payload.profile.completed_nights || 0);
      state.unlockedMaps = payload.profile.unlocked_maps || ['store'];
      state.achievements = payload.profile.achievements || [];
      if (payload.profile.display_name) state.name = payload.profile.display_name;
      const remoteSave = payload.profile.save_data || {};
      if (remoteSave.lastNight || remoteSave.night) {
        localStorage.setItem('nightshift.checkpoint', JSON.stringify({ map: remoteSave.map || remoteSave.lastMap || 'store', night: remoteSave.night || remoteSave.lastNight, checkpoint: { completedTasks: remoteSave.completedTasks || [], shiftElapsed: remoteSave.shiftElapsed || 0 }, savedAt: payload.profile.updated_at || new Date().toISOString() }));
      }
      saveLocal();
    }
  } catch { /* local storage is the offline fallback */ }
}

function menuShell(content: string, eyebrow = 'AN INTERACTIVE HORROR EXPERIENCE') {
  app.innerHTML = `<main class="menu-screen"><div class="menu-grain"></div><header class="topbar"><div class="brand-mark"><span class="brand-dot"></span> NIGHTSHIFT / INTERACTIVE</div><div class="top-status"><span class="status-light"></span> SYSTEM ONLINE</div></header><section class="menu-content"><div class="eyebrow">${eyebrow}</div>${content}</section><footer class="menu-footer"><span>24/7 MART — EMPLOYEE TERMINAL</span><span>BUILD 0.1.0 / EARLY ACCESS</span></footer></main>`;
}
function renderMainMenu() {
  state.gameActive = false;
  state.game?.dispose(); state.game = null;
  menuShell(`<div class="title-screen-layout"><section class="title-screen-hero"><div class="hero-kicker"><span class="live-dot"></span> LAST SHIFT // 03:00 AM</div><h1 class="main-title">NIGHT<br><span>SHIFT</span></h1><div class="subtitle">THE LAST CUSTOMER</div><p class="tagline">Your shift ends at 6 AM. Some customers don't want to leave.</p><div class="menu-actions"><button class="primary-btn menu-action" id="new-game"><span class="action-icon">▶</span><span class="action-copy"><b>NEW SHIFT</b><small>Begin a new night</small></span><span class="action-arrow">↗</span></button><button class="menu-btn menu-action" id="continue"><span class="action-icon">↻</span><span class="action-copy"><b>CONTINUE SHIFT</b><small>${state.completedNights}/5 nights cleared</small></span><span class="action-arrow">→</span></button><button class="menu-btn menu-action" id="multiplayer"><span class="action-icon">♟</span><span class="action-copy"><b>ONLINE CO-OP</b><small>1–4 employees · play together</small></span><span class="action-arrow">→</span></button><button class="menu-btn menu-action" id="settings"><span class="action-icon">⚙</span><span class="action-copy"><b>SETTINGS</b><small>Graphics and controls</small></span><span class="action-arrow">→</span></button><button class="menu-btn menu-action" id="credits"><span class="action-icon">ⓘ</span><span class="action-copy"><b>CREDITS</b><small>About this project</small></span><span class="action-arrow">→</span></button></div><div class="menu-bottom-note"><span>WASD TO MOVE · MOUSE TO LOOK · E TO INTERACT</span><span>HEADPHONES RECOMMENDED</span></div></section><aside class="title-screen-side"><div class="store-preview"><div class="preview-top"><span>CAM 01 // SALES FLOOR</span><b>REC <i></i></b></div><div class="store-neon">24/7</div><div class="store-aisle aisle-left"></div><div class="store-aisle aisle-right"></div><div class="store-counter"></div><div class="store-door"></div><div class="preview-bottom"><span>LIVE SECURITY FEED</span><span>NO SIGNAL? NO EXIT.</span></div></div><div class="threat-strip"><div class="threat-heading">INCIDENT LOG <span>/// NIGHT 01</span></div><div class="threat-cards"><div class="threat-card"><span class="threat-silhouette"></span><b>UNKNOWN</b><small>LAST SEEN: AISLE 03</small></div><div class="threat-card threat-card-red"><span class="threat-eye">●</span><b>UNREGISTERED</b><small>DO NOT APPROACH</small></div></div></div><div class="equipment-strip"><div><span>▰</span><small>FLASHLIGHT</small></div><div><span>⌕</span><small>KEYS</small></div><div><span>▣</span><small>CAMERAS</small></div><div><span>♥</span><small>VITALS</small></div></div></aside></div>`, 'NIGHT OPERATIONS // EMPLOYEE CHECK-IN');
  document.querySelector('#new-game')?.addEventListener('click', () => renderSetup(false));
  document.querySelector('#continue')?.addEventListener('click', () => { const checkpoint = safeJson(localStorage.getItem('nightshift.checkpoint'), null); if (checkpoint?.night > state.completedNights && checkpoint.night <= 5) { state.selectedNight = checkpoint.night; if (state.unlockedMaps.includes(checkpoint.map)) state.selectedMap = checkpoint.map; } else { state.selectedNight = Math.min(5, Math.max(1, state.completedNights + 1)); state.selectedMap = 'store'; } renderSetup(false); });
  document.querySelector('#multiplayer')?.addEventListener('click', () => renderMultiplayer());
  document.querySelector('#settings')?.addEventListener('click', () => renderSettings());
  document.querySelector('#credits')?.addEventListener('click', () => renderInfo('CREDITS', 'A small independent horror-game prototype. Built with Three.js, TypeScript, Socket.IO and PostgreSQL.', renderMainMenu));
}
function renderSetup(multiplayer: boolean) {
  const mapCards = (Object.keys(MAP_NAMES) as MapId[]).map(map => `<button class="map-card ${map === state.selectedMap ? 'selected' : ''}" data-map="${map}"><span class="map-thumb ${map}"></span><b>${MAP_NAMES[map]}</b><small>${map === 'store' ? 'CAMPAIGN LOCATION' : 'SIDE INVESTIGATION'}</small>${state.unlockedMaps.includes(map) ? '' : '<i>AVAILABLE IN FULL CAMPAIGN</i>'}</button>`).join('');
  menuShell(`<button class="back-link" id="back">← BACK</button><h2 class="section-title">${multiplayer ? 'SET UP YOUR LOBBY' : 'PREPARE FOR THE SHIFT'}</h2><p class="section-copy">Pick a location. The night only gets longer from here.</p><div class="setup-label">LOCATION</div><div class="map-grid">${mapCards}</div><div class="setup-row"><label>EMPLOYEE NAME<input id="player-name" maxlength="24" value="${escapeHtml(state.name)}" /></label><label>NIGHT<select id="night-select">${NIGHTS.map((n, i) => `<option value="${i + 1}" ${i + 1 === state.selectedNight ? 'selected' : ''} ${i + 1 > Math.max(1, state.completedNights + 1) ? 'disabled' : ''}>NIGHT ${i + 1} — ${n.toUpperCase()}</option>`).join('')}</select></label></div><button class="primary-btn wide" id="confirm-setup">${multiplayer ? 'CREATE ONLINE LOBBY' : 'CLOCK IN'} <span>↗</span></button>`, 'EMPLOYEE CONFIGURATION');
  document.querySelector('#back')?.addEventListener('click', multiplayer ? renderMultiplayer : renderMainMenu);
  document.querySelectorAll<HTMLButtonElement>('[data-map]').forEach(button => button.addEventListener('click', () => {
    const map = button.dataset.map as MapId;
    if (!state.unlockedMaps.includes(map)) { toast('This location unlocks as the campaign expands.'); return; }
    state.selectedMap = map; renderSetup(multiplayer);
  }));
  document.querySelector('#confirm-setup')?.addEventListener('click', () => {
    state.name = (document.querySelector<HTMLInputElement>('#player-name')?.value || 'Night Worker').trim().slice(0, 24) || 'Night Worker';
    localStorage.setItem('nightshift.name', state.name);
    state.selectedNight = Number(document.querySelector<HTMLSelectElement>('#night-select')?.value || 1);
    if (multiplayer) createLobby(); else startGame(false);
  });
}
function renderMultiplayer() {
  menuShell(`<button class="back-link" id="back">← BACK</button><h2 class="section-title">NOBODY WORKS ALONE.</h2><p class="section-copy">Invite up to three other employees. Keep your radio close.</p><div class="online-panel"><div class="online-top"><span class="status-light"></span> MULTIPLAYER SERVICE <b id="online-status">CONNECTING...</b></div><div class="online-actions"><button class="primary-btn" id="create-lobby">CREATE PRIVATE LOBBY ↗</button><button class="menu-btn" id="quick-match">FIND PUBLIC SHIFT <small>JOIN AN OPEN LOBBY</small></button></div><div class="join-row"><input id="join-code" maxlength="6" placeholder="ENTER 6-CHARACTER CODE" /><button class="outline-btn" id="join-lobby">JOIN</button></div><p class="fine-print">Online co-op requires a reachable game server. Singleplayer remains available offline.</p></div>`, 'NETWORK / CO-OP OPERATIONS');
  document.querySelector('#back')?.addEventListener('click', renderMainMenu);
  const socket = ensureSocket();
  socket.on('connect', () => { const e = document.querySelector('#online-status'); if (e) e.textContent = 'CONNECTED'; });
  socket.on('disconnect', () => { const e = document.querySelector('#online-status'); if (e) e.textContent = 'RECONNECTING'; });
  document.querySelector('#create-lobby')?.addEventListener('click', () => renderSetup(true));
  document.querySelector('#quick-match')?.addEventListener('click', () => {
    socket.emit('lobby:quick-match', { playerId: state.playerId, name: state.name, map: 'store' }, (result: any) => result?.ok ? showLobby(result.room) : toast(result?.error || 'Matchmaking failed.'));
  });
  document.querySelector('#join-lobby')?.addEventListener('click', () => {
    const code = document.querySelector<HTMLInputElement>('#join-code')?.value.trim().toUpperCase();
    if (!code || code.length !== 6) return toast('Enter the six-character lobby code.');
    socket.emit('lobby:join', { code, playerId: state.playerId, name: state.name }, (result: any) => result?.ok ? showLobby(result.room) : toast(result?.error || 'Could not join lobby.'));
  });
}
function ensureSocket() {
  if (state.socket) return state.socket;
  state.socket = io({ transports: ['websocket', 'polling'], reconnection: true, reconnectionAttempts: Infinity, timeout: 8000 });
  let shouldResumeLobby = false;
  state.socket.on('disconnect', () => { if (state.multiplayer) shouldResumeLobby = true; });
  state.socket.on('connect', () => {
    if (shouldResumeLobby) {
      shouldResumeLobby = false;
      const code = localStorage.getItem('nightshift.lobbyCode');
      if (code) state.socket?.emit('lobby:resume', { code, playerId: state.playerId, name: state.name }, (result: any) => { if (!result?.ok) toast(result?.error || 'Could not reconnect to the lobby.'); });
    }
  });
  state.socket.on('lobby:joined', (payload: any) => { state.lobby = payload.room; state.multiplayer = true; localStorage.setItem('nightshift.lobbyCode', payload.room.code); if (state.gameActive) state.game?.setPlayers(payload.room.players); else showLobby(payload.room); });
  state.socket.on('room:update', (room: LobbyView) => { state.lobby = room; if (!state.gameActive) updateLobbyView(room); else state.game?.setPlayers(room.players); });
  state.socket.on('game:started', (snapshot: any) => { if (!state.gameActive) { state.lobby = { ...state.lobby!, started: true }; startGame(true, snapshot); } });
  state.socket.on('game:snapshot', (snapshot: any) => state.game?.applySnapshot(snapshot));
  state.socket.on('task:updated', (payload: any) => state.game?.setCompletedTasks(payload.completed));
  state.socket.on('horror:event', (payload: any) => state.game?.serverHorror(payload));
  state.socket.on('player:hit', (payload: any) => state.game?.takeDamage(payload.damage || 20, payload.source));
  state.socket.on('player:revived', () => state.game?.revive());
  state.socket.on('game:night-complete', (payload: any) => completeNight(payload.night));
  state.socket.on('chat:message', (message: any) => state.game?.addChat(message));
  return state.socket;
}
function createLobby() {
  const socket = ensureSocket();
  socket.emit('lobby:create', { playerId: state.playerId, name: state.name, map: state.selectedMap, night: state.selectedNight }, (result: any) => result?.ok ? showLobby(result.room) : toast(result?.error || 'Could not create lobby.'));
}
function showLobby(room: LobbyView) {
  state.lobby = room; state.multiplayer = true; state.selectedMap = room.map; state.selectedNight = room.night;
  menuShell(`<button class="back-link" id="leave-lobby">← LEAVE LOBBY</button><div class="lobby-heading"><div><h2 class="section-title">THE BREAK ROOM</h2><p class="section-copy">Waiting for the rest of the night crew.</p></div><div class="invite-code"><small>INVITE CODE</small><b>${room.code}</b><button id="copy-code">COPY</button></div></div><div class="lobby-panel"><div class="lobby-panel-top"><span>CREW ROSTER</span><span id="crew-count">${room.players.length}/4 EMPLOYEES</span></div><div id="crew-list">${room.players.map(p => crewHtml(p, room.hostId)).join('')}</div><div class="lobby-actions"><button class="outline-btn" id="ready-btn">${state.ready ? 'NOT READY' : 'READY UP'}</button><button class="primary-btn" id="start-btn" ${room.hostId !== state.playerId ? 'disabled' : ''}>START NIGHT ↗</button></div><p class="fine-print" id="lobby-hint">${room.hostId === state.playerId ? 'You are the host. Everyone must ready up before starting.' : 'Waiting for the host to start the shift.'}</p></div>`, 'MULTIPLAYER / SECURE CONNECTION');
  document.querySelector('#leave-lobby')?.addEventListener('click', () => { state.socket?.emit('lobby:leave', () => {}); state.socket?.disconnect(); state.socket = null; state.lobby = null; state.multiplayer = false; state.ready = false; localStorage.removeItem('nightshift.lobbyCode'); renderMultiplayer(); });
  document.querySelector('#copy-code')?.addEventListener('click', async () => { await navigator.clipboard?.writeText(room.code); toast('Invite code copied.'); });
  document.querySelector('#ready-btn')?.addEventListener('click', () => { state.ready = !state.ready; state.socket?.emit('player:ready', state.ready, (r: any) => { if (!r?.ok) toast(r?.error || 'Could not update ready status.'); }); });
  document.querySelector('#start-btn')?.addEventListener('click', () => state.socket?.emit('game:start', (r: any) => { if (!r?.ok) toast(r?.error || 'Could not start.'); }));
}
function crewHtml(player: PlayerView, hostId: string) {
  return `<div class="crew-member"><span class="crew-avatar" style="--player-color:${player.color}">${escapeHtml(player.name.slice(0, 1).toUpperCase())}</span><div><b>${escapeHtml(player.name)}${player.id === state.playerId ? ' (YOU)' : ''}</b><small>${player.id === hostId ? 'SHIFT LEADER' : player.connected ? 'EMPLOYEE' : 'RECONNECTING...'}</small></div><span class="ready-state ${player.ready ? 'is-ready' : ''}">${player.ready ? 'READY' : 'NOT READY'}</span></div>`;
}
function updateLobbyView(room: LobbyView) {
  const list = document.querySelector('#crew-list');
  if (list) list.innerHTML = room.players.map(p => crewHtml(p, room.hostId)).join('');
  const count = document.querySelector('#crew-count'); if (count) count.textContent = `${room.players.length}/4 EMPLOYEES`;
  const start = document.querySelector<HTMLButtonElement>('#start-btn'); if (start) start.disabled = room.hostId !== state.playerId;
}
function renderSettings() {
  menuShell(`<button class="back-link" id="back">← BACK</button><div class="page-heading"><span class="page-icon">⚙</span><div><h2 class="section-title">SETTINGS</h2><p class="section-copy">Tune your equipment before the doors lock.</p></div></div><div class="settings-panel"><div class="settings-group-title">▣ &nbsp; DISPLAY & PERFORMANCE</div><label>GRAPHICS QUALITY<select id="graphics-quality"><option value="super-low" ${state.settings.quality === 'super-low' ? 'selected' : ''}>SUPER LOW — BEST PERFORMANCE</option><option value="low" ${state.settings.quality === 'low' ? 'selected' : ''}>LOW</option><option value="medium" ${state.settings.quality === 'medium' ? 'selected' : ''}>MEDIUM — BALANCED</option><option value="high" ${state.settings.quality === 'high' ? 'selected' : ''}>HIGH — BEST VISUALS</option></select></label><div class="settings-group-title">⌖ &nbsp; CONTROLS & AUDIO</div><label>MOUSE SENSITIVITY <span id="sens-val">${state.settings.sensitivity.toFixed(4)}</span><input id="sensitivity" type="range" min="0.0008" max="0.005" step="0.0001" value="${state.settings.sensitivity}" /></label><label>FIELD OF VIEW <span id="fov-val">${state.settings.fov}°</span><input id="fov" type="range" min="60" max="100" value="${state.settings.fov}" /></label><label>MASTER VOLUME <span id="volume-val">${Math.round(state.settings.volume * 100)}%</span><input id="volume" type="range" min="0" max="1" step="0.05" value="${state.settings.volume}" /></label><label class="toggle-row">INVERT LOOK<input id="invert-y" type="checkbox" ${state.settings.invertY ? 'checked' : ''} /></label><label class="toggle-row">DISPLAY NAME<input id="display-name" maxlength="24" value="${escapeHtml(state.name)}" /></label><button class="primary-btn wide" id="save-settings">SAVE SETTINGS</button></div>`, 'SYSTEM CONFIGURATION');
  document.querySelector('#back')?.addEventListener('click', renderMainMenu);
  const bindRange = (id: string, valueId: string, format: (n: number) => string) => document.querySelector<HTMLInputElement>(`#${id}`)?.addEventListener('input', e => { const n = Number((e.target as HTMLInputElement).value); const el = document.querySelector(`#${valueId}`); if (el) el.textContent = format(n); });
  bindRange('sensitivity', 'sens-val', n => n.toFixed(4)); bindRange('fov', 'fov-val', n => `${n}°`); bindRange('volume', 'volume-val', n => `${Math.round(n * 100)}%`);
  document.querySelector('#save-settings')?.addEventListener('click', () => {
    state.settings = { sensitivity: Number((document.querySelector('#sensitivity') as HTMLInputElement).value), fov: Number((document.querySelector('#fov') as HTMLInputElement).value), volume: Number((document.querySelector('#volume') as HTMLInputElement).value), invertY: (document.querySelector('#invert-y') as HTMLInputElement).checked, quality: (document.querySelector('#graphics-quality') as HTMLSelectElement).value as 'super-low' | 'low' | 'medium' | 'high' };
    state.name = (document.querySelector<HTMLInputElement>('#display-name')?.value || 'Night Worker').trim().slice(0, 24) || 'Night Worker';
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings)); localStorage.setItem('nightshift.name', state.name); renderMainMenu();
  });
}
function renderInfo(title: string, copy: string, back: () => void) {
  menuShell(`<button class="back-link" id="back">← BACK</button><h2 class="section-title">${title}</h2><p class="section-copy">${copy}</p>`, 'EMPLOYEE NOTICE');
  document.querySelector('#back')?.addEventListener('click', back);
}
function toast(message: string) {
  const el = document.createElement('div'); el.className = 'toast'; el.textContent = message; app.append(el); setTimeout(() => el.remove(), 3200);
}

function startGame(multiplayer: boolean, snapshot?: any) {
  if (state.gameActive) return;
  state.gameActive = true;
  renderLoadingScreen(() => startGameNow(multiplayer, snapshot));
}
function renderLoadingScreen(onComplete: () => void) {
  app.innerHTML = `<main class="loading-screen" role="status" aria-live="polite">
    <div class="loading-static" aria-hidden="true"></div><div class="loading-scanlines" aria-hidden="true"></div>
    <div class="loading-frame">
      <div class="loading-brand"><span class="loading-brand-mark">N</span><span>NIGHT SHIFT <small>THE LAST CUSTOMER</small></span></div>
      <div class="loading-center"><div class="loading-warning">/// CONNECTION UNSTABLE — NIGHT OPERATIONS ///</div><div class="loading-word">LOADING<span class="loading-ellipsis">...</span></div><div class="loading-subtitle">PREPARING YOUR SHIFT</div></div>
      <div class="loading-progress-wrap"><div class="loading-progress-meta"><span id="loading-status">INITIALIZING SECURITY SYSTEMS</span><b id="loading-percent">00%</b></div><div class="loading-track"><div class="loading-progress" id="loading-progress"></div><div class="loading-glitch" aria-hidden="true"></div></div><div class="loading-footer"><span>DO NOT TURN AROUND</span><span>24/7 MART // NIGHT ${String(state.selectedNight).padStart(2, '0')}</span></div></div>
    </div>
    <div class="loading-corner loading-corner-left">CAM_01<br>NO SIGNAL</div><div class="loading-corner loading-corner-right">REC <i></i></div>
  </main>`;
  const stages = [{at:0,label:'INITIALIZING SECURITY SYSTEMS'},{at:24,label:'RESTORING STORE POWER'},{at:51,label:'CHECKING CAMERA FEEDS'},{at:76,label:'UNLOCKING FRONT DOORS'},{at:100,label:'YOUR SHIFT BEGINS NOW'}];
  let progress = 0;
  const timer = window.setInterval(() => {
    progress = Math.min(100, progress + (progress < 50 ? 7 : progress < 85 ? 5 : 3));
    const bar = document.querySelector<HTMLElement>('#loading-progress');
    const percent = document.querySelector<HTMLElement>('#loading-percent');
    const status = document.querySelector<HTMLElement>('#loading-status');
    if (bar) bar.style.width = `${progress}%`;
    if (percent) percent.textContent = `${String(progress).padStart(2, '0')}%`;
    const stage = [...stages].reverse().find(item => progress >= item.at);
    if (status && stage) status.textContent = stage.label;
    if (progress >= 100) { window.clearInterval(timer); window.setTimeout(onComplete, 320); }
  }, 115);
}
function startGameNow(multiplayer: boolean, snapshot?: any) {
  state.multiplayer = multiplayer; state.gameActive = true; state.currentNight = snapshot?.night || state.selectedNight; state.health = 100; state.battery = 100;
  app.innerHTML = `<main class="game-shell"><div id="game-canvas"></div><div class="vignette"></div><div class="hud-top"><div class="hud-brand"><span class="hud-brand-mark">N</span><span class="hud-brand-copy"><b>NIGHT SHIFT</b><small> / ${MAP_NAMES[state.selectedMap]}</small></span></div><div class="night-clock"><small>NIGHT ${state.currentNight} — ${NIGHTS[state.currentNight - 1].toUpperCase()}</small><b id="clock">12:00 AM</b></div><button class="hud-pause" id="pause">Ⅱ</button></div><div class="crosshair">+</div><div class="hud-left"><div class="objective-header"><small><span class="hud-section-icon">☷</span> SHIFT OBJECTIVES</small><span id="objective-count">0 / 9</span></div><div id="objective-list"></div><div class="survival-bars"><div><span>♥ HEALTH</span><i><b id="health-fill" style="width:100%"></b></i></div><div><span>◉ FLASHLIGHT</span><i><b id="battery-fill" style="width:100%"></b></i></div></div></div><div class="hud-bottom"><div id="interact-hint">WASD MOVE <span>·</span> E INTERACT <span>·</span> F FLASHLIGHT</div><div id="prompt"></div></div><div class="event-caption" id="event-caption"></div><div class="chat-box" id="chat-box"><div id="chat-lines"></div><form id="chat-form"><input id="chat-input" maxlength="240" placeholder="Message your crew..." /><button>↗</button></form></div><div class="game-overlay hidden" id="game-overlay"></div></main>`;
  state.game = new Game(document.querySelector<HTMLDivElement>('#game-canvas')!, multiplayer, snapshot);
  if (!snapshot) { const checkpoint = safeJson(localStorage.getItem('nightshift.checkpoint'), null); if (checkpoint?.night === state.currentNight && checkpoint?.map === state.selectedMap && checkpoint?.checkpoint) state.game.restoreCheckpoint(checkpoint.checkpoint); }
  document.querySelector('#pause')?.addEventListener('click', () => state.game?.togglePause());
  document.querySelector('#chat-form')?.addEventListener('submit', e => { e.preventDefault(); const input = document.querySelector<HTMLInputElement>('#chat-input')!; const text = input.value.trim(); if (text) { state.socket?.emit('chat:message', text); input.value = ''; } });
  document.addEventListener('keydown', handleGlobalKey);
  updateObjectiveHud([], state.selectedMap);
}
function handleGlobalKey(e: KeyboardEvent) {
  if (e.code === 'Enter' && state.multiplayer && state.gameActive && document.pointerLockElement) { const input = document.querySelector<HTMLInputElement>('#chat-input'); if (input) { document.querySelector('#chat-box')?.classList.toggle('open'); if (document.querySelector('#chat-box')?.classList.contains('open')) input.focus(); else document.exitPointerLock(); } }
}
function updateObjectiveHud(completed: string[], map: MapId) {
  const ids: TaskId[] = ['scan-1', 'scan-2', 'scan-3', 'restock-1', 'restock-2', 'clean-1', 'inspect-phone', 'check-cameras', 'lock-front-door'];
  const list = document.querySelector('#objective-list'); if (!list) return;
  list.innerHTML = ids.map(id => `<div class="objective ${completed.includes(id) ? 'done' : ''}" data-task="${id}"><span class="objective-check">${completed.includes(id) ? '✓' : '·'}</span>${TASK_LABELS[id]}</div>`).join('');
  const count = document.querySelector('#objective-count'); if (count) count.textContent = `${completed.length} / ${ids.length}`;
}
function completeNight(night: number) {
  state.completedNights = Math.max(state.completedNights, night);
  state.unlockedMaps = ['store', ...(night >= 1 ? ['supermarket' as MapId] : []), ...(night >= 2 ? ['motel' as MapId] : []), ...(night >= 3 ? ['facility' as MapId] : [])];
  saveProgress({ completedNight: night }); localStorage.removeItem('nightshift.checkpoint'); state.gameActive = false; state.game?.dispose(); state.game = null;
  menuShell(`<div class="result-mark">✓</div><div class="eyebrow">SHIFT COMPLETE // 06:00 AM</div><h2 class="section-title">YOU MADE IT<br>THROUGH THE NIGHT.</h2><p class="section-copy">Night ${night} — ${NIGHTS[night - 1]} is complete. The store is quiet again. For now.</p><div class="result-stats"><span>NIGHTS CLEARED <b>${state.completedNights}/5</b></span><span>NEW LOCATION <b>${night === 1 ? 'SUPERMARKET' : night === 2 ? 'MOTEL' : night === 3 ? 'RESEARCH FACILITY' : '—'}</b></span></div><button class="primary-btn wide" id="next-night">${night < 5 ? 'CLOCK IN FOR NIGHT ' + (night + 1) : 'RETURN TO MAIN MENU'} ↗</button>`, 'END OF SHIFT REPORT');
  document.querySelector('#next-night')?.addEventListener('click', () => { if (night < 5) { state.selectedNight = night + 1; state.selectedMap = 'store'; renderSetup(false); } else renderMainMenu(); });
}
function gameOver() {
  state.gameActive = false; state.game?.dispose(); state.game = null;
  menuShell(`<div class="result-mark danger">×</div><div class="eyebrow">EMPLOYEE STATUS // MISSING</div><h2 class="section-title">THE SHIFT<br>IS OVER.</h2><p class="section-copy">The last customer is still inside. Your employee record has been left open.</p><button class="primary-btn wide" id="retry">TRY AGAIN</button><button class="menu-btn" id="home">RETURN TO MAIN MENU</button>`, 'INCIDENT REPORT');
  document.querySelector('#retry')?.addEventListener('click', () => startGame(false)); document.querySelector('#home')?.addEventListener('click', renderMainMenu);
}

class Game {
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(state.settings.fov, innerWidth / innerHeight, 0.1, 90);
  private renderer: THREE.WebGLRenderer;
  private clock = new THREE.Clock();
  private player = new THREE.Group();
  private obstacles: THREE.Box3[] = [];
  private interactables: THREE.Object3D[] = [];
  private keys = new Set<string>();
  // Spawn facing the checkout/front windows (+Z), so W moves into the store.
  private yaw = Math.PI;
  private pitch = 0;
  private moveSpeed = 3.6;
  private isPaused = false;
  private elapsed = 0;
  private completed = new Set<string>();
  private taskIds: TaskId[] = ['scan-1','scan-2','scan-3','restock-1','restock-2','clean-1','inspect-phone','check-cameras','lock-front-door'];
  private flashlightOn = true;
  private flashlight: THREE.SpotLight;
  private flashlightFill: THREE.SpotLight;
  private flashlightBeam: THREE.Mesh;
  private flashlightTarget = new THREE.Object3D();
  private flashlightFillTarget = new THREE.Object3D();
  private flashlightScareTimer = 0;
  private battery = 100;
  private health = 100;
  private enemy: THREE.Group | null = null;
  private enemyActive = false;
  private customers: THREE.Group[] = [];
  private remotePlayers = new Map<string, THREE.Group>();
  private localPlayerId = state.playerId;
  private multiplayer: boolean;
  private snapshotAt = 0;
  private inputTimer = 0;
  private autosaveTimer = 0;
  private directorTimer = 0;
  private nextEvent = 24;
  private captionTimer = 0;
  private audioCtx: AudioContext | null = null;
  private ambientGain: GainNode | null = null;
  private disposed = false;
  private raf = 0;
  private lastInteractable: THREE.Object3D | null = null;
  private startElapsed = 0;
  private currentMap: MapId;
  private mapLabel: string;
  private lobbySnapshot: any;
  private lastEnemyPosition = new THREE.Vector3(0, 0, -9);
  private pauseOverlay: HTMLElement;

  constructor(private mount: HTMLDivElement, multiplayer: boolean, snapshot?: any) {
    this.multiplayer = multiplayer; this.currentMap = multiplayer ? (state.lobby?.map || 'store') : state.selectedMap;
    this.mapLabel = MAP_NAMES[this.currentMap]; this.lobbySnapshot = snapshot;
    const quality = (state.settings.quality || 'medium') as 'super-low' | 'low' | 'medium' | 'high';
    const graphics = { 'super-low': { pixelRatio: 0.65, shadows: false }, low: { pixelRatio: 0.85, shadows: false }, medium: { pixelRatio: 1.2, shadows: true }, high: { pixelRatio: 1.7, shadows: true } }[quality];
    this.renderer = new THREE.WebGLRenderer({ antialias: quality === 'high' || quality === 'medium', powerPreference: quality === 'super-low' || quality === 'low' ? 'low-power' : 'high-performance' });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, graphics.pixelRatio)); this.renderer.setSize(innerWidth, innerHeight);
    this.renderer.shadowMap.enabled = graphics.shadows; this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping; this.renderer.toneMappingExposure = 0.88;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.mount.append(this.renderer.domElement);
    this.scene.background = new THREE.Color('#030506'); this.scene.fog = new THREE.FogExp2('#090e10', 0.052);
    this.camera.position.set(0, 1.65, 0); this.camera.rotation.order = 'YXZ'; this.yaw = 0; this.camera.rotation.set(0, this.yaw, 0, 'YXZ'); this.player.position.set(0, 0, 10); this.player.add(this.camera); this.scene.add(this.player);
    // Layered, camera-mounted flashlight: a tight high-intensity hotspot plus a softer
    // wide spill. Both follow the camera exactly, so the beam stays aligned while looking.
    const flashlight = new THREE.SpotLight(0xe5f0ff, 245, 42, Math.PI / 8.2, 0.58, 1.05);
    flashlight.position.set(0, 0, 0); flashlight.target = this.flashlightTarget;
    flashlight.castShadow = state.settings.quality === 'high' || state.settings.quality === 'medium';
    flashlight.shadow.mapSize.set(graphicsShadowMapSize() * 2, graphicsShadowMapSize() * 2);
    flashlight.shadow.bias = -0.00012; flashlight.shadow.normalBias = 0.025;
    this.camera.add(flashlight); this.camera.add(this.flashlightTarget);
    this.flashlightTarget.position.set(0, 0, -1);
    const fill = new THREE.SpotLight(0xb9d5ff, 52, 27, Math.PI / 4.1, 0.82, 1.25);
    fill.position.set(0, 0, 0); fill.target = this.flashlightFillTarget;
    this.camera.add(fill); this.camera.add(this.flashlightFillTarget);
    this.flashlightFillTarget.position.set(0, 0, -1);
    const beamGeometry = new THREE.ConeGeometry(2.55, 18, 40, 1, true);
    const beamMaterial = new THREE.MeshBasicMaterial({ color: 0xbcd7ff, transparent: true, opacity: 0.052, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
    const beam = new THREE.Mesh(beamGeometry, beamMaterial);
    beam.rotation.x = Math.PI / 2; beam.position.set(0, 0, -9);
    beam.renderOrder = 1; this.camera.add(beam);
    this.flashlight = flashlight; this.flashlightFill = fill; this.flashlightBeam = beam;
    this.buildMap(); this.buildAtmosphere(); this.buildCustomers(); this.buildEnemy();
    this.pauseOverlay = document.querySelector('#game-overlay')!;
    this.bindControls(); this.setupAudio();
    if (snapshot) this.applySnapshot(snapshot);
    this.animate();
  }

  private mat(color: string, roughness = 0.82, metalness = 0) { return new THREE.MeshStandardMaterial({ color, roughness, metalness }); }
  private box(parent: THREE.Object3D, name: string, pos: [number,number,number], size: [number,number,number], material: THREE.Material, action?: string) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material); mesh.position.set(...pos); mesh.name = name; mesh.castShadow = true; mesh.receiveShadow = true;
    if (action) { mesh.userData.action = action; this.interactables.push(mesh); }
    parent.add(mesh); return mesh;
  }
  private addObstacle(pos: [number,number,number], size: [number,number,number], material: THREE.Material, action?: string, name = '') {
    const mesh = this.box(this.scene, name, pos, size, material, action);
    if (!action) this.obstacles.push(new THREE.Box3().setFromObject(mesh).expandByScalar(-0.12));
    return mesh;
  }
  private buildMap() {
    const mapColors: Record<MapId, { wall: string; floor: string; accent: string }> = {
      store: { wall: '#657071', floor: '#3c4848', accent: '#d29d45' },
      supermarket: { wall: '#697378', floor: '#414c50', accent: '#86a7a0' },
      motel: { wall: '#635c58', floor: '#4a403b', accent: '#bb835b' },
      facility: { wall: '#53646a', floor: '#343e43', accent: '#76b8bd' }
    };
    const palette = mapColors[this.currentMap];
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(26, 26), new THREE.MeshStandardMaterial({ color: palette.floor, roughness: 0.24, metalness: 0.18 })); floor.rotation.x = -Math.PI / 2; floor.position.y = 0; floor.receiveShadow = true; this.scene.add(floor);
    const ceiling = new THREE.Mesh(new THREE.PlaneGeometry(26, 26), this.mat('#1d2427')); ceiling.rotation.x = Math.PI / 2; ceiling.position.y = 4.8; this.scene.add(ceiling);
    const wallMat = this.mat(palette.wall), dark = this.mat('#252d30'), metal = this.mat('#667175', 0.34, 0.64), wood = this.mat('#51483d'), label = this.mat(palette.accent, 0.5);
    this.addObstacle([0, 2.4, -12.7], [26, 4.8, 0.5], wallMat); this.addObstacle([0, 2.4, 12.7], [26, 4.8, 0.5], wallMat);
    this.addObstacle([-12.7, 2.4, 0], [0.5, 4.8, 26], wallMat); this.addObstacle([12.7, 2.4, 0], [0.5, 4.8, 26], wallMat);
    // Front entrance: the glass doors and their frame.
    const glass = new THREE.MeshPhysicalMaterial({ color: '#91aeb4', roughness: 0.13, metalness: 0.2, transmission: 0.52, transparent: true, opacity: 0.42 });
    this.box(this.scene, 'front glass', [-1.35, 1.45, 12.42], [2.35, 2.9, 0.1], glass);
    this.box(this.scene, 'front glass', [1.35, 1.45, 12.42], [2.35, 2.9, 0.1], glass);
    this.box(this.scene, 'door frame', [0, 2.98, 12.35], [5.2, 0.18, 0.3], metal);
    const sign = this.box(this.scene, 'sign panel', [0, 4.0, -12.37], [8.2, 0.65, 0.16], dark);
    this.addTextSign(sign, this.currentMap === 'store' ? '24 / 7 MART' : this.mapLabel, palette.accent);
    // Checkout counter and working register.
    this.addObstacle([0, 0.62, 8.4], [7.4, 1.15, 1.45], wood);
    const register = this.box(this.scene, 'cash register', [-1.1, 1.42, 7.86], [0.95, 0.48, 0.66], dark, 'register');
    this.box(this.scene, 'register screen', [-1.1, 1.71, 7.79], [0.72, 0.32, 0.05], this.mat('#9bb6a0', 0.4));
    this.box(this.scene, 'scanner glass', [0.15, 1.22, 7.78], [0.65, 0.035, 0.65], this.mat('#9d3530', 0.22, 0.2));
    for (let i = 0; i < 3; i++) { const item = this.box(this.scene, `checkout item ${i + 1}`, [0.95 + i * 0.72, 1.45, 8.1], [0.38, 0.46, 0.36], this.mat(['#b34f43','#5e8c78','#c4a35c'][i]), 'scan'); item.userData.label = 'Scan product'; }
    // Aisles. Each shelf has an interaction target and visible product blocks.
    const shelfPositions: [number, number, string][] = [[-5.2,-3.2,'restock-1'],[0,-3.2,'restock-2'],[5.2,-3.2,'restock-1'],[-5.2,2.2,'restock-2'],[5.2,2.2,'restock-1']];
    shelfPositions.forEach(([x,z,action], i) => {
      this.addObstacle([x, 1.0, z], [2.25, 2.0, 3.5], metal);
      this.box(this.scene, `shelf-${i}`, [x, 2.05, z], [2.32, 0.12, 3.58], dark);
      const shelfAction = this.box(this.scene, `shelf restock ${i}`, [x, 1.0, z + 1.95], [2.2, 1.2, 0.12], label, action);
      shelfAction.userData.label = 'Restock shelf';
      for (let row = 0; row < 3; row++) for (let col = 0; col < 4; col++) {
        const colors = ['#a8443b','#b69c53','#547b72','#8b9cad','#b5b1a7'];
        this.box(this.scene, `product-${i}-${row}-${col}`, [x - 0.77 + col * 0.5, 0.46 + row * 0.48, z - 0.86], [0.32, 0.36, 0.34], this.mat(colors[(i + row + col) % colors.length]));
      }
    });
    // Cleanable spill.
    const spill = new THREE.Mesh(new THREE.CircleGeometry(0.78, 32), new THREE.MeshStandardMaterial({ color: '#313e42', roughness: 0.18, metalness: 0.2 }));
    spill.rotation.x = -Math.PI / 2; spill.position.set(3.2, 0.025, 6.0); spill.name = 'wet floor spill'; spill.userData.action = 'clean'; spill.userData.label = 'Clean the spill'; this.scene.add(spill); this.interactables.push(spill);
    // Telephone, security desk/camera monitor and front door control.
    this.addObstacle([-8.7, 0.72, 7.8], [2.2, 1.4, 1.2], wood);
    const phone = this.box(this.scene, 'telephone', [-8.7, 1.58, 7.45], [0.72, 0.24, 0.52], this.mat('#a13b34'), 'phone'); phone.userData.label = 'Answer the telephone';
    this.box(this.scene, 'phone cord', [-8.7, 1.48, 7.48], [0.06, 0.18, 0.06], dark);
    this.addObstacle([8.0, 0.8, 7.8], [2.6, 1.6, 1.3], metal);
    const monitor = this.box(this.scene, 'security monitor', [8.0, 1.85, 7.1], [1.65, 0.95, 0.22], this.mat('#101d20'), 'cameras'); monitor.userData.label = 'Check security cameras';
    this.box(this.scene, 'monitor glow', [8.0, 1.85, 6.97], [1.38, 0.68, 0.025], this.mat('#8ba29b', 0.35, 0.1));
    const lock = this.box(this.scene, 'door lock panel', [3.35, 1.5, 11.95], [0.38, 0.66, 0.22], label, 'lock'); lock.userData.label = 'Lock the front door';
    // Decorative ceiling fixtures and store details.
    for (let x = -8; x <= 8; x += 4) {
      const fixture = this.box(this.scene, 'fluorescent fixture', [x, 4.66, -1], [2.65, 0.08, 0.35], this.mat('#d5d7c9', 0.22));
      const light = new THREE.PointLight(0xdce8dd, 12, 12, 2); light.position.set(x, 4.3, -1); light.castShadow = false; this.scene.add(light);
      fixture.userData.light = light;
    }
    for (let i = 0; i < 6; i++) this.box(this.scene, `poster-${i}`, [-10.9 + i * 4.2, 2.8, -12.43], [1.25, 1.1, 0.045], label);
    // Additional rooms hint at the locked staff-only back area.
    this.addObstacle([-8.8, 1.4, -9.8], [0.24, 2.8, 4.5], wood);
    const staffDoor = this.box(this.scene, 'staff only door', [-8.8, 1.35, -8.4], [0.18, 2.6, 1.6], dark); staffDoor.userData.action = 'staff'; staffDoor.userData.label = 'Staff only — locked'; this.interactables.push(staffDoor);
    // Floor grime, dried stains and scattered debris for a less sterile environment.
    const grimeMat = new THREE.MeshStandardMaterial({ color: '#101719', roughness: 0.98, transparent: true, opacity: 0.62, depthWrite: false });
    const rustMat = new THREE.MeshStandardMaterial({ color: '#321716', roughness: 0.96, transparent: true, opacity: 0.72, depthWrite: false });
    for (let i = 0; i < 18; i++) {
      const stain = new THREE.Mesh(new THREE.CircleGeometry(0.18 + Math.random() * 0.58, 9), i % 4 === 0 ? rustMat : grimeMat);
      stain.rotation.x = -Math.PI / 2; stain.rotation.z = Math.random() * Math.PI;
      stain.position.set(-10.5 + Math.random() * 21, 0.018 + i * 0.0002, -10 + Math.random() * 19);
      stain.scale.set(0.6 + Math.random() * 1.8, 0.35 + Math.random() * 1.2, 1); this.scene.add(stain);
    }
    const debrisMat = this.mat('#171d1e', 0.96);
    for (let i = 0; i < 22; i++) {
      const debris = new THREE.Mesh(new THREE.BoxGeometry(0.08 + Math.random() * 0.24, 0.025, 0.12 + Math.random() * 0.22), debrisMat);
      debris.position.set(-10 + Math.random() * 20, 0.035, -9 + Math.random() * 17);
      debris.rotation.y = Math.random() * Math.PI; debris.castShadow = true; this.scene.add(debris);
    }
    const pipeMat = this.mat('#303a3b', 0.42, 0.72);
    for (let x = -9; x <= 9; x += 6) {
      const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 18, 8), pipeMat);
      pipe.rotation.z = Math.PI / 2; pipe.position.set(x, 4.42, -5.8); this.scene.add(pipe);
    }
    this.scene.add(new THREE.HemisphereLight(0x82908f, 0x090c0d, 0.42));
    const keyLight = new THREE.DirectionalLight(0x9aadb0, 0.16); keyLight.position.set(-6, 10, 5); keyLight.castShadow = true; keyLight.shadow.mapSize.set(graphicsShadowMapSize(), graphicsShadowMapSize()); this.scene.add(keyLight);
  }
  private addTextSign(mesh: THREE.Mesh, text: string, color: string) {
    // Canvas text is generated locally; no external texture dependency.
    const canvas = document.createElement('canvas'); canvas.width = 1024; canvas.height = 128;
    const ctx = canvas.getContext('2d')!; ctx.clearRect(0, 0, canvas.width, canvas.height); ctx.fillStyle = color; ctx.font = 'bold 76px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, 512, 64);
    const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace;
    const textPlane = new THREE.Mesh(new THREE.PlaneGeometry(7.4, 0.45), new THREE.MeshBasicMaterial({ map: texture, transparent: true })); textPlane.position.set(0, 4, -12.27); this.scene.add(textPlane);
  }
  private buildAtmosphere() {
    const outsideGlow = new THREE.PointLight(0x435b61, 4.5, 14); outsideGlow.position.set(0, 2.6, 13.4); this.scene.add(outsideGlow);
    const emergency = new THREE.PointLight(0x8f1717, 2.2, 10, 2); emergency.position.set(-8.3, 2.5, -9.8); this.scene.add(emergency);
    const sickly = new THREE.PointLight(0x9aaf91, 1.4, 8, 2); sickly.position.set(7.8, 2.1, -5.2); this.scene.add(sickly);
    const rain = new THREE.Group();
    const rainCount = ({ 'super-low': 12, low: 35, medium: 70, high: 100 } as Record<string, number>)[state.settings.quality || 'medium'];
    for (let i = 0; i < rainCount; i++) {
      const drop = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.16, 0.012), new THREE.MeshBasicMaterial({ color: '#829da6', transparent: true, opacity: 0.23 }));
      drop.position.set((Math.random() - 0.5) * 24, Math.random() * 5, 13 + Math.random() * 8); drop.userData.fall = 3 + Math.random() * 2; rain.add(drop);
    }
    this.scene.add(rain); (this as any).rain = rain;
    const hum = new THREE.PointLight(0xc2d6cf, 0.65, 7); hum.position.set(-10.5, 2.4, -1); this.scene.add(hum);
  }
  private createHumanModel(appearance: { jacket: string; pants: string; skin: string; hair: string; accent: string }) {
    const root = new THREE.Group();
    const jacket = this.mat(appearance.jacket, 0.88), pants = this.mat(appearance.pants, 0.94);
    const skin = this.mat(appearance.skin, 0.82), hair = this.mat(appearance.hair, 0.98);
    const shirt = this.mat(appearance.accent, 0.78), dark = this.mat('#151a1c', 0.82);
    const trim = this.mat('#8c806c', 0.52, 0.18), eyeWhite = this.mat('#dedbd0', 0.46), iris = this.mat('#635e52', 0.42);
    const mesh = (geometry: THREE.BufferGeometry, material: THREE.Material, position: [number,number,number]) => {
      const part = new THREE.Mesh(geometry, material); part.position.set(...position); part.castShadow=true; part.receiveShadow=true; return part;
    };

    // Layered clothing and a more natural shoulder/waist silhouette.
    const hips=mesh(new THREE.CapsuleGeometry(0.255,0.22,5,12),pants,[0,0.72,0]); hips.scale.set(1.05,0.78,0.88); root.add(hips);
    const torso=mesh(new THREE.CapsuleGeometry(0.31,0.53,6,16),jacket,[0,1.19,0]); torso.scale.set(1.13,1.02,0.83); root.add(torso);
    const shoulders=mesh(new THREE.SphereGeometry(0.34,16,12),jacket,[0,1.45,0]); shoulders.scale.set(1.28,0.6,0.78); root.add(shoulders);
    root.add(mesh(new THREE.BoxGeometry(0.205,0.57,0.045),shirt,[0,1.18,0.254]));
    root.add(mesh(new THREE.BoxGeometry(0.018,0.58,0.022),trim,[0,1.19,0.282]));
    for(const side of [-1,1]){
      const lapel=mesh(new THREE.BoxGeometry(0.13,0.36,0.055),jacket,[side*0.105,1.34,0.285]); lapel.rotation.z=side*0.2; root.add(lapel);
      root.add(mesh(new THREE.BoxGeometry(0.15,0.16,0.035),jacket,[side*0.205,1.12,0.265]));
      root.add(mesh(new THREE.BoxGeometry(0.16,0.045,0.045),trim,[side*0.205,1.205,0.28]));
      for(let button=0;button<3;button++) root.add(mesh(new THREE.SphereGeometry(0.018,7,6),trim,[side*0.04,1.38-button*0.16,0.292]));
    }
    root.add(mesh(new THREE.BoxGeometry(0.105,0.12,0.028),trim,[-0.205,1.31,0.295]));
    root.add(mesh(new THREE.BoxGeometry(0.055,0.018,0.01),shirt,[-0.205,1.32,0.313]));
    root.add(mesh(new THREE.BoxGeometry(0.49,0.075,0.34),dark,[0,0.79,0]));
    root.add(mesh(new THREE.BoxGeometry(0.085,0.06,0.025),trim,[0,0.79,0.183]));

    // Neck, jawline, ears, layered hair and readable facial features.
    root.add(mesh(new THREE.CylinderGeometry(0.085,0.1,0.19,12),skin,[0,1.62,0]));
    const head=new THREE.Group(); head.position.set(0,1.78,0); root.add(head);
    const skull=mesh(new THREE.SphereGeometry(0.218,24,18),skin,[0,0.04,0]); skull.scale.set(0.92,1.1,0.9); head.add(skull);
    const jaw=mesh(new THREE.SphereGeometry(0.16,18,12),skin,[0,-0.075,0.035]); jaw.scale.set(0.95,0.62,0.82); head.add(jaw);
    const cap=mesh(new THREE.SphereGeometry(0.226,20,14),hair,[0,0.16,-0.018]); cap.scale.set(1.02,0.58,1); head.add(cap);
    const fringe=mesh(new THREE.SphereGeometry(0.19,16,10),hair,[0,0.15,0.105]); fringe.scale.set(1.08,0.34,0.55); head.add(fringe);
    for(const side of [-1,1]){
      head.add(mesh(new THREE.SphereGeometry(0.052,12,10),skin,[side*0.207,0.015,0]));
      const socket=mesh(new THREE.SphereGeometry(0.048,12,8),skin,[side*0.079,0.055,0.178]); socket.scale.set(1.2,0.7,0.62); head.add(socket);
      const white=mesh(new THREE.SphereGeometry(0.032,12,10),eyeWhite,[side*0.079,0.055,0.207]); white.scale.set(1.05,0.72,0.65); head.add(white);
      head.add(mesh(new THREE.SphereGeometry(0.018,10,8),iris,[side*0.079,0.055,0.225]));
      head.add(mesh(new THREE.SphereGeometry(0.009,8,6),dark,[side*0.079,0.055,0.234]));
      const brow=mesh(new THREE.BoxGeometry(0.095,0.023,0.034),hair,[side*0.079,0.115,0.193]); brow.rotation.z=side*-0.08; head.add(brow);
      const lock=mesh(new THREE.CapsuleGeometry(0.055,0.15,4,8),hair,[side*0.18,0.08,0.015]); lock.rotation.z=side*-0.12; head.add(lock);
      head.add(mesh(new THREE.SphereGeometry(0.034,10,8),dark,[side*0.226,0.02,0.008]));
    }
    const nose=mesh(new THREE.SphereGeometry(0.038,12,10),skin,[0,0.012,0.224]); nose.scale.set(0.78,1.22,0.8); head.add(nose);
    head.add(mesh(new THREE.BoxGeometry(0.075,0.012,0.018),dark,[0,-0.105,0.194]));

    const arms=[], forearms=[], legs=[];
    for(const side of [-1,1]){
      const arm=new THREE.Group(); arm.position.set(side*0.37,1.43,0); root.add(arm);
      const sleeve=mesh(new THREE.CapsuleGeometry(0.13,0.32,5,10),jacket,[0,-0.2,0]); sleeve.rotation.z=side*-0.08; arm.add(sleeve);
      const forearm=new THREE.Group(); forearm.position.set(0,-0.39,0); arm.add(forearm);
      forearm.add(mesh(new THREE.CapsuleGeometry(0.095,0.31,5,10),jacket,[0,-0.16,0.015]));
      forearm.add(mesh(new THREE.CylinderGeometry(0.096,0.087,0.075,12),trim,[0,-0.3,0.015]));
      const hand=mesh(new THREE.SphereGeometry(0.075,12,10),skin,[0,-0.38,0.035]); hand.scale.set(0.82,1.12,0.82); forearm.add(hand);
      for(let finger=0;finger<4;finger++) forearm.add(mesh(new THREE.CapsuleGeometry(0.012,0.055,3,5),skin,[-0.038+finger*0.025,-0.435,0.075]));
      arms.push(arm); forearms.push(forearm);
      const leg=new THREE.Group(); leg.position.set(side*0.16,0.72,0); root.add(leg);
      leg.add(mesh(new THREE.CapsuleGeometry(0.135,0.34,5,10),pants,[0,-0.18,0]));
      leg.add(mesh(new THREE.CapsuleGeometry(0.105,0.31,5,10),pants,[0,-0.48,0]));
      leg.add(mesh(new THREE.CylinderGeometry(0.112,0.108,0.08,12),dark,[0,-0.64,0]));
      leg.add(mesh(new THREE.BoxGeometry(0.22,0.15,0.37),dark,[0,-0.71,0.075]));
      leg.add(mesh(new THREE.BoxGeometry(0.23,0.035,0.38),trim,[0,-0.79,0.075]));
      legs.push(leg);
    }
    root.add(mesh(new THREE.BoxGeometry(0.13,0.16,0.11),dark,[0.22,0.82,0.16]));
    root.userData.walkCycle={leftArm:arms[0],rightArm:arms[1],leftForearm:forearms[0],rightForearm:forearms[1],leftLeg:legs[0],rightLeg:legs[1],head};
    return root;
  }

  private buildCustomers() {
    for (let i = 0; i < 2; i++) {
      const customer = this.createHumanModel({
        jacket: i === 0 ? '#26343a' : '#51433c',
        pants: i === 0 ? '#172126' : '#292523',
        skin: i === 0 ? '#927767' : '#ad8b74',
        hair: i === 0 ? '#171b1d' : '#30251f',
        accent: i === 0 ? '#a9a18b' : '#777d78'
      });
      customer.position.set(i === 0 ? -2.7 : 7.0, 0, i === 0 ? -7 : -5.2);
      customer.userData.waypoint = new THREE.Vector3(i === 0 ? 2.4 : -5.4, 0, i === 0 ? 4 : 1);
      customer.userData.speed = 0.28 + i * 0.08;
      customer.userData.suspicious = i === 1;
      customer.userData.phase = i * 1.7;
      this.scene.add(customer); this.customers.push(customer);
    }
  }
  private buildEnemy() {
    const entity=new THREE.Group();
    const shadow=new THREE.MeshStandardMaterial({color:'#050708',roughness:1});
    const charcoal=new THREE.MeshStandardMaterial({color:'#111719',roughness:0.98});
    const bone=new THREE.MeshStandardMaterial({color:'#77766d',roughness:0.88});
    const rust=new THREE.MeshStandardMaterial({color:'#482523',roughness:0.92});
    const mesh=(geometry:THREE.BufferGeometry,material:THREE.Material,position:[number,number,number])=>{
      const part=new THREE.Mesh(geometry,material); part.position.set(...position); part.castShadow=true; part.receiveShadow=true; return part;
    };
    const coat=mesh(new THREE.ConeGeometry(0.62,1.7,12,3),shadow,[0,0.92,0]); coat.scale.set(1,1,0.78); entity.add(coat);
    const torso=mesh(new THREE.CapsuleGeometry(0.34,0.88,7,14),charcoal,[0,1.72,0]); torso.scale.set(1.05,1.15,0.72); entity.add(torso);
    const voidChest=mesh(new THREE.SphereGeometry(0.22,16,12),shadow,[0,1.75,0.235]); voidChest.scale.set(0.72,1.1,0.3); entity.add(voidChest);
    for(let rib=0;rib<5;rib++){
      const detail=mesh(new THREE.TorusGeometry(0.19+rib*0.015,0.018,5,18,Math.PI),bone,[0,1.98-rib*0.13,0.255]);
      detail.rotation.x=Math.PI/2; entity.add(detail);
    }
    for(const side of [-1,1]){
      const shoulder=mesh(new THREE.SphereGeometry(0.36,14,10),shadow,[side*0.38,2.08,0]); shoulder.scale.set(1.25,0.72,0.8); entity.add(shoulder);
    }
    const arms=[],legs=[];
    for(const side of [-1,1]){
      const arm=new THREE.Group(); arm.position.set(side*0.42,1.98,0); arm.rotation.z=side*-0.14; entity.add(arm);
      arm.add(mesh(new THREE.CapsuleGeometry(0.125,0.5,5,10),charcoal,[0,-0.29,0]));
      const forearm=new THREE.Group(); forearm.position.y=-0.55; arm.add(forearm);
      forearm.add(mesh(new THREE.CapsuleGeometry(0.09,0.52,5,10),shadow,[0,-0.28,0]));
      forearm.add(mesh(new THREE.SphereGeometry(0.105,10,8),charcoal,[0,-0.56,0.025]));
      for(let finger=0;finger<4;finger++){
        const talon=mesh(new THREE.ConeGeometry(0.024,0.24,6),bone,[-0.075+finger*0.05,-0.69,0.075]); talon.rotation.x=Math.PI; forearm.add(talon);
      }
      arms.push(arm);
      const leg=new THREE.Group(); leg.position.set(side*0.18,0.66,0); entity.add(leg);
      leg.add(mesh(new THREE.CapsuleGeometry(0.14,0.53,5,10),shadow,[0,-0.3,0]));
      leg.add(mesh(new THREE.CapsuleGeometry(0.09,0.34,5,10),charcoal,[0,-0.7,0]));
      leg.add(mesh(new THREE.BoxGeometry(0.22,0.13,0.34),shadow,[0,-0.88,0.07])); legs.push(leg);
    }
    for(let i=0;i<7;i++){
      const tail=mesh(new THREE.BoxGeometry(0.11+(i%3)*0.035,0.68+(i%2)*0.22,0.05),shadow,[-0.45+i*0.15,0.79+(i%2)*0.04,0.11]);
      tail.rotation.z=(i-3)*0.09; tail.rotation.x=(i%2?0.12:-0.08); entity.add(tail);
    }
    const hood=new THREE.Mesh(new THREE.SphereGeometry(0.37,18,14,0,Math.PI*2,0,Math.PI*0.65),shadow);
    hood.position.set(0,2.55,-0.035); hood.scale.set(1.08,1.15,0.92); hood.castShadow=true; entity.add(hood);
    const face=new THREE.Group(); face.position.set(0,2.52,0.12); entity.add(face);
    const skull=mesh(new THREE.SphereGeometry(0.255,20,16),bone,[0,0,0]); skull.scale.set(0.78,1.25,0.82); face.add(skull);
    face.add(mesh(new THREE.SphereGeometry(0.22,16,12),shadow,[0,0.01,0.155]));
    for(const side of [-1,1]){
      face.add(mesh(new THREE.SphereGeometry(0.067,12,10),rust,[side*0.095,0.045,0.23]));
      face.add(mesh(new THREE.SphereGeometry(0.032,10,8),new THREE.MeshBasicMaterial({color:'#f14a32'}),[side*0.095,0.045,0.27]));
      const brow=mesh(new THREE.BoxGeometry(0.15,0.045,0.06),shadow,[side*0.1,0.13,0.22]); brow.rotation.z=side*0.18; face.add(brow);
    }
    face.add(mesh(new THREE.BoxGeometry(0.18,0.035,0.035),shadow,[0,-0.11,0.24]));
    const glow=new THREE.PointLight(0xc52d22,0.85,3.2); glow.position.set(0,0.04,0.34); face.add(glow);
    // Broken antler-like protrusions, exposed teeth and an uneven silhouette.
    const hornMat = new THREE.MeshStandardMaterial({ color: '#3a3933', roughness: 0.9 });
    for (const side of [-1, 1]) {
      const horn = mesh(new THREE.ConeGeometry(0.075, 0.62, 7), hornMat, [side * 0.24, 2.88, -0.02]);
      horn.rotation.z = side * -0.34; horn.rotation.x = side * 0.12; entity.add(horn);
      const spike = mesh(new THREE.ConeGeometry(0.055, 0.48, 6), bone, [side * 0.48, 2.22, -0.04]);
      spike.rotation.z = side * -1.1; entity.add(spike);
    }
    const mouth = mesh(new THREE.BoxGeometry(0.2, 0.075, 0.035), shadow, [0, -0.13, 0.31]); face.add(mouth);
    for (let tooth = 0; tooth < 6; tooth++) {
      const fang = mesh(new THREE.ConeGeometry(0.018, 0.085, 5), bone, [-0.075 + tooth * 0.03, -0.16, 0.34]);
      fang.rotation.x = Math.PI; face.add(fang);
    }
    const collar = mesh(new THREE.TorusGeometry(0.29, 0.055, 6, 14), rust, [0, 2.28, 0]); collar.rotation.x = Math.PI / 2; entity.add(collar);
    entity.userData.limbs={leftArm:arms[0],rightArm:arms[1],leftLeg:legs[0],rightLeg:legs[1]};
    entity.position.set(0,0,-10.7); entity.visible=false; this.scene.add(entity); this.enemy=entity;
  }

  private bindControls() {
    const canvas = this.renderer.domElement;
    canvas.addEventListener('click', () => { if (!this.isPaused && !document.pointerLockElement) canvas.requestPointerLock(); });
    document.addEventListener('mousemove', this.onMouseMove);
    document.addEventListener('keydown', this.onKeyDown); document.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onWindowBlur);
    window.addEventListener('resize', this.onResize);
    document.addEventListener('pointerlockchange', this.onPointerLock);
  }
  private onMouseMove = (e: MouseEvent) => {
    if (document.pointerLockElement !== this.renderer.domElement || this.isPaused) return;
    this.yaw -= e.movementX * state.settings.sensitivity;
    this.pitch -= e.movementY * state.settings.sensitivity * (state.settings.invertY ? -1 : 1);
    this.pitch = THREE.MathUtils.clamp(this.pitch, -1.42, 1.42);
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
  };
  private onKeyDown = (e: KeyboardEvent) => {
    if(['KeyW','KeyA','KeyS','KeyD','ArrowUp','ArrowLeft','ArrowDown','ArrowRight'].includes(e.code)) e.preventDefault();
    this.keys.add(e.code);
    if (e.code === 'KeyE' && !e.repeat) this.interact();
    if (e.code === 'KeyF' && !e.repeat) { this.flashlightOn = !this.flashlightOn; const active = this.flashlightOn && this.battery > 0; this.flashlight.visible = active; this.flashlightFill.visible = active; this.flashlightBeam.visible = active; this.soundClick(); }
    if (e.code === 'KeyR' && !e.repeat) this.tryRevive();
    if (e.code === 'Escape') this.togglePause();
  };
  private onKeyUp = (e: KeyboardEvent) => this.keys.delete(e.code);
  private onWindowBlur = () => this.keys.clear();
  private onResize = () => { this.camera.aspect = innerWidth / innerHeight; this.camera.updateProjectionMatrix(); this.renderer.setSize(innerWidth, innerHeight); };
  private onPointerLock = () => { if (document.pointerLockElement !== this.renderer.domElement && !this.isPaused) this.showPrompt('CLICK TO LOOK AROUND', ''); };
  private setupAudio() {
    const start = () => {
      if (this.audioCtx) return;
      const Ctx = window.AudioContext || (window as any).webkitAudioContext; if (!Ctx) return;
      this.audioCtx = new Ctx(); this.ambientGain = this.audioCtx.createGain(); this.ambientGain.gain.value = state.settings.volume * 0.12; this.ambientGain.connect(this.audioCtx.destination);
      const osc = this.audioCtx.createOscillator(); osc.type = 'triangle'; osc.frequency.value = 47;
      const filter = this.audioCtx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 110;
      osc.connect(filter); filter.connect(this.ambientGain); osc.start();
    };
    this.renderer.domElement.addEventListener('click', start, { once: true });
  }
  private playTone(freq: number, duration = 0.2, type: OscillatorType = 'sine', gain = 0.15) {
    if (!this.audioCtx) return;
    const osc = this.audioCtx.createOscillator(), vol = this.audioCtx.createGain(); osc.type = type; osc.frequency.value = freq;
    vol.gain.setValueAtTime(gain * state.settings.volume, this.audioCtx.currentTime); vol.gain.exponentialRampToValueAtTime(0.001, this.audioCtx.currentTime + duration);
    osc.connect(vol); vol.connect(this.audioCtx.destination); osc.start(); osc.stop(this.audioCtx.currentTime + duration);
  }
  private soundClick() { this.playTone(220, 0.07, 'square', 0.04); }
  private showCaption(text: string, duration = 4) {
    const el = document.querySelector('#event-caption'); if (!el) return; el.textContent = text; el.classList.add('visible'); this.captionTimer = duration;
  }
  private showPrompt(title: string, detail: string) {
    const el = document.querySelector('#prompt'); if (el) el.innerHTML = title ? `<b>${escapeHtml(title)}</b>${detail ? `<small>${escapeHtml(detail)}</small>` : ''}` : '';
  }
  private raycastInteractable() {
    const ray = new THREE.Raycaster(); ray.setFromCamera(new THREE.Vector2(0, 0), this.camera);
    const hits = ray.intersectObjects(this.interactables, true);
    return hits.find(hit => hit.distance < 3.25 && hit.object.userData.action)?.object || null;
  }
  private interact() {
    if (this.isPaused || !state.gameActive || !document.pointerLockElement) return;
    const target = this.raycastInteractable();
    if (!target) { this.showCaption('Nothing useful within reach.', 1.5); return; }
    const action = target.userData.action;
    if (action === 'register') { this.registerReady = true; this.showCaption('REGISTER READY — scan the items on the counter.'); this.playTone(660, 0.1); return; }
    if (action === 'scan') {
      if (!this.registerReady) { this.showCaption('Step up to the register first.'); return; }
      const task = (['scan-1', 'scan-2', 'scan-3'] as TaskId[]).find(id => !this.completed.has(id));
      if (task) { this.completeTask(task); this.showCaption('BEEP. Item scanned.'); this.playTone(880, 0.09, 'square', 0.08); }
      else this.showCaption('The order is complete.');
      return;
    }
    if (action === 'restock-1' || action === 'restock-2') {
      const task: TaskId = action === 'restock-1' ? 'restock-1' : 'restock-2';
      if (this.completeTask(task)) { this.showCaption('Shelf restocked. Keep moving.'); this.playTone(440, 0.12); }
      else this.showCaption('That shelf is already stocked.');
      return;
    }
    if (action === 'clean') { if (this.completeTask('clean-1')) { target.visible = false; this.showCaption('The spill is gone.'); this.playTone(520, 0.14); } else this.showCaption('The floor is already clean.'); return; }
    if (action === 'phone') { if (this.completeTask('inspect-phone')) { this.showCaption('PHONE: “You were not supposed to come back.”', 6); this.playTone(86, 0.9, 'sawtooth', 0.12); } else this.showCaption('The line is dead.'); return; }
    if (action === 'cameras') { if (this.completeTask('check-cameras')) { this.showCaption('CAM 03: A customer is standing behind you.', 5); this.playTone(110, 0.45, 'sawtooth'); } else this.showCaption('The monitor only shows static.'); return; }
    if (action === 'lock') { if (this.completeTask('lock-front-door')) { this.showCaption('Front doors locked. Do not unlock them.'); this.playTone(170, 0.24, 'square', 0.1); } else this.showCaption('The front door is already locked.'); return; }
    if (action === 'staff') { this.showCaption('STAFF ONLY. The handle will not turn.'); this.playTone(72, 0.4, 'triangle'); }
  }
  private completeTask(task: TaskId) {
    if (this.completed.has(task)) return false;
    if (this.multiplayer) state.socket?.emit('task:complete', task, (result: any) => { if (!result?.ok) toast(result?.error || 'Task could not sync.'); });
    else { this.completed.add(task); updateObjectiveHud([...this.completed], this.currentMap); saveProgress({ completedTasks: [...this.completed], shiftElapsed: this.elapsed, map: this.currentMap, night: state.currentNight }); }
    return true;
  }
  private updateProductInteractions() {
    // Product boxes become scanner targets only after the register has been approached.
    if (!this.registerReady) {
      const reg = this.interactables.find(o => o.userData.action === 'register');
      if (reg && this.player.position.distanceTo(reg.getWorldPosition(new THREE.Vector3())) < 2.9) this.registerReady = true;
    }
  }
  private registerReady = false;
  private tryRevive() {
    if (!this.multiplayer || !state.lobby) return;
    const nearby = state.lobby.players.find(p => p.id !== state.playerId && p.dead && Math.hypot(p.x - this.player.position.x, p.z - this.player.position.z) < 3);
    if (!nearby) return;
    state.socket?.emit('player:revive', nearby.id, (result: any) => result?.ok ? this.showCaption(`You helped ${nearby.name} back up.`) : this.showCaption(result?.error || 'Revive failed.'));
  }
  private readMovementInput() {
    // QWERTY physical key mapping. Do not infer movement from keyboard characters.
    const forward = (this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0) - (this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0);
    const strafe = (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0) - (this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0);
    return {forward,strafe};
  }
  // Shared swept-step collision for the player and AI actors. Resolve X and Z
  // separately so actors slide along walls instead of getting stuck on corners.
  private moveActorWithCollision(actor: THREE.Object3D, dx: number, dz: number, radius = 0.32, height = 1.9) {
    // Use a circular actor footprint against each obstacle rectangle. A square
    // Box3 actor footprint falsely blocks the empty corners around shelves,
    // counters and desks, making their collision feel larger than the models.
    const blocked = (x: number, z: number) => {
      const actorBottom = actor.position.y;
      const actorTop = actorBottom + height;
      return this.obstacles.some(obstacle => {
        if (actorTop <= obstacle.min.y || actorBottom >= obstacle.max.y) return false;
        const closestX = THREE.MathUtils.clamp(x, obstacle.min.x, obstacle.max.x);
        const closestZ = THREE.MathUtils.clamp(z, obstacle.min.z, obstacle.max.z);
        const offsetX = x - closestX;
        const offsetZ = z - closestZ;
        return offsetX * offsetX + offsetZ * offsetZ < radius * radius;
      });
    };
    const nextX = actor.position.x + dx;
    if (!blocked(nextX, actor.position.z)) actor.position.x = nextX;
    const nextZ = actor.position.z + dz;
    if (!blocked(actor.position.x, nextZ)) actor.position.z = nextZ;
  }
  private moveLocal(dt: number) {
    const input=this.readMovementInput();
    if(this.multiplayer){
      this.inputTimer+=dt;
      if(this.inputTimer>=0.05){
        this.inputTimer=0;
        state.socket?.emit('player:input',{forward:input.forward,strafe:input.strafe,yaw:this.yaw});
      }
      return;
    }
    // Standard FPS axes derived from yaw only: W forward, A left, S back, D right.
    const forwardDirection = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const rightDirection = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    const direction = forwardDirection.multiplyScalar(input.forward).addScaledVector(rightDirection, input.strafe);
    if(direction.lengthSq()) direction.normalize().multiplyScalar(this.moveSpeed*dt);
    this.moveActorWithCollision(this.player, direction.x, direction.z, 0.34, 1.85);
  }
  private director(dt: number) {
    this.elapsed += dt;
    this.autosaveTimer += dt;
    if (this.autosaveTimer >= 15) { this.autosaveTimer = 0; saveProgress({ completedTasks: [...this.completed], shiftElapsed: this.elapsed, map: this.currentMap, night: state.currentNight }); }
    const hours = Math.min(6, Math.floor(this.elapsed / 60)); const minutes = Math.floor((this.elapsed % 60));
    const clock = document.querySelector('#clock'); if (clock) clock.textContent = `${(12 + hours) % 12 || 12}:${String(minutes).padStart(2, '0')} ${hours >= 6 ? 'AM' : 'AM'}`;
    if (this.elapsed >= 360) { if (!this.multiplayer) completeNight(state.currentNight); return; }
    this.directorTimer += dt;
    if (this.directorTimer > this.nextEvent) {
      this.directorTimer = 0; this.nextEvent = 27 + Math.random() * 25;
      const events = [
        () => { this.flickerLights(); this.showCaption('The fluorescent lights begin to hum louder.', 4); },
        () => { this.showCaption('A voice over the intercom: “Attention, employees...”', 5); this.playTone(310, 0.7, 'sawtooth', 0.035); },
        () => { this.showCaption('Something taps on the glass from outside.', 4); this.playTone(95, 0.25, 'square', 0.12); },
        () => { this.showCaption('The security monitor just changed by itself.', 4); this.playTone(125, 0.5, 'triangle', 0.08); }
      ];
      events[Math.floor(Math.random() * events.length)]();
    }
    if (this.elapsed > 72 && state.currentNight >= 2 && !this.multiplayer) this.enemyActive = true;
    if (this.elapsed > 85 && state.currentNight >= 3 && this.customers[1]) this.customers[1].userData.suspicious = true;
    if (this.battery > 0 && this.flashlightOn) {
      this.battery = Math.max(0, this.battery - dt * 0.36);
      // A little electrical instability as the cell runs down, without random harsh strobing.
      const chargeFactor = 0.82 + (this.battery / 100) * 0.18;
      const pulse = 0.985 + Math.sin(this.elapsed * 17) * 0.015;
      let fearFlicker = 1;
      let beamOpacity = 0.052;
      this.flashlightScareTimer = Math.max(0, this.flashlightScareTimer - dt);
      if (this.enemyActive && this.enemy) {
        const threat = this.enemy.position.clone().sub(this.player.position);
        const distance = threat.length();
        threat.y = 0;
        const forward = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
        const inBeam = distance < 15 && threat.normalize().dot(forward) > 0.48;
        if (inBeam && distance < 11) {
          const danger = THREE.MathUtils.clamp((11 - distance) / 11, 0, 1);
          fearFlicker = Math.random() < danger * 0.22 ? 0.08 : 0.58 + Math.random() * 0.42;
          beamOpacity = 0.018 + Math.random() * 0.025;
          if (distance < 8 && this.flashlightScareTimer === 0) {
            this.flashlightScareTimer = 8 + Math.random() * 9;
            this.showCaption('…DON’T LET IT GET CLOSE.', 2.2);
            this.playTone(42, 0.65, 'sawtooth', 0.09);
          }
        }
      }
      this.flashlight.intensity = 245 * chargeFactor * pulse * fearFlicker;
      this.flashlightFill.intensity = 52 * chargeFactor * (fearFlicker < 0.2 ? 0.12 : 1);
      (this.flashlightBeam.material as THREE.MeshBasicMaterial).opacity = beamOpacity;
      if (this.battery === 0) {
        this.flashlight.visible = false; this.flashlightFill.visible = false; this.flashlightBeam.visible = false;
        this.showCaption('Flashlight battery depleted.', 3);
      }
    }
    const batteryBar = document.querySelector<HTMLElement>('#battery-fill'); if (batteryBar) batteryBar.style.width = `${this.battery}%`;
    this.updateProductInteractions();
  }
  private flickerLights() {
    const fixtures = this.scene.children.filter(o => o.name === 'fluorescent fixture');
    fixtures.forEach((f, i) => { const light = f.userData.light as THREE.PointLight; if (light) { light.intensity = 0; setTimeout(() => { if (!this.disposed) light.intensity = 12; }, 160 + i * 130); } });
  }
  private updateActors(dt: number) {
    this.customers.forEach((customer, index) => {
      const staring = customer.userData.suspicious && this.elapsed > 55;
      if (staring) {
        customer.lookAt(this.camera.position.x, customer.position.y, this.camera.position.z);
        if (Math.random() < 0.002) this.showCaption('The customer is staring directly at you.', 3);
      } else {
        const waypoint = customer.userData.waypoint as THREE.Vector3;
        if (customer.position.distanceTo(waypoint) < 0.7) waypoint.set(index ? -4.8 : 4.2, 0, index ? -6 : 5);
        const dir = waypoint.clone().sub(customer.position); dir.y = 0;
        if (dir.lengthSq()) {
          const step = dir.normalize().multiplyScalar(customer.userData.speed * dt);
          const before = customer.position.clone();
          this.moveActorWithCollision(customer, step.x, step.z, 0.34, 1.85);
          // If a shelf blocks the route, choose a different aisle target rather than walking in place.
          if (customer.position.distanceTo(before) < 0.0005 && Math.random() < 0.035) {
            waypoint.set(index ? 8.8 : -8.8, 0, index ? 4.5 : -5.5);
          }
        }
        customer.lookAt(waypoint.x, customer.position.y, waypoint.z);
      }
      const walk = Math.sin(this.elapsed * 5 + Number(customer.userData.phase || 0)) * (staring ? 0.04 : 0.42);
      const cycle = customer.userData.walkCycle;
      if (cycle) {
        cycle.leftArm.rotation.x = walk * 0.65; cycle.rightArm.rotation.x = -walk * 0.65;
        cycle.leftForearm.rotation.x = -0.08 + Math.abs(walk) * 0.12;
        cycle.rightForearm.rotation.x = -0.08 + Math.abs(walk) * 0.12;
        cycle.leftLeg.rotation.x = -walk * 0.8; cycle.rightLeg.rotation.x = walk * 0.8;
        cycle.head.rotation.y = staring ? Math.sin(this.elapsed * 1.3) * 0.035 : 0;
      }
    });
    for(const avatar of this.remotePlayers.values()){
      const cycle=avatar.userData.walkCycle; if(!cycle) continue;
      avatar.userData.walkPhase=Number(avatar.userData.walkPhase||0)+dt*(avatar.userData.walking?9:2);
      const gait=avatar.userData.walking?Math.sin(avatar.userData.walkPhase)*0.42:0;
      cycle.leftArm.rotation.x=gait*0.65; cycle.rightArm.rotation.x=-gait*0.65;
      cycle.leftLeg.rotation.x=-gait*0.8; cycle.rightLeg.rotation.x=gait*0.8;
      avatar.position.y=avatar.userData.walking?Math.abs(Math.sin(avatar.userData.walkPhase*2))*0.035:0;
    }
    if (this.enemy) {
      this.enemy.visible = this.enemyActive;
      if (this.enemyActive && !this.multiplayer) {
        const target = this.player.position.clone(); target.y = 0;
        const dir = target.sub(this.enemy.position); const dist = dir.length();
        if (dist > 1.25) {
          const step = dir.normalize().multiplyScalar((state.currentNight >= 4 ? 1.4 : 0.86) * dt);
          this.moveActorWithCollision(this.enemy, step.x, step.z, 0.48, 3.2);
        }
        this.enemy.lookAt(this.player.position.x, 1.2, this.player.position.z);
        const gait = Math.sin(this.elapsed * 3.2) * 0.16;
        const limbs = this.enemy.userData.limbs;
        if (limbs) {
          limbs.leftArm.rotation.x = gait; limbs.rightArm.rotation.x = -gait * 0.7;
          limbs.leftLeg.rotation.x = -gait * 0.45; limbs.rightLeg.rotation.x = gait * 0.45;
        }
        if (dist < 1.55 && Math.random() < 0.015) this.takeDamage(10, 'The Customer');
      }
      if (this.multiplayer && this.enemyActive) this.enemy.position.lerp(this.lastEnemyPosition, 0.45);
    }
    const rain = (this as any).rain as THREE.Group;
    rain?.children.forEach(drop => { drop.position.y -= drop.userData.fall * dt; if (drop.position.y < 0) drop.position.y = 5; });
  }
  private updatePrompt() {
    const target = this.raycastInteractable();
    if (target !== this.lastInteractable) {
      this.lastInteractable = target;
      if (target) this.showPrompt(`E — ${target.userData.label || target.name}`, ''); else this.showPrompt('', '');
    }
    if (!target && !document.pointerLockElement && !this.isPaused) this.showPrompt('CLICK TO RESUME LOOK', '');
  }
  private showPause() {
    this.isPaused = true; document.exitPointerLock(); this.pauseOverlay.classList.remove('hidden');
    this.pauseOverlay.innerHTML = `<div class="pause-card"><div class="eyebrow">EMPLOYEE BREAK</div><h2>SHIFT PAUSED</h2><p>The store is still waiting.</p><button class="primary-btn wide" id="resume">RETURN TO SHIFT</button><button class="menu-btn" id="quit">ABANDON SHIFT</button></div>`;
    document.querySelector('#resume')?.addEventListener('click', () => { this.isPaused = false; this.pauseOverlay.classList.add('hidden'); });
    document.querySelector('#quit')?.addEventListener('click', () => { if (this.multiplayer) state.socket?.emit('lobby:leave', () => {}); this.dispose(); state.multiplayer = false; state.lobby = null; localStorage.removeItem('nightshift.lobbyCode'); renderMainMenu(); });
  }
  togglePause() { if (!state.gameActive) return; if (this.isPaused) { this.isPaused = false; this.pauseOverlay.classList.add('hidden'); } else this.showPause(); }
  private animate = () => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.animate);
    const dt = Math.min(this.clock.getDelta(), 0.05);
    if (!this.isPaused) {
      this.moveLocal(dt); this.director(dt); this.updateActors(dt); this.updatePrompt();
      if (this.captionTimer > 0) { this.captionTimer -= dt; if (this.captionTimer <= 0) document.querySelector('#event-caption')?.classList.remove('visible'); }
      if (this.multiplayer) this.snapshotAt += dt;
    }
    this.renderer.render(this.scene, this.camera);
  };
  restoreCheckpoint(checkpoint: any) {
    this.elapsed = Math.max(0, Math.min(359, Number(checkpoint.shiftElapsed) || 0));
    this.completed = new Set(Array.isArray(checkpoint.completedTasks) ? checkpoint.completedTasks : []);
    updateObjectiveHud([...this.completed], this.currentMap);
    this.showCaption('Your last checkpoint has been restored.', 3);
  }
  applySnapshot(snapshot: any) {
    if (!snapshot) return;
    this.setCompletedTasks(snapshot.completedTasks || []);
    if (snapshot.elapsed > this.elapsed) this.elapsed = snapshot.elapsed;
    if (snapshot.enemy) { this.enemyActive = Boolean(snapshot.enemy.active); this.lastEnemyPosition.set(snapshot.enemy.x, 0, snapshot.enemy.z); }
    if (Array.isArray(snapshot.players)) this.setPlayers(snapshot.players);
  }
  setCompletedTasks(tasks: string[]) {
    const changed = tasks.length !== this.completed.size || tasks.some(task => !this.completed.has(task));
    this.completed = new Set(tasks); updateObjectiveHud(tasks, this.currentMap);
    if (changed) saveProgress({ completedTasks: tasks, shiftElapsed: this.elapsed, map: this.currentMap, night: state.currentNight });
  }
  setPlayers(players: PlayerView[]) {
    if (!this.multiplayer) return;
    players.forEach(data => {
      if (data.id === this.localPlayerId) {
        this.player.position.x = THREE.MathUtils.damp(this.player.position.x, data.x, 12, 0.05);
        this.player.position.z = THREE.MathUtils.damp(this.player.position.z, data.z, 12, 0.05);
        return;
      }
      let avatar = this.remotePlayers.get(data.id);
      if (!avatar) {
        const uniform = data.color || '#b8c0c8';
        avatar = this.createHumanModel({ jacket: uniform, pants: '#20292c', skin: '#927b6d', hair: '#171a1c', accent: '#c3a16f' });
        this.scene.add(avatar); this.remotePlayers.set(data.id, avatar);
      }
      const previous=avatar.userData.lastPosition as THREE.Vector3|undefined;
      const nextPosition=new THREE.Vector3(data.x,0,data.z);
      avatar.userData.walking=Boolean(previous&&previous.distanceTo(nextPosition)>0.006);
      avatar.userData.lastPosition=nextPosition;
      avatar.visible = data.connected && !data.dead; avatar.position.set(data.x, 0, data.z);
      // Human model front is +Z; local camera forward is -Z.
      avatar.rotation.y = data.yaw + Math.PI;
    });
  }
  serverHorror(payload: any) { this.showCaption(payload?.message || 'Something is close.', 4); this.flickerLights(); this.playTone(80, 0.7, 'sawtooth', 0.12); }
  takeDamage(amount: number, source = 'Unknown') {
    if (this.health <= 0) return;
    this.health = Math.max(0, this.health - amount); state.health = this.health;
    const bar = document.querySelector<HTMLElement>('#health-fill'); if (bar) bar.style.width = `${this.health}%`;
    this.playTone(55, 0.4, 'sawtooth', 0.18); this.showCaption(`${source.toUpperCase()} — YOU HAVE BEEN HURT.`, 2.5);
    if (this.health === 0) { if (this.multiplayer) state.socket?.emit('player:down'); else gameOver(); }
  }
  revive() { this.health = 45; const bar = document.querySelector<HTMLElement>('#health-fill'); if (bar) bar.style.width = '45%'; this.showCaption('You are back on your feet.'); }
  addChat(message: any) {
    const box = document.querySelector('#chat-lines'); if (!box) return;
    const line = document.createElement('div'); line.className = 'chat-line'; line.innerHTML = `<b>${escapeHtml(message.name)}:</b> ${escapeHtml(message.text)}`; box.append(line); box.scrollTop = box.scrollHeight;
  }
  dispose() {
    if (this.disposed) return; this.disposed = true; cancelAnimationFrame(this.raf);
    document.removeEventListener('mousemove', this.onMouseMove); document.removeEventListener('keydown', this.onKeyDown); document.removeEventListener('keydown', handleGlobalKey); document.removeEventListener('keyup', this.onKeyUp); window.removeEventListener('blur', this.onWindowBlur); window.removeEventListener('resize', this.onResize); document.removeEventListener('pointerlockchange', this.onPointerLock);
    if (document.pointerLockElement) document.exitPointerLock();
    this.renderer.dispose(); this.audioCtx?.close(); this.renderer.domElement.remove();
  }
}

loadProgress().finally(renderMainMenu);
