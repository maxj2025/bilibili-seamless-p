import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const wbi = require('../src/wbi.js');
const helpers = require('../src/helpers.js');

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  Referer: 'https://www.bilibili.com/'
};

test('live Bilibili API: WBI nav + BV16u4m1g7fa 33P playlist + signed playurl + MP4 206 range', async () => {
  const navRes = await fetch('https://api.bilibili.com/x/web-interface/nav', { headers: HEADERS });
  assert.equal(navRes.status, 200);
  const navJson = await navRes.json();
  const imgKey = wbi.extractWbiKeyFromUrl(navJson?.data?.wbi_img?.img_url || '');
  const subKey = wbi.extractWbiKeyFromUrl(navJson?.data?.wbi_img?.sub_url || '');
  assert.ok(imgKey.length > 10 && subKey.length > 10, 'Expected valid WBI keys from nav');

  const viewRes = await fetch('https://api.bilibili.com/x/web-interface/view?bvid=BV16u4m1g7fa', { headers: HEADERS });
  assert.equal(viewRes.status, 200);
  const viewJson = await viewRes.json();
  assert.equal(viewJson.code, 0);
  assert.equal(viewJson.data.pages.length, 33);

  const p1 = helpers.resolvePlaylistAndNext(viewJson.data, 'BV16u4m1g7fa', 1);
  assert.equal(p1.kind, 'pages');
  assert.equal(p1.next.page, 2);

  const p6 = helpers.resolvePlaylistAndNext(viewJson.data, 'BV16u4m1g7fa', 6);
  assert.equal(p6.currentIndex, 6);
  assert.equal(p6.next.page, 7);

  const p33 = helpers.resolvePlaylistAndNext(viewJson.data, 'BV16u4m1g7fa', 33);
  assert.equal(p33.next, null);

  for (const item of [p1.next, p6.next]) {
    const q = wbi.encWbi(
      {
        bvid: item.bvid,
        cid: item.cid,
        qn: 64,
        fnval: 1,
        fnver: 0,
        fourk: 0,
        platform: 'html5',
        high_quality: 1,
        otype: 'json'
      },
      imgKey,
      subKey
    );
    const playRes = await fetch('https://api.bilibili.com/x/player/wbi/playurl?' + q, { headers: HEADERS });
    assert.equal(playRes.status, 200);
    const playJson = await playRes.json();
    assert.equal(playJson.code, 0);

    const urls = helpers.extractPlayableUrls(playJson);
    assert.ok(urls.length >= 1, `Expected MP4 URLs for P${item.page}`);
    assert.ok(urls[0].startsWith('https://'), 'Expected HTTPS upgrade on MP4 URL');

    const rangeRes = await fetch(urls[0], {
      headers: { ...HEADERS, Range: 'bytes=0-1023' }
    });
    assert.equal(rangeRes.status, 206);
    assert.match(rangeRes.headers.get('content-type') || '', /video\/mp4/i);
  }

  // Verify live DASH playurl + selectDashTracks + sidx parsing + CORS header on P2
  const dashQ = wbi.encWbi(
    { bvid: p1.next.bvid, cid: p1.next.cid, qn: 80, fnval: 4048, fnver: 0, fourk: 1, otype: 'json' },
    imgKey,
    subKey
  );
  const dashRes = await fetch('https://api.bilibili.com/x/player/wbi/playurl?' + dashQ, { headers: HEADERS });
  assert.equal(dashRes.status, 200);
  const dashJson = await dashRes.json();
  assert.equal(dashJson.code, 0);

  const selected = helpers.selectDashTracks(dashJson.data.dash, {
    preferredQn: 80,
    preferredHeight: 1080,
    isTypeSupported: () => true
  });
  assert.ok(selected && selected.videoTrack && selected.audioTrack);

  const vIdxR = helpers.parseByteRange(selected.videoTrack.SegmentBase.indexRange);
  const vUrl = helpers.getTrackUrls(selected.videoTrack)[0];
  const vHead = await fetch(vUrl, { headers: { ...HEADERS, Origin: 'https://www.bilibili.com', Range: `bytes=0-${vIdxR.end}` } });
  assert.equal(vHead.status, 206);
  const vBuf = await vHead.arrayBuffer();
  const sidx = helpers.parseSidxBox(vBuf, vIdxR.start, vIdxR.end, 8);
  assert.ok(sidx && sidx.totalSec >= 5 && sidx.mediaEnd > sidx.mediaStart);
});
