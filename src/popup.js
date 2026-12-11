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

  var enabledToggle = document.getElementById('enabledToggle');
  var leadSlider = document.getElementById('leadSlider');
  var leadValue = document.getElementById('leadValue');
  var preventRecommendAutoplayToggle = document.getElementById('preventRecommendAutoplayToggle');
  var hideUpcomingToastToggle = document.getElementById('hideUpcomingToastToggle');
  var showBadgeToggle = document.getElementById('showBadgeToggle');
  var debugToggle = document.getElementById('debugToggle');
  var segButtons = document.querySelectorAll('.seg-btn');
  var statusBadge = document.getElementById('statusBadge');
  var bvText = document.getElementById('bvText');
  var partPill = document.getElementById('partPill');
  var statusDetail = document.getElementById('statusDetail');
  var lastHandoffChip = document.getElementById('lastHandoffChip');

  var currentSettings = Object.assign({}, DEFAULT_SETTINGS);

  function updateSliderTrack(val) {
    var min = Number(leadSlider.min) || 10;
    var max = Number(leadSlider.max) || 45;
    var pct = Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100));
    leadSlider.style.background =
      'linear-gradient(to right, #FB7299 0%, #FB7299 ' + pct + '%, #E5E7EB ' + pct + '%, #E5E7EB 100%)';
  }

  function renderSettings(s) {
    currentSettings = Object.assign({}, DEFAULT_SETTINGS, s);
    enabledToggle.checked = Boolean(currentSettings.enabled);
    leadSlider.value = String(currentSettings.preloadLeadSeconds);
    leadValue.textContent = currentSettings.preloadLeadSeconds + 's';
    updateSliderTrack(currentSettings.preloadLeadSeconds);
    preventRecommendAutoplayToggle.checked = currentSettings.preventRecommendAutoplay !== false;
    hideUpcomingToastToggle.checked = currentSettings.hideUpcomingToast !== false;
    showBadgeToggle.checked = Boolean(currentSettings.showBadge);
    debugToggle.checked = Boolean(currentSettings.debug);

    segButtons.forEach(function (btn) {
      btn.classList.toggle('active', btn.dataset.mode === currentSettings.mode);
    });
  }

  function savePatch(patch) {
    currentSettings = Object.assign({}, currentSettings, patch);
    if (typeof patch.preloadLeadSeconds === 'number') {
      currentSettings.bufferLeadSeconds = Math.max(5, Math.min(20, Math.round(patch.preloadLeadSeconds * 0.5)));
    }
    chrome.storage.sync.set(currentSettings);
    renderSettings(currentSettings);
  }

  function statusLabel(preloadStatus) {
    switch (preloadStatus) {
      case 'ready': return { text: '热备就绪', cls: 'ready' };
      case 'fetching':
      case 'fetched':
      case 'buffering': return { text: '预载中', cls: 'working' };
      case 'handoff': return { text: '无缝接力中', cls: 'working' };
      case 'fallback': return { text: '冻结帧兜底', cls: '' };
      case 'disabled': return { text: '已暂停', cls: '' };
      default: return { text: '待命中', cls: '' };
    }
  }

  function refreshActiveTabStatus() {
    chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
      var tab = tabs && tabs[0];
      if (!tab || !tab.url || tab.url.indexOf('https://www.bilibili.com/video/') !== 0) {
        statusBadge.textContent = '非视频页';
        statusBadge.className = 'badge';
        bvText.textContent = '未检测到 B 站视频页';
        partPill.hidden = true;
        lastHandoffChip.hidden = true;
        statusDetail.textContent = '请在 B 站分P或合集视频页打开面板';
        return;
      }

      chrome.tabs.sendMessage(tab.id, { type: 'GET_STATUS' }, function (resp) {
        if (chrome.runtime.lastError || !resp || !resp.ok || !resp.status) {
          statusBadge.textContent = '未连接';
          statusBadge.className = 'badge';
          bvText.textContent = '等待页面脚本响应';
          partPill.hidden = true;
          lastHandoffChip.hidden = true;
          statusDetail.textContent = '刷新一下当前 B 站视频页即可激活引擎';
          return;
        }
        var st = resp.status;
        var badge = statusLabel(st.preloadStatus);
        statusBadge.textContent = badge.text;
        statusBadge.className = 'badge ' + badge.cls;
        bvText.textContent = st.bvid || '当前视频';

        if (st.totalItems > 1) {
          var kindLabel = st.playlistKind === 'season' ? '合集' : '分P';
          partPill.textContent = kindLabel + ' ' + st.currentIndex + '/' + st.totalItems;
          partPill.hidden = false;
          var nextPart = st.nextPartTitle ? (' · 下一集：' + st.nextPartTitle) : '';
          var svText = st.standbyReadyState ? (' · 热备r=' + st.standbyReadyState) : '';
          statusDetail.textContent = st.lastEvent + svText + nextPart;
        } else {
          partPill.textContent = '单集';
          partPill.hidden = false;
          statusDetail.textContent = '单集视频，不触发切集接力';
        }

        if (st.lastHandoffSummary) {
          lastHandoffChip.textContent = '上次：' + st.lastHandoffSummary;
          lastHandoffChip.hidden = false;
        } else {
          lastHandoffChip.hidden = true;
        }
      });
    });
  }

  enabledToggle.addEventListener('change', function () {
    savePatch({ enabled: enabledToggle.checked });
    setTimeout(refreshActiveTabStatus, 120);
  });

  segButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      savePatch({ mode: btn.dataset.mode });
      setTimeout(refreshActiveTabStatus, 120);
    });
  });

  leadSlider.addEventListener('input', function () {
    var val = Number(leadSlider.value);
    leadValue.textContent = val + 's';
    updateSliderTrack(val);
  });

  leadSlider.addEventListener('change', function () {
    savePatch({ preloadLeadSeconds: Number(leadSlider.value) });
  });

  preventRecommendAutoplayToggle.addEventListener('change', function () {
    savePatch({ preventRecommendAutoplay: preventRecommendAutoplayToggle.checked });
  });

  hideUpcomingToastToggle.addEventListener('change', function () {
    savePatch({ hideUpcomingToast: hideUpcomingToastToggle.checked });
  });

  showBadgeToggle.addEventListener('change', function () {
    savePatch({ showBadge: showBadgeToggle.checked });
  });

  debugToggle.addEventListener('change', function () {
    savePatch({ debug: debugToggle.checked });
  });

  chrome.storage.sync.get(DEFAULT_SETTINGS, function (items) {
    renderSettings(items);
    refreshActiveTabStatus();
  });
})();
