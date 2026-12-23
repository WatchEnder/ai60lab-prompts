(function () {
  'use strict';

  var state = {
    promptsData: null,
    toolsData: null,
    playlistMap: {},
    activeCategory: 'all',
    searchQuery: '',
    liveSnapshot: {},
    toastTimer: null
  };

  var copyTimers = new WeakMap();

  var els = {
    scheduleNote: document.getElementById('schedule-note'),
    epRange: document.getElementById('ep-range'),
    channelName: document.getElementById('channel-name'),
    channelSubtitle: document.getElementById('channel-subtitle'),
    channelTagline: document.getElementById('channel-tagline'),
    subscribeLink: document.getElementById('subscribe-link'),
    categoryTabs: document.getElementById('category-tabs'),
    searchInput: document.getElementById('search-input'),
    searchClear: document.getElementById('search-clear'),
    resultCounter: document.getElementById('result-counter'),
    episodeList: document.getElementById('episode-list'),
    emptyState: document.getElementById('empty-state'),
    emptyMessage: document.getElementById('empty-message'),
    resetFilters: document.getElementById('reset-filters'),
    toolsList: document.getElementById('tools-list'),
    toolsDisclosure: document.getElementById('tools-disclosure'),
    playlistsList: document.getElementById('playlists-list'),
    footerChannel: document.getElementById('footer-channel'),
    footerHandle: document.getElementById('footer-handle'),
    footerUpdated: document.getElementById('footer-updated'),
    footerYt: document.getElementById('footer-yt'),
    toast: document.getElementById('toast')
  };

  function pad2(num) {
    return String(num).padStart(2, '0');
  }

  function normalizeEpId(epNumOrLabel) {
    if (typeof epNumOrLabel === 'number' && !Number.isNaN(epNumOrLabel)) {
      return 'ep' + pad2(epNumOrLabel);
    }
    var match = String(epNumOrLabel || '').match(/(\d+)/);
    return match ? 'ep' + pad2(parseInt(match[1], 10)) : '';
  }

  function isPublished(isoStr, nowMs) {
    if (!isoStr) return true;
    var ts = Date.parse(isoStr);
    if (Number.isNaN(ts)) return true;
    return nowMs >= ts;
  }

  function formatTaipeiParts(isoStr) {
    var fallbackMatch = String(isoStr || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
    var fallback = fallbackMatch
      ? {
          year: fallbackMatch[1],
          month: fallbackMatch[2],
          day: fallbackMatch[3],
          hour: fallbackMatch[4],
          minute: fallbackMatch[5]
        }
      : { year: '', month: '--', day: '--', hour: '18', minute: '00' };

    var ts = Date.parse(isoStr);
    if (Number.isNaN(ts)) return fallback;

    try {
      var fmt = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Taipei',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      });
      var parts = fmt.formatToParts(new Date(ts));
      var map = {};
      for (var i = 0; i < parts.length; i++) {
        map[parts[i].type] = parts[i].value;
      }
      if (map.month && map.day && map.hour && map.minute) {
        return {
          year: map.year || fallback.year,
          month: map.month,
          day: map.day,
          hour: map.hour === '24' ? '00' : map.hour,
          minute: map.minute
        };
      }
    } catch (_err) {
      return fallback;
    }
    return fallback;
  }

  function episodeMatchesCategory(ep, catKey) {
    if (!catKey || catKey === 'all') return true;
    if (ep.category === catKey) return true;
    return Array.isArray(ep.secondary_categories) && ep.secondary_categories.indexOf(catKey) !== -1;
  }

  function episodeMatchesQuery(ep, query) {
    var q = String(query || '').trim().toLowerCase();
    if (!q) return true;
    var tokens = q.split(/\s+/).filter(Boolean);
    var numStr = pad2(ep.ep_num);
    var haystack = [
      ep.ep,
      'ep' + numStr,
      numStr,
      ep.title,
      ep.summary,
      ep.prompt_title,
      ep.prompt_text,
      ep.usage_tip,
      Array.isArray(ep.keywords) ? ep.keywords.join(' ') : '',
      Array.isArray(ep.tools_used) ? ep.tools_used.join(' ') : ''
    ]
      .join(' ')
      .toLowerCase();

    for (var i = 0; i < tokens.length; i++) {
      if (haystack.indexOf(tokens[i]) === -1) return false;
    }
    return true;
  }

  function countForCategory(episodes, catKey) {
    var count = 0;
    for (var i = 0; i < episodes.length; i++) {
      if (episodeMatchesCategory(episodes[i], catKey)) count++;
    }
    return count;
  }

  function showToast(message) {
    if (!els.toast) return;
    els.toast.textContent = message;
    els.toast.classList.add('is-visible');
    if (state.toastTimer) {
      window.clearTimeout(state.toastTimer);
    }
    state.toastTimer = window.setTimeout(function () {
      els.toast.classList.remove('is-visible');
    }, 2400);
  }

  function fallbackCopyText(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);

    var ok = false;
    try {
      ta.focus();
      ta.select();
      ta.setSelectionRange(0, text.length);
      ok = document.execCommand('copy');
    } catch (_err) {
      ok = false;
    }
    document.body.removeChild(ta);
    return ok;
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(
        function () {
          return true;
        },
        function () {
          return fallbackCopyText(text);
        }
      );
    }
    return Promise.resolve(fallbackCopyText(text));
  }

  function handleCopyClick(btn, ep, codeEl) {
    copyText(ep.prompt_text).then(function (ok) {
      if (ok) {
        btn.textContent = '已複製 ✓';
        btn.classList.add('is-copied');
        btn.setAttribute('aria-label', '已複製 ' + ep.ep + ' 指令');

        var prevTimer = copyTimers.get(btn);
        if (prevTimer) window.clearTimeout(prevTimer);
        var nextTimer = window.setTimeout(function () {
          btn.textContent = '複製指令';
          btn.classList.remove('is-copied');
          btn.setAttribute('aria-label', '複製 ' + ep.ep + ' 指令');
        }, 2200);
        copyTimers.set(btn, nextTimer);

        showToast('已複製 ' + ep.ep + ' 指令 — 可直接貼到 AI 工具使用');
      } else {
        if (codeEl && window.getSelection && document.createRange) {
          var range = document.createRange();
          range.selectNodeContents(codeEl);
          var sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
        }
        showToast('已選取指令文字，請按複製貼上');
      }
    });
  }

  function syncUrlParams(preserveHash) {
    try {
      var url = new URL(window.location.href);
      if (state.activeCategory && state.activeCategory !== 'all') {
        url.searchParams.set('cat', state.activeCategory);
      } else {
        url.searchParams.delete('cat');
      }
      var trimmed = state.searchQuery.trim();
      if (trimmed) {
        url.searchParams.set('q', trimmed);
      } else {
        url.searchParams.delete('q');
      }
      if (!preserveHash) {
        url.hash = '';
      }
      window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    } catch (_err) {
      // Ignore history API restrictions under file://
    }
  }

  function renderMastheadAndFooter() {
    var data = state.promptsData;
    if (!data) return;

    var ch = data.channel || {};
    var episodes = data.episodes || [];
    var total = episodes.length;
    var firstEp = total > 0 ? pad2(episodes[0].ep_num) : '01';
    var lastEp = total > 0 ? pad2(episodes[total - 1].ep_num) : '01';
    var rangeLabel = total > 1 ? 'EP.' + firstEp + '–' + lastEp : 'EP.' + lastEp;

    if (ch.name) {
      els.channelName.textContent = ch.name;
      els.footerChannel.textContent = ch.name;
      document.title = ch.name + ' — 免費 AI 指令庫（' + rangeLabel + '）';
    }
    if (ch.handle) {
      els.footerHandle.textContent = ch.handle;
      els.subscribeLink.firstElementChild.textContent = '訂閱 YouTube ' + ch.handle;
    }
    if (ch.url) {
      els.subscribeLink.href = ch.url;
      els.footerYt.href = ch.url;
    }
    if (ch.tagline) {
      els.channelTagline.textContent = ch.tagline;
    }
    if (ch.schedule_note) {
      els.scheduleNote.textContent = ch.schedule_note;
    }
    if (total > 0) {
      els.epRange.textContent = '已更新至 ' + rangeLabel;
      els.channelSubtitle.textContent = '免登入・免費領取 ' + rangeLabel + ' 完整 AI 指令庫（隨新片同步更新）';
    }
    if (data.generated_at) {
      var p = formatTaipeiParts(data.generated_at);
      if (p.year) {
        els.footerUpdated.textContent = '指令庫更新：' + p.year + '/' + p.month + '/' + p.day;
      }
    }
  }

  function setCategory(catKey, options) {
    var opts = options || {};
    state.activeCategory = catKey;
    renderTabs();
    renderEpisodes();
    if (!opts.skipUrlSync) {
      syncUrlParams(false);
    }
  }

  function renderTabs() {
    var data = state.promptsData;
    if (!data) return;

    var episodes = data.episodes || [];
    var playlists = data.playlists || [];
    var frag = document.createDocumentFragment();

    var items = [{ key: 'all', title: '全部', count: episodes.length }];
    for (var i = 0; i < playlists.length; i++) {
      items.push({
        key: playlists[i].key,
        title: playlists[i].title,
        count: countForCategory(episodes, playlists[i].key)
      });
    }

    for (var j = 0; j < items.length; j++) {
      (function (item) {
        var isActive = state.activeCategory === item.key;
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'tab-btn' + (isActive ? ' is-active' : '');
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
        btn.setAttribute('data-cat', item.key);

        var labelSpan = document.createElement('span');
        labelSpan.textContent = item.title;

        var countSpan = document.createElement('span');
        countSpan.className = 'tab-count';
        countSpan.textContent = String(item.count);

        btn.appendChild(labelSpan);
        btn.appendChild(countSpan);

        btn.addEventListener('click', function () {
          setCategory(item.key);
        });

        frag.appendChild(btn);
      })(items[j]);
    }

    els.categoryTabs.textContent = '';
    els.categoryTabs.appendChild(frag);
  }

  function getCategoryTitles(ep) {
    var keys = [ep.category];
    if (Array.isArray(ep.secondary_categories)) {
      for (var i = 0; i < ep.secondary_categories.length; i++) {
        if (keys.indexOf(ep.secondary_categories[i]) === -1) {
          keys.push(ep.secondary_categories[i]);
        }
      }
    }
    var titles = [];
    for (var j = 0; j < keys.length; j++) {
      var pl = state.playlistMap[keys[j]];
      if (pl && pl.title) titles.push(pl.title);
    }
    return titles.join(' · ');
  }

  function renderEpisodes() {
    var data = state.promptsData;
    if (!data) return;

    var allEpisodes = data.episodes || [];
    var nowMs = Date.now();
    var filtered = [];

    for (var i = 0; i < allEpisodes.length; i++) {
      var ep = allEpisodes[i];
      state.liveSnapshot[ep.ep] = isPublished(ep.publish_at, nowMs);
      if (
        episodeMatchesCategory(ep, state.activeCategory) &&
        episodeMatchesQuery(ep, state.searchQuery)
      ) {
        filtered.push(ep);
      }
    }

    els.resultCounter.textContent = '顯示 ' + filtered.length + ' / ' + allEpisodes.length + ' 集';
    els.episodeList.textContent = '';

    if (filtered.length === 0) {
      var trimmed = state.searchQuery.trim();
      els.emptyMessage.textContent = trimmed
        ? '找不到符合「' + trimmed + '」的指令，請嘗試其他關鍵字或切換回全部集數。'
        : '此分類目前沒有指令。';
      els.emptyState.hidden = false;
      return;
    }

    els.emptyState.hidden = true;
    var frag = document.createDocumentFragment();

    for (var j = 0; j < filtered.length; j++) {
      frag.appendChild(buildEpisodeItem(filtered[j], nowMs));
    }

    els.episodeList.appendChild(frag);
  }

  function buildEpisodeItem(ep, nowMs) {
    var epId = normalizeEpId(ep.ep_num);
    var epNumText = pad2(ep.ep_num);
    var live = isPublished(ep.publish_at, nowMs);
    var parts = formatTaipeiParts(ep.publish_at);

    var li = document.createElement('li');
    li.id = epId;
    li.className = 'episode-item';

    var article = document.createElement('article');
    article.className = 'episode-grid';

    // Left rail
    var rail = document.createElement('div');
    rail.className = 'episode-rail';

    var numWrap = document.createElement('div');
    numWrap.className = 'ep-num-wrap';

    var numLink = document.createElement('a');
    numLink.className = 'ep-num';
    numLink.href = '#' + epId;
    numLink.textContent = epNumText;
    numLink.setAttribute('aria-label', ep.ep + ' 定位連結');

    var codeSpan = document.createElement('span');
    codeSpan.className = 'ep-code';
    codeSpan.textContent = ep.ep;

    numWrap.appendChild(numLink);
    numWrap.appendChild(codeSpan);
    rail.appendChild(numWrap);

    var metaBlock = document.createElement('div');
    metaBlock.className = 'ep-meta-block';

    if (Array.isArray(ep.keywords) && ep.keywords.length > 0) {
      var kwEl = document.createElement('span');
      kwEl.className = 'ep-keywords';
      kwEl.textContent = ep.keywords
        .map(function (k) {
          return '[' + k + ']';
        })
        .join(' ');
      metaBlock.appendChild(kwEl);
    }

    var statusEl = document.createElement('span');
    statusEl.className = 'ep-status' + (live ? ' is-live' : '');
    statusEl.textContent = live
      ? '已上線 · ' + parts.month + '/' + parts.day
      : '排程 · ' + parts.month + '/' + parts.day + ' ' + parts.hour + ':' + parts.minute;
    metaBlock.appendChild(statusEl);

    var catText = getCategoryTitles(ep);
    if (catText) {
      var catEl = document.createElement('span');
      catEl.className = 'ep-cat-line';
      catEl.textContent = catText;
      metaBlock.appendChild(catEl);
    }

    if (Array.isArray(ep.tools_used) && ep.tools_used.length > 0) {
      var toolsEl = document.createElement('span');
      toolsEl.className = 'ep-tools-line';
      toolsEl.textContent = '工具：' + ep.tools_used.join('、');
      metaBlock.appendChild(toolsEl);
    }

    rail.appendChild(metaBlock);
    article.appendChild(rail);

    // Right body
    var body = document.createElement('div');
    body.className = 'episode-body';

    var h3 = document.createElement('h3');
    h3.className = 'episode-title';
    h3.textContent = ep.title;
    body.appendChild(h3);

    if (ep.summary) {
      var summaryP = document.createElement('p');
      summaryP.className = 'episode-summary';
      summaryP.textContent = ep.summary;
      body.appendChild(summaryP);
    }

    var promptBlock = document.createElement('div');
    promptBlock.className = 'prompt-block';

    var promptHead = document.createElement('div');
    promptHead.className = 'prompt-head';

    var promptTitle = document.createElement('span');
    promptTitle.className = 'prompt-title';
    promptTitle.textContent = ep.prompt_title || '完整指令模板';

    var promptLabel = document.createElement('span');
    promptLabel.className = 'prompt-label';
    promptLabel.textContent = 'PROMPT';

    promptHead.appendChild(promptTitle);
    promptHead.appendChild(promptLabel);
    promptBlock.appendChild(promptHead);

    var pre = document.createElement('pre');
    pre.className = 'prompt-code';
    var code = document.createElement('code');
    code.textContent = ep.prompt_text || '';
    pre.appendChild(code);
    promptBlock.appendChild(pre);

    body.appendChild(promptBlock);

    if (ep.usage_tip) {
      var tipP = document.createElement('p');
      tipP.className = 'episode-tip';
      var tipLabel = document.createElement('span');
      tipLabel.className = 'tip-label';
      tipLabel.textContent = '使用提示';
      tipP.appendChild(tipLabel);
      tipP.appendChild(document.createTextNode(ep.usage_tip));
      body.appendChild(tipP);
    }

    var actions = document.createElement('div');
    actions.className = 'episode-actions';

    var copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn-copy';
    copyBtn.textContent = '複製指令';
    copyBtn.setAttribute('data-ep', ep.ep);
    copyBtn.setAttribute('aria-label', '複製 ' + ep.ep + ' 指令');
    copyBtn.addEventListener('click', function () {
      handleCopyClick(copyBtn, ep, code);
    });
    actions.appendChild(copyBtn);

    if (live && ep.youtube_url) {
      var ytLink = document.createElement('a');
      ytLink.className = 'btn-yt';
      ytLink.href = ep.youtube_url;
      ytLink.target = '_blank';
      ytLink.rel = 'noopener noreferrer';
      ytLink.textContent = '觀看 60 秒教學 ↗';
      actions.appendChild(ytLink);
    } else {
      var schedSpan = document.createElement('span');
      schedSpan.className = 'yt-scheduled';
      schedSpan.textContent =
        '排程 ' + parts.month + '/' + parts.day + ' ' + parts.hour + ':' + parts.minute + ' 上線';
      actions.appendChild(schedSpan);
    }

    body.appendChild(actions);
    article.appendChild(body);
    li.appendChild(article);

    return li;
  }

  function renderTools() {
    var data = state.toolsData;
    if (!data) return;

    var tools = data.tools || [];
    var frag = document.createDocumentFragment();

    for (var i = 0; i < tools.length; i++) {
      var tool = tools[i];
      var li = document.createElement('li');
      li.className = 'tool-row';

      var identity = document.createElement('div');
      identity.className = 'tool-identity';

      var nameSpan = document.createElement('span');
      nameSpan.className = 'tool-name';
      nameSpan.textContent = tool.name;

      var makerSpan = document.createElement('span');
      makerSpan.className = 'tool-maker';
      makerSpan.textContent = tool.maker || '';

      identity.appendChild(nameSpan);
      identity.appendChild(makerSpan);

      if (tool.category) {
        var catSpan = document.createElement('span');
        catSpan.className = 'tool-category';
        catSpan.textContent = tool.category;
        identity.appendChild(catSpan);
      }

      var detail = document.createElement('div');
      detail.className = 'tool-detail';

      var bestP = document.createElement('p');
      bestP.className = 'tool-best';
      bestP.textContent = tool.best_for || '';
      detail.appendChild(bestP);

      if (tool.free_tier) {
        var freeP = document.createElement('p');
        freeP.className = 'tool-free';
        freeP.textContent = '免費方案：' + tool.free_tier;
        detail.appendChild(freeP);
      }

      var epsWrap = document.createElement('div');
      epsWrap.className = 'tool-episodes';
      var epList = Array.isArray(tool.episodes) ? tool.episodes : [];
      for (var k = 0; k < epList.length; k++) {
        (function (epLabel) {
          var targetId = normalizeEpId(epLabel);
          if (targetId) {
            var a = document.createElement('a');
            a.className = 'tool-ep-link';
            a.href = '#' + targetId;
            a.textContent = epLabel;
            a.addEventListener('click', function (evt) {
              evt.preventDefault();
              jumpToEpisode(targetId, { smooth: true, updateHash: true });
            });
            epsWrap.appendChild(a);
          } else {
            var span = document.createElement('span');
            span.textContent = epLabel;
            epsWrap.appendChild(span);
          }
        })(epList[k]);
      }

      var actionWrap = document.createElement('div');
      actionWrap.className = 'tool-action';

      var outboundUrl = tool.affiliate_url || tool.url;
      if (outboundUrl) {
        if (tool.is_affiliate) {
          var sponSpan = document.createElement('span');
          sponSpan.className = 'tool-sponsored';
          sponSpan.textContent = '[聯盟／贊助]';
          actionWrap.appendChild(sponSpan);
        }
        var link = document.createElement('a');
        link.className = 'tool-link';
        link.href = outboundUrl;
        link.target = '_blank';
        link.rel = tool.is_affiliate ? 'noopener noreferrer sponsored' : 'noopener noreferrer';
        link.textContent = '前往工具 ↗';
        actionWrap.appendChild(link);
      }

      li.appendChild(identity);
      li.appendChild(detail);
      li.appendChild(epsWrap);
      li.appendChild(actionWrap);
      frag.appendChild(li);
    }

    els.toolsList.textContent = '';
    els.toolsList.appendChild(frag);

    if (data.disclosure) {
      els.toolsDisclosure.textContent = data.disclosure;
    }
  }

  function renderPlaylists() {
    var data = state.promptsData;
    if (!data) return;

    var playlists = data.playlists || [];
    var episodes = data.episodes || [];
    var frag = document.createDocumentFragment();

    for (var i = 0; i < playlists.length; i++) {
      (function (pl, idx) {
        var li = document.createElement('li');
        li.className = 'playlist-row';

        var idxSpan = document.createElement('span');
        idxSpan.className = 'playlist-idx';
        idxSpan.textContent = 'P' + String(idx + 1);

        var info = document.createElement('div');
        info.className = 'playlist-info';

        var titleLine = document.createElement('div');
        titleLine.className = 'playlist-title-line';

        var h3 = document.createElement('h3');
        h3.className = 'playlist-title';
        h3.textContent = pl.title;

        var countSpan = document.createElement('span');
        countSpan.className = 'playlist-count';
        countSpan.textContent = '收錄 ' + countForCategory(episodes, pl.key) + ' 集';

        titleLine.appendChild(h3);
        titleLine.appendChild(countSpan);
        info.appendChild(titleLine);

        if (pl.description) {
          var descP = document.createElement('p');
          descP.className = 'playlist-desc';
          descP.textContent = pl.description;
          info.appendChild(descP);
        }

        var actions = document.createElement('div');
        actions.className = 'playlist-actions';

        var filterBtn = document.createElement('button');
        filterBtn.type = 'button';
        filterBtn.className = 'playlist-filter-btn';
        filterBtn.textContent = '篩選此主題指令';
        filterBtn.addEventListener('click', function () {
          setCategory(pl.key);
          var promptsSection = document.getElementById('prompts');
          if (promptsSection) {
            promptsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        });
        actions.appendChild(filterBtn);

        if (pl.url) {
          var ytLink = document.createElement('a');
          ytLink.className = 'playlist-link';
          ytLink.href = pl.url;
          ytLink.target = '_blank';
          ytLink.rel = 'noopener noreferrer';
          ytLink.textContent = 'YouTube 播放清單 ↗';
          actions.appendChild(ytLink);
        }

        li.appendChild(idxSpan);
        li.appendChild(info);
        li.appendChild(actions);
        frag.appendChild(li);
      })(playlists[i], i);
    }

    els.playlistsList.textContent = '';
    els.playlistsList.appendChild(frag);
  }

  function jumpToEpisode(epId, options) {
    if (!epId) return;
    var opts = options || {};
    var target = document.getElementById(epId);

    if (!target) {
      state.activeCategory = 'all';
      state.searchQuery = '';
      els.searchInput.value = '';
      els.searchClear.hidden = true;
      renderTabs();
      renderEpisodes();
      target = document.getElementById(epId);
    }

    if (!target) return;

    if (opts.updateHash) {
      try {
        var url = new URL(window.location.href);
        url.hash = '#' + epId;
        window.history.replaceState(null, '', url.pathname + url.search + url.hash);
      } catch (_err) {
        window.location.hash = epId;
      }
    }

    target.scrollIntoView({ behavior: opts.smooth ? 'smooth' : 'auto', block: 'start' });

    var highlighted = document.querySelectorAll('.episode-item.is-highlighted');
    for (var i = 0; i < highlighted.length; i++) {
      highlighted[i].classList.remove('is-highlighted');
    }
    target.classList.add('is-highlighted');
    window.setTimeout(function () {
      target.classList.remove('is-highlighted');
    }, 2400);
  }

  function applyUrlState() {
    var params;
    try {
      params = new URLSearchParams(window.location.search);
    } catch (_err) {
      params = null;
    }

    if (params) {
      var cat = params.get('cat');
      if (cat && state.playlistMap[cat]) {
        state.activeCategory = cat;
      }
      var q = params.get('q');
      if (q) {
        state.searchQuery = q;
        els.searchInput.value = q;
        els.searchClear.hidden = q.length === 0;
      }
    }

    renderTabs();
    renderEpisodes();

    var hashMatch = String(window.location.hash || '').match(/^#?ep\.?0*(\d+)$/i);
    if (hashMatch) {
      var epId = 'ep' + pad2(parseInt(hashMatch[1], 10));
      jumpToEpisode(epId, { smooth: false, updateHash: false });
    }
  }

  function bindEvents() {
    els.searchInput.addEventListener('input', function () {
      state.searchQuery = els.searchInput.value;
      els.searchClear.hidden = state.searchQuery.length === 0;
      renderEpisodes();
      syncUrlParams(false);
    });

    els.searchClear.addEventListener('click', function () {
      state.searchQuery = '';
      els.searchInput.value = '';
      els.searchClear.hidden = true;
      renderEpisodes();
      syncUrlParams(false);
      els.searchInput.focus();
    });

    els.resetFilters.addEventListener('click', function () {
      state.activeCategory = 'all';
      state.searchQuery = '';
      els.searchInput.value = '';
      els.searchClear.hidden = true;
      renderTabs();
      renderEpisodes();
      syncUrlParams(false);
    });

    els.categoryTabs.addEventListener('keydown', function (evt) {
      if (evt.key !== 'ArrowLeft' && evt.key !== 'ArrowRight') return;
      var tabs = Array.prototype.slice.call(els.categoryTabs.querySelectorAll('[role="tab"]'));
      var idx = tabs.indexOf(document.activeElement);
      if (idx === -1) return;
      evt.preventDefault();
      var nextIdx = evt.key === 'ArrowRight' ? (idx + 1) % tabs.length : (idx - 1 + tabs.length) % tabs.length;
      tabs[nextIdx].focus();
      tabs[nextIdx].click();
    });

    window.addEventListener('hashchange', function () {
      var hashMatch = String(window.location.hash || '').match(/^#?ep\.?0*(\d+)$/i);
      if (hashMatch) {
        jumpToEpisode('ep' + pad2(parseInt(hashMatch[1], 10)), { smooth: true, updateHash: false });
      }
    });

    // Periodically check if a scheduled episode has just crossed its publish time
    window.setInterval(function () {
      if (!state.promptsData || !Array.isArray(state.promptsData.episodes)) return;
      var nowMs = Date.now();
      var changed = false;
      var eps = state.promptsData.episodes;
      for (var i = 0; i < eps.length; i++) {
        var ep = eps[i];
        var currentlyLive = isPublished(ep.publish_at, nowMs);
        if (state.liveSnapshot[ep.ep] !== currentlyLive) {
          changed = true;
          break;
        }
      }
      if (changed) {
        renderEpisodes();
      }
    }, 60000);
  }

  function loadJsonWithFallback(url, fallbackValue) {
    var isHttp = window.location.protocol === 'http:' || window.location.protocol === 'https:';
    if (!isHttp) {
      return Promise.resolve(fallbackValue || null);
    }
    return fetch(url, { cache: 'no-cache' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .catch(function () {
        return fallbackValue || null;
      });
  }

  function init() {
    bindEvents();

    Promise.all([
      loadJsonWithFallback('./data/prompts.json', window.AI60_PROMPTS),
      loadJsonWithFallback('./data/tools.json', window.AI60_TOOLS)
    ]).then(function (results) {
      state.promptsData = results[0];
      state.toolsData = results[1];

      if (!state.promptsData || !Array.isArray(state.promptsData.episodes)) {
        els.resultCounter.textContent = '資料載入失敗';
        els.emptyMessage.textContent = '目前無法讀取指令資料，請重新整理頁面。';
        els.emptyState.hidden = false;
        return;
      }

      // Defense-in-depth: strictly hide any episode whose publish_at is still in the future
      var nowMs = Date.now();
      state.promptsData = Object.assign({}, state.promptsData, {
        episodes: state.promptsData.episodes.filter(function (ep) {
          return isPublished(ep.publish_at, nowMs);
        })
      });
      if (state.toolsData && Array.isArray(state.toolsData.tools)) {
        var liveEpSet = {};
        for (var eIdx = 0; eIdx < state.promptsData.episodes.length; eIdx++) {
          liveEpSet[state.promptsData.episodes[eIdx].ep] = true;
        }
        state.toolsData = Object.assign({}, state.toolsData, {
          tools: state.toolsData.tools
            .map(function (t) {
              var eps = Array.isArray(t.episodes)
                ? t.episodes.filter(function (lbl) {
                    return Boolean(liveEpSet[lbl]);
                  })
                : [];
              return Object.assign({}, t, { episodes: eps });
            })
            .filter(function (t) {
              return t.episodes.length > 0;
            })
        });
      }

      state.playlistMap = {};
      var playlists = state.promptsData.playlists || [];
      for (var i = 0; i < playlists.length; i++) {
        state.playlistMap[playlists[i].key] = playlists[i];
      }

      renderMastheadAndFooter();
      applyUrlState();
      renderTools();
      renderPlaylists();
    });
  }

  init();
})();
