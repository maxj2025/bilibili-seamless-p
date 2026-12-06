import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const wbiCode = fs.readFileSync(path.join(rootDir, 'src', 'wbi.js'), 'utf8');
const helpersCode = fs.readFileSync(path.join(rootDir, 'src', 'helpers.js'), 'utf8');
const engineCode = fs.readFileSync(path.join(rootDir, 'src', 'page-engine.js'), 'utf8');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createBrowserHarness(options = {}) {
  const timeouts = new Set();
  const intervals = new Set();
  const rAFs = new Set();
  const observers = [];
  const uncaughtErrors = [];
  const fetchCalls = [];
  const popoverCalls = [];
  const revokedUrls = [];
  let lastCreatedStandbyVideo = null;
  let objectUrlSeq = 1;
  let currentUrl = options.url || 'https://www.bilibili.com/video/BV1TEST0001/?p=1';
  let docHidden = false;
  let pipEl = null;
  let fullscreenEl = null;

  class ClassList {
    constructor(el) {
      this.el = el;
      this.set = new Set();
    }
    add(...cls) {
      for (const c of cls) this.set.add(c);
    }
    remove(...cls) {
      for (const c of cls) this.set.delete(c);
    }
    contains(c) {
      return this.set.has(c);
    }
  }

  class EventTargetNode {
    constructor() {
      this._listeners = new Map();
    }
    addEventListener(type, fn, capture = false) {
      const cap = Boolean(capture);
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push({ fn, cap });
    }
    removeEventListener(type, fn, capture = false) {
      const cap = Boolean(capture);
      const list = this._listeners.get(type);
      if (!list) return;
      this._listeners.set(
        type,
        list.filter((item) => item.fn !== fn || item.cap !== cap)
      );
    }
    _dispatchAtPhase(ev, cap) {
      const list = (this._listeners.get(ev.type) || []).slice();
      for (const entry of list) {
        if (entry.cap === cap) {
          entry.fn.call(this, ev);
        }
      }
    }
    dispatchEvent(ev) {
      const eventObj = typeof ev === 'string' ? { type: ev } : { ...ev };
      eventObj.target = this;
      this._dispatchAtPhase(eventObj, true);
      this._dispatchAtPhase(eventObj, false);
      return true;
    }
  }

  class FakeElement extends EventTargetNode {
    constructor(tagName, ownerDoc) {
      super();
      this.tagName = tagName.toUpperCase();
      this.ownerDocument = ownerDoc;
      this.classList = new ClassList(this);
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.style = {};
      this.id = '';
      this._rect = { left: 80, top: 64, width: 960, height: 540 };
      this._popoverOpen = false;
      this._computedStyle = {
        display: 'block',
        visibility: 'visible',
        opacity: '1',
        objectFit: 'contain',
        objectPosition: 'center center'
      };
    }
    get childNodes() {
      return this.children;
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === this.ownerDocument.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    set className(val) {
      this.classList.set = new Set(String(val || '').split(/\s+/).filter(Boolean));
    }
    get className() {
      return Array.from(this.classList.set).join(' ');
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
    }
    getAttribute(k) {
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    }
    showPopover() {
      this._popoverOpen = true;
      popoverCalls.push({ action: 'show', className: this.className });
    }
    hidePopover() {
      this._popoverOpen = false;
      popoverCalls.push({ action: 'hide', className: this.className });
    }
    matches(sel) {
      if (sel === ':popover-open') return this._popoverOpen;
      return this.matchesSelector(sel);
    }
    removeAttribute(k) {
      this.attributes.delete(k);
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      notifyObservers(this, [child], []);
      return child;
    }
    insertBefore(child, ref) {
      if (child.parentNode) child.parentNode.removeChild(child);
      const idx = ref ? this.children.indexOf(ref) : -1;
      child.parentNode = this;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      notifyObservers(this, [child], []);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
        notifyObservers(this, [], [child]);
      }
      return child;
    }
    getBoundingClientRect() {
      return { ...this._rect };
    }
    matchesSelector(sel) {
      const parts = sel.split(',').map((s) => s.trim()).filter(Boolean);
      return parts.some((part) => {
        const tokens = part.split(/\s+/);
        const last = tokens[tokens.length - 1];
        if (last.startsWith('.')) {
          const classes = last.split('.').filter(Boolean);
          if (!classes.every((c) => this.classList.contains(c))) return false;
        } else if (last === 'video' || last === 'input') {
          if (this.tagName.toLowerCase() !== last) return false;
        } else {
          return false;
        }
        if (tokens.length === 1) return true;
        // check ancestor match for simple 2-part selector
        const parentSel = tokens.slice(0, -1).join(' ');
        let p = this.parentNode;
        while (p) {
          if (p.matchesSelector(parentSel)) return true;
          p = p.parentNode;
        }
        return false;
      });
    }
    closest(sel) {
      let cur = this;
      while (cur && cur instanceof FakeElement) {
        if (cur.matchesSelector(sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const visit = (node) => {
        for (const ch of node.children) {
          if (ch.matchesSelector(sel)) out.push(ch);
          visit(ch);
        }
      };
      visit(this);
      return out;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
    dispatchEvent(ev) {
      const eventObj = typeof ev === 'string' ? { type: ev } : { ...ev };
      eventObj.target = this;
      const chain = [this.ownerDocument];
      const ancestors = [];
      let cur = this.parentNode;
      while (cur) {
        ancestors.unshift(cur);
        cur = cur.parentNode;
      }
      chain.push(...ancestors);
      for (const anc of chain) anc._dispatchAtPhase(eventObj, true);
      this._dispatchAtPhase(eventObj, true);
      this._dispatchAtPhase(eventObj, false);
      for (let i = chain.length - 1; i >= 0; i--) chain[i]._dispatchAtPhase(eventObj, false);
      return true;
    }
  }

  class FakeVideoElement extends FakeElement {
    constructor(ownerDoc) {
      super('video', ownerDoc);
      this.src = '';
      this.currentSrc = '';
      this.duration = 120;
      this._currentTime = 0;
      this._timeUpdatedAt = Date.now();
      this._paused = false;
      this.ended = false;
      this.seeking = false;
      this.muted = false;
      this.volume = 0.8;
      this._playbackRate = 1.0;
      this.readyState = 4;
      this.videoWidth = 1920;
      this.videoHeight = 1080;
      this.loop = false;
      this.preload = 'metadata';
      this.playsInline = false;
      this.disableRemotePlayback = false;
      this._bufferedEnd = 120;
      this._rvfcSeq = 1;
      this._rvfcMap = new Map();
      this.buffered = {
        length: 1,
        start: () => 0,
        end: () => this._bufferedEnd
      };
      this.loadHook = null;
      this.playHook = null;
    }
    _syncClock() {
      const now = Date.now();
      if (!this._paused && !this.ended) {
        const dt = (now - this._timeUpdatedAt) / 1000;
        this._currentTime = Math.min(this.duration || 99999, this._currentTime + dt * this._playbackRate);
      }
      this._timeUpdatedAt = now;
    }
    get currentTime() {
      this._syncClock();
      return this._currentTime;
    }
    set currentTime(v) {
      this._currentTime = Number(v) || 0;
      this._timeUpdatedAt = Date.now();
    }
    get paused() {
      return this._paused;
    }
    set paused(v) {
      this._syncClock();
      this._paused = Boolean(v);
    }
    get playbackRate() {
      return this._playbackRate;
    }
    set playbackRate(v) {
      this._syncClock();
      this._playbackRate = Number(v) || 1;
    }
    load() {
      if (this.loadHook) {
        this.loadHook(this);
        return;
      }
      if (this !== nativeVideo && this.src) {
        lastCreatedStandbyVideo = this;
        this.currentSrc = this.src;
        if (options.onStandbyLoad) {
          options.onStandbyLoad(this);
        } else if (this.src.startsWith('blob:mock-ms-')) {
          this.readyState = 4;
          const id = setTimeout(() => {
            timeouts.delete(id);
            this.dispatchEvent({ type: 'loadeddata' });
            this.dispatchEvent({ type: 'canplay' });
          }, 15);
          timeouts.add(id);
        } else {
          this.readyState = 4;
          const id = setTimeout(() => {
            timeouts.delete(id);
            this.dispatchEvent({ type: 'loadeddata' });
            this.dispatchEvent({ type: 'canplay' });
          }, 5);
          timeouts.add(id);
        }
      }
    }
    play() {
      this.paused = false;
      this.ended = false;
      if (this.playHook) return this.playHook(this);
      return Promise.resolve();
    }
    pause() {
      this.paused = true;
    }
    requestVideoFrameCallback(cb) {
      const id = this._rvfcSeq++;
      const t = setTimeout(() => {
        timeouts.delete(t);
        if (this._rvfcMap.has(id)) {
          this._rvfcMap.delete(id);
          cb(Date.now(), {});
        }
      }, 4);
      timeouts.add(t);
      this._rvfcMap.set(id, t);
      return id;
    }
    cancelVideoFrameCallback(id) {
      const t = this._rvfcMap.get(id);
      if (t) {
        clearTimeout(t);
        timeouts.delete(t);
      }
      this._rvfcMap.delete(id);
    }
  }

  class FakeCanvasElement extends FakeElement {
    constructor(ownerDoc) {
      super('canvas', ownerDoc);
      this.width = 0;
      this.height = 0;
      this.drawCount = 0;
    }
    getContext() {
      const self = this;
      return {
        drawImage() {
          self.drawCount += 1;
        }
      };
    }
  }

  const fakeDoc = new EventTargetNode();
  fakeDoc.readyState = 'complete';
  fakeDoc.documentElement = new FakeElement('html', fakeDoc);
  fakeDoc.head = new FakeElement('head', fakeDoc);
  fakeDoc.body = new FakeElement('body', fakeDoc);
  fakeDoc.documentElement.appendChild(fakeDoc.head);
  fakeDoc.documentElement.appendChild(fakeDoc.body);

  Object.defineProperty(fakeDoc, 'hidden', {
    get: () => docHidden
  });
  Object.defineProperty(fakeDoc, 'pictureInPictureElement', {
    get: () => pipEl
  });
  Object.defineProperty(fakeDoc, 'fullscreenElement', {
    get: () => fullscreenEl
  });
  fakeDoc.createElement = (tag) => {
    const t = tag.toLowerCase();
    if (t === 'video') return new FakeVideoElement(fakeDoc);
    if (t === 'canvas') return new FakeCanvasElement(fakeDoc);
    return new FakeElement(tag, fakeDoc);
  };
  fakeDoc.querySelector = (sel) => fakeDoc.documentElement.querySelector(sel);
  fakeDoc.querySelectorAll = (sel) => fakeDoc.documentElement.querySelectorAll(sel);

  // Build Bilibili player DOM skeleton
  const playerArea = fakeDoc.createElement('div');
  playerArea.className = 'bpx-player-video-area';
  const perch = fakeDoc.createElement('div');
  perch.className = 'bpx-player-video-perch';
  const videoWrap = fakeDoc.createElement('div');
  videoWrap.className = 'bpx-player-video-wrap';
  let nativeVideo = fakeDoc.createElement('video');
  nativeVideo.src = 'blob:https://www.bilibili.com/p1-initial';
  nativeVideo.currentSrc = nativeVideo.src;
  const ctrlWrap = fakeDoc.createElement('div');
  ctrlWrap.className = 'bpx-player-control-wrap';
  const nextBtn = fakeDoc.createElement('button');
  nextBtn.className = 'bpx-player-ctrl-next';
  ctrlWrap.appendChild(nextBtn);

  const endingWrap = fakeDoc.createElement('div');
  endingWrap.className = 'bpx-player-ending-wrap';
  endingWrap._computedStyle.display = 'none';

  const podList = fakeDoc.createElement('div');
  podList.className = 'video-pod__list';

  videoWrap.appendChild(nativeVideo);
  perch.appendChild(videoWrap);
  playerArea.appendChild(perch);
  playerArea.appendChild(ctrlWrap);
  playerArea.appendChild(endingWrap);
  fakeDoc.body.appendChild(playerArea);
  fakeDoc.body.appendChild(podList);

  function notifyObservers(target, added, removed) {
    for (const obs of observers) {
      if (obs.active) {
        obs.cb([{ target, addedNodes: added, removedNodes: removed }], obs);
      }
    }
  }

  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.active = false;
      observers.push(this);
    }
    observe() {
      this.active = true;
    }
    disconnect() {
      this.active = false;
    }
  }

  class FakeResizeObserver {
    constructor(cb) {
      this.cb = cb;
    }
    observe() {}
    disconnect() {}
  }

  const windowObj = new EventTargetNode();
  windowObj.innerWidth = 1440;
  windowObj.innerHeight = 900;
  windowObj.document = fakeDoc;
  windowObj.location = {
    get href() { return currentUrl; },
    origin: 'https://www.bilibili.com'
  };
  windowObj.history = {
    pushState(_s, _t, url) {
      currentUrl = new URL(url, 'https://www.bilibili.com').href;
    },
    replaceState(_s, _t, url) {
      currentUrl = new URL(url, 'https://www.bilibili.com').href;
    }
  };
  windowObj.localStorage = {
    getItem(k) {
      if (k === 'wbi_img_urls') {
        return 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png-https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png';
      }
      return null;
    }
  };
  windowObj.__INITIAL_STATE__ = options.initialState || {
    p: 1,
    videoData: {
      bvid: 'BV1TEST0001',
      cid: 1001,
      pages: Array.from({ length: 12 }, (_, idx) => ({
        page: idx + 1,
        cid: 1001 + idx,
        part: `Part ${idx + 1}`,
        duration: 120
      }))
    }
  };

  const defaultFetchHandler = (url) => {
    if (url.includes('/x/web-interface/view')) {
      const bvid = new URL(url).searchParams.get('bvid');
      const data = options.viewMap?.[bvid] || windowObj.__INITIAL_STATE__.videoData;
      return Promise.resolve(new Response(JSON.stringify({ code: 0, data }), { status: 200 }));
    }
    if (url.includes('/x/web-interface/nav')) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            code: 0,
            data: {
              wbi_img: {
                img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
                sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png'
              }
            }
          }),
          { status: 200 }
        )
      );
    }
    if (url.includes('/x/player/wbi/playurl')) {
      const sp = new URL(url).searchParams;
      const cid = sp.get('cid');
      const fnval = sp.get('fnval');
      if (fnval === '1') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              code: 0,
              data: {
                durl: [
                  {
                    url: `http://cdn-primary.bilivideo.com/${cid}.mp4`,
                    backup_url: [`https://cdn-backup.bilivideo.com/${cid}.mp4`]
                  }
                ]
              }
            }),
            { status: 200 }
          )
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ code: 0, data: { dash: { cid } } }), { status: 200 })
      );
    }
    return Promise.resolve(new Response('{}', { status: 404 }));
  };

  windowObj.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    fetchCalls.push(url);
    if (options.fetchHandler) {
      return options.fetchHandler(url, init, defaultFetchHandler);
    }
    return defaultFetchHandler(url, init);
  };

  windowObj.postMessage = (msg) => {
    windowObj.dispatchEvent({ type: 'message', source: windowObj, data: msg });
  };

  const FakeURL = class extends URL {};
  FakeURL.createObjectURL = () => 'blob:mock-ms-' + (objectUrlSeq++);
  FakeURL.revokeObjectURL = (u) => { revokedUrls.push(u); };

  const sandbox = {
    window: windowObj,
    globalThis: windowObj,
    document: fakeDoc,
    location: windowObj.location,
    history: windowObj.history,
    localStorage: windowObj.localStorage,
    URL: FakeURL,
    Response,
    Event: class { constructor(type) { this.type = type; } },
    AbortController,
    MediaSource: options.MediaSource,
    XMLHttpRequest: class { open() {} },
    MutationObserver: FakeMutationObserver,
    ResizeObserver: FakeResizeObserver,
    getComputedStyle: (el) => el._computedStyle,
    requestAnimationFrame: (cb) => {
      const id = setTimeout(() => {
        rAFs.delete(id);
        cb(Date.now());
      }, 4);
      rAFs.add(id);
      return id;
    },
    cancelAnimationFrame: (id) => {
      clearTimeout(id);
      rAFs.delete(id);
    },
    setTimeout: (fn, ms, ...args) => {
      const id = setTimeout(() => {
        timeouts.delete(id);
        try {
          fn(...args);
        } catch (err) {
          uncaughtErrors.push(err);
        }
      }, ms);
      timeouts.add(id);
      return id;
    },
    clearTimeout: (id) => {
      clearTimeout(id);
      timeouts.delete(id);
    },
    setInterval: (fn, ms, ...args) => {
      const id = setInterval(() => {
        try {
          fn(...args);
        } catch (err) {
          uncaughtErrors.push(err);
        }
      }, ms);
      intervals.add(id);
      return id;
    },
    clearInterval: (id) => {
      clearInterval(id);
      intervals.delete(id);
    },
    console,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Map,
    Set,
    Promise,
    JSON,
    Uint8Array,
    Uint32Array,
    TextEncoder,
    encodeURIComponent,
    parseInt
  };

  windowObj.setTimeout = sandbox.setTimeout;
  windowObj.clearTimeout = sandbox.clearTimeout;
  windowObj.setInterval = sandbox.setInterval;
  windowObj.clearInterval = sandbox.clearInterval;
  windowObj.requestAnimationFrame = sandbox.requestAnimationFrame;
  windowObj.cancelAnimationFrame = sandbox.cancelAnimationFrame;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(wbiCode, ctx);
  vm.runInContext(helpersCode, ctx);
  vm.runInContext(engineCode, ctx);

  function getStatus() {
    let result = null;
    const reqId = 'test_' + Math.random();
    const listener = (ev) => {
      if (ev.data?.type === 'BSP_STATUS_RESPONSE' && ev.data?.requestId === reqId) {
        result = ev.data.status;
      }
    };
    windowObj.addEventListener('message', listener);
    windowObj.postMessage({ type: 'BSP_STATUS_REQUEST', requestId: reqId });
    windowObj.removeEventListener('message', listener);
    return result;
  }

  function updateSettings(patch) {
    windowObj.postMessage({ type: 'BSP_SETTINGS_UPDATE', settings: patch });
  }

  function destroy() {
    for (const id of timeouts) clearTimeout(id);
    for (const id of intervals) clearInterval(id);
    for (const id of rAFs) clearTimeout(id);
    timeouts.clear();
    intervals.clear();
    rAFs.clear();
  }

  return {
    windowObj,
    fakeDoc,
    playerArea,
    videoWrap,
    ctrlWrap,
    nextBtn,
    endingWrap,
    podList,
    fetchCalls,
    popoverCalls,
    revokedUrls,
    uncaughtErrors,
    get nativeVideo() { return nativeVideo; },
    set nativeVideo(v) { nativeVideo = v; },
    getLastStandbyVideo() { return lastCreatedStandbyVideo; },
    setUrl(u) { currentUrl = u; },
    setHidden(v) { docHidden = v; },
    setPip(el) { pipEl = el; },
    setFullscreen(el) { fullscreenEl = el; },
    getStatus,
    updateSettings,
    destroy,
    simulateNativeSwitch({ nextUrl, nextCid, replaceDom = false, initialTime = 0.05 }) {
      if (nextUrl) windowObj.history.replaceState({}, '', nextUrl);
      if (replaceDom) {
        const old = nativeVideo;
        videoWrap.removeChild(old);
        const fresh = fakeDoc.createElement('video');
        fresh.src = `blob:https://www.bilibili.com/cid-${nextCid}-${Date.now()}`;
        fresh.currentSrc = fresh.src;
        fresh.currentTime = initialTime;
        fresh.readyState = 4;
        fresh.paused = false;
        fresh.ended = false;
        videoWrap.appendChild(fresh);
        nativeVideo = fresh;
        fresh.dispatchEvent({ type: 'loadstart' });
        fresh.dispatchEvent({ type: 'loadedmetadata' });
      } else {
        nativeVideo.dispatchEvent({ type: 'emptied' });
        nativeVideo.src = `blob:https://www.bilibili.com/cid-${nextCid}-${Date.now()}`;
        nativeVideo.currentSrc = nativeVideo.src;
        nativeVideo.currentTime = initialTime;
        nativeVideo.ended = false;
        nativeVideo.paused = false;
        nativeVideo.readyState = 4;
        nativeVideo.dispatchEvent({ type: 'loadstart' });
        nativeVideo.dispatchEvent({ type: 'loadedmetadata' });
      }
    }
  };
}

test('stress 1: 10 consecutive automatic multi-P switches leave zero DOM/audio leaks', async () => {
  const h = createBrowserHarness();
  try {
    await sleep(30);
    for (let p = 1; p <= 10; p++) {
      h.nativeVideo.duration = 120;
      h.nativeVideo.currentTime = 95;
      h.nativeVideo.dispatchEvent({ type: 'timeupdate' });
      await sleep(25);
      h.nativeVideo.currentTime = 110;
      h.nativeVideo.dispatchEvent({ type: 'timeupdate' });
      await sleep(40);

      assert.equal(h.getStatus().preloadStatus, 'ready', `Expected standby ready at P${p}`);

      h.nativeVideo.currentTime = 120;
      h.nativeVideo.ended = true;
      h.nativeVideo.dispatchEvent({ type: 'ended' });
      assert.equal(h.nativeVideo.muted, true, 'Native video must be muted during standby handoff');

      await sleep(30);
      h.simulateNativeSwitch({ nextUrl: `https://www.bilibili.com/video/BV1TEST0001/?p=${p + 1}`, nextCid: 1001 + p });
      await sleep(160);

      assert.equal(h.nativeVideo.muted, false, `Native unmuted after P${p}->P${p + 1}`);
      assert.equal(h.nativeVideo.volume, 0.8);
      assert.equal(h.nativeVideo.playbackRate, 1.0);
      assert.equal(h.playerArea.querySelectorAll('.bsp-overlay-root').length, 0, 'Player DOM must remain clean');
      assert.equal(h.fakeDoc.body.querySelectorAll('.bsp-overlay-root').length, 0, 'Overlay must detach after handoff');
    }
    assert.equal(h.uncaughtErrors.length, 0);
  } finally {
    h.destroy();
  }
});

test('stress 2: cross-BV ugc_season switch preserves handoff across BV change', async () => {
  const seasonData = {
    bvid: 'BV1EP1',
    cid: 501,
    pages: [{ page: 1, cid: 501, part: '正片' }],
    ugc_season: {
      sections: [
        {
          episodes: [
            { bvid: 'BV1EP1', cid: 501, title: '第一集' },
            { bvid: 'BV1EP2', cid: 502, title: '第二集' },
            { bvid: 'BV1EP3', cid: 503, title: '第三集' }
          ]
        }
      ]
    }
  };
  const h = createBrowserHarness({
    url: 'https://www.bilibili.com/video/BV1EP1/',
    initialState: { p: 1, videoData: seasonData },
    viewMap: {
      BV1EP1: seasonData,
      BV1EP2: { ...seasonData, bvid: 'BV1EP2', cid: 502, pages: [{ page: 1, cid: 502, part: '正片' }] }
    }
  });
  try {
    await sleep(25);
    assert.equal(h.getStatus().playlistKind, 'season');
    h.nativeVideo.currentTime = 112;
    h.nativeVideo.dispatchEvent({ type: 'timeupdate' });
    await sleep(45);
    assert.equal(h.getStatus().preloadStatus, 'ready');

    h.nativeVideo.currentTime = 120;
    h.nativeVideo.ended = true;
    h.nativeVideo.dispatchEvent({ type: 'ended' });
    await sleep(25);

    // Bilibili SPA changes BV in URL during handoff; must NOT destroy standby!
    h.simulateNativeSwitch({ nextUrl: 'https://www.bilibili.com/video/BV1EP2/', nextCid: 502 });
    assert.ok(h.fakeDoc.body.querySelector('.bsp-overlay-root'), 'Overlay must stay alive during BV change');
    await sleep(160);

    const st = h.getStatus();
    assert.equal(st.bvid, 'BV1EP2');
    assert.equal(st.currentIndex, 2);
    assert.equal(h.nativeVideo.muted, false);
  } finally {
    h.destroy();
  }
});

test('stress 3: scrubbing near end then seeking far back resets stale preload cleanly', async () => {
  const h = createBrowserHarness();
  try {
    await sleep(25);
    h.nativeVideo.currentTime = 110;
    h.nativeVideo.dispatchEvent({ type: 'seeked' });
    await sleep(45);
    assert.equal(h.getStatus().preloadStatus, 'ready');

    // User drags back to 10s (remaining = 110s > lead + 30)
    h.nativeVideo.currentTime = 10;
    h.nativeVideo.dispatchEvent({ type: 'seeked' });
    assert.equal(h.getStatus().preloadStatus, 'idle');
    assert.equal(h.fakeDoc.querySelectorAll('video').length, 1);
  } finally {
    h.destroy();
  }
});

test('stress 4: auto-next OFF (ending panel visible) aborts handoff and restores audio', async () => {
  const h = createBrowserHarness();
  try {
    await sleep(25);
    h.nativeVideo.currentTime = 110;
    h.nativeVideo.dispatchEvent({ type: 'timeupdate' });
    await sleep(45);
    h.nativeVideo.currentTime = 120;
    h.nativeVideo.ended = true;
    h.nativeVideo.dispatchEvent({ type: 'ended' });
    h.endingWrap._computedStyle.display = 'flex';
    await sleep(980);

    assert.equal(h.nativeVideo.muted, false);
    assert.equal(h.fakeDoc.body.querySelectorAll('.bsp-overlay-root').length, 0);
  } finally {
    h.destroy();
  }
});

test('stress 5, 6, 7: loop mode, background tab, and PiP bypass or abort handoff safely', async () => {
  const h = createBrowserHarness();
  try {
    await sleep(25);
    h.nativeVideo.currentTime = 110;
    h.nativeVideo.dispatchEvent({ type: 'timeupdate' });
    await sleep(45);

    // 5. Loop enabled -> bypass
    h.nativeVideo.loop = true;
    h.nativeVideo.dispatchEvent({ type: 'ended' });
    assert.equal(h.fakeDoc.body.querySelectorAll('.bsp-overlay-root').length, 0);
    h.nativeVideo.loop = false;

    // 6a. Hidden tab before ended -> bypass
    h.setHidden(true);
    h.nativeVideo.dispatchEvent({ type: 'ended' });
    assert.equal(h.fakeDoc.body.querySelectorAll('.bsp-overlay-root').length, 0);
    h.setHidden(false);

    // 7. PiP active -> bypass
    h.setPip(h.nativeVideo);
    h.nativeVideo.dispatchEvent({ type: 'ended' });
    assert.equal(h.fakeDoc.body.querySelectorAll('.bsp-overlay-root').length, 0);
    h.setPip(null);

    // 6b. Tab switches to hidden mid-handoff -> immediate restore
    h.nativeVideo.dispatchEvent({ type: 'ended' });
    assert.equal(h.nativeVideo.muted, true);
    h.setHidden(true);
    h.fakeDoc.dispatchEvent({ type: 'visibilitychange' });
    assert.equal(h.nativeVideo.muted, false);
    assert.equal(h.fakeDoc.body.querySelectorAll('.bsp-overlay-root').length, 0);
  } finally {
    h.destroy();
  }
});

test('stress 8 & 9: clicking active P is ignored; non-navigating manual click aborts in <1s', async () => {
  const h = createBrowserHarness();
  try {
    await sleep(25);
    const activeItem = h.fakeDoc.createElement('div');
    activeItem.className = 'pod-item active';
    const otherItem = h.fakeDoc.createElement('div');
    otherItem.className = 'pod-item';
    h.podList.appendChild(activeItem);
    h.podList.appendChild(otherItem);

    // Clicking active item must NOT show overlay
    activeItem.dispatchEvent({ type: 'pointerdown', button: 0 });
    assert.equal(h.fakeDoc.body.querySelectorAll('.bsp-overlay-root').length, 0);

    // Clicking another item without triggering navigation aborts after 750ms
    otherItem.dispatchEvent({ type: 'pointerdown', button: 0 });
    assert.equal(h.fakeDoc.body.querySelectorAll('.bsp-overlay-root').length, 1);
    await sleep(820);
    assert.equal(h.fakeDoc.body.querySelectorAll('.bsp-overlay-root').length, 0);
  } finally {
    h.destroy();
  }
});

test('stress 10 & 11: CDN primary error falls back to backup, and mid-handoff standby error recovers', async () => {
  const h = createBrowserHarness({
    onStandbyLoad(sv) {
      if (sv.src.includes('cdn-primary')) {
        const t = setTimeout(() => sv.dispatchEvent({ type: 'error' }), 5);
        return t;
      }
      sv.readyState = 4;
      setTimeout(() => {
        sv.dispatchEvent({ type: 'loadeddata' });
        sv.dispatchEvent({ type: 'canplay' });
      }, 5);
    }
  });
  try {
    await sleep(25);
    h.nativeVideo.currentTime = 110;
    h.nativeVideo.dispatchEvent({ type: 'timeupdate' });
    await sleep(60);
    assert.equal(h.getStatus().preloadStatus, 'ready');

    // Start handoff then simulate standby error mid-flight
    h.nativeVideo.currentTime = 120;
    h.nativeVideo.ended = true;
    h.nativeVideo.dispatchEvent({ type: 'ended' });
    assert.equal(h.nativeVideo.muted, true);

    const sv = h.getLastStandbyVideo();
    assert.ok(sv, 'Expected off-DOM standby video');
    assert.equal(h.fakeDoc.querySelectorAll('video').length, 1, 'Standby video must stay strictly off-DOM');
    sv.dispatchEvent({ type: 'error' });
    // Native should be unmuted immediately on mid-handoff standby failure!
    assert.equal(h.nativeVideo.muted, false);

    h.simulateNativeSwitch({ nextUrl: 'https://www.bilibili.com/video/BV1TEST0001/?p=2', nextCid: 1002 });
    await sleep(100);
    assert.equal(h.fakeDoc.body.querySelectorAll('.bsp-overlay-root').length, 0);
  } finally {
    h.destroy();
  }
});

test('stress 12, 13, 14: DOM video replacement, watchdog timeout, and Spacebar interruption restore state', async () => {
  const h = createBrowserHarness();
  try {
    await sleep(25);
    // 12. DOM video replacement mid-handoff
    h.nativeVideo.currentTime = 110;
    h.nativeVideo.dispatchEvent({ type: 'timeupdate' });
    await sleep(45);
    h.nativeVideo.currentTime = 120;
    h.nativeVideo.ended = true;
    h.nativeVideo.dispatchEvent({ type: 'ended' });
    await sleep(25);
    h.simulateNativeSwitch({
      nextUrl: 'https://www.bilibili.com/video/BV1TEST0001/?p=2',
      nextCid: 1002,
      replaceDom: true
    });
    await sleep(160);
    assert.equal(h.nativeVideo.muted, false);
    assert.equal(h.fakeDoc.body.querySelectorAll('.bsp-overlay-root').length, 0);

    // 14. User hits Spacebar mid-handoff -> immediate handback
    h.nativeVideo.currentTime = 110;
    h.nativeVideo.dispatchEvent({ type: 'timeupdate' });
    await sleep(45);
    h.nativeVideo.currentTime = 120;
    h.nativeVideo.ended = true;
    h.nativeVideo.dispatchEvent({ type: 'ended' });
    assert.equal(h.nativeVideo.muted, true);
    h.windowObj.dispatchEvent({ type: 'keydown', code: 'Space' });
    assert.equal(h.nativeVideo.muted, false);
    assert.equal(h.fakeDoc.body.querySelectorAll('.bsp-overlay-root').length, 0);
  } finally {
    h.destroy();
  }
});

test('stress 13: freeze-mode watchdog timeout cleans up and restores native when switch stalls', async () => {
  const h = createBrowserHarness();
  try {
    await sleep(25);
    h.updateSettings({ enabled: true, mode: 'freeze' });
    h.nativeVideo.currentTime = 120;
    h.nativeVideo.ended = true;
    h.nativeVideo.dispatchEvent({ type: 'ended' });
    assert.equal(h.fakeDoc.body.querySelectorAll('.bsp-overlay-root').length, 1);
    // Watchdog for freeze mode is 4500ms; wait just past 4550ms
    await sleep(4600);
    assert.equal(h.fakeDoc.body.querySelectorAll('.bsp-overlay-root').length, 0);
    assert.equal(h.nativeVideo.muted, false);
    assert.equal(h.getStatus().lastHandoffSummary, '接力超时已恢复原生');
  } finally {
    h.destroy();
  }
});

test('stress 15: 500-mutation danmaku storm & API failure cause zero errors and fallback cleanly', async () => {
  const h = createBrowserHarness({
    fetchHandler(url, _init, def) {
      if (url.includes('/x/player/wbi/playurl')) {
        return Promise.resolve(new Response('not-json-{{{', { status: 500 }));
      }
      return def(url);
    }
  });
  try {
    await sleep(25);
    // Simulate 500 rapid danmaku DOM insertions while activeVideo is connected
    const danmakuWrap = h.fakeDoc.createElement('div');
    h.playerArea.appendChild(danmakuWrap);
    for (let i = 0; i < 500; i++) {
      const dm = h.fakeDoc.createElement('div');
      danmakuWrap.appendChild(dm);
    }

    h.nativeVideo.currentTime = 105;
    h.nativeVideo.dispatchEvent({ type: 'timeupdate' });
    await sleep(40);

    assert.equal(h.getStatus().preloadStatus, 'fallback');
    assert.equal(h.uncaughtErrors.length, 0);
  } finally {
    h.destroy();
  }
});

test('stress 16: fullscreen mode mounts overlay on body via popover Top Layer without touching fullscreenElement', async () => {
  const h = createBrowserHarness();
  try {
    h.setFullscreen(h.playerArea);
    h.playerArea._rect = { left: 0, top: 0, width: 1920, height: 1080 };
    h.videoWrap._rect = { left: 0, top: 0, width: 1920, height: 1080 };

    await sleep(25);
    h.nativeVideo.currentTime = 110;
    h.nativeVideo.dispatchEvent({ type: 'timeupdate' });
    await sleep(45);

    h.nativeVideo.currentTime = 120;
    h.nativeVideo.ended = true;
    h.nativeVideo.dispatchEvent({ type: 'ended' });

    // Must mount on body (NOT fullscreenElement playerArea), keep only 1 <video> in DOM, and promote via showPopover()
    assert.equal(h.playerArea.querySelectorAll('.bsp-overlay-root').length, 0);
    assert.equal(h.fakeDoc.body.querySelectorAll('.bsp-overlay-root').length, 1);
    assert.equal(h.fakeDoc.querySelectorAll('video').length, 1, 'Fullscreen DOM must never contain a 2nd <video>');
    assert.ok(h.popoverCalls.some((c) => c.action === 'show'));

    await sleep(30);
    const canvas = h.fakeDoc.body.querySelector('.bsp-freeze-canvas');
    assert.ok(canvas && canvas.drawCount > 1, 'Expected off-DOM standby frames blitted onto freezeCanvas');

    h.simulateNativeSwitch({ nextUrl: 'https://www.bilibili.com/video/BV1TEST0001/?p=2', nextCid: 1002 });
    await sleep(160);

    assert.ok(h.popoverCalls.some((c) => c.action === 'hide'));
    assert.equal(h.playerArea.querySelectorAll('.bsp-overlay-root').length, 0);
  } finally {
    h.destroy();
  }
});

test('stress 17: zero fetch playurl hijacking and same-quality DASH MSE standby matches qn=112', async () => {
  // Build valid synthetic sidx buffer at offset 100..155
  const sidxLen = 32 + 12;
  const headBuf = new ArrayBuffer(100 + sidxLen);
  const dv = new DataView(headBuf, 100, sidxLen);
  dv.setUint32(0, sidxLen);
  dv.setUint8(4, 's'.charCodeAt(0));
  dv.setUint8(5, 'i'.charCodeAt(0));
  dv.setUint8(6, 'd'.charCodeAt(0));
  dv.setUint8(7, 'x'.charCodeAt(0));
  dv.setUint8(8, 0);
  dv.setUint32(16, 1000);
  dv.setUint16(30, 1);
  dv.setUint32(32, 4096);
  dv.setUint32(36, 9000);

  class FakeSourceBuffer {
    constructor() { this.listeners = new Map(); }
    addEventListener(t, fn) { if (!this.listeners.has(t)) this.listeners.set(t, []); this.listeners.get(t).push(fn); }
    removeEventListener(t, fn) { this.listeners.set(t, (this.listeners.get(t) || []).filter((f) => f !== fn)); }
    appendBuffer() {
      setTimeout(() => {
        for (const fn of (this.listeners.get('updateend') || [])) fn();
      }, 2);
    }
  }
  class FakeMediaSource {
    constructor() {
      this.readyState = 'open';
      this.listeners = new Map();
      setTimeout(() => {
        for (const fn of (this.listeners.get('sourceopen') || [])) fn();
      }, 4);
    }
    static isTypeSupported() { return true; }
    addEventListener(t, fn) { if (!this.listeners.has(t)) this.listeners.set(t, []); this.listeners.get(t).push(fn); }
    removeEventListener(t, fn) { this.listeners.set(t, (this.listeners.get(t) || []).filter((f) => f !== fn)); }
    addSourceBuffer() { return new FakeSourceBuffer(); }
    endOfStream() { this.readyState = 'ended'; }
  }

  let networkPlayurlCalls = 0;
  const h = createBrowserHarness({
    MediaSource: FakeMediaSource,
    fetchHandler(url, init, def) {
      if (url.includes('/x/player/wbi/playurl')) {
        networkPlayurlCalls += 1;
        return Promise.resolve(new Response(JSON.stringify({
          code: 0,
          data: {
            dash: {
              video: [
                {
                  id: 112, height: 1080, codecid: 7, codecs: 'avc1.640032', bandwidth: 3000000, mimeType: 'video/mp4',
                  baseUrl: 'https://cdn.bilivideo.com/v112.m4s',
                  SegmentBase: { Initialization: '0-99', indexRange: `100-${100 + sidxLen - 1}` }
                },
                {
                  id: 64, height: 720, codecid: 7, codecs: 'avc1.64001f', bandwidth: 1000000, mimeType: 'video/mp4',
                  baseUrl: 'https://cdn.bilivideo.com/v64.m4s',
                  SegmentBase: { Initialization: '0-99', indexRange: `100-${100 + sidxLen - 1}` }
                }
              ],
              audio: [
                {
                  id: 30280, bandwidth: 320000, codecs: 'mp4a.40.2', mimeType: 'audio/mp4',
                  baseUrl: 'https://cdn.bilivideo.com/a.m4s',
                  SegmentBase: { Initialization: '0-99', indexRange: `100-${100 + sidxLen - 1}` }
                }
              ]
            }
          }
        }), { status: 200 }));
      }
      if (url.includes('cdn.bilivideo.com/')) {
        return Promise.resolve(new Response(headBuf.slice(0), { status: 206 }));
      }
      return def(url, init);
    }
  });

  try {
    // Place active quality DOM badge qn=112
    const qMenu = h.fakeDoc.createElement('div');
    const qItem = h.fakeDoc.createElement('div');
    qItem.className = 'bpx-player-ctrl-quality-menu-item bpx-state-active';
    qItem.setAttribute('data-value', '112');
    qMenu.appendChild(qItem);
    h.playerArea.appendChild(qMenu);

    await sleep(25);
    h.nativeVideo.currentTime = 110;
    h.nativeVideo.dispatchEvent({ type: 'timeupdate' });
    await sleep(80);

    const st = h.getStatus();
    assert.equal(st.preloadStatus, 'ready');
    assert.ok(st.lastEvent.includes('1080P+ DASH'), `Expected 1080P+ DASH in "${st.lastEvent}"`);
    assert.equal(h.fakeDoc.querySelectorAll('video').length, 1, 'DOM must stay single-video during preload');
    assert.ok(h.fetchCalls.some((u) => u.includes('v112.m4s')), 'Expected qn=112 track fetched');
    assert.ok(!h.fetchCalls.some((u) => u.includes('v64.m4s')), 'Should not fetch lower qn=64 track');

    // Verify native Bilibili playurl fetch is NEVER hijacked (reaches networkPlayurlCalls)
    const callsBeforeNative = networkPlayurlCalls;
    await h.windowObj.fetch('https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1TEST0001&cid=1002&qn=112&fnval=4048');
    assert.equal(networkPlayurlCalls, callsBeforeNative + 1);

    h.nativeVideo.currentTime = 120;
    h.nativeVideo.ended = true;
    h.nativeVideo.dispatchEvent({ type: 'ended' });
    assert.equal(h.fakeDoc.querySelectorAll('video').length, 1, 'DOM must stay single-video during handoff');
    await sleep(25);
    h.simulateNativeSwitch({ nextUrl: 'https://www.bilibili.com/video/BV1TEST0001/?p=2', nextCid: 1002 });
    await sleep(160);

    assert.ok(h.revokedUrls.some((u) => u.startsWith('blob:mock-ms-')), 'Expected ObjectURL revoked after handoff');
    assert.equal(h.nativeVideo.muted, false);
  } finally {
    h.destroy();
  }
});
