(function () {
  'use strict';

  if (window.__BSP_ENGINE_LOADED__) return;
  window.__BSP_ENGINE_LOADED__ = true;

  var WBI = window.__BSP_WBI__;
  var H = window.__BSP_HELPERS__;
  if (!WBI || !H) return;

  var settings = H.normalizeSettings(H.DEFAULT_SETTINGS);
  var origFetch = window.fetch.bind(window);

  var viewCache = new Map();          // bvid -> videoData
  var viewFetching = new Map();       // bvid -> Promise<videoData|null>
  var wbiKeysCache = null;            // { imgKey, subKey, ts }
  var lastKnownQn = 0;                // sniffed read-only from Bilibili playurl requests
  var lastKnownCodecId = 0;

  var currentBvid = '';
  var currentPage = 1;
  var playlistKind = 'single';        // 'pages' | 'season' | 'single'
  var currentIndex = 1;
  var totalItems = 1;
  var nextItemInfo = null;            // { kind, bvid, cid, page, title }
  var preloadKey = '';
  var preloadFetchedAt = 0;
  var preloadStatus = 'idle';
  var standbyPlan = null;             // { type: 'dash' | 'mp4', ... }
  var standbyQualityLabel = '';
  var candidateUrls = [];
  var candidateIdx = 0;
  var lastEvent = '等待多P或合集视频';
  var lastHandoffSummary = '';
  var pendingContextRefresh = false;

  var activeVideo = null;
  var wrapObserver = null;
  var toastWrap = null;
  var toastObserver = null;
  var recommendBlockerObserver = null;
  var recommendBlockerTimers = [];
  var recommendBlockerClicks = 0;
  var overlayRoot = null;
  var standbyVideo = null;
  var standbyObjectUrl = '';
  var standbyAbortController = null;
  var standbyWarmedUp = false;
  var preconnectedOrigins = Object.create(null);
  var freezeCanvas = null;
  var debugPill = null;
  var rvfcHandle = null;
  var lastFrameDrawAt = 0;
  var lastFreezeCaptureAt = 0;
  var lastPointerMoveAt = 0;
  var lastPointerPos = null;
  var cursorLockActive = false;
  var cursorLockAnchor = null;
  var cursorLockTarget = null;

  var handoff = {
    active: false,
    mode: null,
    startedAt: 0,
    targetBvid: '',
    targetPage: 0,
    prevSrc: '',
    prevVideo: null,
    prevDuration: 0,
    mediaResetObserved: false,
    nativeMutedBefore: false,
    nativeVolumeBefore: 1,
    nativeRateBefore: 1,
    watchdogTimer: null,
    endingCheckTimer: null,
    cleanupFns: []
  };

  function log() {
    if (!settings.debug) return;
    var args = ['[BSP]'];
    for (var i = 0; i < arguments.length; i++) args.push(arguments[i]);
    console.log.apply(console, args);
  }

  function safeShowPopover(el) {
    if (!el || typeof el.showPopover !== 'function') return;
    try {
      if (!el.matches || !el.matches(':popover-open')) {
        el.showPopover();
      }
    } catch (_) {}
  }

  function safeHidePopover(el) {
    if (!el || typeof el.hidePopover !== 'function') return;
    try {
      if (!el.matches || el.matches(':popover-open')) {
        el.hidePopover();
      }
    } catch (_) {}
  }

  function updateDebugPill() {
    var host = getOverlayHost();
    if (!host) return;
    if (!settings.showBadge || !settings.enabled) {
      if (debugPill) {
        debugPill.classList.remove('bsp-pill-visible');
        safeHidePopover(debugPill);
      }
      return;
    }
    if (!debugPill || debugPill.parentNode !== host) {
      if (debugPill && debugPill.parentNode) debugPill.parentNode.removeChild(debugPill);
      debugPill = document.createElement('div');
      debugPill.className = 'bsp-debug-pill';
      debugPill.setAttribute('popover', 'manual');
      host.appendChild(debugPill);
    }
    var vp = getVideoViewportElement();
    if (vp) {
      var box = H.computeOverlayBox(vp.getBoundingClientRect());
      if (box.valid) {
        debugPill.style.left = (box.left + 12) + 'px';
        debugPill.style.top = (box.top + 12) + 'px';
      }
    }
    var tag = playlistKind === 'season' ? '合集' : (playlistKind === 'pages' ? '分P' : '单集');
    var qText = standbyQualityLabel ? (' · ' + standbyQualityLabel) : '';
    var svState = standbyVideo ? (' · r=' + standbyVideo.readyState) : '';
    debugPill.textContent = '[BSP ' + tag + ' ' + currentIndex + '/' + totalItems + '] ' + lastEvent + qText + svState;
    debugPill.classList.add('bsp-pill-visible');
    safeShowPopover(debugPill);
  }

  function setStatus(status, eventText) {
    preloadStatus = status;
    if (eventText) lastEvent = eventText;
    log('status:', status, eventText || '');
    updateDebugPill();
  }

  // ---------- 1. Read-only playurl quality sniffer (NEVER intercepts or modifies Bilibili responses) ----------
  function cacheViewData(bvid, data) {
    if (!bvid || !data) return;
    if (viewCache.has(bvid)) viewCache.delete(bvid);
    viewCache.set(bvid, data);
    while (viewCache.size > 30) {
      var oldest = viewCache.keys().next().value;
      viewCache.delete(oldest);
    }
  }

  function sniffPlayurlParams(urlStr) {
    try {
      if (!urlStr || (urlStr.indexOf('/x/player/wbi/playurl') === -1 && urlStr.indexOf('/x/player/playurl') === -1)) {
        return;
      }
      var parsed = new URL(urlStr, location.origin);
      var sp = parsed.searchParams;
      var qn = Number(sp.get('qn'));
      if (Number.isFinite(qn) && qn > 0) {
        lastKnownQn = qn;
      }
    } catch (_) {}
  }

  window.fetch = function (input) {
    try {
      var urlStr = typeof input === 'string' ? input : (input && input.url) || '';
      sniffPlayurlParams(urlStr);
    } catch (_) {}
    return origFetch.apply(window, arguments);
  };

  try {
    var origXhrOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (_method, url) {
      if (typeof url === 'string') sniffPlayurlParams(url);
      return origXhrOpen.apply(this, arguments);
    };
  } catch (_) {}

  function detectCurrentQuality() {
    var qn = 0;
    try {
      var activeQualityEl = document.querySelector('.bpx-player-ctrl-quality-menu-item.bpx-state-active');
      if (activeQualityEl && typeof activeQualityEl.getAttribute === 'function') {
        var domQn = Number(activeQualityEl.getAttribute('data-value'));
        if (Number.isFinite(domQn) && domQn > 0) qn = domQn;
      }
    } catch (_) {}
    if (!qn && lastKnownQn > 0) {
      qn = lastKnownQn;
    }
    if (!qn) {
      try {
        var pi = window.__playinfo__;
        var piQn = pi && pi.data && Number(pi.data.quality);
        if (Number.isFinite(piQn) && piQn > 0) qn = piQn;
      } catch (_) {}
    }
    var height = (activeVideo && Number(activeVideo.videoHeight)) || 0;
    return {
      preferredQn: qn,
      preferredHeight: height,
      preferredCodecId: lastKnownCodecId
    };
  }

  // ---------- 2. WBI keys & videoData (pages + ugc_season) ----------
  async function getWbiKeys() {
    var now = Date.now();
    if (wbiKeysCache && now - wbiKeysCache.ts < 3600000) {
      return wbiKeysCache;
    }
    try {
      var rawLs = localStorage.getItem('wbi_img_urls');
      if (rawLs && rawLs.indexOf('-') !== -1) {
        var parts = rawLs.split('-');
        var ik = WBI.extractWbiKeyFromUrl(parts[0]);
        var sk = WBI.extractWbiKeyFromUrl(parts[1]);
        if (ik && sk) {
          wbiKeysCache = { imgKey: ik, subKey: sk, ts: now };
          return wbiKeysCache;
        }
      }
    } catch (_) {}

    try {
      var res = await origFetch('https://api.bilibili.com/x/web-interface/nav', { credentials: 'include' });
      var json = await res.json();
      var wbiImg = json && json.data && json.data.wbi_img;
      if (wbiImg && wbiImg.img_url && wbiImg.sub_url) {
        var imgKey = WBI.extractWbiKeyFromUrl(wbiImg.img_url);
        var subKey = WBI.extractWbiKeyFromUrl(wbiImg.sub_url);
        if (imgKey && subKey) {
          wbiKeysCache = { imgKey: imgKey, subKey: subKey, ts: now };
          return wbiKeysCache;
        }
      }
    } catch (e) {
      log('获取 WBI keys 失败:', e);
    }
    return null;
  }

  async function getVideoDataForBvid(bvid) {
    if (!bvid) return null;
    if (viewCache.has(bvid)) return viewCache.get(bvid);

    try {
      var st = window.__INITIAL_STATE__;
      if (st && st.videoData && st.videoData.bvid === bvid && Array.isArray(st.videoData.pages)) {
        cacheViewData(bvid, st.videoData);
        return st.videoData;
      }
    } catch (_) {}

    if (viewFetching.has(bvid)) return viewFetching.get(bvid);

    var req = origFetch('https://api.bilibili.com/x/web-interface/view?bvid=' + encodeURIComponent(bvid), {
      credentials: 'include'
    })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        var data = (j && j.code === 0 && j.data) ? j.data : null;
        if (data) cacheViewData(bvid, data);
        return data;
      })
      .catch(function () { return null; })
      .finally(function () { viewFetching.delete(bvid); });

    viewFetching.set(bvid, req);
    return req;
  }

  // ---------- 3. External top-layer popover overlay (NEVER inside document.fullscreenElement) ----------
  function getOverlayHost() {
    return document.body || document.documentElement;
  }

  function getPlayerContainer() {
    return (
      document.querySelector('.bpx-player-container') ||
      document.fullscreenElement ||
      getVideoWrap()
    );
  }

  function releaseCursorLock() {
    if (!cursorLockActive && !cursorLockTarget) return;
    cursorLockActive = false;
    cursorLockAnchor = null;
    if (document.documentElement) {
      try { document.documentElement.classList.remove('bsp-hide-cursor'); } catch (_) {}
    }
    if (cursorLockTarget) {
      try { cursorLockTarget.classList.remove('bsp-hide-cursor'); } catch (_) {}
      cursorLockTarget = null;
    }
    if (overlayRoot) {
      try { overlayRoot.classList.remove('bsp-hide-cursor'); } catch (_) {}
    }
  }

  function engageCursorLock() {
    var container = getPlayerContainer();
    if (!container) return;
    if (cursorLockTarget && cursorLockTarget !== container) {
      try { cursorLockTarget.classList.remove('bsp-hide-cursor'); } catch (_) {}
    }
    cursorLockTarget = container;
    cursorLockActive = true;
    cursorLockAnchor = lastPointerPos ? { x: lastPointerPos.x, y: lastPointerPos.y } : null;
    if (document.documentElement) {
      document.documentElement.classList.add('bsp-hide-cursor');
    }
    container.classList.add('bsp-hide-cursor');
    if (overlayRoot) overlayRoot.classList.add('bsp-hide-cursor');
  }

  function detectCursorHiddenState(reason) {
    var container = getPlayerContainer();
    var hasNoCursorClass = Boolean(container && container.classList && container.classList.contains('bpx-state-no-cursor'));
    var ctrlHidden = Boolean(container && typeof container.getAttribute === 'function' && container.getAttribute('data-ctrl-hidden') === 'true');
    var screenMode = (container && typeof container.getAttribute === 'function') ? (container.getAttribute('data-screen') || '') : '';
    var immersive = Boolean(document.fullscreenElement || screenMode === 'full' || screenMode === 'web');
    var computedCursor = '';
    try {
      var probe = getVideoWrap() || container;
      if (probe) computedCursor = getComputedStyle(probe).cursor || '';
    } catch (_) {}
    var idleMs = lastPointerMoveAt > 0 ? (Date.now() - lastPointerMoveAt) : Infinity;
    return H.shouldPreserveHiddenCursor({
      reason: reason,
      hasNoCursorClass: hasNoCursorClass,
      ctrlHidden: ctrlHidden,
      computedCursor: computedCursor,
      immersive: immersive,
      idleMs: idleMs
    });
  }

  function installPointerActivityTracker() {
    var onMove = function (ev) {
      var cur = {
        x: ev.clientX,
        y: ev.clientY,
        dx: typeof ev.movementX === 'number' ? ev.movementX : 0,
        dy: typeof ev.movementY === 'number' ? ev.movementY : 0
      };
      if (cursorLockActive) {
        if (!cursorLockAnchor) {
          cursorLockAnchor = { x: cur.x, y: cur.y };
        }
        if (H.isRealPointerMovement(cursorLockAnchor, cur, 3)) {
          lastPointerMoveAt = Date.now();
          lastPointerPos = { x: cur.x, y: cur.y };
          releaseCursorLock();
        }
        return;
      }
      lastPointerMoveAt = Date.now();
      lastPointerPos = { x: cur.x, y: cur.y };
    };
    var onActiveInput = function () {
      lastPointerMoveAt = Date.now();
      if (cursorLockActive) releaseCursorLock();
    };
    document.addEventListener('mousemove', onMove, { passive: true, capture: true });
    document.addEventListener('pointerdown', onActiveInput, { passive: true, capture: true });
    document.addEventListener('wheel', onActiveInput, { passive: true, capture: true });
    window.addEventListener('blur', releaseCursorLock);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) releaseCursorLock();
    });
  }

  function getVideoWrap() {
    return document.querySelector('.bpx-player-video-wrap');
  }

  function getVideoViewportElement() {
    return (
      document.querySelector('.bpx-player-video-wrap') ||
      document.querySelector('.bpx-player-video-perch') ||
      activeVideo ||
      document.querySelector('.bpx-player-video-area')
    );
  }

  function ensureOverlay() {
    var host = getOverlayHost();
    if (!host) return null;
    if (!overlayRoot) {
      overlayRoot = document.createElement('div');
      overlayRoot.className = 'bsp-overlay-root';
      overlayRoot.setAttribute('popover', 'manual');
    }
    if (!freezeCanvas) {
      freezeCanvas = document.createElement('canvas');
      freezeCanvas.className = 'bsp-freeze-canvas';
    }
    if (freezeCanvas.parentNode !== overlayRoot) {
      overlayRoot.appendChild(freezeCanvas);
    }
    if (overlayRoot.parentNode !== host) {
      host.appendChild(overlayRoot);
    }
    return overlayRoot;
  }

  function syncOverlayRect() {
    var vp = getVideoViewportElement();
    if (!vp) return;
    var box = H.computeOverlayBox(vp.getBoundingClientRect());
    if (overlayRoot) {
      var inView = box.valid && H.isRectInViewport(box, window.innerWidth || 0, window.innerHeight || 0);
      if (inView) {
        overlayRoot.style.visibility = 'visible';
        overlayRoot.style.left = box.left + 'px';
        overlayRoot.style.top = box.top + 'px';
        overlayRoot.style.width = box.width + 'px';
        overlayRoot.style.height = box.height + 'px';
      } else {
        overlayRoot.style.visibility = 'hidden';
      }
    }
    if (activeVideo) {
      try {
        var cs = getComputedStyle(activeVideo);
        var fit = cs.objectFit || 'contain';
        var pos = cs.objectPosition || 'center center';
        if (freezeCanvas) {
          freezeCanvas.style.objectFit = fit;
          freezeCanvas.style.objectPosition = pos;
        }
      } catch (_) {}
    }
    if (debugPill && debugPill.classList.contains('bsp-pill-visible') && box.valid) {
      debugPill.style.left = (box.left + 12) + 'px';
      debugPill.style.top = (box.top + 12) + 'px';
    }
  }

  function hasFreshFreezeFrame() {
    return Boolean(
      freezeCanvas &&
      freezeCanvas.width > 0 &&
      freezeCanvas.height > 0 &&
      (Date.now() - lastFreezeCaptureAt) <= 1500
    );
  }

  function captureFreezeFrame(video, force) {
    var v = video || activeVideo;
    if (!v || v.readyState < 2 || !v.videoWidth || !v.videoHeight) return false;
    if (!force && hasFreshFreezeFrame()) return true;
    if (!freezeCanvas) {
      freezeCanvas = document.createElement('canvas');
      freezeCanvas.className = 'bsp-freeze-canvas';
    }
    try {
      if (freezeCanvas.width !== v.videoWidth || freezeCanvas.height !== v.videoHeight) {
        freezeCanvas.width = v.videoWidth;
        freezeCanvas.height = v.videoHeight;
      }
      var ctx = freezeCanvas.getContext('2d');
      if (!ctx) return false;
      ctx.drawImage(v, 0, 0, freezeCanvas.width, freezeCanvas.height);
      lastFreezeCaptureAt = Date.now();
      return true;
    } catch (_) {
      return false;
    }
  }

  function showFreezeCanvas() {
    var root = ensureOverlay();
    syncOverlayRect();
    if (root) {
      if (cursorLockActive) root.classList.add('bsp-hide-cursor');
      root.classList.add('bsp-showing');
      safeShowPopover(root);
    }
    if (freezeCanvas) freezeCanvas.classList.add('bsp-visible');
  }

  function hideFreezeCanvas() {
    if (freezeCanvas) freezeCanvas.classList.remove('bsp-visible');
    if (overlayRoot) {
      overlayRoot.classList.remove('bsp-showing');
      safeHidePopover(overlayRoot);
    }
  }

  function disposeStandbyVideo() {
    standbyWarmedUp = false;
    if (standbyAbortController) {
      try { standbyAbortController.abort(); } catch (_) {}
      standbyAbortController = null;
    }
    if (standbyVideo) {
      try {
        standbyVideo.pause();
        standbyVideo.muted = true;
        standbyVideo.removeAttribute('src');
        standbyVideo.load();
      } catch (_) {}
      standbyVideo = null;
    }
    if (standbyObjectUrl) {
      try { URL.revokeObjectURL(standbyObjectUrl); } catch (_) {}
      standbyObjectUrl = '';
    }
  }

  function preconnectUrl(url) {
    try {
      var origin = new URL(url).origin;
      if (!origin || preconnectedOrigins[origin]) return;
      if (Object.keys(preconnectedOrigins).length >= 8) return;
      preconnectedOrigins[origin] = true;
      var link = document.createElement('link');
      link.rel = 'preconnect';
      link.href = origin;
      (document.head || document.documentElement).appendChild(link);
    } catch (_) {}
  }

  function createStandbyVideo() {
    disposeStandbyVideo();
    // Keep standby <video> strictly off-DOM so Chromium fullscreen compositor & 3rd-party scripts only ever see 1 <video>
    var sv = document.createElement('video');
    sv.preload = 'auto';
    sv.playsInline = true;
    sv.muted = true;
    sv.disableRemotePlayback = true;
    standbyVideo = sv;
    return sv;
  }

  // ---------- 4. Preload next item metadata & standby buffer ----------
  function idleLabel() {
    if (nextItemInfo) {
      return nextItemInfo.kind === 'season'
        ? ('待预载合集下一集')
        : ('待预载 P' + nextItemInfo.page);
    }
    return totalItems > 1 ? '已到最后一集' : '单集视频';
  }

  function resetPreloadState() {
    disarmRecommendAutoplayBlocker();
    if (handoff.active) return;
    preloadKey = '';
    preloadFetchedAt = 0;
    standbyPlan = null;
    standbyQualityLabel = '';
    candidateUrls = [];
    candidateIdx = 0;
    lastFreezeCaptureAt = 0;
    disposeStandbyVideo();
    setStatus('idle', idleLabel());
  }

  async function fetchMp4FallbackPlan(nextItem, keys, qnHint) {
    var mp4Params = {
      bvid: nextItem.bvid,
      cid: nextItem.cid,
      qn: qnHint || 64,
      fnval: 1,
      fnver: 0,
      fourk: 0,
      platform: 'html5',
      high_quality: 1,
      otype: 'json'
    };
    var mp4Query = WBI.encWbi(mp4Params, keys.imgKey, keys.subKey);
    var res = await origFetch('https://api.bilibili.com/x/player/wbi/playurl?' + mp4Query, {
      credentials: 'include'
    });
    var json = await res.json();
    var urls = H.extractPlayableUrls(json);
    if (urls.length > 0) {
      return { type: 'mp4', urls: urls, label: 'MP4' };
    }
    return null;
  }

  async function startMetadataPreload(nextItem) {
    if (!nextItem || !nextItem.bvid || !nextItem.cid) return;
    var key = nextItem.bvid + ':' + nextItem.cid;
    if (preloadKey === key) return;
    preloadKey = key;
    preloadFetchedAt = Date.now();
    standbyPlan = null;
    standbyQualityLabel = '';
    candidateUrls = [];
    candidateIdx = 0;
    var targetLabel = nextItem.kind === 'season' ? '下一集' : ('P' + nextItem.page);

    if (settings.mode !== 'seamless') {
      setStatus('ready', targetLabel + ' 冻结帧待命');
      return;
    }

    setStatus('fetching', '正在获取 ' + targetLabel + ' 同画质流地址');

    var keys = await getWbiKeys();
    if (!keys) {
      setStatus('fallback', 'WBI 密钥获取失败，切集时用冻结帧兜底');
      return;
    }
    if (preloadKey !== key) return;

    var qPref = detectCurrentQuality();

    try {
      // Primary: fetch DASH tracks matching the user's current active quality
      if (typeof MediaSource !== 'undefined') {
        var dashParams = {
          bvid: nextItem.bvid,
          cid: nextItem.cid,
          qn: qPref.preferredQn || 80,
          fnval: 4048,
          fnver: 0,
          fourk: 1,
          otype: 'json'
        };
        var dashQuery = WBI.encWbi(dashParams, keys.imgKey, keys.subKey);
        var dashRes = await origFetch('https://api.bilibili.com/x/player/wbi/playurl?' + dashQuery, {
          credentials: 'include'
        });
        var dashJson = await dashRes.json();
        if (preloadKey !== key) return;

        var dash = dashJson && dashJson.code === 0 && dashJson.data && dashJson.data.dash;
        if (dash) {
          var selected = H.selectDashTracks(dash, {
            preferredQn: qPref.preferredQn,
            preferredHeight: qPref.preferredHeight,
            preferredCodecId: qPref.preferredCodecId,
            isTypeSupported: function (t) { return MediaSource.isTypeSupported(t); }
          });
          if (selected) {
            standbyPlan = {
              type: 'dash',
              videoTrack: selected.videoTrack,
              audioTrack: selected.audioTrack,
              qn: selected.qn,
              height: selected.height,
              keys: keys,
              nextItem: nextItem
            };
            standbyQualityLabel = H.formatQualityLabel(selected.qn, selected.height) + ' DASH';
            H.getTrackUrls(selected.videoTrack).slice(0, 1).forEach(preconnectUrl);
            H.getTrackUrls(selected.audioTrack).slice(0, 1).forEach(preconnectUrl);
            setStatus('fetched', targetLabel + ' ' + standbyQualityLabel + ' 地址就绪');
            if (activeVideo && Number.isFinite(activeVideo.duration) && activeVideo.duration > 0) {
              var remDash = activeVideo.duration - activeVideo.currentTime;
              if (H.shouldStartMediaBuffer(remDash, activeVideo.duration, settings.bufferLeadSeconds)) {
                startStandbyBuffering(key);
              }
            }
            return;
          }
        }
      }

      // Fallback: progressive MP4 stream
      var mp4Plan = await fetchMp4FallbackPlan(nextItem, keys, qPref.preferredQn || 64);
      if (preloadKey !== key) return;
      if (mp4Plan) {
        standbyPlan = mp4Plan;
        candidateUrls = mp4Plan.urls;
        candidateIdx = 0;
        standbyQualityLabel = mp4Plan.label;
        preconnectUrl(mp4Plan.urls[0]);
        setStatus('fetched', targetLabel + ' MP4 地址就绪，准备缓冲');
        if (activeVideo && Number.isFinite(activeVideo.duration) && activeVideo.duration > 0) {
          var remMp4 = activeVideo.duration - activeVideo.currentTime;
          if (H.shouldStartMediaBuffer(remMp4, activeVideo.duration, settings.bufferLeadSeconds)) {
            startStandbyBuffering(key);
          }
        }
      } else {
        setStatus('fallback', '未获取到可用热备流，切集时用冻结帧兜底');
      }
    } catch (_) {
      if (preloadKey === key) {
        setStatus('fallback', '预取流地址异常，切集时用冻结帧兜底');
      }
    }
  }

  function runSilentGpuWarmup(sv, key) {
    try {
      sv.muted = true;
      var wp = sv.play();
      if (wp && typeof wp.then === 'function') {
        wp.then(function () {
          var doneWarm = false;
          var finishWarm = function () {
            if (doneWarm) return;
            doneWarm = true;
            if (preloadKey !== key || standbyVideo !== sv || handoff.active) return;
            try { sv.pause(); } catch (_) {}
            if (sv.currentTime > 0.04) {
              var onWarmedSeek = function () {
                sv.removeEventListener('seeked', onWarmedSeek);
                standbyWarmedUp = true;
                updateDebugPill();
              };
              sv.addEventListener('seeked', onWarmedSeek);
              try { sv.currentTime = 0; } catch (_) {
                sv.removeEventListener('seeked', onWarmedSeek);
                standbyWarmedUp = true;
              }
            } else {
              standbyWarmedUp = true;
              updateDebugPill();
            }
          };
          requestAnimationFrame(finishWarm);
          setTimeout(finishWarm, 120);
        }).catch(function () {});
      }
    } catch (_) {}
  }

  async function fetchRangeWithFallback(urls, rangeHeader, signal) {
    var lastErr = null;
    for (var i = 0; i < urls.length; i++) {
      if (signal && signal.aborted) throw new Error('aborted');
      try {
        var r = await origFetch(urls[i], {
          headers: { Range: rangeHeader },
          credentials: 'omit',
          signal: signal
        });
        if (r.status === 206 || r.status === 200) {
          return await r.arrayBuffer();
        }
        lastErr = new Error('HTTP ' + r.status);
      } catch (e) {
        if (signal && signal.aborted) throw e;
        lastErr = e;
      }
    }
    throw lastErr || new Error('range_failed');
  }

  function appendBufferSequential(sb, buf, signal) {
    return new Promise(function (resolve, reject) {
      if (signal && signal.aborted) return reject(new Error('aborted'));
      function onEnd() {
        cleanup();
        resolve();
      }
      function onErr() {
        cleanup();
        reject(new Error('sourcebuffer_error'));
      }
      function cleanup() {
        sb.removeEventListener('updateend', onEnd);
        sb.removeEventListener('error', onErr);
      }
      sb.addEventListener('updateend', onEnd);
      sb.addEventListener('error', onErr);
      try {
        sb.appendBuffer(buf);
      } catch (e) {
        cleanup();
        reject(e);
      }
    });
  }

  function startMp4StandbyBuffering(key, sv, targetLabel, urls) {
    candidateUrls = urls;
    candidateIdx = 0;
    setStatus('buffering', '正在后台缓冲 ' + targetLabel + ' MP4');

    function tryCurrentCandidate() {
      if (preloadKey !== key || !standbyVideo) return;
      if (candidateIdx >= candidateUrls.length) {
        disposeStandbyVideo();
        setStatus('fallback', '热备流加载失败，自动降级冻结帧');
        return;
      }
      sv.src = candidateUrls[candidateIdx];
      sv.load();
    }

    sv.addEventListener('loadeddata', function () {
      if (preloadKey !== key || standbyVideo !== sv) return;
      updateDebugPill();
    });

    sv.addEventListener('canplay', function onCanPlay() {
      if (preloadKey !== key || standbyVideo !== sv) return;
      sv.removeEventListener('canplay', onCanPlay);
      try { sv.pause(); } catch (_) {}
      setStatus('ready', targetLabel + ' 热备流已就绪');
      runSilentGpuWarmup(sv, key);
    });

    sv.addEventListener('error', function () {
      if (preloadKey !== key || standbyVideo !== sv) return;
      candidateIdx += 1;
      tryCurrentCandidate();
    });

    tryCurrentCandidate();
  }

  async function startDashStandbyBuffering(key, sv, targetLabel, plan) {
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    standbyAbortController = ctrl;
    var signal = ctrl ? ctrl.signal : undefined;
    setStatus('buffering', '正在后台缓冲 ' + targetLabel + ' ' + standbyQualityLabel);

    try {
      var vTrack = plan.videoTrack;
      var aTrack = plan.audioTrack;
      var vInitR = H.parseByteRange(vTrack.SegmentBase.Initialization || vTrack.SegmentBase.initialization);
      var vIdxR = H.parseByteRange(vTrack.SegmentBase.indexRange || vTrack.SegmentBase.index_range);
      var aInitR = H.parseByteRange(aTrack.SegmentBase.Initialization || aTrack.SegmentBase.initialization);
      var aIdxR = H.parseByteRange(aTrack.SegmentBase.indexRange || aTrack.SegmentBase.index_range);
      if (!vInitR || !vIdxR || !aInitR || !aIdxR) throw new Error('bad_segment_base');

      var vUrls = H.getTrackUrls(vTrack);
      var aUrls = H.getTrackUrls(aTrack);

      var heads = await Promise.all([
        fetchRangeWithFallback(vUrls, 'bytes=0-' + vIdxR.end, signal),
        fetchRangeWithFallback(aUrls, 'bytes=0-' + aIdxR.end, signal)
      ]);
      if (preloadKey !== key || standbyVideo !== sv) return;

      var vSidx = H.parseSidxBox(heads[0], vIdxR.start, vIdxR.end, 8);
      var aSidx = H.parseSidxBox(heads[1], aIdxR.start, aIdxR.end, 8);
      if (!vSidx || !aSidx) throw new Error('sidx_parse_failed');

      var vInitBuf = heads[0].slice(vInitR.start, vInitR.end + 1);
      var aInitBuf = heads[1].slice(aInitR.start, aInitR.end + 1);

      var segs = await Promise.all([
        fetchRangeWithFallback(vUrls, 'bytes=' + vSidx.mediaStart + '-' + vSidx.mediaEnd, signal),
        fetchRangeWithFallback(aUrls, 'bytes=' + aSidx.mediaStart + '-' + aSidx.mediaEnd, signal)
      ]);
      if (preloadKey !== key || standbyVideo !== sv) return;

      var vMime = (vTrack.mimeType || vTrack.mime_type || 'video/mp4') + '; codecs="' + vTrack.codecs + '"';
      var aMime = (aTrack.mimeType || aTrack.mime_type || 'audio/mp4') + '; codecs="' + aTrack.codecs + '"';

      var ms = new MediaSource();
      standbyObjectUrl = URL.createObjectURL(ms);

      var onCanPlayDash = function () {
        if (preloadKey !== key || standbyVideo !== sv) return;
        sv.removeEventListener('canplay', onCanPlayDash);
        try { sv.pause(); } catch (_) {}
        setStatus('ready', targetLabel + ' 热备就绪 (' + standbyQualityLabel + ')');
        runSilentGpuWarmup(sv, key);
      };
      sv.addEventListener('canplay', onCanPlayDash);

      ms.addEventListener('sourceopen', async function onSourceOpen() {
        ms.removeEventListener('sourceopen', onSourceOpen);
        if (preloadKey !== key || standbyVideo !== sv || (signal && signal.aborted)) return;
        try {
          var vSb = ms.addSourceBuffer(vMime);
          var aSb = ms.addSourceBuffer(aMime);
          await Promise.all([
            (async function () {
              await appendBufferSequential(vSb, vInitBuf, signal);
              await appendBufferSequential(vSb, segs[0], signal);
            })(),
            (async function () {
              await appendBufferSequential(aSb, aInitBuf, signal);
              await appendBufferSequential(aSb, segs[1], signal);
            })()
          ]);
          if (preloadKey !== key || standbyVideo !== sv || (signal && signal.aborted)) return;
          if (ms.readyState === 'open') {
            ms.endOfStream();
          }
        } catch (_) {
          if (preloadKey === key && !(signal && signal.aborted)) {
            fallbackFromDashFailure(key, targetLabel, plan);
          }
        }
      });

      sv.src = standbyObjectUrl;
      sv.load();
    } catch (_) {
      if (preloadKey === key && !(signal && signal.aborted)) {
        fallbackFromDashFailure(key, targetLabel, plan);
      }
    }
  }

  async function fallbackFromDashFailure(key, targetLabel, plan) {
    disposeStandbyVideo();
    standbyPlan = null;
    standbyQualityLabel = '';
    try {
      var mp4Plan = await fetchMp4FallbackPlan(plan.nextItem, plan.keys, plan.qn || 64);
      if (preloadKey !== key || handoff.active) return;
      if (mp4Plan) {
        standbyPlan = mp4Plan;
        standbyQualityLabel = mp4Plan.label;
        var sv = createStandbyVideo();
        if (sv) {
          startMp4StandbyBuffering(key, sv, targetLabel, mp4Plan.urls);
          return;
        }
      }
    } catch (_) {}
    if (preloadKey === key) {
      setStatus('fallback', '同画质热备降级为冻结帧');
    }
  }

  function startStandbyBuffering(key) {
    if (settings.mode !== 'seamless') return;
    if (preloadKey !== key) return;
    if (standbyVideo || !standbyPlan) return;
    if (preloadStatus === 'buffering' || preloadStatus === 'ready' || preloadStatus === 'fallback') return;

    var sv = createStandbyVideo();
    if (!sv) return;
    var targetLabel = nextItemInfo && nextItemInfo.kind === 'season'
      ? '下一集'
      : ('P' + (nextItemInfo ? nextItemInfo.page : '?'));

    if (standbyPlan.type === 'dash') {
      startDashStandbyBuffering(key, sv, targetLabel, standbyPlan);
    } else if (standbyPlan.type === 'mp4' && standbyPlan.urls && standbyPlan.urls.length > 0) {
      startMp4StandbyBuffering(key, sv, targetLabel, standbyPlan.urls);
    } else {
      disposeStandbyVideo();
      setStatus('fallback', '热备流不可用，切集时用冻结帧兜底');
    }
  }

  // ---------- 5. Handoff orchestration ----------
  function cleanupHandoff(summaryText) {
    if (handoff.watchdogTimer) {
      clearTimeout(handoff.watchdogTimer);
      handoff.watchdogTimer = null;
    }
    if (handoff.endingCheckTimer) {
      clearTimeout(handoff.endingCheckTimer);
      handoff.endingCheckTimer = null;
    }
    for (var i = 0; i < handoff.cleanupFns.length; i++) {
      try { handoff.cleanupFns[i](); } catch (_) {}
    }
    handoff.cleanupFns = [];

    if (handoff.prevVideo) {
      try {
        handoff.prevVideo.muted = handoff.nativeMutedBefore;
        handoff.prevVideo.volume = handoff.nativeVolumeBefore;
        handoff.prevVideo.playbackRate = handoff.nativeRateBefore;
      } catch (_) {}
    }
    if (activeVideo && activeVideo !== handoff.prevVideo) {
      try {
        activeVideo.muted = handoff.nativeMutedBefore;
        activeVideo.volume = handoff.nativeVolumeBefore;
        activeVideo.playbackRate = handoff.nativeRateBefore;
      } catch (_) {}
    }

    if (standbyVideo) {
      try {
        standbyVideo.pause();
        standbyVideo.muted = true;
      } catch (_) {}
    }
    hideFreezeCanvas();
    if (overlayRoot) {
      overlayRoot.classList.remove('bsp-showing');
      safeHidePopover(overlayRoot);
      if (overlayRoot.parentNode) {
        overlayRoot.parentNode.removeChild(overlayRoot);
      }
    }

    if (summaryText) lastHandoffSummary = summaryText;

    handoff.active = false;
    handoff.mode = null;
    handoff.startedAt = 0;
    handoff.targetBvid = '';
    handoff.targetPage = 0;
    handoff.prevSrc = '';
    handoff.prevVideo = null;
    handoff.prevDuration = 0;
    handoff.mediaResetObserved = false;
    handoff.nativeVolumeBefore = 1;
    handoff.nativeRateBefore = 1;

    disposeStandbyVideo();
    preloadKey = '';
    preloadFetchedAt = 0;
    standbyPlan = null;
    standbyQualityLabel = '';
    candidateUrls = [];
    candidateIdx = 0;

    if (pendingContextRefresh) {
      pendingContextRefresh = false;
      setTimeout(refreshPageContext, 0);
    } else {
      updateDebugPill();
    }
  }

  function waitDecodedFrames(video, count, cb) {
    var cancelled = false;
    var cancelCurrent = null;
    var left = Math.max(1, count || 1);

    function step() {
      if (cancelled) return;
      if (document.hidden) {
        cb();
        return;
      }
      if (video && typeof video.requestVideoFrameCallback === 'function') {
        var id = video.requestVideoFrameCallback(function () {
          if (cancelled) return;
          left -= 1;
          if (left <= 0) cb();
          else step();
        });
        cancelCurrent = function () {
          if (typeof video.cancelVideoFrameCallback === 'function') {
            try { video.cancelVideoFrameCallback(id); } catch (_) {}
          }
        };
      } else {
        var rafId = requestAnimationFrame(function () {
          if (cancelled) return;
          left -= 1;
          if (left <= 0) cb();
          else step();
        });
        cancelCurrent = function () { cancelAnimationFrame(rafId); };
      }
    }

    step();
    return function () {
      cancelled = true;
      if (cancelCurrent) cancelCurrent();
    };
  }

  function checkMediaResetTransition() {
    if (!handoff.active || handoff.mediaResetObserved) return;
    var nv = activeVideo;
    if (!nv) return;
    if (nv !== handoff.prevVideo) {
      handoff.mediaResetObserved = true;
      return;
    }
    var curSrc = nv.currentSrc || nv.src || '';
    if (handoff.prevSrc && curSrc && curSrc !== handoff.prevSrc) {
      handoff.mediaResetObserved = true;
      return;
    }
    if (handoff.prevDuration > 5 && nv.currentTime < 2.0 && !nv.ended) {
      handoff.mediaResetObserved = true;
    }
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    var st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) <= 0.05) {
      return false;
    }
    var rects = typeof el.getClientRects === 'function' ? el.getClientRects() : null;
    return !rects || rects.length > 0;
  }

  function isEndingPanelVisible() {
    var ending = document.querySelector('.bpx-player-ending-wrap');
    if (!ending) return false;
    var st = getComputedStyle(ending);
    return st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) > 0.1;
  }

  function findCancelRecommendButton() {
    var ending = document.querySelector('.bpx-player-ending-wrap');
    if (!ending || !isEndingPanelVisible()) return null;

    var directSelectors = [
      '.bpx-player-ending-related-item-cancel',
      '.bpx-player-ending-panel .bpx-player-ending-related-item-cancel',
      '[class*="ending"][class*="cancel"]'
    ];
    for (var i = 0; i < directSelectors.length; i++) {
      var direct = ending.querySelector(directSelectors[i]);
      if (direct && isElementVisible(direct)) {
        return direct;
      }
    }

    var candidates = ending.querySelectorAll('button, a, span, div');
    for (var j = 0; j < candidates.length; j++) {
      var el = candidates[j];
      if (!el || el.children.length > 1) continue;
      if (!isElementVisible(el)) continue;
      if (H.isCancelAutoplayButtonText(el.textContent || '')) {
        return el;
      }
    }
    return null;
  }

  function disarmRecommendAutoplayBlocker() {
    if (recommendBlockerObserver) {
      try { recommendBlockerObserver.disconnect(); } catch (_) {}
      recommendBlockerObserver = null;
    }
    for (var i = 0; i < recommendBlockerTimers.length; i++) {
      clearTimeout(recommendBlockerTimers[i]);
    }
    recommendBlockerTimers = [];
    recommendBlockerClicks = 0;
  }

  function tryCancelRecommendAutoplay() {
    if (!currentBvid) return false;
    if (!H.shouldBlockRecommendAutoplay({
      enabled: settings.enabled,
      preventRecommendAutoplay: settings.preventRecommendAutoplay,
      hasNextItem: Boolean(nextItemInfo),
      loop: isLoopEnabled(activeVideo),
      handoffActive: handoff.active
    })) {
      return false;
    }
    var btn = findCancelRecommendButton();
    if (!btn) return false;
    try {
      btn.click();
      recommendBlockerClicks += 1;
      log('已自动取消播完后的推荐连播 (第' + recommendBlockerClicks + '次)');
      return true;
    } catch (_) {
      return false;
    }
  }

  function armRecommendAutoplayBlocker() {
    disarmRecommendAutoplayBlocker();
    if (!currentBvid) return;
    if (!H.shouldBlockRecommendAutoplay({
      enabled: settings.enabled,
      preventRecommendAutoplay: settings.preventRecommendAutoplay,
      hasNextItem: Boolean(nextItemInfo),
      loop: isLoopEnabled(activeVideo),
      handoffActive: handoff.active
    })) {
      return;
    }

    var attempt = function () {
      if (recommendBlockerClicks >= 3) {
        disarmRecommendAutoplayBlocker();
        return;
      }
      if (tryCancelRecommendAutoplay()) {
        var verifyTimer = setTimeout(function () {
          if (!findCancelRecommendButton()) {
            disarmRecommendAutoplayBlocker();
          } else if (recommendBlockerClicks < 3) {
            tryCancelRecommendAutoplay();
          }
        }, 250);
        recommendBlockerTimers.push(verifyTimer);
      }
    };

    attempt();

    var observeRoot =
      document.querySelector('.bpx-player-container') ||
      document.querySelector('#bilibili-player') ||
      document.body;
    if (observeRoot) {
      recommendBlockerObserver = new MutationObserver(attempt);
      recommendBlockerObserver.observe(observeRoot, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'style']
      });
    }

    var retryDelays = [120, 350, 750, 1400, 2400];
    for (var i = 0; i < retryDelays.length; i++) {
      recommendBlockerTimers.push(setTimeout(attempt, retryDelays[i]));
    }
    recommendBlockerTimers.push(setTimeout(disarmRecommendAutoplayBlocker, 6000));
  }

  function getBufferedEndFor(video, time) {
    try {
      var b = video && video.buffered;
      if (!b || b.length === 0) return 0;
      for (var i = 0; i < b.length; i++) {
        if (time >= b.start(i) - 0.1 && time <= b.end(i) + 0.1) {
          return b.end(i);
        }
      }
      return b.end(b.length - 1);
    } catch (_) {
      return 0;
    }
  }

  function isLoopEnabled(video) {
    if (video && video.loop) return true;
    try {
      var loopInput = document.querySelector('.bpx-player-ctrl-setting-loop input');
      return Boolean(loopInput && loopInput.checked);
    } catch (_) {
      return false;
    }
  }

  function beginHandoff(reason, targetItem) {
    if (!settings.enabled || handoff.active) return;
    var v = activeVideo;
    if (!v || !targetItem) return;
    if (H.shouldBypassHandoff({
      hidden: Boolean(document.hidden),
      pipActive: Boolean(document.pictureInPictureElement),
      loop: isLoopEnabled(v)
    })) {
      log('后台标签页 / 画中画 / 单集循环状态，跳过接力');
      return;
    }

    // Only capture if we don't already have a clean recent frame; never overwrite with blank
    captureFreezeFrame(v, false);

    if (detectCursorHiddenState(reason)) {
      engageCursorLock();
    }

    handoff.active = true;
    handoff.startedAt = Date.now();
    handoff.targetBvid = targetItem.bvid || currentBvid;
    handoff.targetPage = targetItem.page || 1;
    handoff.prevSrc = v.currentSrc || v.src || '';
    handoff.prevVideo = v;
    handoff.prevDuration = Number.isFinite(v.duration) ? v.duration : 0;
    handoff.mediaResetObserved = false;
    handoff.nativeMutedBefore = Boolean(v.muted);
    handoff.nativeVolumeBefore = typeof v.volume === 'number' ? v.volume : 1;
    handoff.nativeRateBefore = (Number.isFinite(v.playbackRate) && v.playbackRate > 0) ? v.playbackRate : 1;
    handoff.cleanupFns = [];

    var root = ensureOverlay();
    syncOverlayRect();
    if (root) {
      if (cursorLockActive) root.classList.add('bsp-hide-cursor');
      root.classList.add('bsp-showing');
      safeShowPopover(root);
    }

    var onLayoutShift = function () { syncOverlayRect(); };
    var onFullscreenLayout = function () {
      if (root && handoff.active) {
        safeHidePopover(root);
        safeShowPopover(root);
      }
      syncOverlayRect();
    };
    window.addEventListener('resize', onLayoutShift, { passive: true });
    window.addEventListener('scroll', onLayoutShift, true);
    document.addEventListener('fullscreenchange', onFullscreenLayout, true);
    var resizeObs = null;
    var vpEl = getVideoViewportElement();
    if (vpEl && typeof ResizeObserver === 'function') {
      resizeObs = new ResizeObserver(onLayoutShift);
      resizeObs.observe(vpEl);
    }
    handoff.cleanupFns.push(function () {
      window.removeEventListener('resize', onLayoutShift, { passive: true });
      window.removeEventListener('scroll', onLayoutShift, true);
      document.removeEventListener('fullscreenchange', onFullscreenLayout, true);
      if (resizeObs) resizeObs.disconnect();
    });

    var canUseStandby =
      reason === 'ended' &&
      settings.mode === 'seamless' &&
      standbyVideo &&
      standbyVideo.readyState >= 2;

    var label = targetItem.kind === 'season' ? '下一集' : ('P' + handoff.targetPage);

    if (canUseStandby) {
      handoff.mode = 'seamless';
      var sv = standbyVideo;
      syncOverlayRect();
      try {
        sv.playbackRate = handoff.nativeRateBefore;
        sv.volume = handoff.nativeVolumeBefore;
        sv.muted = handoff.nativeMutedBefore;
        if (sv.currentTime > 0.12) {
          sv.currentTime = 0;
        }
      } catch (_) {}

      // Keep identical DOM to freeze mode: render off-DOM standby video frames directly onto freezeCanvas
      showFreezeCanvas();
      v.muted = true;

      var blitRafId = null;
      var stopBlit = function () {
        if (blitRafId !== null) {
          cancelAnimationFrame(blitRafId);
          blitRafId = null;
        }
      };
      var blitLoop = function () {
        blitRafId = null;
        if (!handoff.active || handoff.mode !== 'seamless' || standbyVideo !== sv) return;
        if (sv.readyState >= 2 && sv.videoWidth > 0 && sv.videoHeight > 0 && !sv.paused) {
          captureFreezeFrame(sv, true);
        }
        blitRafId = requestAnimationFrame(blitLoop);
      };
      blitRafId = requestAnimationFrame(blitLoop);
      handoff.cleanupFns.push(stopBlit);

      var onStandbyRuntimeError = function () {
        if (!handoff.active || handoff.mode !== 'seamless') return;
        log('热备流接力期间出错，立即退回冻结帧/原生');
        stopBlit();
        try { v.muted = handoff.nativeMutedBefore; } catch (_) {}
        if (handoff.mediaResetObserved) {
          cleanupHandoff('热备中途异常已交还原生');
        } else {
          handoff.mode = 'freeze';
          showFreezeCanvas();
          setStatus('handoff', '热备异常已切冻结帧过渡 ' + label);
        }
      };
      sv.addEventListener('error', onStandbyRuntimeError);
      handoff.cleanupFns.push(function () {
        sv.removeEventListener('error', onStandbyRuntimeError);
      });

      var playPromise = sv.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(function () {
          if (!handoff.active) return;
          stopBlit();
          handoff.mode = 'freeze';
          showFreezeCanvas();
          try { v.muted = handoff.nativeMutedBefore; } catch (_) {}
          setStatus('handoff', '自动播放受限，已切冻结帧过渡 ' + label);
        });
      }
      setStatus('handoff', '热备接力播放 ' + label + ' 中');
    } else {
      handoff.mode = 'freeze';
      showFreezeCanvas();
      setStatus('handoff', '冻结帧无缝过渡 ' + label + ' 中');
    }

    function onVisibilityChange() {
      if (document.hidden && handoff.active) {
        log('标签页切到后台，立即交还原生');
        setStatus('idle', '标签页后台已恢复原生');
        cleanupHandoff('后台标签页交还原生');
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange);
    handoff.cleanupFns.push(function () {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    });

    // Listen for media lifecycle reset events on document (capture phase) so new <video> or same <video> reset is caught reliably
    function onMediaResetEvent(ev) {
      if (!handoff.active) return;
      var t = ev.target;
      if (!t || t.tagName !== 'VIDEO' || t.classList.contains('bsp-standby-video')) return;
      handoff.mediaResetObserved = true;
      if (t !== activeVideo) bindVideoElement(t);
    }
    document.addEventListener('emptied', onMediaResetEvent, true);
    document.addEventListener('loadstart', onMediaResetEvent, true);
    document.addEventListener('loadedmetadata', onMediaResetEvent, true);
    handoff.cleanupFns.push(function () {
      document.removeEventListener('emptied', onMediaResetEvent, true);
      document.removeEventListener('loadstart', onMediaResetEvent, true);
      document.removeEventListener('loadedmetadata', onMediaResetEvent, true);
    });

    // Abort immediately if user manually interacts with playback
    function onUserInterrupt(ev) {
      if (!handoff.active) return;
      if (ev.type === 'keydown') {
        if (ev.code !== 'Space' && ev.code !== 'ArrowLeft' && ev.code !== 'ArrowRight') return;
      }
      log('检测到用户操作，交还原生播放器');
      setStatus('idle', '用户操作中断接力');
      cleanupHandoff('用户操作提前交还控制权');
    }
    window.addEventListener('keydown', onUserInterrupt, true);
    var ctrlWrap = document.querySelector('.bpx-player-control-wrap');
    if (ctrlWrap) ctrlWrap.addEventListener('pointerdown', onUserInterrupt, true);
    handoff.cleanupFns.push(function () {
      window.removeEventListener('keydown', onUserInterrupt, true);
      if (ctrlWrap) ctrlWrap.removeEventListener('pointerdown', onUserInterrupt, true);
    });

    // If ended and Bilibili's auto-next is OFF (ending panel stays up), abort gracefully
    if (reason === 'ended') {
      handoff.endingCheckTimer = setTimeout(function () {
        if (!handoff.active) return;
        checkMediaResetTransition();
        if (!handoff.mediaResetObserved && isEndingPanelVisible()) {
          log('检测到原生未开启自动连播，退回结束面板');
          setStatus('idle', '原生未开启自动连播，已退回');
          cleanupHandoff('原生未开启自动连播');
        }
      }, 900);
    } else if (reason === 'manual') {
      handoff.endingCheckTimer = setTimeout(function () {
        if (!handoff.active) return;
        checkMediaResetTransition();
        if (!handoff.mediaResetObserved && handoff.targetBvid === currentBvid && handoff.targetPage === currentPage) {
          log('手动点击未触发切集，快速取消冻结遮罩');
          setStatus('idle', idleLabel());
          cleanupHandoff();
        }
      }, 750);
    }

    var finalizing = false;
    var pollTimer = setInterval(function () {
      if (!handoff.active || finalizing) return;
      var nv = activeVideo;
      if (!nv) return;

      checkMediaResetTransition();

      var ready = H.isNativeReadyForTakeover({
        mediaResetObserved: handoff.mediaResetObserved,
        readyState: nv.readyState,
        paused: nv.paused,
        ended: nv.ended,
        videoWidth: nv.videoWidth,
        mode: handoff.mode
      });
      if (!ready) return;

      finalizing = true;
      var elapsedSec = function () {
        return ((Date.now() - handoff.startedAt) / 1000).toFixed(2) + 's';
      };

      if (handoff.mode === 'freeze') {
        var cFreeze = waitDecodedFrames(nv, 2, function () {
          requestAnimationFrame(function () {
            if (!handoff.active) return;
            var msg = '冻结帧过渡完成 (' + elapsedSec() + ')';
            setStatus('idle', msg);
            cleanupHandoff(msg);
          });
        });
        handoff.cleanupFns.push(cFreeze);
        return;
      }

      // Seamless mode: clock-convergent handback (rate nudge + at most 1 coarse seek + 3-frame volume micro-crossfade)
      var cFirst = waitDecodedFrames(nv, 1, function () {
        if (!handoff.active) return;

        var coarseSeekDone = false;
        var seekingNow = false;
        var swapping = false;
        var convergeTimer = null;
        var convergeStart = Date.now();

        function performMicroCrossfade() {
          if (swapping || !handoff.active) return;
          swapping = true;
          if (convergeTimer) {
            clearInterval(convergeTimer);
            convergeTimer = null;
          }
          try { nv.playbackRate = handoff.nativeRateBefore; } catch (_) {}

          var targetVol = handoff.nativeVolumeBefore;
          var svRef = standbyVideo;
          if (document.hidden || handoff.nativeMutedBefore || targetVol <= 0.01 || !svRef) {
            if (document.hidden) {
              var msgHidden = '热备接力完成 (' + elapsedSec() + ')';
              setStatus('idle', msgHidden);
              cleanupHandoff(msgHidden);
              return;
            }
            requestAnimationFrame(function () {
              if (!handoff.active) return;
              var msg = '热备接力完成 (' + elapsedSec() + ')';
              setStatus('idle', msg);
              cleanupHandoff(msg);
            });
            return;
          }

          try {
            nv.volume = 0;
            nv.muted = false;
          } catch (_) {}

          var steps = [0.33, 0.67, 1.0];
          var stepIdx = 0;
          function fadeTick() {
            if (!handoff.active) return;
            var alpha = steps[stepIdx];
            try {
              nv.volume = Math.min(1, targetVol * alpha);
              if (svRef) svRef.volume = Math.max(0, targetVol * (1 - alpha));
            } catch (_) {}
            stepIdx += 1;
            if (stepIdx < steps.length) {
              requestAnimationFrame(fadeTick);
            } else {
              var msg = '热备接力完成 (' + elapsedSec() + ')';
              setStatus('idle', msg);
              cleanupHandoff(msg);
            }
          }
          requestAnimationFrame(fadeTick);
        }

        function stepConverge() {
          if (!handoff.active || swapping || seekingNow) return;
          if (Date.now() - convergeStart >= 1800) {
            performMicroCrossfade();
            return;
          }
          var stTime = standbyVideo ? standbyVideo.currentTime : 0;
          var adj = H.computeRateAdjustment(
            nv.currentTime,
            stTime,
            handoff.nativeRateBefore,
            getBufferedEndFor(nv, nv.currentTime)
          );

          if (adj.action === 'swap') {
            performMicroCrossfade();
          } else if (adj.action === 'nudge') {
            try { nv.playbackRate = adj.rate; } catch (_) {}
          } else if (adj.action === 'seek' && !coarseSeekDone) {
            coarseSeekDone = true;
            seekingNow = true;
            var seekFailTimer = setTimeout(function () {
              nv.removeEventListener('seeked', onCoarseSeeked);
              seekingNow = false;
              performMicroCrossfade();
            }, 900);
            function onCoarseSeeked() {
              nv.removeEventListener('seeked', onCoarseSeeked);
              clearTimeout(seekFailTimer);
              seekingNow = false;
            }
            nv.addEventListener('seeked', onCoarseSeeked);
            handoff.cleanupFns.push(function () {
              nv.removeEventListener('seeked', onCoarseSeeked);
              clearTimeout(seekFailTimer);
            });
            try {
              nv.currentTime = adj.targetTime;
            } catch (_) {
              nv.removeEventListener('seeked', onCoarseSeeked);
              clearTimeout(seekFailTimer);
              seekingNow = false;
              performMicroCrossfade();
            }
          } else {
            // Coarse seek already attempted and still apart; swap cleanly without looping
            performMicroCrossfade();
          }
        }

        convergeTimer = setInterval(stepConverge, 30);
        handoff.cleanupFns.push(function () {
          if (convergeTimer) clearInterval(convergeTimer);
        });
        stepConverge();
      });
      handoff.cleanupFns.push(cFirst);
    }, 45);

    handoff.cleanupFns.push(function () { clearInterval(pollTimer); });

    var maxMs = reason === 'manual' ? 2800 : (handoff.mode === 'seamless' ? 7000 : 4500);
    handoff.watchdogTimer = setTimeout(function () {
      if (!handoff.active) return;
      log('接力超时兜底清理');
      var msg = '接力超时已恢复原生';
      setStatus('idle', msg);
      cleanupHandoff(msg);
    }, maxMs);
  }

  // ---------- 6. Video binding, capture-phase triggers & frame loop ----------
  function scheduleTailFrameCapture(video) {
    if (rvfcHandle || !video || typeof video.requestVideoFrameCallback !== 'function') return;
    var loop = function (now) {
      rvfcHandle = null;
      if (activeVideo !== video || video.paused || video.ended) return;
      var remaining = (video.duration || 0) - (video.currentTime || 0);
      if (remaining > 0 && remaining <= 0.045 && !handoff.active && settings.enabled && nextItemInfo &&
          settings.mode === 'seamless' && standbyVideo && standbyVideo.readyState >= 3 && standbyWarmedUp &&
          !video.seeking && !H.shouldBypassHandoff({
            hidden: Boolean(document.hidden),
            pipActive: Boolean(document.pictureInPictureElement),
            loop: isLoopEnabled(video)
          })) {
        beginHandoff('ended', nextItemInfo);
        return;
      }
      if (remaining <= 8 && remaining > 0) {
        if (now - lastFrameDrawAt >= 100 && video.readyState >= 2 && video.videoWidth > 0 && !video.seeking) {
          lastFrameDrawAt = now;
          captureFreezeFrame(video, true);
        }
        rvfcHandle = video.requestVideoFrameCallback(loop);
      }
    };
    rvfcHandle = video.requestVideoFrameCallback(loop);
  }

  function evaluatePreload() {
    var v = activeVideo;
    if (!v || !settings.enabled || handoff.active) return;
    if (!nextItemInfo || !nextItemInfo.bvid || !nextItemInfo.cid) return;

    var duration = v.duration;
    var currentTime = v.currentTime;
    if (!Number.isFinite(duration) || duration <= 0) return;

    var remaining = duration - currentTime;
    var key = nextItemInfo.bvid + ':' + nextItemInfo.cid;

    if (preloadKey && H.shouldResetStalePreload({
      remaining: remaining,
      preloadLeadSeconds: settings.preloadLeadSeconds,
      fetchedAt: preloadFetchedAt,
      now: Date.now()
    })) {
      resetPreloadState();
      return;
    }

    if (H.shouldStartMetadataPreload(remaining, duration, settings.preloadLeadSeconds)) {
      startMetadataPreload(nextItemInfo);
    }
    if (H.shouldStartMediaBuffer(remaining, duration, settings.bufferLeadSeconds)) {
      startStandbyBuffering(key);
    }
    if (remaining <= 8 && remaining > 0) {
      scheduleTailFrameCapture(v);
    }
  }

  function bindVideoElement(video) {
    if (!video || video === activeVideo) return;
    if (activeVideo) {
      activeVideo.removeEventListener('timeupdate', evaluatePreload);
      activeVideo.removeEventListener('seeked', evaluatePreload);
      activeVideo.removeEventListener('play', disarmRecommendAutoplayBlocker);
    }
    if (rvfcHandle && activeVideo && typeof activeVideo.cancelVideoFrameCallback === 'function') {
      try { activeVideo.cancelVideoFrameCallback(rvfcHandle); } catch (_) {}
      rvfcHandle = null;
    }
    activeVideo = video;
    video.addEventListener('timeupdate', evaluatePreload);
    video.addEventListener('seeked', evaluatePreload);
    video.addEventListener('play', disarmRecommendAutoplayBlocker);
    log('已绑定播放器 <video>');
    evaluatePreload();
  }

  function findNativeVideo() {
    var wrap = getVideoWrap();
    if (!wrap) return null;
    var videos = wrap.querySelectorAll('video');
    for (var i = 0; i < videos.length; i++) {
      if (!videos[i].classList.contains('bsp-standby-video')) {
        return videos[i];
      }
    }
    return null;
  }

  function syncUpcomingToasts() {
    var shouldHide = Boolean(settings.enabled && settings.hideUpcomingToast);
    var root = (toastWrap && toastWrap.isConnected)
      ? toastWrap
      : document.querySelector('.bpx-player-toast-wrap');
    if (!root) return;
    var items = root.querySelectorAll('.bpx-player-toast-item');
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      var match = shouldHide && H.isUpcomingPlayToastText(item.textContent || '');
      if (match) {
        if (!item.classList.contains('bsp-hidden-toast')) {
          item.classList.add('bsp-hidden-toast');
          item.style.setProperty('display', 'none', 'important');
        }
      } else if (item.classList.contains('bsp-hidden-toast')) {
        item.classList.remove('bsp-hidden-toast');
        item.style.removeProperty('display');
      }
    }
  }

  function bindToastWrap(el) {
    if (!el || el === toastWrap) return;
    toastWrap = el;
    if (toastObserver) toastObserver.disconnect();
    toastObserver = new MutationObserver(syncUpcomingToasts);
    toastObserver.observe(el, { childList: true, subtree: true, characterData: true });
    syncUpcomingToasts();
  }

  function startDomObserver() {
    var domScanTimer = null;
    var check = function () {
      if (!activeVideo || !activeVideo.isConnected) {
        var v = findNativeVideo();
        if (v && v !== activeVideo) {
          bindVideoElement(v);
        }
      }
      if (!toastWrap || !toastWrap.isConnected) {
        var tw = document.querySelector('.bpx-player-toast-wrap');
        if (tw) {
          bindToastWrap(tw);
        }
      }
    };
    var scheduleCheck = function () {
      if (activeVideo && activeVideo.isConnected && toastWrap && toastWrap.isConnected) return;
      if (domScanTimer) return;
      domScanTimer = setTimeout(function () {
        domScanTimer = null;
        check();
      }, 250);
    };
    check();
    if (wrapObserver) wrapObserver.disconnect();
    wrapObserver = new MutationObserver(scheduleCheck);
    wrapObserver.observe(document.documentElement, { childList: true, subtree: true });

    var pillSyncTimer = null;
    var onPillScrollOrResize = function () {
      if (!settings.showBadge || !settings.enabled) return;
      if (pillSyncTimer) return;
      pillSyncTimer = setTimeout(function () {
        pillSyncTimer = null;
        updateDebugPill();
      }, 150);
    };
    window.addEventListener('scroll', onPillScrollOrResize, { passive: true });
    window.addEventListener('resize', onPillScrollOrResize, { passive: true });
    document.addEventListener('fullscreenchange', function () {
      if (!settings.showBadge || !settings.enabled) return;
      if (debugPill) {
        safeHidePopover(debugPill);
      }
      setTimeout(updateDebugPill, 50);
    }, true);
  }

  // Capture-phase listeners run BEFORE Bilibili's own video listeners tear down the source
  function installCaptureLifecycleListeners() {
    document.addEventListener('ended', function (ev) {
      if (!settings.enabled || handoff.active) return;
      if (!ev.target || ev.target !== activeVideo) return;
      if (nextItemInfo) {
        beginHandoff('ended', nextItemInfo);
      } else {
        armRecommendAutoplayBlocker();
      }
    }, true);

    document.addEventListener('emptied', function (ev) {
      if (!settings.enabled || handoff.active || !nextItemInfo) return;
      if (!ev.target || ev.target !== activeVideo) return;
      var v = activeVideo;
      if (Number.isFinite(v.duration) && v.duration > 0) {
        var rem = v.duration - v.currentTime;
        if (rem <= 1.5) {
          beginHandoff('ended', nextItemInfo);
        }
      }
    }, true);
  }

  // ---------- 7. Manual click freeze-frame protection ----------
  function installManualClickFreeze() {
    document.addEventListener('pointerdown', function (ev) {
      if (!settings.enabled || handoff.active || !activeVideo) return;
      if (ev.button && ev.button !== 0) return;
      if (ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
      if (activeVideo.paused) return;
      if (totalItems <= 1) return;
      var target = ev.target;
      if (!target || typeof target.closest !== 'function') return;
      var hitItem = target.closest(
        '.video-pod__item, .video-pod__list .pod-item, .multip .list-box li, .cur-list .list-box li, .video-episode-card, .bpx-player-ctrl-next'
      );
      if (!hitItem) return;
      if (H.isActiveListItemElement(hitItem)) return;
      if (hitItem.classList && hitItem.classList.contains('bpx-player-ctrl-next') && !nextItemInfo) return;
      if (captureFreezeFrame(activeVideo, true)) {
        var fallbackTarget = nextItemInfo || { kind: playlistKind, bvid: currentBvid, page: currentPage + 1, title: '' };
        beginHandoff('manual', fallbackTarget);
      }
    }, true);
  }

  // ---------- 8. Route / SPA state refresh ----------
  async function refreshPageContext() {
    if (handoff.active) {
      pendingContextRefresh = true;
      return;
    }

    var parsed = H.parseVideoUrl(location.href);
    if (!parsed) return;

    var prevBvid = currentBvid;
    var prevP = currentPage;
    currentBvid = parsed.bvid;
    currentPage = parsed.page;

    var videoData = await getVideoDataForBvid(currentBvid);
    if (handoff.active) {
      pendingContextRefresh = true;
      return;
    }
    var latest = H.parseVideoUrl(location.href);
    if (!latest || latest.bvid !== currentBvid) return;

    var resolved = H.resolvePlaylistAndNext(videoData, currentBvid, currentPage);
    playlistKind = resolved.kind;
    currentIndex = resolved.currentIndex;
    totalItems = resolved.total;
    nextItemInfo = resolved.next;

    if (prevBvid !== currentBvid || prevP !== currentPage) {
      resetPreloadState();
      evaluatePreload();
    } else if (!preloadKey) {
      setStatus('idle', idleLabel());
      evaluatePreload();
    } else {
      updateDebugPill();
    }
  }

  function hookHistoryNavigation() {
    var wrapHistory = function (fnName) {
      var orig = history[fnName];
      history[fnName] = function () {
        var ret = orig.apply(this, arguments);
        setTimeout(refreshPageContext, 30);
        return ret;
      };
    };
    wrapHistory('pushState');
    wrapHistory('replaceState');
    window.addEventListener('popstate', function () {
      setTimeout(refreshPageContext, 30);
    });
  }

  // ---------- 9. Bridge messaging ----------
  window.addEventListener('message', function (ev) {
    if (ev.source !== window || !ev.data || typeof ev.data !== 'object') return;
    if (ev.data.type === 'BSP_SETTINGS_UPDATE') {
      settings = H.normalizeSettings(ev.data.settings);
      syncUpcomingToasts();
      if (!settings.enabled) {
        disarmRecommendAutoplayBlocker();
        releaseCursorLock();
        cleanupHandoff();
        resetPreloadState();
        setStatus('disabled', '插件已暂停');
      } else {
        if (!settings.preventRecommendAutoplay) {
          disarmRecommendAutoplayBlocker();
        }
        updateDebugPill();
        refreshPageContext();
      }
    } else if (ev.data.type === 'BSP_STATUS_REQUEST') {
      window.postMessage({
        type: 'BSP_STATUS_RESPONSE',
        requestId: ev.data.requestId,
        status: {
          bvid: currentBvid,
          playlistKind: playlistKind,
          currentIndex: currentIndex,
          totalItems: totalItems,
          currentP: currentPage,
          totalP: totalItems,
          nextPartTitle: nextItemInfo ? nextItemInfo.title : '',
          nextPage: nextItemInfo ? nextItemInfo.page : 0,
          preloadStatus: settings.enabled ? preloadStatus : 'disabled',
          standbyReadyState: standbyVideo ? standbyVideo.readyState : 0,
          mode: settings.mode,
          enabled: settings.enabled,
          lastEvent: lastEvent,
          lastHandoffSummary: lastHandoffSummary
        }
      }, '*');
    }
  });

  window.addEventListener('beforeunload', function () {
    disarmRecommendAutoplayBlocker();
    releaseCursorLock();
    cleanupHandoff();
  });

  // ---------- Boot ----------
  hookHistoryNavigation();
  installCaptureLifecycleListeners();
  installPointerActivityTracker();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      startDomObserver();
      installManualClickFreeze();
      refreshPageContext();
    });
  } else {
    startDomObserver();
    installManualClickFreeze();
    refreshPageContext();
  }
})();
