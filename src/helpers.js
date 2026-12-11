(function (root) {
  'use strict';

  var DEFAULT_SETTINGS = {
    enabled: true,
    mode: 'seamless',
    preloadLeadSeconds: 30,
    bufferLeadSeconds: 15,
    hideLoadingOverlay: true,
    hideUpcomingToast: true,
    preventRecommendAutoplay: true,
    showBadge: false,
    debug: false
  };

  function normalizeSettings(raw) {
    var s = raw && typeof raw === 'object' ? raw : {};
    var mode = s.mode === 'freeze' ? 'freeze' : 'seamless';
    var lead = Number(s.preloadLeadSeconds);
    if (!Number.isFinite(lead) || lead < 10 || lead > 45) {
      lead = DEFAULT_SETTINGS.preloadLeadSeconds;
    }
    var bufLead = Number(s.bufferLeadSeconds);
    if (!Number.isFinite(bufLead) || bufLead < 5 || bufLead > 25) {
      bufLead = Math.max(5, Math.min(20, Math.round(lead * 0.5)));
    }
    return {
      enabled: s.enabled !== false,
      mode: mode,
      preloadLeadSeconds: Math.round(lead),
      bufferLeadSeconds: Math.min(Math.round(bufLead), Math.round(lead)),
      hideLoadingOverlay: s.hideLoadingOverlay !== false,
      hideUpcomingToast: s.hideUpcomingToast !== false,
      preventRecommendAutoplay: s.preventRecommendAutoplay !== false,
      showBadge: Boolean(s.showBadge),
      debug: Boolean(s.debug)
    };
  }

  function isCancelAutoplayButtonText(text) {
    if (typeof text !== 'string') return false;
    var trimmed = text.trim();
    if (!trimmed || trimmed.length > 16) return false;
    return /^取消(?:自动)?(?:连播|播放)$/.test(trimmed);
  }

  function shouldBlockRecommendAutoplay(ctx) {
    if (!ctx || typeof ctx !== 'object') return false;
    return Boolean(
      ctx.enabled &&
      ctx.preventRecommendAutoplay &&
      !ctx.hasNextItem &&
      !ctx.loop &&
      !ctx.handoffActive
    );
  }

  function isUpcomingPlayToastText(text) {
    if (typeof text !== 'string') return false;
    var trimmed = text.trim();
    if (!trimmed) return false;
    return /即将(?:为您|自动)?播放/.test(trimmed);
  }

  function shouldPreserveHiddenCursor(ctx) {
    if (!ctx || typeof ctx !== 'object') return false;
    if (ctx.reason !== 'ended') return false;
    if (ctx.hasNoCursorClass || ctx.ctrlHidden || ctx.computedCursor === 'none') {
      return true;
    }
    if (ctx.immersive && Number.isFinite(ctx.idleMs) && ctx.idleMs >= 2500) {
      return true;
    }
    return false;
  }

  function isRealPointerMovement(anchor, current, threshold) {
    var minDist = (Number.isFinite(threshold) && threshold > 0) ? threshold : 3;
    if (!current || !Number.isFinite(current.x) || !Number.isFinite(current.y)) {
      return false;
    }
    if (Number.isFinite(current.dx) && Number.isFinite(current.dy)) {
      if (Math.hypot(current.dx, current.dy) >= minDist) return true;
    }
    if (!anchor || !Number.isFinite(anchor.x) || !Number.isFinite(anchor.y)) {
      return false;
    }
    return Math.hypot(current.x - anchor.x, current.y - anchor.y) >= minDist;
  }

  function parseVideoUrl(href) {
    if (!href || typeof href !== 'string') return null;
    try {
      var u = new URL(href, 'https://www.bilibili.com');
      var m = u.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/i);
      if (!m) return null;
      var pRaw = u.searchParams.get('p');
      var p = pRaw ? parseInt(pRaw, 10) : 1;
      if (!Number.isFinite(p) || p < 1) p = 1;
      return { bvid: m[1], page: p };
    } catch (_) {
      return null;
    }
  }

  function findNextPage(pages, currentPage) {
    if (!Array.isArray(pages) || pages.length === 0) return null;
    var cur = Number(currentPage);
    if (!Number.isFinite(cur) || cur < 1) return null;
    var target = cur + 1;
    for (var i = 0; i < pages.length; i++) {
      var item = pages[i];
      if (item && Number(item.page) === target && item.cid) {
        return item;
      }
    }
    return null;
  }

  function resolvePlaylistAndNext(videoData, currentBvid, currentPage) {
    var curPage = Number.isFinite(Number(currentPage)) && Number(currentPage) >= 1 ? Number(currentPage) : 1;
    if (!videoData || typeof videoData !== 'object') {
      return { kind: 'single', currentIndex: 1, total: 1, next: null };
    }

    var pages = Array.isArray(videoData.pages) ? videoData.pages : [];
    if (pages.length > 1) {
      var nextPart = findNextPage(pages, curPage);
      if (nextPart) {
        return {
          kind: 'pages',
          currentIndex: curPage,
          total: pages.length,
          next: {
            kind: 'pages',
            bvid: currentBvid || videoData.bvid || '',
            cid: nextPart.cid,
            page: Number(nextPart.page),
            title: nextPart.part || ('P' + nextPart.page)
          }
        };
      }
      // If at last P and ugc_season exists, check whether season continues to another BV
      if (!videoData.ugc_season) {
        return { kind: 'pages', currentIndex: curPage, total: pages.length, next: null };
      }
    }

    var season = videoData.ugc_season;
    if (season && Array.isArray(season.sections) && season.sections.length > 0) {
      var episodes = [];
      for (var s = 0; s < season.sections.length; s++) {
        var sec = season.sections[s];
        if (sec && Array.isArray(sec.episodes)) {
          for (var e = 0; e < sec.episodes.length; e++) {
            var ep = sec.episodes[e];
            if (ep && ep.bvid && ep.cid) {
              episodes.push(ep);
            }
          }
        }
      }
      if (episodes.length > 1) {
        var idx = -1;
        for (var i = 0; i < episodes.length; i++) {
          if (currentBvid && episodes[i].bvid === currentBvid) {
            idx = i;
            break;
          }
        }
        if (idx === -1 && videoData.cid) {
          for (var j = 0; j < episodes.length; j++) {
            if (Number(episodes[j].cid) === Number(videoData.cid)) {
              idx = j;
              break;
            }
          }
        }
        if (idx >= 0) {
          var nextEp = idx + 1 < episodes.length ? episodes[idx + 1] : null;
          return {
            kind: 'season',
            currentIndex: idx + 1,
            total: episodes.length,
            next: nextEp
              ? {
                  kind: 'season',
                  bvid: nextEp.bvid,
                  cid: nextEp.cid,
                  page: 1,
                  title: nextEp.title || nextEp.bvid
                }
              : null
          };
        }
      }
    }

    if (pages.length > 1) {
      return { kind: 'pages', currentIndex: curPage, total: pages.length, next: null };
    }
    return { kind: 'single', currentIndex: 1, total: 1, next: null };
  }

  function isNativeReadyForTakeover(state) {
    if (!state || typeof state !== 'object') return false;
    if (!state.mediaResetObserved) return false;
    if (state.ended) return false;
    if (!Number.isFinite(state.videoWidth) || state.videoWidth <= 0) return false;
    if (state.mode === 'freeze') {
      return Number(state.readyState) >= 2;
    }
    return Number(state.readyState) >= 3 && !state.paused;
  }

  function toHttpsUrl(url) {
    if (!url || typeof url !== 'string') return '';
    return url.replace(/^http:\/\//i, 'https://');
  }

  function extractPlayableUrls(playurlJson) {
    if (!playurlJson || typeof playurlJson !== 'object') return [];
    var data = playurlJson.data || playurlJson.result;
    if (!data || !Array.isArray(data.durl) || data.durl.length === 0) {
      return [];
    }
    var first = data.durl[0];
    if (!first) return [];
    var seen = Object.create(null);
    var urls = [];
    function pushUrl(raw) {
      var norm = toHttpsUrl(raw);
      if (norm && !seen[norm]) {
        seen[norm] = true;
        urls.push(norm);
      }
    }
    pushUrl(first.url);
    if (Array.isArray(first.backup_url)) {
      for (var i = 0; i < first.backup_url.length; i++) {
        pushUrl(first.backup_url[i]);
      }
    }
    return urls;
  }

  function shouldStartMetadataPreload(remaining, duration, leadSec) {
    if (!Number.isFinite(remaining) || !Number.isFinite(duration) || duration <= 0) {
      return false;
    }
    if (remaining <= 0.1) return false;
    var lead = Number.isFinite(leadSec) && leadSec > 0 ? leadSec : DEFAULT_SETTINGS.preloadLeadSeconds;
    if (duration <= lead) {
      var elapsed = duration - remaining;
      return elapsed >= 1 || remaining <= duration * 0.85;
    }
    return remaining <= lead;
  }

  function shouldStartMediaBuffer(remaining, duration, bufferLeadSec) {
    if (!Number.isFinite(remaining) || !Number.isFinite(duration) || duration <= 0) {
      return false;
    }
    if (remaining <= 0.1) return false;
    var lead = Number.isFinite(bufferLeadSec) && bufferLeadSec > 0 ? bufferLeadSec : DEFAULT_SETTINGS.bufferLeadSeconds;
    if (duration <= lead) {
      var elapsed = duration - remaining;
      return elapsed >= 1.5 || remaining <= duration * 0.7;
    }
    return remaining <= lead;
  }

  function computeSyncAction(nativeTime, standbyTime) {
    var n = Number.isFinite(nativeTime) ? nativeTime : 0;
    var s = Number.isFinite(standbyTime) ? standbyTime : 0;
    var delta = Math.abs(n - s);
    if (delta <= 0.14) {
      return { action: 'swap', targetTime: n, delta: delta };
    }
    return { action: 'seek', targetTime: Math.max(0, s + 0.05), delta: delta };
  }

  function computeRateAdjustment(nativeTime, standbyTime, baseRate, bufferedEnd) {
    var rate = (Number.isFinite(baseRate) && baseRate > 0) ? baseRate : 1;
    var n = Number.isFinite(nativeTime) ? nativeTime : 0;
    var s = Number.isFinite(standbyTime) ? standbyTime : 0;
    var delta = s - n;
    if (Math.abs(delta) <= 0.045) {
      return { action: 'swap', rate: rate, delta: delta };
    }
    if (Math.abs(delta) <= 0.45) {
      return { action: 'nudge', rate: delta > 0 ? rate * 1.12 : rate * 0.88, delta: delta };
    }
    var target = Math.max(0, s + 0.18 * rate);
    if (Number.isFinite(bufferedEnd) && bufferedEnd > 0.3) {
      target = Math.min(target, bufferedEnd - 0.15);
    }
    return { action: 'seek', targetTime: Math.max(0, target), rate: rate, delta: delta };
  }

  function computeOverlayBox(rect) {
    if (!rect || typeof rect !== 'object') {
      return { left: 0, top: 0, width: 0, height: 0, valid: false };
    }
    var left = Number(rect.left);
    var top = Number(rect.top);
    var width = Number(rect.width);
    var height = Number(rect.height);
    if (!Number.isFinite(left) || !Number.isFinite(top) ||
        !Number.isFinite(width) || !Number.isFinite(height) ||
        width <= 1 || height <= 1) {
      return { left: 0, top: 0, width: 0, height: 0, valid: false };
    }
    return {
      left: Math.round(left * 100) / 100,
      top: Math.round(top * 100) / 100,
      width: Math.round(width * 100) / 100,
      height: Math.round(height * 100) / 100,
      valid: true
    };
  }

  function shouldBypassHandoff(ctx) {
    if (!ctx || typeof ctx !== 'object') return false;
    return Boolean(ctx.hidden || ctx.pipActive || ctx.loop);
  }

  function isActiveListItemElement(el) {
    if (!el || typeof el !== 'object') return false;
    try {
      if (el.classList && (
        el.classList.contains('active') ||
        el.classList.contains('on') ||
        el.classList.contains('cur')
      )) {
        return true;
      }
      if (typeof el.getAttribute === 'function') {
        if (el.getAttribute('data-active') === 'true' || el.getAttribute('aria-current') === 'true') {
          return true;
        }
      }
    } catch (_) {}
    return false;
  }

  function shouldResetStalePreload(ctx) {
    if (!ctx || typeof ctx !== 'object') return false;
    var lead = Number.isFinite(ctx.preloadLeadSeconds) ? ctx.preloadLeadSeconds : DEFAULT_SETTINGS.preloadLeadSeconds;
    if (Number.isFinite(ctx.remaining) && ctx.remaining > lead + 30) {
      return true;
    }
    if (Number.isFinite(ctx.fetchedAt) && ctx.fetchedAt > 0 && Number.isFinite(ctx.now)) {
      if ((ctx.now - ctx.fetchedAt) > 45 * 60 * 1000) {
        return true;
      }
    }
    return false;
  }

  function isRectInViewport(box, vw, vh) {
    if (!box || !box.valid) return false;
    var w = Number(vw);
    var h = Number(vh);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return true;
    return !(
      box.top + box.height <= 0 ||
      box.top >= h ||
      box.left + box.width <= 0 ||
      box.left >= w
    );
  }

  function parseByteRange(rangeStr) {
    if (!rangeStr || typeof rangeStr !== 'string') return null;
    var m = rangeStr.trim().match(/^(\d+)-(\d+)$/);
    if (!m) return null;
    var start = parseInt(m[1], 10);
    var end = parseInt(m[2], 10);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start) return null;
    return { start: start, end: end };
  }

  function parseSidxBox(arrayBuffer, indexStart, indexEnd, targetSeconds, maxBytes) {
    if (!arrayBuffer || typeof arrayBuffer.byteLength !== 'number') return null;
    if (!Number.isFinite(indexStart) || !Number.isFinite(indexEnd) || indexStart < 0 || indexEnd <= indexStart + 24) {
      return null;
    }
    if (indexEnd + 1 > arrayBuffer.byteLength) return null;
    var targetSec = Number.isFinite(targetSeconds) && targetSeconds > 0 ? targetSeconds : 8;
    var capBytes = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : 12 * 1024 * 1024;
    var len = indexEnd - indexStart + 1;
    var dv = new DataView(arrayBuffer, indexStart, len);
    var type = String.fromCharCode(dv.getUint8(4), dv.getUint8(5), dv.getUint8(6), dv.getUint8(7));
    if (type !== 'sidx') return null;

    var version = dv.getUint8(8);
    var timescale = dv.getUint32(16);
    if (!timescale) return null;

    var pos = 20;
    var firstOffset = 0;
    if (version === 0) {
      if (pos + 8 > len) return null;
      pos += 4;
      firstOffset = dv.getUint32(pos);
      pos += 4;
    } else if (version === 1) {
      if (pos + 16 > len) return null;
      pos += 8;
      var hi = dv.getUint32(pos);
      var lo = dv.getUint32(pos + 4);
      firstOffset = hi * 4294967296 + lo;
      pos += 8;
    } else {
      return null;
    }

    if (pos + 4 > len) return null;
    pos += 2; // reserved
    var refCount = dv.getUint16(pos);
    pos += 2;
    if (!refCount || pos + 12 > len) return null;

    var mediaStart = indexEnd + 1 + firstOffset;
    var totalBytes = 0;
    var totalSec = 0;
    var segs = 0;

    for (var i = 0; i < refCount; i++) {
      if (pos + 12 > len) break;
      var refTypeAndSize = dv.getUint32(pos);
      var subDuration = dv.getUint32(pos + 4);
      pos += 12;
      var segSize = refTypeAndSize & 0x7fffffff;
      if (segs > 0 && (totalBytes + segSize) > capBytes) break;
      totalBytes += segSize;
      totalSec += subDuration / timescale;
      segs += 1;
      if (totalSec >= targetSec) break;
    }

    if (segs === 0 || totalBytes <= 0) return null;
    return {
      timescale: timescale,
      refCount: refCount,
      segs: segs,
      totalSec: Math.round(totalSec * 100) / 100,
      mediaStart: mediaStart,
      mediaEnd: mediaStart + totalBytes - 1
    };
  }

  function getTrackUrls(track) {
    if (!track || typeof track !== 'object') return [];
    var seen = Object.create(null);
    var out = [];
    function push(raw) {
      var u = toHttpsUrl(raw);
      if (u && !seen[u]) {
        seen[u] = true;
        out.push(u);
      }
    }
    push(track.baseUrl || track.base_url);
    var backups = track.backupUrl || track.backup_url;
    if (Array.isArray(backups)) {
      for (var i = 0; i < backups.length; i++) push(backups[i]);
    }
    return out;
  }

  function trackCodecScore(track, preferredCodecId) {
    var cid = Number(track && track.codecid);
    if (preferredCodecId && cid === Number(preferredCodecId)) return 100;
    if (cid === 7) return 30;  // AVC/H.264
    if (cid === 12) return 20; // HEVC
    if (cid === 13) return 10; // AV1
    return 0;
  }

  function selectDashTracks(dash, opts) {
    if (!dash || typeof dash !== 'object') return null;
    var o = opts && typeof opts === 'object' ? opts : {};
    var preferredQn = Number(o.preferredQn) || 0;
    var preferredHeight = Number(o.preferredHeight) || 0;
    var preferredCodecId = Number(o.preferredCodecId) || 0;
    var isSupported = typeof o.isTypeSupported === 'function' ? o.isTypeSupported : function () { return true; };

    function isValidTrack(tr, defaultMime) {
      if (!tr || !tr.SegmentBase) return false;
      var initR = parseByteRange(tr.SegmentBase.Initialization || tr.SegmentBase.initialization);
      var idxR = parseByteRange(tr.SegmentBase.indexRange || tr.SegmentBase.index_range);
      if (!initR || !idxR) return false;
      if (getTrackUrls(tr).length === 0) return false;
      var mime = tr.mimeType || tr.mime_type || defaultMime;
      var codecStr = tr.codecs ? (mime + '; codecs="' + tr.codecs + '"') : mime;
      try {
        return Boolean(isSupported(codecStr));
      } catch (_) {
        return false;
      }
    }

    var videos = Array.isArray(dash.video) ? dash.video.filter(function (tr) { return isValidTrack(tr, 'video/mp4'); }) : [];
    var audios = Array.isArray(dash.audio) ? dash.audio.filter(function (tr) { return isValidTrack(tr, 'audio/mp4'); }) : [];
    if (videos.length === 0 || audios.length === 0) return null;

    var chosenVideo = null;
    if (preferredQn > 0) {
      var exact = videos.filter(function (tr) { return Number(tr.id) === preferredQn; });
      if (exact.length > 0) {
        exact.sort(function (a, b) {
          var cs = trackCodecScore(b, preferredCodecId) - trackCodecScore(a, preferredCodecId);
          return cs !== 0 ? cs : (Number(b.bandwidth) || 0) - (Number(a.bandwidth) || 0);
        });
        chosenVideo = exact[0];
      }
    }
    if (!chosenVideo && preferredHeight > 0) {
      videos.sort(function (a, b) {
        var da = Math.abs((Number(a.height) || 0) - preferredHeight);
        var db = Math.abs((Number(b.height) || 0) - preferredHeight);
        if (da !== db) return da - db;
        var qd = (Number(b.id) || 0) - (Number(a.id) || 0);
        if (qd !== 0) return qd;
        return trackCodecScore(b, preferredCodecId) - trackCodecScore(a, preferredCodecId);
      });
      chosenVideo = videos[0];
    }
    if (!chosenVideo) {
      videos.sort(function (a, b) {
        var qd = (Number(b.id) || 0) - (Number(a.id) || 0);
        if (qd !== 0) return qd;
        var cs = trackCodecScore(b, preferredCodecId) - trackCodecScore(a, preferredCodecId);
        return cs !== 0 ? cs : (Number(b.bandwidth) || 0) - (Number(a.bandwidth) || 0);
      });
      chosenVideo = videos[0];
    }

    audios.sort(function (a, b) {
      var bd = (Number(b.bandwidth) || 0) - (Number(a.bandwidth) || 0);
      return bd !== 0 ? bd : (Number(b.id) || 0) - (Number(a.id) || 0);
    });
    var chosenAudio = audios[0];

    return {
      videoTrack: chosenVideo,
      audioTrack: chosenAudio,
      qn: Number(chosenVideo.id) || 0,
      height: Number(chosenVideo.height) || 0
    };
  }

  function formatQualityLabel(qn, height) {
    var q = Number(qn) || 0;
    if (q === 127) return '8K';
    if (q === 125 || q === 126) return 'HDR/杜比';
    if (q === 120) return '4K';
    if (q === 116) return '1080P60';
    if (q === 112) return '1080P+';
    if (q === 80) return '1080P';
    if (q === 74) return '720P60';
    if (q === 64) return '720P';
    if (q === 32) return '480P';
    if (q === 16) return '360P';
    return height ? (height + 'P') : (q ? ('Q' + q) : 'DASH');
  }

  var api = {
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    normalizeSettings: normalizeSettings,
    parseVideoUrl: parseVideoUrl,
    findNextPage: findNextPage,
    resolvePlaylistAndNext: resolvePlaylistAndNext,
    isNativeReadyForTakeover: isNativeReadyForTakeover,
    toHttpsUrl: toHttpsUrl,
    extractPlayableUrls: extractPlayableUrls,
    shouldStartMetadataPreload: shouldStartMetadataPreload,
    shouldStartMediaBuffer: shouldStartMediaBuffer,
    computeSyncAction: computeSyncAction,
    computeRateAdjustment: computeRateAdjustment,
    computeOverlayBox: computeOverlayBox,
    shouldBypassHandoff: shouldBypassHandoff,
    isActiveListItemElement: isActiveListItemElement,
    shouldResetStalePreload: shouldResetStalePreload,
    isRectInViewport: isRectInViewport,
    parseByteRange: parseByteRange,
    parseSidxBox: parseSidxBox,
    getTrackUrls: getTrackUrls,
    selectDashTracks: selectDashTracks,
    formatQualityLabel: formatQualityLabel,
    isUpcomingPlayToastText: isUpcomingPlayToastText,
    isCancelAutoplayButtonText: isCancelAutoplayButtonText,
    shouldBlockRecommendAutoplay: shouldBlockRecommendAutoplay,
    shouldPreserveHiddenCursor: shouldPreserveHiddenCursor,
    isRealPointerMovement: isRealPointerMovement
  };

  root.__BSP_HELPERS__ = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
