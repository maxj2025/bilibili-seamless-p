(function () {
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

  function pushSettingsToMain(settings) {
    window.postMessage({
      type: 'BSP_SETTINGS_UPDATE',
      settings: Object.assign({}, DEFAULT_SETTINGS, settings || {})
    }, '*');
  }

  function loadAndPushSettings() {
    chrome.storage.sync.get(DEFAULT_SETTINGS, function (items) {
      if (chrome.runtime.lastError) {
        pushSettingsToMain(DEFAULT_SETTINGS);
        return;
      }
      pushSettingsToMain(items);
    });
  }

  chrome.storage.onChanged.addListener(function (_changes, areaName) {
    if (areaName !== 'sync') return;
    loadAndPushSettings();
  });

  chrome.runtime.onMessage.addListener(function (msg, _sender, sendResponse) {
    if (!msg || msg.type !== 'GET_STATUS') return false;

    var requestId = 'bsp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
    var settled = false;

    var timer = setTimeout(function () {
      if (settled) return;
      settled = true;
      window.removeEventListener('message', onMsg);
      sendResponse({ ok: false, error: 'timeout' });
    }, 600);

    function onMsg(ev) {
      if (ev.source !== window || !ev.data || ev.data.type !== 'BSP_STATUS_RESPONSE') return;
      if (ev.data.requestId !== requestId) return;
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      window.removeEventListener('message', onMsg);
      sendResponse({ ok: true, status: ev.data.status });
    }

    window.addEventListener('message', onMsg);
    window.postMessage({ type: 'BSP_STATUS_REQUEST', requestId: requestId }, '*');
    return true;
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', loadAndPushSettings);
  } else {
    loadAndPushSettings();
  }
  loadAndPushSettings();
})();
