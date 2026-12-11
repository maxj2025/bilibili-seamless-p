import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const wbi = require('../src/wbi.js');
const helpers = require('../src/helpers.js');

test('md5 matches RFC 1321 and UTF-8 vectors', () => {
  assert.equal(wbi.md5(''), 'd41d8cd98f00b204e9800998ecf8427e');
  assert.equal(wbi.md5('abc'), '900150983cd24fb0d6963f7d28e17f72');
  assert.equal(wbi.md5('message digest'), 'f96b697d7cb7938d525a2f31aaf161d0');
  assert.equal(wbi.md5('哔哩哔哩'), '502d8075299f18ee3773685119362071');
});

test('extractWbiKeyFromUrl and getMixinKey work as expected', () => {
  const img = wbi.extractWbiKeyFromUrl('https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png');
  const sub = wbi.extractWbiKeyFromUrl('https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png');
  assert.equal(img, '7cd084941338484aae1ad9425b84077c');
  assert.equal(sub, '4932caff0ff746eab6f01bf08b70ac45');
  assert.equal(wbi.getMixinKey(img + sub), 'ea1db124af3c7062474693fa704f4ff8');
});

test('encWbi sorts params, strips special chars, and computes deterministic w_rid', () => {
  const img = '7cd084941338484aae1ad9425b84077c';
  const sub = '4932caff0ff746eab6f01bf08b70ac45';
  const q1 = wbi.encWbi({ foo: "114'!", bar: 514, baz: 1919810 }, img, sub, 1702204169);
  const q2 = wbi.encWbi({ baz: 1919810, foo: '114', bar: 514 }, img, sub, 1702204169);
  assert.equal(q1, q2);
  assert.ok(q1.startsWith('bar=514&baz=1919810&foo=114&wts=1702204169&w_rid='));
  assert.match(q1, /&w_rid=[0-9a-f]{32}$/);
});

test('parseVideoUrl parses BV id and page number', () => {
  assert.deepEqual(helpers.parseVideoUrl('https://www.bilibili.com/video/BV1xx411c7mD/'), {
    bvid: 'BV1xx411c7mD',
    page: 1
  });
  assert.deepEqual(helpers.parseVideoUrl('https://www.bilibili.com/video/BV1xx411c7mD/?p=7&vd_source=abc'), {
    bvid: 'BV1xx411c7mD',
    page: 7
  });
  assert.equal(helpers.parseVideoUrl('https://www.bilibili.com/bangumi/play/ep12345'), null);
});

test('findNextPage returns next page or null at end', () => {
  const pages = [
    { page: 1, cid: 101, part: 'P1' },
    { page: 2, cid: 102, part: 'P2' }
  ];
  assert.deepEqual(helpers.findNextPage(pages, 1), { page: 2, cid: 102, part: 'P2' });
  assert.equal(helpers.findNextPage(pages, 2), null);
  assert.equal(helpers.findNextPage([], 1), null);
});

test('resolvePlaylistAndNext handles pages, ugc_season multi-sections, and single video', () => {
  const multiP = {
    bvid: 'BV1AAA',
    pages: [
      { page: 1, cid: 11, part: '第一P' },
      { page: 2, cid: 12, part: '第二P' }
    ]
  };
  assert.deepEqual(helpers.resolvePlaylistAndNext(multiP, 'BV1AAA', 1), {
    kind: 'pages',
    currentIndex: 1,
    total: 2,
    next: { kind: 'pages', bvid: 'BV1AAA', cid: 12, page: 2, title: '第二P' }
  });
  assert.equal(helpers.resolvePlaylistAndNext(multiP, 'BV1AAA', 2).next, null);

  const seasonData = {
    bvid: 'BV2BBB',
    cid: 202,
    pages: [{ page: 1, cid: 202, part: '正片' }],
    ugc_season: {
      sections: [
        { episodes: [{ bvid: 'BV1AAA', cid: 201, title: '第一集' }, { bvid: 'BV2BBB', cid: 202, title: '第二集' }] },
        { episodes: [{ bvid: 'BV3CCC', cid: 203, title: '第三集' }] }
      ]
    }
  };
  assert.deepEqual(helpers.resolvePlaylistAndNext(seasonData, 'BV2BBB', 1), {
    kind: 'season',
    currentIndex: 2,
    total: 3,
    next: { kind: 'season', bvid: 'BV3CCC', cid: 203, page: 1, title: '第三集' }
  });
  assert.equal(helpers.resolvePlaylistAndNext(seasonData, 'BV3CCC', 1).next, null);

  assert.deepEqual(helpers.resolvePlaylistAndNext({ bvid: 'BV9', pages: [{ page: 1, cid: 1 }] }, 'BV9', 1), {
    kind: 'single',
    currentIndex: 1,
    total: 1,
    next: null
  });
});

test('isNativeReadyForTakeover rejects unreset video and requires decoded dimensions', () => {
  // Unreset P1 video still has readyState=4 -> must NOT take over!
  assert.equal(
    helpers.isNativeReadyForTakeover({
      mediaResetObserved: false,
      readyState: 4,
      paused: false,
      ended: false,
      videoWidth: 1920,
      mode: 'seamless'
    }),
    false
  );
  // Reset observed, but paused or ended or zero width -> must NOT take over in seamless mode
  assert.equal(
    helpers.isNativeReadyForTakeover({
      mediaResetObserved: true,
      readyState: 4,
      paused: true,
      ended: false,
      videoWidth: 1920,
      mode: 'seamless'
    }),
    false
  );
  assert.equal(
    helpers.isNativeReadyForTakeover({
      mediaResetObserved: true,
      readyState: 3,
      paused: false,
      ended: false,
      videoWidth: 0,
      mode: 'seamless'
    }),
    false
  );
  // Reset observed + playing + readyState>=3 + videoWidth>0 -> ready!
  assert.equal(
    helpers.isNativeReadyForTakeover({
      mediaResetObserved: true,
      readyState: 3,
      paused: false,
      ended: false,
      videoWidth: 1920,
      mode: 'seamless'
    }),
    true
  );
  // Freeze mode allows readyState>=2 once reset observed and videoWidth>0
  assert.equal(
    helpers.isNativeReadyForTakeover({
      mediaResetObserved: true,
      readyState: 2,
      paused: true,
      ended: false,
      videoWidth: 1280,
      mode: 'freeze'
    }),
    true
  );
});

test('extractPlayableUrls extracts primary + backup URLs and upgrades http to https', () => {
  const urls = helpers.extractPlayableUrls({
    code: 0,
    data: {
      durl: [
        {
          url: 'http://upos-sz-mirrorcos.bilivideo.com/main.mp4',
          backup_url: [
            'https://upos-sz-mirrorali.bilivideo.com/b1.mp4',
            'http://upos-sz-mirrorcos.bilivideo.com/main.mp4'
          ]
        }
      ]
    }
  });
  assert.deepEqual(urls, [
    'https://upos-sz-mirrorcos.bilivideo.com/main.mp4',
    'https://upos-sz-mirrorali.bilivideo.com/b1.mp4'
  ]);
  assert.deepEqual(helpers.extractPlayableUrls({ code: -404 }), []);
});

test('preload and buffer window timing handle normal and short videos', () => {
  assert.equal(helpers.shouldStartMetadataPreload(35, 120, 30), false);
  assert.equal(helpers.shouldStartMetadataPreload(28, 120, 30), true);
  assert.equal(helpers.shouldStartMetadataPreload(10, 12, 30), true);
  assert.equal(helpers.shouldStartMediaBuffer(14, 120, 15), true);
  assert.equal(helpers.shouldStartMediaBuffer(20, 120, 15), false);
});

test('computeSyncAction decides swap vs seek accurately', () => {
  assert.equal(helpers.computeSyncAction(1.05, 1.12).action, 'swap');
  const seek = helpers.computeSyncAction(0.2, 1.4);
  assert.equal(seek.action, 'seek');
  assert.ok(Math.abs(seek.targetTime - 1.45) < 1e-6);
});

test('computeRateAdjustment swaps within 45ms, nudges within 450ms, and clamps coarse seek', () => {
  const exact = helpers.computeRateAdjustment(1.0, 1.03, 1.25, 10);
  assert.equal(exact.action, 'swap');
  assert.equal(exact.rate, 1.25);

  const behind = helpers.computeRateAdjustment(1.0, 1.2, 1.0, 10);
  assert.equal(behind.action, 'nudge');
  assert.ok(behind.rate > 1.0);

  const ahead = helpers.computeRateAdjustment(1.3, 1.05, 1.0, 10);
  assert.equal(ahead.action, 'nudge');
  assert.ok(ahead.rate < 1.0);

  const far = helpers.computeRateAdjustment(0.1, 1.5, 1.0, 1.55);
  assert.equal(far.action, 'seek');
  assert.ok(Math.abs(far.targetTime - 1.4) < 1e-6);
});

test('computeOverlayBox validates and normalizes DOMRect bounds', () => {
  assert.deepEqual(
    helpers.computeOverlayBox({ left: 100.1234, top: 64.5678, width: 960, height: 540 }),
    { left: 100.12, top: 64.57, width: 960, height: 540, valid: true }
  );
  assert.equal(helpers.computeOverlayBox({ left: 0, top: 0, width: 0, height: 540 }).valid, false);
  assert.equal(helpers.computeOverlayBox(null).valid, false);
});

test('shouldBypassHandoff detects hidden, PiP, and loop modes', () => {
  assert.equal(helpers.shouldBypassHandoff({ hidden: false, pipActive: false, loop: false }), false);
  assert.equal(helpers.shouldBypassHandoff({ hidden: true, pipActive: false, loop: false }), true);
  assert.equal(helpers.shouldBypassHandoff({ hidden: false, pipActive: true, loop: false }), true);
  assert.equal(helpers.shouldBypassHandoff({ hidden: false, pipActive: false, loop: true }), true);
});

test('isActiveListItemElement detects active classes and attributes', () => {
  const mk = (classes, attrs = {}) => ({
    classList: { contains: (c) => classes.includes(c) },
    getAttribute: (k) => attrs[k] ?? null
  });
  assert.equal(helpers.isActiveListItemElement(mk(['pod-item', 'active'])), true);
  assert.equal(helpers.isActiveListItemElement(mk(['item', 'on'])), true);
  assert.equal(helpers.isActiveListItemElement(mk(['item'], { 'aria-current': 'true' })), true);
  assert.equal(helpers.isActiveListItemElement(mk(['pod-item'])), false);
});

test('shouldResetStalePreload triggers on seek-back or signed URL expiry', () => {
  const now = 1_700_000_000_000;
  assert.equal(
    helpers.shouldResetStalePreload({ remaining: 15, preloadLeadSeconds: 30, fetchedAt: now - 5000, now }),
    false
  );
  assert.equal(
    helpers.shouldResetStalePreload({ remaining: 75, preloadLeadSeconds: 30, fetchedAt: now - 5000, now }),
    true
  );
  assert.equal(
    helpers.shouldResetStalePreload({ remaining: 20, preloadLeadSeconds: 30, fetchedAt: now - 50 * 60 * 1000, now }),
    true
  );
});

test('isRectInViewport detects completely offscreen boxes', () => {
  assert.equal(helpers.isRectInViewport({ left: 100, top: 80, width: 800, height: 450, valid: true }, 1280, 720), true);
  assert.equal(helpers.isRectInViewport({ left: 100, top: -500, width: 800, height: 450, valid: true }, 1280, 720), false);
  assert.equal(helpers.isRectInViewport({ left: 100, top: 800, width: 800, height: 450, valid: true }, 1280, 720), false);
  assert.equal(helpers.isRectInViewport({ left: 0, top: 0, width: 0, height: 0, valid: false }, 1280, 720), false);
});

function buildSyntheticSidx(indexStart, timescale, entries) {
  // Total buffer size: indexStart + sidx header(32) + entries*12
  const sidxLen = 32 + entries.length * 12;
  const buf = new ArrayBuffer(indexStart + sidxLen);
  const dv = new DataView(buf, indexStart, sidxLen);
  dv.setUint32(0, sidxLen);
  dv.setUint8(4, 's'.charCodeAt(0));
  dv.setUint8(5, 'i'.charCodeAt(0));
  dv.setUint8(6, 'd'.charCodeAt(0));
  dv.setUint8(7, 'x'.charCodeAt(0));
  dv.setUint8(8, 0); // version 0
  dv.setUint32(16, timescale);
  dv.setUint32(20, 0); // earliest_presentation_time
  dv.setUint32(24, 0); // first_offset
  dv.setUint16(30, entries.length);
  let pos = 32;
  for (const e of entries) {
    dv.setUint32(pos, e.size & 0x7fffffff);
    dv.setUint32(pos + 4, e.duration);
    pos += 12;
  }
  return { buf, indexStart, indexEnd: indexStart + sidxLen - 1 };
}

test('parseByteRange and parseSidxBox parse v0 sidx and reject bad boxes', () => {
  assert.deepEqual(helpers.parseByteRange('0-902'), { start: 0, end: 902 });
  assert.equal(helpers.parseByteRange('900-100'), null);
  assert.equal(helpers.parseByteRange('invalid'), null);

  const { buf, indexStart, indexEnd } = buildSyntheticSidx(100, 1000, [
    { size: 50000, duration: 5000 },
    { size: 60000, duration: 5000 },
    { size: 70000, duration: 5000 }
  ]);
  const parsed = helpers.parseSidxBox(buf, indexStart, indexEnd, 8);
  assert.deepEqual(parsed, {
    timescale: 1000,
    refCount: 3,
    segs: 2,
    totalSec: 10,
    mediaStart: indexEnd + 1,
    mediaEnd: indexEnd + 110000
  });

  const badBuf = new ArrayBuffer(200);
  assert.equal(helpers.parseSidxBox(badBuf, 10, 100, 8), null);
});

test('selectDashTracks matches preferred qn, closest height, and codec support', () => {
  const mkTrack = (id, height, codecid, codecs) => ({
    id,
    height,
    codecid,
    codecs,
    bandwidth: id * 10000,
    mimeType: 'video/mp4',
    baseUrl: `http://cdn.example.com/${id}_${codecid}.m4s`,
    SegmentBase: { Initialization: '0-800', indexRange: '801-1200' }
  });
  const dash = {
    video: [
      mkTrack(120, 2160, 13, 'av01.0.12M.08'),
      mkTrack(112, 1080, 7, 'avc1.640032'),
      mkTrack(80, 1080, 7, 'avc1.640028'),
      mkTrack(64, 720, 7, 'avc1.64001f')
    ],
    audio: [
      {
        id: 30280,
        bandwidth: 320000,
        codecs: 'mp4a.40.2',
        mimeType: 'audio/mp4',
        baseUrl: 'https://cdn.example.com/a.m4s',
        SegmentBase: { Initialization: '0-700', indexRange: '701-1100' }
      }
    ]
  };
  const sel112 = helpers.selectDashTracks(dash, {
    preferredQn: 112,
    preferredHeight: 1080,
    isTypeSupported: (c) => !c.includes('av01')
  });
  assert.equal(sel112.qn, 112);
  assert.equal(helpers.formatQualityLabel(sel112.qn, sel112.height), '1080P+');

  // If preferredQn=120 is AV1 and unsupported, fall back to closest height (1080) with highest qn (112)
  const selFallback = helpers.selectDashTracks(dash, {
    preferredQn: 120,
    preferredHeight: 1080,
    isTypeSupported: (c) => !c.includes('av01')
  });
  assert.equal(selFallback.qn, 112);
});

test('isUpcomingPlayToastText matches only auto-next upcoming-play toasts', () => {
  assert.equal(helpers.isUpcomingPlayToastText('即将播放 2.4'), true);
  assert.equal(helpers.isUpcomingPlayToastText('  即将为您播放：第二集  '), true);
  assert.equal(helpers.isUpcomingPlayToastText('即将自动播放 P3'), true);
  assert.equal(helpers.isUpcomingPlayToastText('已为您切换至 1080P 高清'), false);
  assert.equal(helpers.isUpcomingPlayToastText('已定位至上次观看位置'), false);
  assert.equal(helpers.isUpcomingPlayToastText(''), false);
  assert.equal(helpers.isUpcomingPlayToastText(null), false);
});

test('normalizeSettings defaults hideUpcomingToast to true and respects false', () => {
  assert.equal(helpers.normalizeSettings({}).hideUpcomingToast, true);
  assert.equal(helpers.normalizeSettings({ hideUpcomingToast: false }).hideUpcomingToast, false);
});

test('shouldPreserveHiddenCursor only triggers on auto-ended when cursor was hidden or idle in immersive mode', () => {
  assert.equal(helpers.shouldPreserveHiddenCursor({ reason: 'manual', hasNoCursorClass: true }), false);
  assert.equal(helpers.shouldPreserveHiddenCursor({ reason: 'ended', hasNoCursorClass: true }), true);
  assert.equal(helpers.shouldPreserveHiddenCursor({ reason: 'ended', ctrlHidden: true }), true);
  assert.equal(helpers.shouldPreserveHiddenCursor({ reason: 'ended', computedCursor: 'none' }), true);
  assert.equal(helpers.shouldPreserveHiddenCursor({ reason: 'ended', immersive: true, idleMs: 3000 }), true);
  assert.equal(helpers.shouldPreserveHiddenCursor({ reason: 'ended', immersive: true, idleMs: 800 }), false);
  assert.equal(helpers.shouldPreserveHiddenCursor({ reason: 'ended', immersive: false, idleMs: 5000 }), false);
});

test('isRealPointerMovement ignores synthetic zero-delta moves and wakes on real movement', () => {
  assert.equal(helpers.isRealPointerMovement({ x: 500, y: 300 }, { x: 500, y: 300, dx: 0, dy: 0 }, 3), false);
  assert.equal(helpers.isRealPointerMovement({ x: 500, y: 300 }, { x: 501, y: 301, dx: 1, dy: 1 }, 3), false);
  assert.equal(helpers.isRealPointerMovement({ x: 500, y: 300 }, { x: 503, y: 301, dx: 3, dy: 1 }, 3), true);
  assert.equal(helpers.isRealPointerMovement(null, { x: 500, y: 300, dx: 4, dy: 0 }, 3), true);
});

test('isCancelAutoplayButtonText matches only cancel-autoplay button labels', () => {
  assert.equal(helpers.isCancelAutoplayButtonText('取消连播'), true);
  assert.equal(helpers.isCancelAutoplayButtonText('  取消自动连播  '), true);
  assert.equal(helpers.isCancelAutoplayButtonText('取消播放'), true);
  assert.equal(helpers.isCancelAutoplayButtonText('相关推荐 取消连播 史上最被过誉的作品'), false);
  assert.equal(helpers.isCancelAutoplayButtonText('重播'), false);
  assert.equal(helpers.isCancelAutoplayButtonText(''), false);
  assert.equal(helpers.isCancelAutoplayButtonText(null), false);
});

test('shouldBlockRecommendAutoplay only activates at end of playlist when enabled', () => {
  assert.equal(helpers.normalizeSettings({}).preventRecommendAutoplay, true);
  assert.equal(helpers.normalizeSettings({ preventRecommendAutoplay: false }).preventRecommendAutoplay, false);
  assert.equal(
    helpers.shouldBlockRecommendAutoplay({
      enabled: true,
      preventRecommendAutoplay: true,
      hasNextItem: false,
      loop: false,
      handoffActive: false
    }),
    true
  );
  assert.equal(
    helpers.shouldBlockRecommendAutoplay({
      enabled: true,
      preventRecommendAutoplay: true,
      hasNextItem: true,
      loop: false,
      handoffActive: false
    }),
    false
  );
  assert.equal(
    helpers.shouldBlockRecommendAutoplay({
      enabled: true,
      preventRecommendAutoplay: false,
      hasNextItem: false,
      loop: false,
      handoffActive: false
    }),
    false
  );
  assert.equal(
    helpers.shouldBlockRecommendAutoplay({
      enabled: true,
      preventRecommendAutoplay: true,
      hasNextItem: false,
      loop: true,
      handoffActive: false
    }),
    false
  );
});
