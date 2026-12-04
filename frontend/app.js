'use strict';

(() => {
  const STORAGE_KEY_API = 'smarthome_api_key';
  const STORAGE_KEY_THEME = 'smarthome_theme';

  const state = {
    boards: [],
    schedules: [],
    scenes: [],
    sensors: { energy: [], tank: [], historyEnergy: [], rules: [] },
    irRemotes: [],
    backups: [],
    availableMatterEndpoints: [],
    mqttConnected: false,
    socketConnected: false,
    activeFilter: 'ALL',
    searchQuery: '',
    apiKey: localStorage.getItem(STORAGE_KEY_API) || '',
    socket: null,
  };

  // SVG icon registry for switch tiles
  const ICONS = {
    bulb: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7c.7.6 1 1.4 1 2.3h6c0-.9.3-1.7 1-2.3A7 7 0 0 0 12 2z"/></svg>',
    fan: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 12c0-3 2.5-5 5-5s3 2 1 4-5 1-6 1zm0 0c3 0 5 2.5 5 5s-2 3-4 1-1-5-1-6zm0 0c0 3-2.5 5-5 5s-3-2-1-4 5-1 6-1zm0 0c-3 0-5-2.5-5-5s2-3 4-1 1 5 1 6z"/></svg>',
    plug: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22v-5M9 8V2M15 8V2M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8h12z"/></svg>',
    tv: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="6" width="20" height="13" rx="2"/><path d="M8 21h8M12 19v2"/></svg>',
    ac: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="8" rx="2"/><path d="M7 16c0 2-1 3-1 4M12 16v4M17 16c0 2 1 3 1 4"/></svg>',
    pump: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/></svg>',
    gate: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V6a4 4 0 0 1 8 0v4"/></svg>',
  };

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  let toastTimer = null;
  function showToast(message, isError = false) {
    const el = document.getElementById('toast');
    el.textContent = message;
    el.className = `toast ${isError ? 'error' : ''}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
  }

  // Theme handling
  function applyTheme(theme) {
    const chosen = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', chosen);
    localStorage.setItem(STORAGE_KEY_THEME, chosen);
    document.getElementById('themeIconSun').classList.toggle('hidden', chosen === 'light');
    document.getElementById('themeIconMoon').classList.toggle('hidden', chosen === 'dark');
  }

  // Secured fetch wrapper
  async function apiFetch(url, options = {}) {
    const headers = {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    };
    if (state.apiKey) {
      headers['x-api-key'] = state.apiKey;
    }

    const response = await fetch(url, { ...options, headers });
    const data = await response.json().catch(() => ({}));

    if (response.status === 401) {
      openModal('apiKeyModal');
      throw new Error(data.error || 'Authentication required');
    }
    if (!response.ok) {
      throw new Error(data.error || `Request failed (${response.status})`);
    }
    return data;
  }

  // Status badges & KPIs
  function updateConnectionBadges() {
    const mqttEl = document.getElementById('mqttBadge');
    const mqttText = document.getElementById('mqttBadgeText');
    mqttEl.className = `status-pill ${state.mqttConnected ? 'status-online' : 'status-offline'}`;
    mqttText.textContent = state.mqttConnected ? 'MQTT Connected' : 'MQTT Offline';

    const sockEl = document.getElementById('socketBadge');
    const sockText = document.getElementById('socketBadgeText');
    sockEl.className = `status-pill ${state.socketConnected ? 'status-online' : 'status-offline'}`;
    sockText.textContent = state.socketConnected ? 'Live Sync ON' : 'WS Disconnected';
  }

  function updateKpis() {
    const totalRelays = state.boards.reduce((acc, b) => acc + b.relays.length, 0);
    const activeRelays = state.boards.reduce((acc, b) => acc + b.relays.filter((r) => r.state).length, 0);
    const onlineBoards = state.boards.filter((b) => b.online).length;
    const activeSchedules = state.schedules.filter((s) => s.enabled).length;

    document.getElementById('kpiActiveSwitches').textContent = `${activeRelays} / ${totalRelays}`;
    document.getElementById('kpiOnlineBoards').textContent = `${onlineBoards} / ${state.boards.length}`;
    document.getElementById('kpiFreeMatter').textContent = `${state.availableMatterEndpoints.length}`;
    document.getElementById('kpiSchedules').textContent = `${activeSchedules}`;
  }

  // Render Dashboard Boards & Switches
  function renderRoomFilters() {
    const bar = document.getElementById('roomFilterBar');
    const rooms = [...new Set(state.boards.map((b) => b.room))];

    const chips = [
      { key: 'ALL', label: 'All Rooms' },
      { key: 'LOCAL', label: 'Local LAN' },
      { key: 'REMOTE', label: 'Remote Internet' },
      ...rooms.map((r) => ({ key: `ROOM:${r}`, label: r })),
    ];

    bar.innerHTML = chips
      .map(
        (c) =>
          `<button class="filter-chip ${state.activeFilter === c.key ? 'active' : ''}" data-filter="${escapeHtml(c.key)}">${escapeHtml(c.label)}</button>`
      )
      .join('');
  }

  function renderBoards() {
    const grid = document.getElementById('boardsGrid');
    const q = state.searchQuery.trim().toLowerCase();

    const filtered = state.boards.filter((board) => {
      if (state.activeFilter === 'LOCAL' && board.location_type !== 'local') return false;
      if (state.activeFilter === 'REMOTE' && board.location_type !== 'remote') return false;
      if (state.activeFilter.startsWith('ROOM:')) {
        const roomName = state.activeFilter.slice(5);
        if (board.room !== roomName) return false;
      }

      if (!q) return true;
      const boardMatch =
        board.name.toLowerCase().includes(q) ||
        board.room.toLowerCase().includes(q) ||
        board.mqtt_topic.toLowerCase().includes(q);
      const relayMatch = board.relays.some(
        (r) =>
          r.name.toLowerCase().includes(q) ||
          (r.matter_endpoint && r.matter_endpoint.toLowerCase().includes(q))
      );
      return boardMatch || relayMatch;
    });

    if (filtered.length === 0) {
      grid.innerHTML = `<div class="empty-state">No matching boards or switches found.</div>`;
      return;
    }

    grid.innerHTML = filtered
      .map((board) => {
        const relaysHtml = board.relays
          .map((relay) => {
            const iconSvg = ICONS[relay.icon] || ICONS.bulb;
            return `
              <div class="relay-tile ${relay.state ? 'is-on' : ''}" data-relay-id="${relay.id}">
                <div class="relay-top">
                  <div class="relay-icon">${iconSvg}</div>
                  <button class="relay-edit-btn" data-edit-relay="${relay.id}" title="Edit switch & Matter endpoint">Edit</button>
                </div>
                <div>
                  <div class="relay-name">${escapeHtml(relay.name)}</div>
                  <div class="relay-sub">CH${relay.channel} &bull; ${relay.matter_endpoint ? `Matter: <code>${escapeHtml(relay.matter_endpoint)}</code>` : 'No Matter EP'}</div>
                </div>
                <div class="relay-bottom">
                  <span class="state-label">${relay.state ? 'ON' : 'OFF'}</span>
                  <button
                    class="switch-btn ${relay.state ? 'on' : ''}"
                    data-toggle-relay="${relay.id}"
                    data-next-state="${relay.state ? 'OFF' : 'ON'}"
                    aria-label="Toggle ${escapeHtml(relay.name)}"
                  ></button>
                </div>
              </div>
            `;
          })
          .join('');

        return `
          <article class="board-card">
            <div class="board-header">
              <div>
                <h3 class="board-title">
                  <span class="status-pill ${board.online ? 'status-online' : 'status-offline'}" style="padding:2px 7px;">
                    <span class="dot"></span>
                    ${board.online ? 'Online' : 'Offline'}
                  </span>
                  ${escapeHtml(board.name)}
                </h3>
                <div class="board-meta">
                  <span class="badge">${escapeHtml(board.room)}</span>
                  <span class="badge ${board.location_type === 'remote' ? 'badge-remote' : 'badge-local'}">
                    ${board.location_type === 'remote' ? 'Remote Wi-Fi' : 'Local LAN'}
                  </span>
                  <span class="badge"><code>${escapeHtml(board.mqtt_topic)}</code></span>
                  ${board.ip_address ? `<span class="badge">${escapeHtml(board.ip_address)}</span>` : ''}
                </div>
              </div>
              <button class="btn btn-secondary btn-sm" data-sync-board="${board.id}" title="Query live hardware state">Sync</button>
            </div>
            <div class="relays-grid">${relaysHtml}</div>
          </article>
        `;
      })
      .join('');
  }

  function renderDeviceManager() {
    const list = document.getElementById('deviceManagerList');
    if (state.boards.length === 0) {
      list.innerHTML = `<div class="empty-state">No boards configured yet.</div>`;
      return;
    }

    list.innerHTML = state.boards
      .map(
        (b) => `
        <div class="list-item">
          <div class="list-item-main">
            <div class="list-item-title">${escapeHtml(b.name)} <span class="badge">${escapeHtml(b.room)}</span></div>
            <div class="list-item-sub">
              Topic: <code>${escapeHtml(b.mqtt_topic)}</code> &bull;
              ${b.relays.length} relays &bull;
              ${b.location_type === 'remote' ? 'Remote' : 'Local'} &bull;
              ${b.online ? 'Online' : 'Offline'}
            </div>
          </div>
          <div class="list-item-actions">
            <button class="btn btn-secondary btn-sm" data-edit-board="${b.id}">Edit</button>
            <button class="btn btn-danger btn-sm" data-delete-board="${b.id}">Delete</button>
          </div>
        </div>
      `
      )
      .join('');
  }

  function renderRelaySelectDropdowns() {
    const optionsHtml = state.boards
      .map(
        (b) => `
        <optgroup label="${escapeHtml(b.room)} - ${escapeHtml(b.name)} (${escapeHtml(b.mqtt_topic)})">
          ${b.relays
            .map(
              (r) =>
                `<option value="${r.id}">${escapeHtml(r.name)} (CH${r.channel}${r.matter_endpoint ? ` / ${escapeHtml(r.matter_endpoint)}` : ''})</option>`
            )
            .join('')}
        </optgroup>
      `
      )
      .join('');

    document.getElementById('scheduleRelaySelect').innerHTML = optionsHtml;
    document.getElementById('apiTestRelaySelect').innerHTML = optionsHtml;
    updateCurlPreview();
  }

  function renderSchedules() {
    const list = document.getElementById('schedulesList');
    if (state.schedules.length === 0) {
      list.innerHTML = `<div class="empty-state">No schedules created yet.</div>`;
      return;
    }

    list.innerHTML = state.schedules
      .map(
        (s) => `
        <div class="list-item">
          <div class="list-item-main">
            <div class="list-item-title">${escapeHtml(s.name)} <span class="badge">${escapeHtml(s.action)}</span></div>
            <div class="list-item-sub">
              ${escapeHtml(s.room)} &rarr; ${escapeHtml(s.relay_name)} &bull;
              Cron: <code>${escapeHtml(s.cron_expression)}</code>
              ${s.last_run ? ` &bull; Last run: ${escapeHtml(s.last_run)}` : ''}
            </div>
          </div>
          <div class="list-item-actions">
            <button
              class="switch-btn ${s.enabled ? 'on' : ''}"
              data-toggle-schedule="${s.id}"
              data-enabled="${s.enabled ? '0' : '1'}"
              title="Enable/Disable schedule"
            ></button>
            <button class="btn btn-danger btn-sm" data-delete-schedule="${s.id}">Delete</button>
          </div>
        </div>
      `
      )
      .join('');
  }

  function renderLogs(logs) {
    const list = document.getElementById('logsList');
    if (!logs || logs.length === 0) {
      list.innerHTML = `<div class="empty-state">No activity logs recorded yet.</div>`;
      return;
    }

    list.innerHTML = logs
      .map(
        (l) => `
        <div class="list-item">
          <div class="list-item-main">
            <div class="list-item-title">
              ${escapeHtml(l.relay_name || l.board_topic || 'System')}
              <span class="badge">${escapeHtml(l.action)}</span>
            </div>
            <div class="list-item-sub">
              Source: <code>${escapeHtml(l.source)}</code> &bull; ${escapeHtml(l.created_at)}
            </div>
          </div>
        </div>
      `
      )
      .join('');
  }

  function updateCurlPreview() {
    const relayId = document.getElementById('apiTestRelaySelect').value || 1;
    const nextState = document.getElementById('apiTestStateSelect').value || 'ON';
    const origin = window.location.origin;
    const keyDisplay = state.apiKey ? state.apiKey : 'YOUR_API_KEY';

    document.getElementById('curlPreview').textContent =
      `curl -X POST "${origin}/api/control" \\\n` +
      `  -H "Content-Type: application/json" \\\n` +
      `  -H "x-api-key: ${keyDisplay}" \\\n` +
      `  -d '{"relay_id": ${relayId}, "state": "${nextState}", "source": "api"}'`;
  }

  // Data Loaders
  async function loadAllData() {
    try {
      const [statusData, schedData, sceneData] = await Promise.all([
        apiFetch('/api/status'),
        apiFetch('/api/schedules'),
        apiFetch('/api/scenes'),
      ]);
      state.boards = statusData.boards || [];
      state.mqttConnected = Boolean(statusData.mqttConnected);
      state.availableMatterEndpoints = statusData.availableMatterEndpoints || [];
      state.schedules = schedData.schedules || [];
      state.scenes = sceneData.scenes || [];

      const matterLink = document.getElementById('matterBridgeLink');
      if (matterLink && statusData.matterBridgeUrl) {
        try {
          const parsedUrl = new URL(statusData.matterBridgeUrl, window.location.origin);
          if (parsedUrl.protocol === 'https:' || parsedUrl.protocol === 'http:') {
            matterLink.href = parsedUrl.href;
            matterLink.classList.remove('hidden');
          }
        } catch {
          // Ignore invalid URL
        }
      }

      renderAll();
    } catch (err) {
      showToast(err.message, true);
    }
  }

  async function loadSensorsAndIr() {
    try {
      const [sensorData, irData] = await Promise.all([
        apiFetch('/api/sensors'),
        apiFetch('/api/ir'),
      ]);
      state.sensors = sensorData;
      state.irRemotes = irData.remotes || [];
      renderSensorsAndAutomation();
      renderIrRemotes();
    } catch (err) {
      showToast(err.message, true);
    }
  }

  async function loadBackups() {
    try {
      const data = await apiFetch('/api/backups');
      state.backups = data.backups || [];
      renderBackups();
    } catch (err) {
      showToast(err.message, true);
    }
  }

  async function loadLogs() {
    try {
      const data = await apiFetch('/api/logs?limit=40');
      renderLogs(data.logs || []);
    } catch (err) {
      showToast(err.message, true);
    }
  }

  function renderScenesBar() {
    const el = document.getElementById('scenesChips');
    if (!el) return;
    if (state.scenes.length === 0) {
      el.innerHTML = '<span class="muted" style="margin:0;font-size:0.78rem;">No custom scenes</span>';
      return;
    }
    el.innerHTML = state.scenes
      .map(
        (s) => `
        <span class="scene-chip" data-run-scene="${s.id}" title="${escapeHtml(s.description || s.name)}">
          <span>&#9889; ${escapeHtml(s.name)}</span>
          <button class="scene-del" data-delete-scene="${s.id}" title="Delete scene">&times;</button>
        </span>
      `
      )
      .join('');
  }

  function renderSensorsAndAutomation() {
    const latestEnergy = (state.sensors.energy || [])[0];
    if (latestEnergy) {
      document.getElementById('energyBoardBadge').textContent = latestEnergy.board_topic;
      document.getElementById('valVoltage').textContent = `${latestEnergy.voltage ?? '--'} V`;
      document.getElementById('valCurrent').textContent = `${latestEnergy.current_a ?? '--'} A`;
      document.getElementById('valPower').textContent = `${latestEnergy.power_w ?? '--'} W`;
      document.getElementById('valEnergy').textContent = `${latestEnergy.energy_kwh ?? '--'} kWh`;
    }

    const hist = state.sensors.historyEnergy || [];
    const maxW = Math.max(...hist.map((h) => Number(h.power_w) || 0), 100);
    const barsEl = document.getElementById('energyBars');
    barsEl.innerHTML = hist.length
      ? hist
          .map((h) => {
            const pct = Math.max(Math.round(((Number(h.power_w) || 0) / maxW) * 100), 6);
            return `<div class="energy-bar" style="height:${pct}%" title="${h.power_w}W"></div>`;
          })
          .join('')
      : '<span class="muted" style="margin:auto;font-size:0.78rem;">Waiting for PZEM-004T MQTT telemetry...</span>';

    const latestTank = (state.sensors.tank || [])[0];
    if (latestTank) {
      document.getElementById('tankBoardBadge').textContent = latestTank.board_topic;
      const pct = Math.min(Math.max(Number(latestTank.tank_percent) || 0, 0), 100);
      document.getElementById('tankFillBar').style.height = `${pct}%`;
      document.getElementById('valTankPct').textContent = `${pct}%`;
      document.getElementById('valTankDist').textContent = `Distance: ${latestTank.distance_cm ?? '--'} cm`;
    }

    const rulesEl = document.getElementById('automationRulesList');
    const rules = state.sensors.rules || [];
    rulesEl.innerHTML = rules
      .map(
        (r) => `
        <div class="list-item">
          <div class="list-item-main">
            <div class="list-item-title">${escapeHtml(r.name)}</div>
            <div class="list-item-sub">
              Board: <code>${escapeHtml(r.board_topic)}</code> &bull;
              Threshold: <strong>${escapeHtml(r.threshold_value)}${r.rule_type === 'tank_auto_off' ? '%' : 'W'}</strong>
              ${r.relay_name ? ` &rarr; OFF ${escapeHtml(r.relay_name)}` : ''}
            </div>
          </div>
          <div class="list-item-actions">
            <button class="switch-btn ${r.enabled ? 'on' : ''}" data-toggle-rule="${r.id}" data-enabled="${r.enabled ? '0' : '1'}"></button>
          </div>
        </div>
      `
      )
      .join('');
  }

  function renderIrRemotes() {
    const grid = document.getElementById('irRemotesGrid');
    if (!grid) return;
    if (state.irRemotes.length === 0) {
      grid.innerHTML = '<div class="empty-state">No IR remotes configured yet.</div>';
      return;
    }

    grid.innerHTML = state.irRemotes
      .map(
        (rem) => `
        <article class="board-card">
          <div class="board-header">
            <div>
              <h3 class="board-title">${escapeHtml(rem.name)}</h3>
              <div class="board-meta">
                <span class="badge">${escapeHtml(rem.room)}</span>
                <span class="badge">${escapeHtml(rem.device_type.toUpperCase())}</span>
                <span class="badge"><code>${escapeHtml(rem.bridge_topic)}</code></span>
              </div>
            </div>
            <button class="btn btn-danger btn-sm" data-delete-ir="${rem.id}">Delete</button>
          </div>
          <div class="ir-buttons-grid">
            ${(rem.buttons || [])
              .map(
                (btn, idx) => `
                <button class="btn btn-secondary btn-sm" data-send-ir="${rem.id}" data-btn-idx="${idx}">
                  ${escapeHtml(btn.label)}
                </button>
              `
              )
              .join('')}
          </div>
        </article>
      `
      )
      .join('');
  }

  function renderBackups() {
    const list = document.getElementById('backupsList');
    if (!list) return;
    if (state.backups.length === 0) {
      list.innerHTML = '<div class="empty-state">No .dmp backups saved yet. Click "Backup All Boards Now" once local boards report their LAN IP.</div>';
      return;
    }

    list.innerHTML = state.backups
      .map(
        (b) => `
        <div class="list-item">
          <div class="list-item-main">
            <div class="list-item-title"><code>${escapeHtml(b.filename)}</code></div>
            <div class="list-item-sub">Board: <code>${escapeHtml(b.boardTopic)}</code> &bull; ${(b.sizeBytes / 1024).toFixed(1)} KB &bull; ${escapeHtml(b.createdAt)}</div>
          </div>
          <div class="list-item-actions">
            <button class="btn btn-secondary btn-sm" data-download-backup="${escapeHtml(b.filename)}">Download</button>
          </div>
        </div>
      `
      )
      .join('');
  }

  function renderAll() {
    updateConnectionBadges();
    updateKpis();
    renderScenesBar();
    renderRoomFilters();
    renderBoards();
    renderDeviceManager();
    renderRelaySelectDropdowns();
    renderSchedules();
  }

  // Socket.IO Real-Time Sync
  function connectSocket() {
    if (state.socket) {
      state.socket.disconnect();
      state.socket = null;
    }

    if (!state.apiKey || typeof io === 'undefined') {
      state.socketConnected = false;
      updateConnectionBadges();
      return;
    }

    const socket = io({
      auth: { apiKey: state.apiKey },
      reconnectionDelay: 2000,
    });

    socket.on('connect', () => {
      state.socketConnected = true;
      updateConnectionBadges();
    });

    socket.on('disconnect', () => {
      state.socketConnected = false;
      updateConnectionBadges();
    });

    socket.on('connect_error', (err) => {
      state.socketConnected = false;
      updateConnectionBadges();
      if (err.message && err.message.toLowerCase().includes('unauthorized')) {
        openModal('apiKeyModal');
      }
    });

    socket.on('init:state', (payload) => {
      state.mqttConnected = Boolean(payload.mqttConnected);
      if (Array.isArray(payload.boards)) {
        state.boards = payload.boards;
      }
      renderAll();
    });

    socket.on('mqtt:status', ({ connected }) => {
      state.mqttConnected = Boolean(connected);
      updateConnectionBadges();
    });

    socket.on('relay:update', ({ relay }) => {
      for (const board of state.boards) {
        if (board.id === relay.board_id) {
          board.online = true;
          const idx = board.relays.findIndex((r) => r.id === relay.id);
          if (idx !== -1) board.relays[idx] = relay;
        }
      }
      updateKpis();
      renderBoards();
    });

    socket.on('board:status', (payload) => {
      const board = state.boards.find((b) => b.id === payload.boardId);
      if (board) {
        board.online = Boolean(payload.online);
        board.ip_address = payload.ip_address;
        board.last_seen = payload.last_seen;
      }
      updateKpis();
      renderBoards();
      renderDeviceManager();
    });

    socket.on('devices:changed', () => loadAllData());
    socket.on('schedules:changed', () => loadAllData());
    socket.on('schedule:executed', () => loadAllData());
    socket.on('scenes:changed', () => loadAllData());
    socket.on('sensor:energy', () => loadSensorsAndIr());
    socket.on('sensor:tank', () => loadSensorsAndIr());
    socket.on('alert:triggered', (alert) => {
      showToast(`${alert.title}: ${alert.message}`, alert.type !== 'board_online');
    });
    socket.on('ir:learned', ({ ir }) => {
      const badge = document.getElementById('irLearnedBadge');
      if (badge) {
        badge.textContent = `Last IR: ${JSON.stringify(ir)}`;
        badge.classList.remove('hidden');
      }
      showToast('Captured IR code from ESP32-S3!');
    });

    state.socket = socket;
  }

  // Modal Helpers
  function openModal(id) {
    document.getElementById(id).classList.remove('hidden');
  }

  function closeModal(id) {
    document.getElementById(id).classList.add('hidden');
  }

  // Event Wiring
  function bindEvents() {
    // Theme toggle
    document.getElementById('themeToggleBtn').addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme');
      applyTheme(current === 'dark' ? 'light' : 'dark');
    });

    // API Key modal
    document.getElementById('apiKeyBtn').addEventListener('click', () => {
      document.getElementById('apiKeyInput').value = state.apiKey;
      openModal('apiKeyModal');
    });

    document.getElementById('apiKeyForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      state.apiKey = document.getElementById('apiKeyInput').value.trim();
      localStorage.setItem(STORAGE_KEY_API, state.apiKey);
      closeModal('apiKeyModal');
      connectSocket();
      await loadAllData();
      showToast('Connected to Smart Home Hub');
    });

    // Close modal buttons
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });

    // Tabs
    document.querySelectorAll('.nav-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.nav-tab').forEach((t) => t.classList.remove('active'));
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
        tab.classList.add('active');
        document.getElementById(`tab-${tab.dataset.tab}`).classList.add('active');
        if (tab.dataset.tab === 'api') loadLogs();
        if (tab.dataset.tab === 'sensors') loadSensorsAndIr();
        if (tab.dataset.tab === 'devices') loadBackups();
      });
    });

    // Scenes Bar & Master All-OFF
    document.getElementById('masterAllOffBtn').addEventListener('click', async () => {
      if (!confirm('Turn OFF ALL switches across the home?')) return;
      try {
        const res = await apiFetch('/api/control/all-off', {
          method: 'POST',
          body: JSON.stringify({ source: 'web' }),
        });
        showToast(res.message);
      } catch (err) {
        showToast(err.message, true);
      }
    });

    document.getElementById('allLightsOffBtn').addEventListener('click', async () => {
      try {
        const res = await apiFetch('/api/control/all-off', {
          method: 'POST',
          body: JSON.stringify({ exclude_icons: ['pump', 'gate'], source: 'web' }),
        });
        showToast(res.message);
      } catch (err) {
        showToast(err.message, true);
      }
    });

    document.getElementById('scenesChips').addEventListener('click', async (e) => {
      const delBtn = e.target.closest('[data-delete-scene]');
      if (delBtn) {
        e.stopPropagation();
        try {
          await apiFetch(`/api/scenes/${delBtn.dataset.deleteScene}`, { method: 'DELETE' });
          await loadAllData();
          showToast('Scene deleted');
        } catch (err) {
          showToast(err.message, true);
        }
        return;
      }

      const runBtn = e.target.closest('[data-run-scene]');
      if (runBtn) {
        try {
          const res = await apiFetch(`/api/scenes/${runBtn.dataset.runScene}/execute`, {
            method: 'POST',
            body: JSON.stringify({ source: 'web' }),
          });
          showToast(res.message);
        } catch (err) {
          showToast(err.message, true);
        }
      }
    });

    document.getElementById('openNewSceneBtn').addEventListener('click', () => {
      const builder = document.getElementById('sceneActionsBuilder');
      const allRelays = state.boards.flatMap((b) =>
        b.relays.map((r) => ({ ...r, room: b.room }))
      );
      builder.innerHTML = allRelays
        .map(
          (r) => `
          <div class="scene-builder-row">
            <label style="flex-direction:row;align-items:center;gap:6px;flex:1;">
              <input type="checkbox" style="width:auto;" data-scene-relay="${r.id}" />
              <span>${escapeHtml(r.room)}: ${escapeHtml(r.name)}</span>
            </label>
            <select style="width:90px;padding:4px;" data-scene-action="${r.id}">
              <option value="ON">ON</option>
              <option value="OFF">OFF</option>
            </select>
          </div>
        `
        )
        .join('');
      openModal('newSceneModal');
    });

    document.getElementById('newSceneForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      const actions = [];
      form.querySelectorAll('[data-scene-relay]:checked').forEach((cb) => {
        const relayId = Number(cb.dataset.sceneRelay);
        const action = form.querySelector(`[data-scene-action="${relayId}"]`).value;
        actions.push({ relay_id: relayId, action });
      });
      if (actions.length === 0) {
        showToast('Select at least one switch for the scene', true);
        return;
      }
      try {
        await apiFetch('/api/scenes', {
          method: 'POST',
          body: JSON.stringify({ name: form.elements.name.value, actions }),
        });
        form.reset();
        closeModal('newSceneModal');
        await loadAllData();
        showToast('Scene created');
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // Sensors & Automation Rules
    document.getElementById('automationRulesList').addEventListener('click', async (e) => {
      const toggle = e.target.closest('[data-toggle-rule]');
      if (!toggle) return;
      try {
        await apiFetch(`/api/automation/${toggle.dataset.toggleRule}`, {
          method: 'PUT',
          body: JSON.stringify({ enabled: toggle.dataset.enabled === '1' }),
        });
        await loadSensorsAndIr();
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // IR Blaster
    document.getElementById('openAddIrBtn').addEventListener('click', () => openModal('addIrModal'));

    document.getElementById('addIrForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      try {
        const buttons = JSON.parse(form.elements.buttons_json.value);
        await apiFetch('/api/ir', {
          method: 'POST',
          body: JSON.stringify({
            name: form.elements.name.value,
            room: form.elements.room.value,
            device_type: form.elements.device_type.value,
            buttons,
          }),
        });
        form.reset();
        closeModal('addIrModal');
        await loadSensorsAndIr();
        showToast('IR Remote saved');
      } catch (err) {
        showToast(err.message, true);
      }
    });

    document.getElementById('irRemotesGrid').addEventListener('click', async (e) => {
      const sendBtn = e.target.closest('[data-send-ir]');
      if (sendBtn) {
        try {
          await apiFetch(`/api/ir/${sendBtn.dataset.sendIr}/send`, {
            method: 'POST',
            body: JSON.stringify({ buttonIndex: Number(sendBtn.dataset.btnIdx) }),
          });
          showToast('IR signal transmitted via ESP32-S3');
        } catch (err) {
          showToast(err.message, true);
        }
        return;
      }

      const delBtn = e.target.closest('[data-delete-ir]');
      if (delBtn) {
        try {
          await apiFetch(`/api/ir/${delBtn.dataset.deleteIr}`, { method: 'DELETE' });
          await loadSensorsAndIr();
          showToast('IR Remote removed');
        } catch (err) {
          showToast(err.message, true);
        }
      }
    });

    // Backups
    document.getElementById('runBackupNowBtn').addEventListener('click', async () => {
      try {
        const res = await apiFetch('/api/backups/run', { method: 'POST', body: '{}' });
        await loadBackups();
        showToast(`Backup finished: ${res.succeeded}/${res.total} boards saved`);
      } catch (err) {
        showToast(err.message, true);
      }
    });

    document.getElementById('backupsList').addEventListener('click', async (e) => {
      const dlBtn = e.target.closest('[data-download-backup]');
      if (!dlBtn) return;
      const filename = dlBtn.dataset.downloadBackup;
      try {
        const res = await fetch(`/api/backups/download/${encodeURIComponent(filename)}`, {
          headers: { 'x-api-key': state.apiKey },
        });
        if (!res.ok) throw new Error(`Download failed (${res.status})`);
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // Watchdog Test Alert
    document.getElementById('testWebhookAlertBtn').addEventListener('click', async () => {
      try {
        const res = await apiFetch('/api/alerts/test', { method: 'POST' });
        document.getElementById('apiResponseOutput').textContent = JSON.stringify(res, null, 2);
        showToast('Test Watchdog alert dispatched');
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // Room Filters & Search
    document.getElementById('roomFilterBar').addEventListener('click', (e) => {
      const chip = e.target.closest('[data-filter]');
      if (!chip) return;
      state.activeFilter = chip.dataset.filter;
      renderRoomFilters();
      renderBoards();
    });

    document.getElementById('searchInput').addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      renderBoards();
    });

    document.getElementById('refreshAllBtn').addEventListener('click', async () => {
      await loadAllData();
      showToast('Dashboard states refreshed');
    });

    // Dashboard Grid Click Delegation (Toggle switch, Edit relay, Sync board)
    document.getElementById('boardsGrid').addEventListener('click', async (e) => {
      const toggleBtn = e.target.closest('[data-toggle-relay]');
      if (toggleBtn) {
        const relayId = Number(toggleBtn.dataset.toggleRelay);
        const nextState = toggleBtn.dataset.nextState;
        try {
          await apiFetch('/api/control', {
            method: 'POST',
            body: JSON.stringify({ relay_id: relayId, state: nextState, source: 'web' }),
          });
        } catch (err) {
          showToast(err.message, true);
        }
        return;
      }

      const syncBtn = e.target.closest('[data-sync-board]');
      if (syncBtn) {
        try {
          await apiFetch(`/api/devices/${syncBtn.dataset.syncBoard}/sync`, { method: 'POST' });
          showToast('State sync requested from board');
        } catch (err) {
          showToast(err.message, true);
        }
        return;
      }

      const editRelayBtn = e.target.closest('[data-edit-relay]');
      if (editRelayBtn) {
        const relayId = Number(editRelayBtn.dataset.editRelay);
        let target = null;
        for (const b of state.boards) {
          target = b.relays.find((r) => r.id === relayId);
          if (target) break;
        }
        if (!target) return;
        const form = document.getElementById('editRelayForm');
        form.elements.id.value = target.id;
        form.elements.name.value = target.name;
        form.elements.icon.value = target.icon || 'bulb';
        form.elements.matter_endpoint.value = target.matter_endpoint || '';
        openModal('editRelayModal');
      }
    });

    // Save Edited Relay
    document.getElementById('editRelayForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      const id = form.elements.id.value;
      try {
        await apiFetch(`/api/relays/${id}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: form.elements.name.value,
            icon: form.elements.icon.value,
            matter_endpoint: form.elements.matter_endpoint.value.trim() || null,
          }),
        });
        closeModal('editRelayModal');
        await loadAllData();
        showToast('Switch updated');
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // Add Board Form
    document.getElementById('addBoardForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      try {
        await apiFetch('/api/devices', {
          method: 'POST',
          body: JSON.stringify({
            name: form.elements.name.value,
            room: form.elements.room.value,
            mqtt_topic: form.elements.mqtt_topic.value,
            location_type: form.elements.location_type.value,
            relay_count: Number(form.elements.relay_count.value),
          }),
        });
        form.reset();
        await loadAllData();
        showToast('Board added and live without restart!');
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // Device Manager Edit/Delete
    document.getElementById('deviceManagerList').addEventListener('click', async (e) => {
      const editBtn = e.target.closest('[data-edit-board]');
      if (editBtn) {
        const board = state.boards.find((b) => b.id === Number(editBtn.dataset.editBoard));
        if (!board) return;
        const form = document.getElementById('editBoardForm');
        form.elements.id.value = board.id;
        form.elements.name.value = board.name;
        form.elements.room.value = board.room;
        form.elements.mqtt_topic.value = board.mqtt_topic;
        form.elements.location_type.value = board.location_type;
        openModal('editBoardModal');
        return;
      }

      const delBtn = e.target.closest('[data-delete-board]');
      if (delBtn) {
        if (!confirm('Delete this board and all its relays/schedules?')) return;
        try {
          await apiFetch(`/api/devices/${delBtn.dataset.deleteBoard}`, { method: 'DELETE' });
          await loadAllData();
          showToast('Board removed');
        } catch (err) {
          showToast(err.message, true);
        }
      }
    });

    document.getElementById('editBoardForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      try {
        await apiFetch(`/api/devices/${form.elements.id.value}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: form.elements.name.value,
            room: form.elements.room.value,
            mqtt_topic: form.elements.mqtt_topic.value,
            location_type: form.elements.location_type.value,
          }),
        });
        closeModal('editBoardModal');
        await loadAllData();
        showToast('Board updated');
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // Schedules
    document.getElementById('cronPresetSelect').addEventListener('change', (e) => {
      if (e.target.value) {
        document.getElementById('cronExpressionInput').value = e.target.value;
      }
    });

    document.getElementById('addScheduleForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      try {
        await apiFetch('/api/schedules', {
          method: 'POST',
          body: JSON.stringify({
            name: form.elements.name.value,
            relay_id: Number(form.elements.relay_id.value),
            action: form.elements.action.value,
            cron_expression: form.elements.cron_expression.value,
          }),
        });
        form.reset();
        await loadAllData();
        showToast('Schedule saved and active');
      } catch (err) {
        showToast(err.message, true);
      }
    });

    document.getElementById('schedulesList').addEventListener('click', async (e) => {
      const toggleBtn = e.target.closest('[data-toggle-schedule]');
      if (toggleBtn) {
        try {
          await apiFetch(`/api/schedules/${toggleBtn.dataset.toggleSchedule}`, {
            method: 'PUT',
            body: JSON.stringify({ enabled: toggleBtn.dataset.enabled === '1' }),
          });
          await loadAllData();
        } catch (err) {
          showToast(err.message, true);
        }
        return;
      }

      const delBtn = e.target.closest('[data-delete-schedule]');
      if (delBtn) {
        try {
          await apiFetch(`/api/schedules/${delBtn.dataset.deleteSchedule}`, { method: 'DELETE' });
          await loadAllData();
          showToast('Schedule deleted');
        } catch (err) {
          showToast(err.message, true);
        }
      }
    });

    // API Tester
    document.getElementById('apiTestRelaySelect').addEventListener('change', updateCurlPreview);
    document.getElementById('apiTestStateSelect').addEventListener('change', updateCurlPreview);

    document.getElementById('apiTesterForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const relayId = Number(document.getElementById('apiTestRelaySelect').value);
      const nextState = document.getElementById('apiTestStateSelect').value;
      const out = document.getElementById('apiResponseOutput');
      try {
        const data = await apiFetch('/api/control', {
          method: 'POST',
          body: JSON.stringify({ relay_id: relayId, state: nextState, source: 'api' }),
        });
        out.textContent = JSON.stringify(data, null, 2);
        showToast('API control command dispatched');
      } catch (err) {
        out.textContent = JSON.stringify({ error: err.message }, null, 2);
      }
    });

    document.getElementById('apiTestStatusBtn').addEventListener('click', async () => {
      const out = document.getElementById('apiResponseOutput');
      try {
        const data = await apiFetch('/api/status');
        out.textContent = JSON.stringify(data, null, 2);
      } catch (err) {
        out.textContent = JSON.stringify({ error: err.message }, null, 2);
      }
    });

    document.getElementById('refreshLogsBtn').addEventListener('click', loadLogs);
  }

  // Boot
  applyTheme(localStorage.getItem(STORAGE_KEY_THEME) || 'dark');
  bindEvents();

  if (!state.apiKey) {
    openModal('apiKeyModal');
  } else {
    connectSocket();
    loadAllData();
  }
})();
