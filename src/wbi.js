(function (root) {
  'use strict';

  var MIXIN_KEY_ENC_TAB = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
    27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
    37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
    22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52
  ];

  var S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
  ];

  var K = [
    0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee,
    0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
    0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be,
    0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
    0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa,
    0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
    0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed,
    0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
    0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c,
    0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
    0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05,
    0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
    0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039,
    0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
    0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1,
    0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391
  ];

  function toUtf8Bytes(input) {
    var str = String(input);
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(str);
    }
    var utf8 = unescape(encodeURIComponent(str));
    var out = new Uint8Array(utf8.length);
    for (var i = 0; i < utf8.length; i++) {
      out[i] = utf8.charCodeAt(i);
    }
    return out;
  }

  function leftRotate(x, c) {
    return (x << c) | (x >>> (32 - c));
  }

  function toHexLE(n) {
    var s = '';
    for (var i = 0; i < 4; i++) {
      var b = (n >>> (i * 8)) & 0xff;
      s += (b < 16 ? '0' : '') + b.toString(16);
    }
    return s;
  }

  function md5(input) {
    var bytes = toUtf8Bytes(input);
    var bitLen = bytes.length * 8;
    var padLen = ((bytes.length + 8) >> 6) * 64 + 64;
    var padded = new Uint8Array(padLen);
    padded.set(bytes);
    padded[bytes.length] = 0x80;

    var lo = bitLen >>> 0;
    var hi = Math.floor(bitLen / 0x100000000) >>> 0;
    padded[padLen - 8] = lo & 0xff;
    padded[padLen - 7] = (lo >>> 8) & 0xff;
    padded[padLen - 6] = (lo >>> 16) & 0xff;
    padded[padLen - 5] = (lo >>> 24) & 0xff;
    padded[padLen - 4] = hi & 0xff;
    padded[padLen - 3] = (hi >>> 8) & 0xff;
    padded[padLen - 2] = (hi >>> 16) & 0xff;
    padded[padLen - 1] = (hi >>> 24) & 0xff;

    var a0 = 0x67452301;
    var b0 = 0xefcdab89;
    var c0 = 0x98badcfe;
    var d0 = 0x10325476;
    var M = new Uint32Array(16);

    for (var offset = 0; offset < padLen; offset += 64) {
      for (var j = 0; j < 16; j++) {
        var idx = offset + j * 4;
        M[j] =
          padded[idx] |
          (padded[idx + 1] << 8) |
          (padded[idx + 2] << 16) |
          (padded[idx + 3] << 24);
      }

      var A = a0;
      var B = b0;
      var C = c0;
      var D = d0;

      for (var i = 0; i < 64; i++) {
        var F;
        var g;
        if (i < 16) {
          F = (B & C) | (~B & D);
          g = i;
        } else if (i < 32) {
          F = (D & B) | (~D & C);
          g = (5 * i + 1) % 16;
        } else if (i < 48) {
          F = B ^ C ^ D;
          g = (3 * i + 5) % 16;
        } else {
          F = C ^ (B | ~D);
          g = (7 * i) % 16;
        }
        var temp = D;
        D = C;
        C = B;
        var sum = (A + F + K[i] + M[g]) >>> 0;
        B = (B + leftRotate(sum, S[i])) >>> 0;
        A = temp;
      }

      a0 = (a0 + A) >>> 0;
      b0 = (b0 + B) >>> 0;
      c0 = (c0 + C) >>> 0;
      d0 = (d0 + D) >>> 0;
    }

    return toHexLE(a0) + toHexLE(b0) + toHexLE(c0) + toHexLE(d0);
  }

  function getMixinKey(orig) {
    var s = String(orig || '');
    var out = '';
    for (var i = 0; i < MIXIN_KEY_ENC_TAB.length; i++) {
      var pos = MIXIN_KEY_ENC_TAB[i];
      if (pos < s.length) {
        out += s[pos];
      }
    }
    return out.slice(0, 32);
  }

  function extractWbiKeyFromUrl(url) {
    if (!url || typeof url !== 'string') return '';
    var slash = url.lastIndexOf('/');
    var tail = slash >= 0 ? url.slice(slash + 1) : url;
    var dot = tail.indexOf('.');
    return dot >= 0 ? tail.slice(0, dot) : tail;
  }

  function encWbi(params, imgKey, subKey, customWts) {
    var mixinKey = getMixinKey(String(imgKey || '') + String(subKey || ''));
    var wts = typeof customWts === 'number' ? customWts : Math.round(Date.now() / 1000);
    var merged = {};
    var keys = Object.keys(params || {});
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (params[k] !== undefined && params[k] !== null) {
        merged[k] = params[k];
      }
    }
    merged.wts = wts;

    var sortedKeys = Object.keys(merged).sort();
    var parts = [];
    var chrFilter = /[!'()*]/g;
    for (var j = 0; j < sortedKeys.length; j++) {
      var key = sortedKeys[j];
      var val = String(merged[key]).replace(chrFilter, '');
      parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(val));
    }
    var query = parts.join('&');
    var wRid = md5(query + mixinKey);
    return query + '&w_rid=' + wRid;
  }

  var api = {
    MIXIN_KEY_ENC_TAB: MIXIN_KEY_ENC_TAB,
    md5: md5,
    getMixinKey: getMixinKey,
    extractWbiKeyFromUrl: extractWbiKeyFromUrl,
    encWbi: encWbi
  };

  root.__BSP_WBI__ = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
