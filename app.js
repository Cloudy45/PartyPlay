/* ==========================================================================
   PartyPlay — app.js
   1. Constants
   2. DOM references
   3. Utilities
   4. Navigation
   5. Modal system
   6. LocalStorage
   7. YouTube API loading
   8. YouTube URL parsing
   9. Player lifecycle
   10. Music game state + timer engine
   11. Music game UI
   12. Task management
   13. Random task selection + reveal
   14. Event binding + init
   ========================================================================== */

(() => {
  'use strict';

  /* ---------- 1. Constants ---------- */
  const STORAGE_KEYS = {
    tasks: 'partyplay.tasks.v1',
    repeat: 'partyplay.repeat.v1',
    speed: 'partyplay.speed.v1'
  };

  const SPEED_RANGES = {
    slow: [10000, 15000],
    normal: [8000, 10000],
    fast: [5000, 8000]
  };

  const SPEED_DEFAULT = 'normal';
  const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;
  const PLAYLIST_ID_PATTERN = /^[A-Za-z0-9_-]{10,100}$/;
  const MAX_PLAYLIST_ERROR_SKIPS = 5;
  const MAX_PAUSE_RETRIES = 8;
  const YOUTUBE_API_URL = 'https://www.youtube.com/iframe_api';
  const API_LOAD_TIMEOUT_MS = 12000;
  const PLAYER_READY_TIMEOUT_MS = 10000;
  const PLAY_START_TIMEOUT_MS = 1800;
  const TASK_REVEAL_DELAY_MS = 2000;
  const REVEAL_MESSAGE_INTERVAL_MS = 650;
  const TASK_MAX_LENGTH = 120;

  const YT_STATES = {
    UNSTARTED: -1,
    ENDED: 0,
    PLAYING: 1,
    PAUSED: 2,
    BUFFERING: 3,
    CUED: 5
  };

  const GAME = {
    IDLE: 'idle',
    STARTING: 'starting',
    PLAYING: 'playing',
    STOPPED: 'stopped',
    PAUSED_MANUAL: 'paused-manual',
    BLOCKED: 'blocked'
  };

  const REVEAL_MESSAGES = [
    'Shuffling the secret tasks...',
    'Finding your surprise...',
    'Preparing your challenge...'
  ];

  const YT_ERROR_MESSAGES = {
    2: 'That video link is not valid. Check the link and try another video.',
    5: 'This video cannot play in the embedded player. Try another video.',
    100: 'This video or playlist is not available. It may be private, deleted, or removed.',
    101: 'The owner of this video or playlist does not allow it to play on other sites. Try another link.',
    150: 'The owner of this video or playlist does not allow it to play on other sites. Try another link.'
  };

  /* ---------- 2. DOM references ---------- */
  const $ = (selector) => document.querySelector(selector);

  const dom = {
    tabs: Array.from(document.querySelectorAll('.tab')),
    panels: {
      music: $('#panel-music'),
      tasks: $('#panel-tasks')
    },
    // Music game
    playerShell: $('#player-shell'),
    playerPlaceholder: $('#player-placeholder'),
    placeholderTitle: $('#placeholder-title'),
    placeholderSub: $('#placeholder-sub'),
    timerPanel: $('#timer-panel'),
    gameStateLabel: $('#game-state-label'),
    timerCaption: $('#timer-caption'),
    timerValue: $('#timer-value'),
    timerSub: $('#timer-sub'),
    btnStart: $('#btn-start'),
    btnResume: $('#btn-resume'),
    btnStop: $('#btn-stop'),
    ytUrl: $('#yt-url'),
    btnLoad: $('#btn-load'),
    loadBtnLabel: $('#load-btn-label'),
    ytFeedback: $('#yt-feedback'),
    speedButtons: Array.from(document.querySelectorAll('.speed-option')),
    // Surprise tasks
    taskInput: $('#task-input'),
    btnAddTask: $('#btn-add-task'),
    taskCount: $('#task-count'),
    btnClearTasks: $('#btn-clear-tasks'),
    repeatToggle: $('#repeat-toggle'),
    repeatDesc: $('#repeat-desc'),
    btnReveal: $('#btn-reveal'),
    btnResetRound: $('#btn-reset-round'),
    revealStage: $('#reveal-stage'),
    // Shared
    announcer: $('#sr-announcer'),
    modalOverlay: $('#modal-overlay'),
    modalDialog: $('#modal'),
    modalIcon: $('#modal-icon'),
    modalTitle: $('#modal-title'),
    modalMessage: $('#modal-message'),
    modalCancel: $('#modal-cancel'),
    modalConfirm: $('#modal-confirm')
  };

  /* ---------- 3. Utilities ---------- */
  function createEl(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function announce(message) {
    // Small reset makes repeated messages announce again.
    dom.announcer.textContent = '';
    window.setTimeout(() => { dom.announcer.textContent = message; }, 30);
  }

  /* ---------- 4. Navigation ---------- */
  let activePanelName = 'music';

  function setActivePanel(name) {
    if (!dom.panels[name]) return;
    activePanelName = name;
    dom.tabs.forEach((tab) => {
      const isActive = tab.dataset.panel === name;
      tab.classList.toggle('is-active', isActive);
      tab.setAttribute('aria-selected', String(isActive));
      tab.tabIndex = isActive ? 0 : -1;
    });
    Object.keys(dom.panels).forEach((key) => {
      const panel = dom.panels[key];
      const isActive = key === name;
      panel.classList.toggle('is-active', isActive);
      panel.hidden = !isActive;
    });
  }

  function handleTabKeydown(event) {
    const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    const order = ['music', 'tasks'];
    const index = order.indexOf(activePanelName);
    let nextIndex = index;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = (index + 1) % order.length;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIndex = (index - 1 + order.length) % order.length;
    if (event.key === 'Home') nextIndex = 0;
    if (event.key === 'End') nextIndex = order.length - 1;
    event.preventDefault();
    const nextName = order[nextIndex];
    setActivePanel(nextName);
    const nextTab = dom.tabs.find((tab) => tab.dataset.panel === nextName);
    if (nextTab) nextTab.focus();
  }

  /* ---------- 5. Modal system ---------- */
  const modalState = {
    resolve: null,
    trigger: null,
    dismissible: true
  };

  function getModalFocusable() {
    return Array.from(dom.modalDialog.querySelectorAll('button:not([hidden]):not(:disabled)'));
  }

  function openModal(options) {
    const {
      title,
      message,
      type = 'info',
      confirmText = 'OK',
      cancelText = 'Cancel',
      dismissible = true,
      icon = null
    } = options || {};

    // Close any previous dialog first so two dialogs never stack.
    if (modalState.resolve) {
      const previousResolve = modalState.resolve;
      modalState.resolve = null;
      previousResolve(false);
    }

    const active = document.activeElement;
    modalState.trigger = active instanceof HTMLElement ? active : null;
    modalState.dismissible = dismissible;

    dom.modalDialog.dataset.type = type;
    dom.modalIcon.textContent = icon || (type === 'confirm' ? '?' : '!');
    dom.modalTitle.textContent = title || 'Notice';
    dom.modalMessage.textContent = message || '';
    dom.modalConfirm.textContent = confirmText;
    dom.modalCancel.textContent = cancelText;
    dom.modalCancel.hidden = type !== 'confirm';

    dom.modalOverlay.hidden = false;
    document.body.classList.add('modal-open');

    // For confirm dialogs, focus the safe option first. For info dialogs, focus the main button.
    const focusTarget = type === 'confirm' ? dom.modalCancel : dom.modalConfirm;
    window.requestAnimationFrame(() => {
      if (!dom.modalOverlay.hidden) focusTarget.focus();
    });

    return new Promise((resolve) => {
      modalState.resolve = resolve;
    });
  }

  function closeModal(result) {
    if (!modalState.resolve) return;
    const resolve = modalState.resolve;
    const trigger = modalState.trigger;
    modalState.resolve = null;
    modalState.trigger = null;

    dom.modalOverlay.hidden = true;
    document.body.classList.remove('modal-open');

    if (trigger && document.contains(trigger) && typeof trigger.focus === 'function') {
      try { trigger.focus(); } catch (err) { console.warn('[PartyPlay] Focus restore failed', err); }
    }
    resolve(result);
  }

  function showAlert(title, message, options) {
    return openModal(Object.assign({ title, message, type: 'info' }, options || {}));
  }

  function showConfirm(title, message, options) {
    return openModal(Object.assign({
      title,
      message,
      type: 'confirm',
      confirmText: 'Confirm',
      cancelText: 'Cancel'
    }, options || {}));
  }

  function handleModalKeydown(event) {
    if (dom.modalOverlay.hidden) return;

    if (event.key === 'Escape') {
      if (modalState.dismissible) {
        event.preventDefault();
        closeModal(false);
      }
      return;
    }

    if (event.key === 'Tab') {
      const focusable = getModalFocusable();
      if (focusable.length === 0) {
        event.preventDefault();
        dom.modalDialog.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const activeInDialog = dom.modalDialog.contains(document.activeElement);
      if (event.shiftKey) {
        if (!activeInDialog || document.activeElement === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (!activeInDialog || document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  }

  /* ---------- 6. LocalStorage ---------- */
  let storageWarningShown = false;

  function storageRead(key) {
    try {
      return window.localStorage.getItem(key);
    } catch (err) {
      console.warn('[PartyPlay] Storage read failed', err);
      return null;
    }
  }

  function storageWrite(key, value) {
    try {
      window.localStorage.setItem(key, value);
      return true;
    } catch (err) {
      console.warn('[PartyPlay] Storage write failed', err);
      if (!storageWarningShown) {
        storageWarningShown = true;
        showAlert('Storage Unavailable', 'Your browser blocked local storage. Tasks and settings will not be saved when you close this page.');
      }
      return false;
    }
  }

  function loadStoredTasks() {
    const raw = storageRead(STORAGE_KEYS.tasks);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const seen = new Set();
      const clean = [];
      parsed.forEach((item) => {
        if (typeof item !== 'string') return;
        const text = item.trim().replace(/\s+/g, ' ').slice(0, TASK_MAX_LENGTH);
        if (!text) return;
        const key = text.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        clean.push(text);
      });
      return clean;
    } catch (err) {
      console.warn('[PartyPlay] Stored tasks were corrupted and were reset', err);
      return [];
    }
  }

  function loadStoredRepeat() {
    const raw = storageRead(STORAGE_KEYS.repeat);
    if (raw === 'false') return false;
    return true;
  }

  function loadStoredSpeed() {
    const raw = storageRead(STORAGE_KEYS.speed);
    if (raw && Object.prototype.hasOwnProperty.call(SPEED_RANGES, raw)) return raw;
    return SPEED_DEFAULT;
  }

  /* ---------- 7. YouTube API loading ---------- */
  let ytApiPromise = null;

  function loadYouTubeAPI() {
    if (ytApiPromise) return ytApiPromise;

    ytApiPromise = new Promise((resolve, reject) => {
      if (window.YT && typeof window.YT.Player === 'function') {
        resolve(window.YT);
        return;
      }

      let settled = false;
      let scriptEl = null;

      const fail = (detail) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeoutId);
        if (scriptEl && scriptEl.parentNode) scriptEl.parentNode.removeChild(scriptEl);
        reject({ code: 'api-error', detail });
      };

      const timeoutId = window.setTimeout(() => fail('timeout'), API_LOAD_TIMEOUT_MS);

      const previousReady = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        if (typeof previousReady === 'function') {
          try { previousReady(); } catch (err) { console.warn('[PartyPlay] Previous YT ready handler failed', err); }
        }
        if (settled) return;
        if (window.YT && typeof window.YT.Player === 'function') {
          settled = true;
          window.clearTimeout(timeoutId);
          resolve(window.YT);
        } else {
          fail('no-player');
        }
      };

      scriptEl = document.querySelector('script[data-yt-api]');
      if (!scriptEl) {
        scriptEl = document.createElement('script');
        scriptEl.src = YOUTUBE_API_URL;
        scriptEl.async = true;
        scriptEl.dataset.ytApi = 'true';
        scriptEl.addEventListener('error', () => fail('network'));
        document.head.appendChild(scriptEl);
      }
    }).catch((err) => {
      ytApiPromise = null;
      throw err;
    });

    return ytApiPromise;
  }

  /* ---------- 8. YouTube URL parsing ---------- */
  function decodePart(value) {
    try { return decodeURIComponent(value); } catch (err) { return value; }
  }

  // Accepts a video link, a playlist link, or a link with both.
  // Returns { ok: true, type: 'video', videoId } or { ok: true, type: 'playlist', playlistId, videoId }.
  function parseYouTubeInput(rawInput) {
    const input = String(rawInput == null ? '' : rawInput).trim();
    if (!input) return { ok: false, reason: 'empty' };

    // Allow a bare 11-character video ID.
    if (VIDEO_ID_PATTERN.test(input)) return { ok: true, type: 'video', videoId: input };

    let url;
    try {
      const candidate = /^https?:\/\//i.test(input) ? input : `https://${input}`;
      url = new URL(candidate);
    } catch (err) {
      return { ok: false, reason: 'invalid-url' };
    }

    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return { ok: false, reason: 'invalid-url' };
    }

    const host = url.hostname.replace(/^www\./i, '').toLowerCase();
    const allowedHosts = ['youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be', 'youtube-nocookie.com'];
    if (!allowedHosts.includes(host)) return { ok: false, reason: 'invalid-url' };

    const parts = url.pathname.split('/').filter(Boolean);
    const rawList = url.searchParams.get('list');
    const listId = rawList ? decodePart(rawList.trim()) : '';

    let rawVideoId = null;
    if (host === 'youtu.be') {
      rawVideoId = parts[0] || null;
    } else if (url.pathname === '/watch' || url.pathname === '/watch/') {
      rawVideoId = url.searchParams.get('v');
    } else if (['shorts', 'embed', 'live', 'v'].includes(parts[0]) && parts[1]) {
      rawVideoId = parts[1];
    } else if (parts[0] === 'playlist') {
      // /playlist?list=...
      if (listId && PLAYLIST_ID_PATTERN.test(listId)) return { ok: true, type: 'playlist', playlistId: listId, videoId: null };
      return { ok: false, reason: 'invalid-playlist' };
    }

    const videoId = rawVideoId ? decodePart(rawVideoId.trim()) : null;
    const validVideoId = videoId && VIDEO_ID_PATTERN.test(videoId) ? videoId : null;

    // A playlist link. If the link also has a video, the playlist starts at that video.
    if (listId && PLAYLIST_ID_PATTERN.test(listId)) {
      return { ok: true, type: 'playlist', playlistId: listId, videoId: validVideoId };
    }

    // A list value that is present but not valid.
    if (listId) return { ok: false, reason: 'invalid-playlist' };

    if (!videoId) return { ok: false, reason: 'invalid-url' };
    if (!validVideoId) return { ok: false, reason: 'invalid-id' };
    return { ok: true, type: 'video', videoId: validVideoId };
  }

  function describeLoadFailure(err) {
    if (err && err.code === 'yt-error') {
      const isPlaylist = !!loadedSource && loadedSource.type === 'playlist';
      return {
        title: isPlaylist ? 'YouTube Playlist Error' : 'YouTube Video Error',
        message: YT_ERROR_MESSAGES[err.ytCode] || (isPlaylist
          ? 'This playlist could not be loaded. Try another playlist or video link.'
          : 'This video could not be loaded. Try another video link.')
      };
    }
    if (err && err.code === 'ready-timeout') {
      return { title: 'Video Took Too Long', message: 'YouTube took too long to respond. Check your internet connection and try again.' };
    }
    if (err && err.code === 'api-error') {
      return { title: 'YouTube Unavailable', message: 'PartyPlay could not reach YouTube. Check your internet connection and try again.' };
    }
    return { title: 'Could Not Load Music', message: 'Something went wrong while loading the video. Check your internet connection and try again.' };
  }

  /* ---------- 9. Player lifecycle ---------- */
  let player = null;
  let playerReady = false;
  let playerLoadToken = 0;
  let isLoadingMusic = false;
  let loadedSource = null;       // { type: 'video', videoId } or { type: 'playlist', playlistId, videoId }
  let playlistErrorSkips = 0;
  let playerResizeObserver = null;
  let lastPlayerSize = { width: 0, height: 0 };

  function isPlaylistLoaded() {
    return !!loadedSource && loadedSource.type === 'playlist';
  }

  // The YouTube player lays out its internal video to the size it was created with.
  // Build it at the real shell size and keep it in sync so the video always fills the frame.
  function getPlayerSize() {
    const rect = dom.playerShell.getBoundingClientRect();
    const width = Math.max(160, Math.round(rect.width) || 640);
    const height = Math.max(90, Math.round(rect.height) || Math.round((width * 9) / 16));
    return { width, height };
  }

  function syncPlayerSize() {
    if (!player || typeof player.setSize !== 'function') return;
    const size = getPlayerSize();
    if (size.width === lastPlayerSize.width && size.height === lastPlayerSize.height) return;
    lastPlayerSize = size;
    try {
      player.setSize(size.width, size.height);
    } catch (err) {
      console.warn('[PartyPlay] Player resize failed', err);
    }
  }

  function stopPlayerResizeSync() {
    if (playerResizeObserver) {
      playerResizeObserver.disconnect();
      playerResizeObserver = null;
    }
    window.removeEventListener('resize', syncPlayerSize);
    window.removeEventListener('orientationchange', syncPlayerSize);
    lastPlayerSize = { width: 0, height: 0 };
  }

  function startPlayerResizeSync() {
    stopPlayerResizeSync();
    if (typeof ResizeObserver === 'function') {
      playerResizeObserver = new ResizeObserver(() => syncPlayerSize());
      playerResizeObserver.observe(dom.playerShell);
    }
    window.addEventListener('resize', syncPlayerSize);
    window.addEventListener('orientationchange', syncPlayerSize);
    syncPlayerSize();
  }

  function playlistHasNext() {
    if (!isPlaylistLoaded() || !player) return false;
    try {
      const playlist = player.getPlaylist();
      const index = player.getPlaylistIndex();
      return Array.isArray(playlist) && playlist.length > 0 && index >= 0 && index < playlist.length - 1;
    } catch (err) {
      return false;
    }
  }

  function mountPlayerTarget() {
    dom.playerShell.querySelectorAll('iframe, #player-frame').forEach((node) => node.remove());
    const target = document.createElement('div');
    target.id = 'player-frame';
    dom.playerShell.insertBefore(target, dom.playerShell.firstChild);
    return target;
  }

  function destroyPlayer() {
    playerReady = false;
    stopPlayerResizeSync();
    playlistErrorSkips = 0;
    if (player) {
      try { player.destroy(); } catch (err) { console.warn('[PartyPlay] Player destroy failed', err); }
      player = null;
    }
    dom.playerShell.querySelectorAll('iframe, #player-frame').forEach((node) => node.remove());
  }

  function configurePlayerIframe(playerInstance) {
    try {
      const iframe = playerInstance.getIframe();
      if (!iframe) return;
      iframe.setAttribute('title', 'YouTube music player');
      iframe.setAttribute('allow', 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share');
      iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    } catch (err) {
      console.warn('[PartyPlay] Iframe setup failed', err);
    }
  }

  function createPlayer(source) {
    return new Promise((resolve, reject) => {
      const target = mountPlayerTarget();
      const size = getPlayerSize();
      let settled = false;

      const readyTimeout = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        reject({ code: 'ready-timeout' });
      }, PLAYER_READY_TIMEOUT_MS);

      const playerVars = {
        autoplay: 0,
        controls: 1,
        rel: 0,
        modestbranding: 1,
        playsinline: 1,
        enablejsapi: 1,
        fs: 1,
        iv_load_policy: 3
      };
      if (source.playlistId) {
        playerVars.list = source.playlistId;
        playerVars.listType = 'playlist';
      }
      if (/^https?:$/i.test(window.location.protocol)) {
        playerVars.origin = window.location.origin;
      }

      const playerConfig = {
        width: size.width,
        height: size.height,
        playerVars,
        events: {
          onReady: (event) => {
            configurePlayerIframe(event.target);
            // Match the player to the real on-screen frame, then keep it in sync.
            startPlayerResizeSync();
            if (settled) return;
            settled = true;
            window.clearTimeout(readyTimeout);
            resolve(event.target);
          },
          onStateChange: (event) => handlePlayerStateChange(event),
          onError: (event) => {
            if (!settled) {
              settled = true;
              window.clearTimeout(readyTimeout);
              reject({ code: 'yt-error', ytCode: event.data });
              return;
            }
            handleRuntimePlayerError(event.data);
          }
        }
      };

      // A playlist with a video starts at that video. A playlist without one starts at the top.
      if (source.videoId) playerConfig.videoId = source.videoId;

      try {
        player = new window.YT.Player(target, playerConfig);
      } catch (err) {
        console.warn('[PartyPlay] Player init failed', err);
        if (!settled) {
          settled = true;
          window.clearTimeout(readyTimeout);
          reject({ code: 'init-failed' });
        }
      }
    });
  }

  function handleRuntimePlayerError(ytCode) {
    console.warn('[PartyPlay] YouTube runtime error', ytCode);

    // In a playlist, skip a video that cannot play and continue with the next one.
    if (isPlaylistLoaded() && playlistHasNext() && playlistErrorSkips < MAX_PLAYLIST_ERROR_SKIPS) {
      playlistErrorSkips += 1;
      try {
        player.nextVideo();
        setFeedback('Skipped a video in the playlist that cannot play.', 'info');
        return;
      } catch (err) {
        console.warn('[PartyPlay] Could not skip playlist video', err);
      }
    }

    if (isSessionActive()) stopSession();
    loadedSource = null;
    destroyPlayer();
    idleHint = '';
    gameState = GAME.IDLE;
    showPlaceholder('No music loaded yet', 'Paste a YouTube video or playlist link to get started.');
    setFeedback('Video error. Load another link to play.', 'error');
    renderMusicUI();
    const info = describeLoadFailure({ code: 'yt-error', ytCode });
    showAlert(info.title, info.message);
  }

  /* ---------- 10. Music game state + timer engine ---------- */
  let gameState = GAME.IDLE;
  let selectedSpeed = SPEED_DEFAULT;
  let sessionId = 0;
  let lastIntervalMs = 0;
  let idleHint = '';
  let revealTimer = null;
  let pauseRetriesLeft = 0;

  // Separate references for each timer type.
  const timers = {
    pause: null,      // random pause timeout
    blockedCheck: null,
    temp: null        // temporary animation timeout
  };

  function isSessionActive() {
    return gameState !== GAME.IDLE;
  }

  function clearPauseTimers() {
    if (timers.pause !== null) {
      window.clearTimeout(timers.pause);
      timers.pause = null;
    }
  }

  function clearBlockedCheck() {
    if (timers.blockedCheck !== null) {
      window.clearTimeout(timers.blockedCheck);
      timers.blockedCheck = null;
    }
  }

  function clearTempTimer() {
    if (timers.temp !== null) {
      window.clearTimeout(timers.temp);
      timers.temp = null;
    }
  }

  function clearAllTimers() {
    clearPauseTimers();
    clearBlockedCheck();
    clearTempTimer();
  }

  function pickRandomInterval(speed, previous) {
    const range = SPEED_RANGES[speed] || SPEED_RANGES[SPEED_DEFAULT];
    const minSec = Math.ceil(range[0] / 1000);
    const maxSec = Math.max(minSec, Math.floor(range[1] / 1000));
    let seconds = minSec;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      seconds = Math.floor(Math.random() * (maxSec - minSec + 1)) + minSec;
      if (seconds * 1000 !== previous) break;
    }
    if (seconds * 1000 === previous) {
      seconds = seconds > minSec ? seconds - 1 : Math.min(maxSec, seconds + 1);
    }
    return seconds * 1000;
  }

  function scheduleRandomPause() {
    clearPauseTimers();
    if (gameState !== GAME.PLAYING) return;

    const activeSession = sessionId;
    const intervalMs = pickRandomInterval(selectedSpeed, lastIntervalMs);
    lastIntervalMs = intervalMs;
    pauseRetriesLeft = MAX_PAUSE_RETRIES;

    console.info(`[PartyPlay] Next random stop in ${(intervalMs / 1000).toFixed(1)}s (speed: ${selectedSpeed}, session: ${activeSession})`);

    timers.pause = window.setTimeout(() => {
      timers.pause = null;
      pauseGameAutomatically(activeSession);
    }, intervalMs);
  }

  function triggerStopFlash() {
    clearTempTimer();
    dom.timerPanel.classList.add('is-alert');
    timers.temp = window.setTimeout(() => {
      dom.timerPanel.classList.remove('is-alert');
      timers.temp = null;
    }, 1300);
  }

  function pauseGameAutomatically(activeSession) {
    // Ignore outdated callbacks from older game sessions.
    if (activeSession !== sessionId) return;
    if (gameState !== GAME.PLAYING) return;
    if (!player || !playerReady) {
      stopSession();
      return;
    }

    let actualState = null;
    try {
      actualState = player.getPlayerState();
    } catch (err) {
      console.warn('[PartyPlay] Could not read player state', err);
    }

    // A playlist can take a moment to move to its next video. Check again before deciding.
    const waitForNextPlaylistVideo = () => {
      if (!isPlaylistLoaded() || pauseRetriesLeft <= 0) return false;
      pauseRetriesLeft -= 1;
      timers.pause = window.setTimeout(() => {
        timers.pause = null;
        pauseGameAutomatically(activeSession);
      }, 600);
      return true;
    };

    if (actualState === YT_STATES.ENDED) {
      if (waitForNextPlaylistVideo()) return;
      onMusicEnded();
      return;
    }

    // Only pause when the player is really playing. Do not pause an already paused player.
    const isReallyPlaying = actualState === YT_STATES.PLAYING || actualState === YT_STATES.BUFFERING;
    if (!isReallyPlaying) {
      if (waitForNextPlaylistVideo()) return;
      clearPauseTimers();
      if (gameState === GAME.PLAYING) {
        gameState = GAME.PAUSED_MANUAL;
        renderMusicUI();
      }
      return;
    }

    clearPauseTimers();
    // Set the state BEFORE pausing so the PAUSED event from our own pause is ignored.
    gameState = GAME.STOPPED;
    try {
      player.pauseVideo();
    } catch (err) {
      console.warn('[PartyPlay] Pause failed', err);
    }
    renderMusicUI();
    triggerStopFlash();
    announce('Music stopped! Who has the ball?');
  }

  function beginPlaybackAttempt() {
    if (!player || !playerReady) return;

    clearAllTimers();
    gameState = GAME.STARTING;
    idleHint = '';
    renderMusicUI();

    try {
      if (player.getPlayerState() === YT_STATES.ENDED) {
        player.seekTo(0, true);
      }
      player.playVideo();
    } catch (err) {
      console.warn('[PartyPlay] Play request failed', err);
      gameState = GAME.BLOCKED;
      renderMusicUI();
      announce('Playback did not start. Tap Play on the video or press Resume.');
      return;
    }

    const attemptSession = sessionId;
    let checks = 0;

    const checkPlayback = () => {
      timers.blockedCheck = null;
      if (attemptSession !== sessionId || gameState !== GAME.STARTING) return;

      let state = null;
      try { state = player.getPlayerState(); } catch (err) { state = null; }

      if (state === YT_STATES.PLAYING) return; // PLAYING event will finalize the state.

      if (state === YT_STATES.BUFFERING && checks < 3) {
        checks += 1;
        timers.blockedCheck = window.setTimeout(checkPlayback, 800);
        return;
      }

      // Browser blocked automatic playback.
      gameState = GAME.BLOCKED;
      renderMusicUI();
      announce('Playback did not start. Tap Play on the video or press Resume.');
    };

    timers.blockedCheck = window.setTimeout(checkPlayback, PLAY_START_TIMEOUT_MS);
  }

  function startGame() {
    if (!playerReady || !player) {
      showAlert('Player Not Ready', 'Load a YouTube video before you start the game.');
      return;
    }
    if (gameState !== GAME.IDLE) return;
    sessionId += 1;
    lastIntervalMs = 0;
    beginPlaybackAttempt();
  }

  function resumeGame() {
    if (!playerReady || !player) return;
    if (!(gameState === GAME.STOPPED || gameState === GAME.PAUSED_MANUAL || gameState === GAME.BLOCKED)) return;
    beginPlaybackAttempt();
  }

  function stopSession() {
    // New session id makes every old callback stale.
    sessionId += 1;
    clearAllTimers();
    dom.timerPanel.classList.remove('is-alert');
    gameState = GAME.IDLE;
    if (player && playerReady) {
      try { player.pauseVideo(); } catch (err) { console.warn('[PartyPlay] Pause on stop failed', err); }
    }
    renderMusicUI();
  }

  function stopGame() {
    if (!isSessionActive()) return;
    stopSession();
    announce('Game stopped.');
  }

  function onMusicPlaying() {
    if (!isSessionActive()) {
      // User started playback directly in the YouTube player.
      dom.gameStateLabel.textContent = 'Music playing — press Start Game';
      return;
    }
    clearBlockedCheck();
    playlistErrorSkips = 0;
    pauseRetriesLeft = MAX_PAUSE_RETRIES;
    if (gameState === GAME.PLAYING) return; // Duplicate event, or the next video of a playlist.
    // Covers STARTING, PAUSED_MANUAL, BLOCKED, and STOPPED (manual play in the player).
    gameState = GAME.PLAYING;
    scheduleRandomPause();
    renderMusicUI();
    announce('Music is playing. Pass the ball!');
  }

  function onMusicPaused() {
    if (!isSessionActive()) {
      renderMusicUI();
      return;
    }
    if (gameState === GAME.STOPPED) return; // Our own automatic pause or already stopped.
    if (gameState === GAME.IDLE || gameState === GAME.BLOCKED) return;
    clearPauseTimers();
    clearBlockedCheck();
    gameState = GAME.PAUSED_MANUAL;
    renderMusicUI();
    announce('Music paused. Press Resume to continue.');
  }

  function endCurrentSession(hint, announcement) {
    sessionId += 1;
    clearAllTimers();
    dom.timerPanel.classList.remove('is-alert');
    gameState = GAME.IDLE;
    idleHint = hint;
    renderMusicUI();
    announce(announcement);
  }

  function onMusicEnded() {
    if (isPlaylistLoaded()) {
      if (!isSessionActive()) {
        renderMusicUI();
        return;
      }
      // The next video of the playlist starts by itself. Keep the round going.
      if (playlistHasNext()) return;
      endCurrentSession(
        'The playlist ended. Press Start Game to play it again, or load a new link.',
        'The playlist ended.'
      );
      showAlert('Playlist Ended', 'The playlist finished. Press Start Game to play it again, or load a new playlist.', { icon: '🎵' });
      return;
    }

    if (!isSessionActive()) {
      renderMusicUI();
      return;
    }
    endCurrentSession(
      'The song ended. Press Start Game to play it again, or load a new link.',
      'The song ended.'
    );
    showAlert('Song Ended', 'The video finished. Press Start Game to play it again, or load a new video.', { icon: '🎵' });
  }

  function handlePlayerStateChange(event) {
    const newState = event.data;
    if (newState === YT_STATES.PLAYING) onMusicPlaying();
    else if (newState === YT_STATES.PAUSED) onMusicPaused();
    else if (newState === YT_STATES.ENDED) onMusicEnded();
  }

  function handleVisibilityChange() {
    if (document.hidden) return;
    if (!isSessionActive() || !player || !playerReady) return;

    let state = null;
    try { state = player.getPlayerState(); } catch (err) { state = null; }

    if (state === YT_STATES.PAUSED) {
      onMusicPaused();
    } else if (state === YT_STATES.ENDED) {
      onMusicEnded();
    }
  }

  /* ---------- 11. Music game UI ---------- */
  function showPlaceholder(title, sub) {
    dom.placeholderTitle.textContent = title;
    dom.placeholderSub.textContent = sub;
    dom.playerPlaceholder.hidden = false;
  }

  function hidePlaceholder() {
    dom.playerPlaceholder.hidden = true;
  }

  function setFeedback(message, type) {
    dom.ytFeedback.textContent = message || '';
    if (type) dom.ytFeedback.dataset.type = type;
    else delete dom.ytFeedback.dataset.type;
  }

  function setLoadButtonLoading(loading) {
    dom.btnLoad.disabled = loading;
    dom.btnLoad.classList.toggle('is-loading', loading);
    dom.loadBtnLabel.textContent = loading ? 'Loading…' : 'Load Music';
  }

  function renderMusicUI() {
    const hasPlayer = playerReady && !!player;

    dom.btnStart.disabled = !(hasPlayer && gameState === GAME.IDLE);
    dom.btnResume.disabled = !(hasPlayer && (gameState === GAME.STOPPED || gameState === GAME.PAUSED_MANUAL || gameState === GAME.BLOCKED));
    dom.btnStop.disabled = !isSessionActive();

    let panelState = 'idle';
    let label = '';
    let caption = '';
    let value = null;
    let sub = '';

    switch (gameState) {
      case GAME.STARTING:
        panelState = 'starting';
        label = 'Starting music';
        caption = 'STARTING MUSIC';
        sub = 'Starting playback...';
        break;
      case GAME.PLAYING:
        panelState = 'playing';
        label = 'Music playing';
        caption = 'MUSIC PLAYING';
        sub = 'Pass the ball!';
        break;
      case GAME.STOPPED:
        panelState = 'stopped';
        label = 'Music stopped';
        caption = 'MUSIC STOPPED!';
        value = 'Who has the ball?';
        sub = 'Press Resume when the ball is in someone\'s hands.';
        break;
      case GAME.PAUSED_MANUAL:
        panelState = 'paused';
        label = 'Music paused';
        caption = 'MUSIC PAUSED';
        value = 'Paused';
        sub = 'Press Resume to play again and get a new random stop.';
        break;
      case GAME.BLOCKED:
        panelState = 'blocked';
        label = 'Playback waiting';
        caption = 'TAP PLAY TO START';
        value = '▶';
        sub = 'Your browser blocked automatic playback. Tap Play on the video or press Resume.';
        break;
      default:
        panelState = 'idle';
        label = hasPlayer ? 'Music ready' : 'No music loaded';
        caption = 'GET READY';
        sub = hasPlayer
          ? (idleHint || 'Press Start Game and pass the ball!')
          : 'Load a YouTube video or playlist to get started.';
    }

    dom.timerPanel.dataset.state = panelState;
    dom.gameStateLabel.textContent = label;
    dom.timerCaption.textContent = caption;
    dom.timerSub.textContent = sub;

    // No timer is shown while the music plays. Other states show a short message here.
    if (value) {
      dom.timerValue.textContent = value;
      dom.timerValue.hidden = false;
    } else {
      dom.timerValue.textContent = '';
      dom.timerValue.hidden = true;
    }
  }

  async function handleLoadMusic() {
    if (isLoadingMusic) return;

    const result = parseYouTubeInput(dom.ytUrl.value);
    if (!result.ok) {
      const messages = {
        empty: { title: 'Link Required', message: 'Paste a YouTube video or playlist link first.' },
        'invalid-playlist': { title: 'Invalid Playlist Link', message: 'That YouTube playlist link is not valid. Check the link and try again.' },
        'invalid-id': { title: 'Invalid Video Link', message: 'That YouTube video link is not valid. Check the link and try again.' },
        'invalid-url': { title: 'Invalid YouTube URL', message: 'That does not look like a YouTube video or playlist link. Paste a link like https://www.youtube.com/watch?v=... or https://www.youtube.com/playlist?list=...' }
      };
      const info = messages[result.reason] || messages['invalid-url'];
      showAlert(info.title, info.message);
      dom.ytUrl.focus();
      return;
    }

    const source = result;
    const isPlaylist = source.type === 'playlist';
    playerLoadToken += 1;
    const loadToken = playerLoadToken;
    isLoadingMusic = true;

    setLoadButtonLoading(true);
    setFeedback(isPlaylist ? 'Loading your playlist...' : 'Loading your music...', 'info');

    if (isSessionActive()) stopSession();
    loadedSource = null;
    destroyPlayer();
    gameState = GAME.IDLE;
    idleHint = '';
    renderMusicUI();
    showPlaceholder(isPlaylist ? 'Loading playlist...' : 'Loading music...', 'Connecting to YouTube.');

    try {
      await loadYouTubeAPI();
      if (loadToken !== playerLoadToken) return;

      await createPlayer(source);
      if (loadToken !== playerLoadToken) {
        destroyPlayer();
        return;
      }

      loadedSource = source;
      playlistErrorSkips = 0;
      playerReady = true;
      hidePlaceholder();
      setFeedback(isPlaylist
        ? 'Playlist loaded. Press Start Game when everyone is ready.'
        : 'Music loaded. Press Start Game when everyone is ready.', 'success');
      announce(isPlaylist ? 'Playlist loaded and ready.' : 'Music loaded and ready.');
    } catch (err) {
      console.warn('[PartyPlay] Music load failed', err);
      if (loadToken !== playerLoadToken) return;

      const info = describeLoadFailure(err);
      loadedSource = null;
      destroyPlayer();
      playerReady = false;
      idleHint = '';
      showPlaceholder('No music loaded yet', 'Paste a YouTube video or playlist link to get started.');
      setFeedback('Could not load that link. See the message for details.', 'error');
      renderMusicUI();
      showAlert(info.title, info.message);
    } finally {
      if (loadToken === playerLoadToken) {
        isLoadingMusic = false;
        setLoadButtonLoading(false);
      }
      renderMusicUI();
    }
  }

  function setSpeed(speed) {
    if (!Object.prototype.hasOwnProperty.call(SPEED_RANGES, speed)) speed = SPEED_DEFAULT;
    selectedSpeed = speed;
    storageWrite(STORAGE_KEYS.speed, speed);
    renderSpeedUI();
  }

  function renderSpeedUI() {
    dom.speedButtons.forEach((button) => {
      const isActive = button.dataset.speed === selectedSpeed;
      button.classList.toggle('is-active', isActive);
      button.setAttribute('aria-checked', String(isActive));
      button.tabIndex = isActive ? 0 : -1;
    });
  }

  function handleSpeedKeydown(event) {
    const order = ['slow', 'normal', 'fast'];
    const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const index = order.indexOf(selectedSpeed);
    let nextIndex = index;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = (index + 1) % order.length;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIndex = (index - 1 + order.length) % order.length;
    if (event.key === 'Home') nextIndex = 0;
    if (event.key === 'End') nextIndex = order.length - 1;
    setSpeed(order[nextIndex]);
    const nextButton = dom.speedButtons.find((button) => button.dataset.speed === order[nextIndex]);
    if (nextButton) nextButton.focus();
  }

  /* ---------- 12. Task management ---------- */
  let tasks = [];
  let remainingPool = [];
  let lastRevealedTask = null;
  let repeatEnabled = true;

  function saveTasks() {
    storageWrite(STORAGE_KEYS.tasks, JSON.stringify(tasks));
  }

  function saveRepeatPreference() {
    storageWrite(STORAGE_KEYS.repeat, repeatEnabled ? 'true' : 'false');
  }

  function renderTasksUI() {
    const count = tasks.length;
    dom.taskCount.textContent = count === 0
      ? 'No secret tasks added yet.'
      : `${count} secret task${count === 1 ? '' : 's'} added.`;
    dom.taskCount.dataset.empty = String(count === 0);

    dom.repeatToggle.checked = repeatEnabled;
    dom.repeatDesc.textContent = repeatEnabled
      ? 'On — tasks can appear again.'
      : 'Off — each task is selected once before the pool resets.';

    dom.btnClearTasks.disabled = isRevealing || count === 0;
    dom.btnAddTask.disabled = isRevealing;
    dom.repeatToggle.disabled = isRevealing;
    // A round reset needs a revealed task this round.
    dom.btnResetRound.disabled = isRevealing || count === 0 || lastRevealedTask === null;
  }

  function addTask() {
    if (isRevealing) return;
    const raw = dom.taskInput.value.trim().replace(/\s+/g, ' ');
    if (!raw) {
      showAlert('Task Required', 'Type a task before you add it.', { icon: '✏️' });
      dom.taskInput.focus();
      return;
    }
    if (raw.length > TASK_MAX_LENGTH) {
      showAlert('Task Too Long', `Keep each task under ${TASK_MAX_LENGTH} characters.`);
      return;
    }
    const exists = tasks.some((task) => task.toLowerCase() === raw.toLowerCase());
    if (exists) {
      showAlert('Task Already Added', 'That task is already in your secret list.', { icon: '🔒' });
      dom.taskInput.focus();
      return;
    }

    tasks.push(raw);
    if (!repeatEnabled && raw !== lastRevealedTask) {
      remainingPool.push(raw);
    }
    saveTasks();
    dom.taskInput.value = '';
    dom.taskInput.focus();
    renderTasksUI();
    announce('Task added.');
  }

  function clearAllTasks() {
    if (isRevealing) return;
    if (tasks.length === 0) {
      showAlert('No Tasks To Clear', 'There are no saved tasks to remove.', { icon: '🎁' });
      return;
    }
    showConfirm(
      'Clear All Tasks?',
      'Are you sure you want to permanently delete all saved tasks?',
      { confirmText: 'Yes, Clear All', cancelText: 'Cancel' }
    ).then((confirmed) => {
      if (!confirmed) return;
      tasks = [];
      remainingPool = [];
      lastRevealedTask = null;
      saveTasks();
      resetRevealStage();
      renderTasksUI();
      announce('All tasks cleared.');
    });
  }

  function resetForNextRound() {
    if (isRevealing) return;
    if (tasks.length === 0) {
      showAlert('No Tasks Yet', 'Add secret tasks before you start a new round.', { icon: '🎁' });
      return;
    }
    showConfirm(
      'Reset for Next Round?',
      'This clears the revealed task and makes every task available again. Your task list stays the same.',
      { confirmText: 'Yes, Reset', cancelText: 'Cancel', icon: '🔄' }
    ).then((confirmed) => {
      if (!confirmed || isRevealing) return;
      // Tasks stay as they are. Only the round state is cleared.
      lastRevealedTask = null;
      remainingPool = repeatEnabled ? [] : tasks.slice();
      resetRevealStage();
      renderTasksUI();
      announce('Ready for the next round. All tasks are available again.');
    });
  }

  function setRepeatEnabled(value) {
    repeatEnabled = !!value;
    // Reset the selection pool for the new mode.
    if (repeatEnabled) {
      remainingPool = [];
    } else {
      remainingPool = tasks.filter((task) => tasks.length === 1 || task !== lastRevealedTask);
    }
    saveRepeatPreference();
    renderTasksUI();
    announce(repeatEnabled ? 'Repeat tasks is on.' : 'Repeat tasks is off.');
  }

  /* ---------- 13. Random task selection + reveal ---------- */
  let isRevealing = false;
  let revealMessageTimer = null;

  function selectRandomTask() {
    if (tasks.length === 0) return null;

    if (repeatEnabled) {
      const index = Math.floor(Math.random() * tasks.length);
      return tasks[index];
    }

    // No-repeat mode: use the remaining pool.
    remainingPool = remainingPool.filter((task) => tasks.includes(task));
    if (remainingPool.length === 0) {
      remainingPool = tasks.slice();
      if (tasks.length > 1 && lastRevealedTask) {
        remainingPool = remainingPool.filter((task) => task !== lastRevealedTask);
      }
    }
    if (remainingPool.length === 0) remainingPool = tasks.slice();

    let candidates = remainingPool;
    if (remainingPool.length > 1 && lastRevealedTask) {
      const withoutLast = remainingPool.filter((task) => task !== lastRevealedTask);
      if (withoutLast.length > 0) candidates = withoutLast;
    }

    const picked = candidates[Math.floor(Math.random() * candidates.length)];
    remainingPool = remainingPool.filter((task) => task !== picked);
    return picked;
  }

  function showRevealIdle() {
    dom.revealStage.dataset.state = 'idle';
    dom.revealStage.replaceChildren(createEl('p', 'reveal-placeholder', 'Your surprise task will appear here.'));
  }

  function resetRevealStage() {
    if (isRevealing) return;
    showRevealIdle();
  }

  function showRevealProcessing() {
    dom.revealStage.dataset.state = 'processing';
    dom.revealStage.replaceChildren();

    const box = createEl('div', 'reveal-processing');
    box.setAttribute('aria-hidden', 'true');

    const dice = createEl('div', 'reveal-dice', '🎲');
    const message = createEl('p', 'reveal-message', REVEAL_MESSAGES[0]);
    const progress = createEl('div', 'reveal-progress');
    progress.appendChild(createEl('div', 'reveal-progress-fill'));

    box.append(dice, message, progress);
    dom.revealStage.appendChild(box);
    return message;
  }

  function canResumeMusic() {
    return playerReady && !!player && (gameState === GAME.STOPPED || gameState === GAME.PAUSED_MANUAL || gameState === GAME.BLOCKED);
  }

  function handleRevealDone() {
    // Start the song again when it is waiting. Stay on the Surprise Tasks tab.
    if (canResumeMusic()) resumeGame();
  }

  function renderRevealResult(task) {
    dom.revealStage.dataset.state = 'result';
    dom.revealStage.replaceChildren();

    const card = createEl('div', 'reveal-result');
    const label = createEl('p', 'reveal-result-label', 'Your Task');
    const text = createEl('p', 'reveal-result-task', task);
    const actions = createEl('div', 'reveal-actions');
    const doneBtn = createEl('button', 'btn btn-success reveal-done', canResumeMusic() ? '✓ Done — Resume Song' : '✓ Done');
    doneBtn.type = 'button';
    doneBtn.addEventListener('click', handleRevealDone);
    actions.appendChild(doneBtn);
    card.append(label, text, actions);
    dom.revealStage.appendChild(card);
  }

  function revealRandomTask() {
    if (isRevealing) return;

    if (tasks.length === 0) {
      showAlert('No Tasks Yet', 'Add at least one secret task before you reveal a challenge.', { icon: '🎁' });
      dom.taskInput.focus();
      return;
    }

    isRevealing = true;
    renderTasksUI();
    dom.btnReveal.disabled = true;
    dom.btnReveal.setAttribute('aria-busy', 'true');

    const messageEl = showRevealProcessing();
    announce('Shuffling the secret tasks.');

    let messageIndex = 0;
    if (revealMessageTimer !== null) window.clearInterval(revealMessageTimer);
    revealMessageTimer = window.setInterval(() => {
      messageIndex = (messageIndex + 1) % REVEAL_MESSAGES.length;
      if (messageEl.isConnected) messageEl.textContent = REVEAL_MESSAGES[messageIndex];
    }, REVEAL_MESSAGE_INTERVAL_MS);

    if (revealTimer !== null) window.clearTimeout(revealTimer);
    revealTimer = window.setTimeout(() => {
      revealTimer = null;
      if (revealMessageTimer !== null) {
        window.clearInterval(revealMessageTimer);
        revealMessageTimer = null;
      }

      const picked = selectRandomTask();
      isRevealing = false;
      dom.btnReveal.disabled = false;
      dom.btnReveal.removeAttribute('aria-busy');

      if (!picked) {
        renderTasksUI();
        showRevealIdle();
        return;
      }

      lastRevealedTask = picked;
      if (!repeatEnabled) {
        remainingPool = remainingPool.filter((task) => task !== picked);
      }
      renderTasksUI();
      renderRevealResult(picked);
      announce(`Your task is: ${picked}`);
    }, TASK_REVEAL_DELAY_MS);
  }

  /* ---------- 14. Event binding + init ---------- */
  function bindEvents() {
    // Navigation
    dom.tabs.forEach((tab) => {
      tab.addEventListener('click', () => setActivePanel(tab.dataset.panel));
      tab.addEventListener('keydown', handleTabKeydown);
    });

    // Music game
    dom.btnLoad.addEventListener('click', handleLoadMusic);
    dom.ytUrl.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        handleLoadMusic();
      }
    });

    dom.btnStart.addEventListener('click', startGame);
    dom.btnResume.addEventListener('click', resumeGame);
    dom.btnStop.addEventListener('click', stopGame);

    dom.speedButtons.forEach((button) => {
      button.addEventListener('click', () => setSpeed(button.dataset.speed));
      button.addEventListener('keydown', handleSpeedKeydown);
    });

    // Surprise tasks
    dom.btnAddTask.addEventListener('click', addTask);
    dom.taskInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        addTask();
      }
    });
    dom.btnClearTasks.addEventListener('click', clearAllTasks);
    dom.repeatToggle.addEventListener('change', () => setRepeatEnabled(dom.repeatToggle.checked));
    dom.btnReveal.addEventListener('click', revealRandomTask);
    dom.btnResetRound.addEventListener('click', resetForNextRound);

    // Modal
    dom.modalConfirm.addEventListener('click', () => closeModal(true));
    dom.modalCancel.addEventListener('click', () => closeModal(false));
    dom.modalOverlay.addEventListener('click', (event) => {
      if (event.target === dom.modalOverlay && modalState.dismissible) closeModal(false);
    });
    document.addEventListener('keydown', handleModalKeydown);

    // Misc
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', clearAllTimers);
  }

  function init() {
    tasks = loadStoredTasks();
    repeatEnabled = loadStoredRepeat();
    selectedSpeed = loadStoredSpeed();
    remainingPool = repeatEnabled ? [] : tasks.slice();

    bindEvents();
    setActivePanel('music');
    renderSpeedUI();
    renderTasksUI();
    renderMusicUI();

    // Preload the YouTube API in the background. Errors are handled when the user loads music.
    loadYouTubeAPI().catch((err) => {
      console.warn('[PartyPlay] YouTube API preload failed', err);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
