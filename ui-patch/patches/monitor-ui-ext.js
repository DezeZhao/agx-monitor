(() => {
  'use strict';

  const panelVisible = () => !document.hidden && innerWidth > 0 && innerHeight > 0;
  const sidebarVisible = matchMedia('(min-width: 820px)');

  // Let the host read its own preference on conversation changes. Clicking
  // after every change would also clear explicit pins and inspected sessions.
  try {
    const getItem = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (typeof key === 'string' && key.startsWith('ag_monitor_follow:')) return 'off';
      return getItem.apply(this, arguments);
    };
  } catch { /* Storage may be unavailable in an embedded panel. */ }

  const followBtn = document.getElementById('follow-btn');
  if (followBtn) {
    // Ignore programmatic activation of the hidden control while already off.
    followBtn.addEventListener('click', event => {
      if (followBtn.getAttribute('aria-pressed') === 'false') event.stopImmediatePropagation();
    }, true);
    const stopFollowing = () => {
      if (followBtn.getAttribute('aria-pressed') !== 'false') followBtn.click();
    };
    stopFollowing();
    // On a global tool result the host sets true and selects a running task
    // in the same stack. Turn it off before that render, while the previous
    // selection is still valid and before the incoming focus is installed.
    const setAttribute = followBtn.setAttribute;
    followBtn.setAttribute = function (name, value) {
      setAttribute.call(this, name, value);
      if (name === 'aria-pressed' && value === 'true') stopFollowing();
    };
    new MutationObserver(stopFollowing).observe(followBtn, { attributeFilter: ['aria-pressed'] });
  }

  // The host installs its suspension observer after the MCP handshake. An
  // opaque iframe can report a false intersection even with a live viewport.
  // Keep real offscreen observations (progress, switches, explicit roots).
  const NativeObserver = window.IntersectionObserver;
  if (NativeObserver) {
    window.IntersectionObserver = class IntersectionObserver extends NativeObserver {
      constructor(callback, options) {
        if (options?.root || typeof callback !== 'function') {
          super(callback, options);
          return;
        }
        super((entries, observer) => {
          const visible = panelVisible();
          const adjusted = entries.map(entry => {
            if (entry.target !== document.documentElement) return entry;
            if (!entry.isIntersecting && !visible) this.waitForViewport();
            if (entry.isIntersecting || !visible) return entry;
            const { target, boundingClientRect, rootBounds, time } = entry;
            return {
              target, boundingClientRect, rootBounds, time, isIntersecting: true,
              intersectionRatio: 1, intersectionRect: boundingClientRect
            };
          });
          callback.call(this, adjusted, observer);
        }, options);
      }

      // Chromium need not deliver a new record if the root remains outside
      // its reported intersection after a hidden/zero-sized tab becomes live.
      waitForViewport() {
        if (this.pendingViewport) return;
        this.pendingViewport = new AbortController();
        const { signal } = this.pendingViewport;
        const resume = () => {
          if (!panelVisible()) return;
          this.unobserve(document.documentElement);
          this.observe(document.documentElement);
        };
        document.addEventListener('visibilitychange', resume, { signal });
        window.addEventListener('resize', resume, { signal });
      }

      unobserve(target) {
        if (target === document.documentElement) {
          this.pendingViewport?.abort();
          this.pendingViewport = null;
        }
        super.unobserve(target);
      }

      disconnect() {
        this.pendingViewport?.abort();
        this.pendingViewport = null;
        super.disconnect();
      }
    };
  }

  try { localStorage.removeItem('agy_monitor_ui_view_v4'); } catch {}

  // Parse only escaped text. Never run Markdown replacements on generated HTML.
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const escapeHTML = text => text.replace(/[&<>"']/g, char => entities[char]);

  function inline(text, depth = 0) {
    if (depth >= 3) return text;
    const token = /`([^`\n]+)`|\[([^\[\]\n]+)\]\(([^()\s]+)\)|\*\*([^*\n]+)\*\*|(?<!\w)__([^_\n]+)__(?!\w)|\*([^*\n]+)\*|(?<!\w)_([^_\n]+)_(?!\w)/g;
    return text.replace(token, (source, code, label, href, bold, strong, italic, em) => {
      if (code) return `<code class="inline-code">${code}</code>`;
      if (href) {
        if (!/^(?:https?:\/\/|file:\/)/i.test(href)) return source;
        try {
          if (!['http:', 'https:', 'file:'].includes(new URL(href).protocol)) return source;
        } catch { return source; }
        return `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`;
      }
      const tag = bold || strong ? 'strong' : 'em';
      return `<${tag}>${inline(bold || strong || italic || em, depth + 1)}</${tag}>`;
    });
  }

  function markdown(source) {
    const lines = escapeHTML(source).split(/\r\n?|\n/);
    const blocks = [];
    const bullet = /^(\s*)([-*+]|\d+\.)\s+(.+)$/;
    const cells = line => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(s => s.trim().replace(/\\\|/g, '|'));
    const row = (line, tag) => '<tr>' + cells(line).map(cell =>
      `<${tag}>${inline(cell)}</${tag}>`).join('') + '</tr>';
    let paragraph = [];
    function flush() {
      if (paragraph.length) blocks.push('<p>' + paragraph.join('<br>') + '</p>');
      paragraph = [];
    }
    for (let i = 0; i < lines.length; ) {
      const raw = lines[i++];
      const line = raw.trim();
      const fence = line.match(/^(`{3,}|~{3,})/);
      const heading = line.match(/^(#{1,4})\s+(.+)$/);
      const list = raw.match(bullet);
      if (!line) {
        flush();
      } else if (fence) {
        flush();
        const start = i;
        while (i < lines.length && !lines[i].trim().startsWith(fence[1])) i++;
        blocks.push('<pre class="md-code"><code>' + lines.slice(start, i).join('\n') + '</code></pre>');
        i++;
      } else if (heading) {
        flush();
        const n = heading[1].length;
        blocks.push(`<h${n + 1} class="md-h md-h${n}">${inline(heading[2])}</h${n + 1}>`);
      } else if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(line)) {
        flush();
        blocks.push('<hr class="md-hr">');
      } else if (line.includes('|') && lines[i]?.includes('|') && cells(lines[i]).every(s => /^:?-{2,}:?$/.test(s))) {
        flush();
        i++;
        blocks.push('<div class="table-wrap"><table class="md-table"><thead>', row(line, 'th'), '</thead><tbody>');
        while (lines[i]?.includes('|')) blocks.push(row(lines[i++], 'td'));
        blocks.push('</tbody></table></div>');
      } else if (line.startsWith('&gt;')) {
        flush();
        const quote = [line];
        while (lines[i]?.trim().startsWith('&gt;')) quote.push(lines[i++].trim());
        blocks.push('<blockquote class="md-quote">' + quote.map(s => inline(s.slice(4).trim())).join('<br>') + '</blockquote>');
      } else if (list) {
        flush();
        const ordered = list[2].endsWith('.');
        const tag = ordered ? 'ol' : 'ul';
        blocks.push(`<${tag} class="rich-list">`);
        let item = list;
        while (item) {
          blocks.push(item[1].length >= 2 ? '<li class="nested-li">' : '<li>', inline(item[3]), '</li>');
          item = lines[i]?.match(bullet);
          if (!item || (!item[1] && item[2].endsWith('.') !== ordered)) break;
          i++;
        }
        blocks.push(`</${tag}>`);
      } else {
        paragraph.push(inline(line));
      }
    }
    flush();
    return blocks.join('');
  }

  let closingSpring = () => null;
  const historyRows = new Map();
  let hostConversation = '';
  const renderedTasks = new Set();
  let resolvedCodexModel = '';
  let syncModelChip = () => {};
  const isCodexModelId = text => {
    const v = (text || '').trim();
    return /^[A-Za-z0-9][A-Za-z0-9._:/-]{1,64}$/.test(v) &&
      !/^(?:none|off|minimal|low|medium|high|xhigh|max|ultra|persistent|auto|codex|dsh|fast|standard)$/i.test(v);
  };

  function runParts(text) {
    const match = text.match(/^(.+?)\s*[（(]([^（）()]+)[）)]$/);
    if (!match) return;
    const effort = match[2].trim();
    return [match[1].trim(), /^[a-z]+$/i.test(effort) ? effort.toLowerCase() : effort];
  }

  function watchFeedContent(feed) {
    const deck = document.getElementById('multi-task-deck');
    const closing = () => deck?.dataset.agyDeckMotion === 'moving' && !deck.classList.contains('is-deck-expanded');
    let deferred = 0;
    function flushContent() {
      if (closing()) {
        deferred = requestAnimationFrame(flushContent);
        return;
      }
      deferred = 0;
      // The host may have replaced the entire log again during the spring.
      scan(feed);
      syncDispatcherModels();
    }

    const promptCache = new WeakMap();
    const runLabels = new WeakMap();
    const missingModel = new Set([
      '模型未记录（强度未记录）', 'Model not recorded (Effort not recorded)',
      '等待读取模型与强度…', 'Reading model and effort…', 'Waiting for model and effort…'
    ]);

    // A host refresh can reuse the tag but replace its text and Fast icon.
    // Trust the saved source only while our generated content is still there.
    function syncDispatcherModels() {
      let previous;
      for (const tag of feed.querySelectorAll('.speaker-line .model-tag')) {
        const saved = runLabels.get(tag);
        const intact = saved && saved.first === tag.firstChild;
        const source = intact ? saved.source : tag.textContent.trim();
        let label = source;
        if (tag.closest('.ag-col')) {
          if (missingModel.has(source)) label = previous || source;
          else if (source && !/^(?:模型未记录|模型待确认|Model not recorded|Model pending)/.test(source)) previous = source;
        }
        if (intact && saved.shown === label) continue;
        const parts = runParts(label);
        if (!parts && !intact && label === source) {
          runLabels.delete(tag);
          continue;
        }
        // Inherit from the raw dispatch chain before splitting either side.
        const model = document.createElement('span');
        model.className = 'agy-run-model';
        model.textContent = parts ? parts[0] : label;
        const children = [model];
        if (parts) {
          const effort = document.createElement('span');
          effort.className = 'agy-run-effort';
          effort.textContent = parts[1];
          children.push(effort);
          tag.title = parts.join(' · ');
        } else {
          tag.removeAttribute('title');
        }
        const bolt = tag.querySelector('.run-fast');
        if (bolt) children.push(bolt);
        tag.replaceChildren(...children);
        runLabels.set(tag, { first: model, source, shown: label });
      }
    }
    feed.addEventListener('scroll', ({ target }) => {
      const entry = promptCache.get(target);
      if (entry && target.firstElementChild === entry.body) entry.top = target.scrollTop;
    }, true);

    function renderPrompt(pre) {
      if (!feed.contains(pre) || pre.firstElementChild?.classList.contains('agy-prompt-md')) return;
      const source = pre.textContent;
      let entry = promptCache.get(pre);
      if (!entry || entry.source !== source) {
        const body = document.createElement('div');
        body.className = 'rich-body agy-prompt-md';
        body.innerHTML = markdown(source);
        entry = { source, body };
        promptCache.set(pre, entry);
      }
      pre.dataset.agyMd = 'rendered';
      pre.replaceChildren(entry.body);
      if (entry.top) pre.scrollTop = entry.top;
    }

    function renderWhisper(el) {
      if (!feed.contains(el)) return;
      const source = el.textContent;
      if (!source || (el.dataset.agyWhisperSrc === source && el.querySelector('.agy-whisper-md'))) return;
      el.dataset.agyWhisperSrc = source;
      const wrap = document.createElement('span');
      wrap.className = 'agy-whisper-md';
      wrap.innerHTML = inline(escapeHTML(source)).replace(/\r\n?|\n/g, '<br>');
      el.replaceChildren(wrap);
    }

    function compactRound(tag) {
      const text = tag.textContent;
      const short = text.replace(/^(第\s*\d+\s*轮|Round\s+\d+)\s*(?:派单|本机任务|\(?(?:dispatch|local task)\)?)$/i, '$1');
      if (short !== text) tag.textContent = short;
    }

    function scan(node) {
      if (node.matches('.speaker-line .round-tag')) compactRound(node);
      else node.querySelectorAll('.speaker-line .round-tag').forEach(compactRound);
      if (node.matches('pre.prompt-full')) renderPrompt(node);
      else node.querySelectorAll('pre.prompt-full').forEach(renderPrompt);
      if (node.matches('.live-whisper')) renderWhisper(node);
      else node.querySelectorAll('.live-whisper').forEach(renderWhisper);
    }

    new MutationObserver(records => {
      if (deferred) return;
      if (closing()) {
        deferred = requestAnimationFrame(flushContent);
        return;
      }
      let modelsChanged = false;
      for (const record of records) {
        const target = record.type === 'characterData' ? record.target.parentElement : record.target;
        // Ignore our own replaceChildren without muting unrelated feed updates.
        if (target?.firstChild && runLabels.get(target)?.first === target.firstChild) continue;
        if (target === feed || target?.matches('.round-pair, .msg-row, .msg-col, .speaker-line, .speaker-line .model-tag')) {
          modelsChanged = true;
        }
        if (target?.matches('.speaker-line .round-tag')) {
          compactRound(target);
        } else if (target?.matches('pre.prompt-full')) {
          renderPrompt(target);
        } else if (target?.matches('.live-whisper')) {
          renderWhisper(target);
        } else if (record.type === 'childList') {
          for (const node of record.addedNodes) {
            if (node.nodeType === Node.ELEMENT_NODE) scan(node);
          }
        }
      }
      if (modelsChanged) syncDispatcherModels();
    }).observe(feed, { subtree: true, childList: true, characterData: true });
    scan(feed);
    syncDispatcherModels();
  }

  function enhanceContextCounts() {
    const counts = document.querySelector('#codex-context .ctx-counts');
    if (!counts) return;
    let busy = false;
    function format() {
      if (busy) return;
      busy = true;
      try {
        for (const child of counts.children) {
          if (child.querySelector('.agy-ctx-k')) continue;
          const raw = child.textContent?.trim();
          if (!raw) continue;
          const m = raw.match(/^(已用|剩余|上限|Used|Left|Remaining|Limit)\s+(.+)$/i);
          if (!m) continue;
          child.classList.add('agy-ctx-item');
          const k = document.createElement('span');
          k.className = 'agy-ctx-k';
          k.textContent = m[1];
          const v = document.createElement('span');
          v.className = 'agy-ctx-v';
          v.textContent = m[2];
          child.replaceChildren(k, v);
        }
      } finally {
        busy = false;
      }
    }
    format();
    new MutationObserver(format).observe(counts, { subtree: true, childList: true, characterData: true });
  }

  // Exact critically damped solution. Preserve velocity on reversal.
  function advanceSpring(a, target, dt, omega, tolerance = 0.04) {
    const distance = a.value - target;
    const impulse = (a.velocity + omega * distance) * dt;
    const decay = Math.exp(-omega * dt);
    a.value = target + (distance + impulse) * decay;
    a.velocity = (a.velocity - omega * impulse) * decay;
    if (Math.abs(a.value - target) >= tolerance || Math.abs(a.velocity) >= omega * tolerance) return false;
    a.value = target;
    a.velocity = 0;
    return true;
  }

  function enhanceTaskInfo() {
    const menu = document.getElementById('conversation-menu');
    const button = document.getElementById('menu-task-info');
    const info = document.getElementById('task-info');
    if (!menu || !button || !info) return;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const omega = 2 * Math.PI / 0.25;
    let motion, frame, onRight, openHeight = 0, scroll = 0;

    function format() {
      if (info.firstElementChild?.classList.contains('agy-ti-list')) return;
      const raw = info.textContent;
      if (!raw) return;
      const list = document.createElement('div');
      list.className = 'agy-ti-list';
      // Preserve textContent exactly: refresh() compares it with the raw
      // snapshot. Whitespace-only flex/grid children don't create boxes.
      for (const block of raw.split('\n\n')) {
        const row = document.createElement('div');
        row.className = 'agy-ti-row';
        const [label, ...lines] = block.split('\n');
        const value = lines.join('\n');
        const k = document.createElement('span');
        k.className = 'agy-ti-k';
        k.textContent = label;
        const v = document.createElement('span');
        const isPath = /^(?:CWD|源目录|工作目录|Source(?: directory)?|Directory|Worktree)$/i.test(label.trim()) || /^[/~]|^[A-Za-z]:\\/.test(value.trim());
        v.className = isPath ? 'agy-ti-v agy-ti-path' : 'agy-ti-v';
        v.textContent = value;
        row.append(k, lines.length ? '\n' : '', v);
        if (list.childElementCount) list.append('\n\n');
        list.append(row);
      }
      info.replaceChildren(list);
      return list;
    }

    // The host may replace the row on a poll and choose a different side
    // based on the transient width. Keep the original side until dismissal.
    const placement = new MutationObserver(place);
    function place() {
      if (menu.hidden) return;
      const anchor = document.querySelector('[data-more-session][aria-expanded="true"]');
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const { width, height } = menu.getBoundingClientRect();
      onRight ??= rect.right + Math.min(224, innerWidth - 16) + 12 <= innerWidth;
      const left = onRight ? rect.right + 5 : rect.left - width - 5;
      menu.style.left = Math.max(8, Math.min(left, innerWidth - width - 8)) + 'px';
      menu.style.top = Math.max(8, Math.min(rect.top + (rect.height - height) / 2, innerHeight - height - 8)) + 'px';
      placement.takeRecords();
    }

    function settle(open) {
      cancelAnimationFrame(frame);
      motion = null;
      info.hidden = !open;
      info.inert = false;
      button.setAttribute('aria-expanded', String(open));
      delete menu.dataset.agyTiMotion;
      for (const key of ['width', '--agy-ti-p', '--agy-ti-height', '--agy-ti-list-width']) {
        menu.style.removeProperty(key);
      }
      if (menu.hidden) {
        menu.style.removeProperty('left');
        menu.style.removeProperty('top');
        return;
      }
      if (open) {
        openHeight = info.getBoundingClientRect().height;
        info.scrollTop = scroll;
      }
      place();
    }

    function paint() {
      const { p, height, closedW, openW } = motion;
      menu.style.width = closedW + (openW - closedW) * p.value + 'px';
      menu.style.setProperty('--agy-ti-p', p.value);
      menu.style.setProperty('--agy-ti-height', height.value + 'px');
      place();
    }

    function tick(time) {
      if (menu.hidden || button.hidden) return settle(false);
      const m = motion;
      if (m.atRest || reduced.matches) return settle(m.open);
      const dt = Math.max(0, Math.min(time - m.time, 24)) / 1000;
      m.time = time;
      // Height can retarget on a changed snapshot without disturbing width.
      const widthDone = advanceSpring(m.p, Number(m.open), dt, omega, 0.0002);
      const heightDone = advanceSpring(m.height, m.open ? openHeight : 0, dt, omega, 0.05);
      // Paint the exact endpoint once before restoring intrinsic layout.
      m.atRest = widthDone && heightDone;
      paint();
      frame = requestAnimationFrame(tick);
    }

    function begin(open, contentChanged = false) {
      if (reduced.matches) return settle(open);
      const wasOpen = !info.hidden;
      if (!motion) {
        if (wasOpen && !contentChanged) {
          scroll = info.scrollTop;
          openHeight = info.getBoundingClientRect().height;
        }
        motion = {
          p: { value: Number(wasOpen), velocity: 0 },
          height: { value: wasOpen ? openHeight : 0, velocity: 0 },
          closedW: Math.min(224, innerWidth - 16), openW: Math.min(344, innerWidth - 16),
          time: performance.now()
        };
        frame = requestAnimationFrame(tick);
      }
      if (!menu.hasAttribute('data-agy-ti-motion') || contentChanged) {
        // Measure once with native scrollbars and final padding, then restore
        // the presentation geometry in this same turn, before the next paint.
        info.hidden = false;
        delete menu.dataset.agyTiMotion;
        menu.style.removeProperty('width');
        openHeight = info.getBoundingClientRect().height;
        const width = info.firstElementChild.getBoundingClientRect().width;
        menu.style.setProperty('--agy-ti-list-width', width + 'px');
        menu.dataset.agyTiMotion = '';
        paint();
        info.scrollTop = scroll;
      }
      motion.open = open;
      motion.atRest = false;
      info.inert = !open;
      button.setAttribute('aria-expanded', String(open));
    }

    // A row switch can hide and reopen the same menu in one event.
    function reset() {
      onRight = undefined;
      scroll = 0;
      settle(false);
    }
    const visibility = new MutationObserver(reset);
    visibility.observe(menu, { attributeFilter: ['hidden'] });
    placement.observe(menu, { attributeFilter: ['style'] });

    // The button can move past a stationary pointer between down and up.
    // Still let a deliberate drag away cancel the press.
    button.addEventListener('pointerdown', event => {
      if (!motion || !event.isPrimary || event.button !== 0) return;
      const box = button.getBoundingClientRect();
      button.setPointerCapture(event.pointerId);
      const release = e => {
        if (e.pointerId !== event.pointerId || !button.hasPointerCapture(e.pointerId)) return;
        if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) {
          button.releasePointerCapture(e.pointerId);
        }
      };
      button.addEventListener('pointermove', release);
      button.addEventListener('lostpointercapture', () => button.removeEventListener('pointermove', release), { once: true });
    });
    button.addEventListener('click', event => {
      if (menu.hidden || button.hidden) return;
      if (visibility.takeRecords().length) reset();
      format();
      if (!info.firstElementChild) return;
      event.stopImmediatePropagation();
      begin(button.getAttribute('aria-expanded') !== 'true');
    }, true);
    info.addEventListener('scroll', () => {
      if (!motion && !info.hidden) scroll = info.scrollTop;
    }, { passive: true });
    format();
    new MutationObserver(() => {
      if (format() && !menu.hidden && !info.hidden) begin(motion?.open ?? true, true);
    }).observe(info, { childList: true, characterData: true });
  }

  function cleanSessionLabels(root) {
    if (!root) return;
    const strip = el => {
      for (const node of el.querySelectorAll('.session-fields .long-model, .session-fields .short-model, .session-fields .rounds')) {
        const text = node.textContent;
        if (text && /^[，,]\s*/.test(text)) node.textContent = text.replace(/^[，,]\s*/, '');
      }
    };
    strip(root);
    new MutationObserver(() => strip(root)).observe(root, { subtree: true, childList: true, characterData: true });
  }

  // Reconcile the page count when only the deck summary changed.
  const panelPageSize = 10; // patches/history_page.py PANEL_PAGE_SIZE
  function updatePageIndex(nav, total, deck) {
    if (!nav) return;
    const index = nav.querySelector('.agy-pager-index');
    const current = index.firstElementChild;
    const page = Number(current.textContent);
    const match = total.match(/^(?:(?:历史|共|匹配)\s*(\d+)\s*笔|(\d+)\s+(?:in history|tasks|matches|total))$/i);
    const minimum = page + Number(nav.lastElementChild.matches('button'));
    const pages = match ? Math.max(minimum, Math.ceil(Number(match[1] || match[2]) / panelPageSize))
      : deck ? minimum : null;
    if (deck && pages <= 1 && !nav.querySelector('button')) {
      nav.replaceChildren();
      nav.remove();
      return;
    }
    const range = pages == null ? String(page) : page + '/' + pages;
    const label = /^en/i.test(document.documentElement.lang) ? 'Page ' + range : '第 ' + range + ' 页';
    if (nav.getAttribute('aria-label') === label) return;
    nav.setAttribute('aria-label', label);
    index.replaceChildren(current);
    if (pages != null) {
      const separator = document.createElement('span');
      separator.className = 'agy-pager-sep';
      separator.setAttribute('aria-hidden', 'true');
      separator.textContent = '/';
      const count = document.createElement('span');
      count.className = 'agy-pager-count';
      count.textContent = String(pages);
      index.append(separator, count);
    }
  }

  // Only static Lucide shapes go into this markup. Labels stay in text nodes.
  function lucideIcon(shape, size, stroke = 2) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round"
      aria-hidden="true" focusable="false">${shape}</svg>`;
  }
  const chevronLeft = '<path d="m15 18-6-6 6-6"/>';
  const chevronRight = '<path d="m9 18 6-6-6-6"/>';
  const modelBoxIcon = lucideIcon(
    '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/>' +
    '<path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
    13, 1.8
  );
  const locateFixed = lucideIcon(`<line x1="2" x2="5" y1="12" y2="12"/><line x1="19" x2="22" y1="12" y2="12"/>
    <line x1="12" x2="12" y1="2" y2="5"/><line x1="12" x2="12" y1="19" y2="22"/>
    <circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="3"/>`, 12);

  // Keep the host's buttons, including their zero-based page and action.
  // A current-task jump and an ordinary step both have an empty data-action.
  function formatHistoryPager(root) {
    const pager = root?.lastElementChild;
    if (!pager?.matches('.history-pager')) return;
    const deck = root.id === 'deck-pages';
    const summary = deck && document.getElementById('multi-deck-summary');
    const deckTotal = summary ? summary.textContent.split(/[，,]/, 1)[0].trim() : '';
    if (pager.dataset.agyPager) {
      // The deck summary can change without invalidating the cached pager HTML.
      if (deck) updatePageIndex(pager.querySelector('.agy-pager-nav'), deckTotal, true);
      return;
    }

    const span = name => {
      const el = document.createElement('span');
      el.className = 'agy-pager-' + name;
      return el;
    };
    const step = (button, chevron) => {
      const el = button || span('step');
      if (button) button.classList.add('agy-pager-step');
      else {
        el.classList.add('is-disabled');
        el.setAttribute('aria-hidden', 'true');
      }
      el.innerHTML = lucideIcon(chevron, 14);
      return el;
    };

    // On page one the count and page label share a text node. Later the
    // previous button sits between them. Without a total only a number remains.
    const text = [...pager.childNodes].filter(n => n.nodeType === Node.TEXT_NODE)
      .map(n => n.data).join('').trim();
    const page = text.match(/(?:第\s*|Page\s+)(\d+)\s*\/\s*(\d+)(?:\s*页)?$/i) || text.match(/^(\d+)$/);
    const total = span('total');
    if (!deck) total.textContent = text.slice(0, page?.index).trim().replace(/^历史共\s*/, '历史 ');
    const focused = pager.contains(document.activeElement) ? document.activeElement : null;
    const jumps = span('jumps');
    let prev, next;
    for (const button of pager.querySelectorAll('button.history-more')) {
      const label = button.textContent.trim();
      button.title = label;
      button.setAttribute('aria-label', label);
      if (/^(上一页|Previous page)$/i.test(label)) prev = button;
      else if (/^(下一页|Next page)$/i.test(label)) next = button;
      else {
        const locate = label.match(/^(?:定位当前任务（第\s*(\d+)\s*页）|(?:Locate )?Current task \(page (\d+)\))$/i);
        if (locate) {
          button.dataset.agyLocate = '1';
          const copy = span('label');
          const prefix = span('detail');
          prefix.textContent = locate[1] ? '当前 · ' : 'Current · ';
          copy.append(prefix, locate[1] ? '第 ' + locate[1] + ' 页' : 'P' + locate[2]);
          button.innerHTML = locateFixed;
          button.append(copy);
        } else if (button.dataset.action) {
          // A narrow row can omit the explanation while retaining the action
          // and the host's full accessible label, title and textContent.
          const detail = label.match(/^(?:任务列表有更新，|Tasks updated · |加载失败，点击|Could not load\. )| off page$/);
          if (detail) {
            const copy = document.createElement('span');
            const extra = span('detail');
            extra.textContent = detail[0];
            copy.append(label.slice(0, detail.index), extra, label.slice(detail.index + detail[0].length));
            button.replaceChildren(copy);
          }
        }
        jumps.append(button);
      }
    }

    const nav = span('nav');
    if (page || prev || next) {
      const index = span('index');
      const current = document.createElement('strong');
      current.textContent = page?.[1] || String(next ? Number(next.dataset.page) : Number(prev.dataset.page) + 2);
      current.setAttribute('aria-current', 'page');
      index.append(current);
      nav.setAttribute('role', 'group');
      nav.append(step(prev, chevronLeft), index, step(next, chevronRight));
      updatePageIndex(nav, deck ? deckTotal : total.textContent, deck);
    }

    pager.dataset.agyPager = '1';
    pager.replaceChildren(...[total, jumps, nav].filter(el => el.hasChildNodes()));
    if (focused && document.activeElement !== focused) focused.focus({ preventScroll: true });
  }

  function watchHistoryPagers() {
    const pages = document.getElementById('deck-pages');
    const summary = document.getElementById('multi-deck-summary');
    // updateHistoryMenu and the deck replace direct children. Watching only
    // those mounts keeps our own edits and the host's dataset.markup separate.
    const observer = new MutationObserver(records => {
      const roots = new Set(records.map(r => r.target === summary ? pages : r.target));
      roots.forEach(formatHistoryPager);
    });
    for (const root of [document.getElementById('task-options'), document.getElementById('side-list'), pages, summary]) {
      if (!root) continue;
      if (root !== summary) formatHistoryPager(root);
      observer.observe(root, { childList: true });
    }
  }

  function watchNativeResumeEngine() {
    const sync = () => {
      const en = /^en\b/i.test(document.documentElement.lang);
      const wantPlaceholder = en
        ? 'Enter follow-up instructions for this session…'
        : '输入要继续发送给该会话的指令…';
      for (const ta of document.querySelectorAll('.native-resume textarea')) {
        if (!ta.getAttribute('placeholder')) ta.setAttribute('placeholder', wantPlaceholder);
      }
      for (const sel of document.querySelectorAll('.native-resume select[data-engine]')) {
        const label = sel.closest('.pv-field, label');
        if (label) label.inert = true;
        const dsh = sel.querySelector('option[value="dsh"]');
        if (dsh) dsh.disabled = dsh.hidden = true;
        if (sel.value !== 'codex' && sel.querySelector('option[value="codex"]')) {
          const load = sel.closest('form')?.querySelector('[data-load]');
          const reading = load?.disabled;
          sel.value = 'codex';
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          if (reading) load.click();
        }
      }
    };
    sync();
    // The host appends a fully built dialog directly to body.
    new MutationObserver(sync).observe(document.body, { childList: true });
    for (const hidden of document.querySelectorAll(
      '#defaults-tab-dsh, #defaults-page-dsh, #route-options, #route-receipt, #inspection-shortcut, #inspection-entry, #menu-watch-task,' +
      ' [data-default-exec="dsh"], [data-pick="dsh"], [data-empty-model="dsh"], #choice-dsh-settings,' +
      ' [data-open-global-model="dsh"], [data-dsh-options], #defaults-receipts, #pending-receipt, #dsh-subagent-section'
    )) hidden.inert = true;

    // The host's arrow-key navigation checks disabled/hidden, not CSS visibility.
    const menu = document.getElementById('conversation-menu');
    if (menu) {
      const skipWatch = () => {
        const watch = menu.querySelector('#menu-watch-task');
        if (watch && !watch.disabled) watch.disabled = true;
      };
      skipWatch();
      new MutationObserver(skipWatch).observe(menu, {
        subtree: true, childList: true, attributeFilter: ['hidden', 'disabled']
      });
    }

    // Keep #workspace-location accessible only if external worktree was previously turned on.
    const loc = document.getElementById('workspace-location');
    if (loc) {
      const syncLoc = () => {
        const tag = loc.querySelector('summary small')?.textContent?.trim() || '';
        if (tag === '外置' || tag === 'External') loc.dataset.agyExternal = '1';
        else delete loc.dataset.agyExternal;
      };
      syncLoc();
      new MutationObserver(syncLoc).observe(loc, { childList: true, subtree: true, characterData: true });
    }
  }

  function stabilizeNativeResume() {
    const locked = new WeakSet();
    function hold(event) {
      const button = event.target.closest?.('dialog.native-resume button:is([data-load], [data-more])');
      if (!button || button.disabled || event.button > 0) return;
      const dialog = button.closest('dialog');
      const load = dialog.querySelector('[data-load]');
      if (!load || locked.has(load)) return;

      // Read both border boxes before the host clears the status, recipient and draft.
      const boxes = Array.from(dialog.querySelectorAll('.native-fields, [role="status"]'), node => ({
        node, height: node.getBoundingClientRect().height, previous: node.style.minHeight
      })).filter(box => box.height > 0);
      if (!boxes.length) return;
      locked.add(load);
      for (const { node, height } of boxes) node.style.minHeight = height + 'px';

      function release() {
        observer.disconnect();
        locked.delete(load);
        for (const { node, previous } of boxes) node.style.minHeight = previous;
      }
      // A cancelled pointerdown or invalid folder may never start a request.
      let frame = requestAnimationFrame(release);
      const observer = new MutationObserver(() => {
        cancelAnimationFrame(frame);
        if (!dialog.open) release();
        else if (!load.disabled) frame = requestAnimationFrame(release);
      });
      observer.observe(load, { attributeFilter: ['disabled'] });
      observer.observe(dialog, { attributeFilter: ['open'] });
    }
    document.addEventListener('pointerdown', hold, true);
    document.addEventListener('click', hold, true);
  }

  function enhanceDeckResize() {
    const deck = document.getElementById('multi-task-deck');
    const list = document.getElementById('multi-deck-list');
    const grip = document.getElementById('mt-divider');
    const toggle = document.getElementById('mt-expand-btn');
    const contextBar = document.getElementById('codex-context');
    if (!deck || !list || !grip || !toggle) return;

    const syncExpandLabel = () => {
      const text = toggle.textContent?.trim();
      if (text === '展开本页') toggle.textContent = '展开';
      else if (text === 'Expand page') toggle.textContent = 'Expand';
    };
    syncExpandLabel();
    new MutationObserver(syncExpandLabel).observe(toggle, { childList: true, characterData: true, subtree: true });

    // The separator tracks the list, including its 1px top and bottom padding.
    const minFull = 60; // One 58px expanded row.
    const style = getComputedStyle(deck);
    const compactRow = parseFloat(style.getPropertyValue('--agy-deck-compact')) || 34;
    const gap = parseFloat(style.getPropertyValue('--agy-compact-gap')) || 6;
    const cardMin = parseFloat(style.getPropertyValue('--agy-card-min')) || 352;
    const wide = matchMedia('(min-width: 781px)');
    let featured = [];
    let pinnedByResize = false;
    let cachedWidth = 0;
    const minSaved = minFull + 2;
    const keyboardStep = 28;
    const expanded = () => deck.classList.contains('is-deck-expanded');
    const constrained = () => Number(grip.getAttribute('aria-valuemax')) < minSaved;
    const pages = document.getElementById('deck-pages');
    // Keep the tab order and the visual order identical. The first row now
    // shares the same origin whether or not this page has a footer.
    if (pages && list.nextElementSibling !== pages) list.after(pages);
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    let drag, motion, frame;
    closingSpring = () => motion && !expanded() && !motion.grid.compact &&
      motion.height.value > compactHeight() + 4 ? motion : null;

    // Match the inner grid, not the viewport: the wide sidebar is resizable.
    // Preserve fractional track widths while subtracting the reserved gutter.
    function contentWidth() {
      const s = getComputedStyle(list);
      return list.getBoundingClientRect().width - (list.offsetWidth - list.clientWidth)
        - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
    }
    const parallel = (cards, full) => cards.length === 2 && wide.matches && full >= cardMin * 2 + gap;
    function compactHeight(cards = featured, full = motion?.grid.full ?? cachedWidth) {
      return compactRow + 2 + (cards.length === 2 && !parallel(cards, full) ? compactRow + gap : 0);
    }
    function compactSlot(cards, index, full) {
      if (!parallel(cards, full)) return { x: 0, y: index * (compactRow + gap), width: full };
      // Blink distributes a leftover 1/64px to the second grid track.
      const first = Math.floor((full - gap) / 2 * 64) / 64;
      const x = index * (first + gap);
      return { x, y: 0, width: index ? full - x : first };
    }

    // The host resets className on every render. Keep the compact slots in
    // visual order without reordering the host's keyed list.
    function syncFeatured(selected = list.querySelector('.mt-card.is-selected')) {
      const running = selected?.dataset.status === 'running' ? selected :
        list.querySelector('.mt-card[data-status="running"]');
      const first = running || selected || list.querySelector('.mt-card');
      const next = first ? [first] : [];
      if (selected && selected !== first) next.push(selected);
      for (const card of list.querySelectorAll('.mt-card.featured')) {
        if (!next.includes(card)) card.classList.remove('featured');
      }
      for (const card of next) {
        if (!card.classList.contains('featured')) card.classList.add('featured');
      }
      featured = next;
    }

    const axis = value => ({ value, velocity: 0 });

    // Measure the native expanded tracks, including the scrollbar, pager and
    // scroll offset. The same live buttons stay in the grid throughout.
    function measureGrid(previous, fromOpen, reveal) {
      if (!featured.length || deck.hidden || !deck.offsetWidth) return;
      // A synchronous toggle may measure before the pager observer runs.
      formatHistoryPager(pages);
      deck.dataset.agyDeckMotion = 'measure';
      const box = list.getBoundingClientRect();
      // Both layouts share the same content edges. clientWidth excludes the
      // stable gutter even when overflow is hidden during the spring.
      const style = getComputedStyle(list);
      const left = parseFloat(style.paddingLeft);
      const top = parseFloat(style.paddingTop);
      const full = contentWidth();
      const pageHeight = pages?.getBoundingClientRect().height || 0;
      if (reveal) {
        // Center a deep selection before measuring. Scrolling this list alone
        // avoids moving the chat or the containing panel.
        const selected = featured.find(card => card.classList.contains('is-selected')) || featured[0];
        const rect = selected.getBoundingClientRect();
        const available = box.height;
        if (rect.top < box.top + top || rect.bottom > box.top + available - top) {
          list.scrollTop += rect.top - box.top - (available - rect.height) / 2;
        }
      }
      const items = motionItems(previous, full, fromOpen, { x: box.left + left, y: box.top + top });
      const grid = { items, full, height: box.height, content: list.scrollHeight,
        scroll: list.scrollTop, pages: pageHeight };
      deck.dataset.agyDeckMotion = 'moving';
      return grid;
    }

    // Never unhide or measure the rest of the page for a compact handoff.
    // ResizeObserver supplies the same content width for both stable layouts.
    function compactGrid(previous) {
      deck.dataset.agyDeckMotion = 'compact';
      return { compact: true, full: cachedWidth, pages: 0, scroll: 0,
        items: motionItems(previous, cachedWidth, false, null) };
    }

    function motionItems(previous, full, fromOpen, origin) {
      const last = motion?.grid.items || [];
      const cards = new Set([...featured, ...previous]);
      for (const item of last) {
        if (list.contains(item.card)) cards.add(item.card);
        else clearItem(item.card);
      }
      const items = [];
      for (const card of cards) {
        if (!list.contains(card)) continue;
        const rect = origin && card.getBoundingClientRect();
        const gx = origin ? rect.left - origin.x : 0;
        const gy = origin ? rect.top - origin.y : 0;
        const slot = featured.indexOf(card);
        const was = previous.indexOf(card);
        const prior = last.find(item => item.card === card);
        const inGrid = origin && (fromOpen || motion);
        const start = was < 0 ? compactSlot(featured, slot, full) : compactSlot(previous, was, full);
        if (!origin && was < 0) start.y = 0;
        // Retain the departing row until it fades, including when the live
        // task finishes and the selected second row slides up to replace it.
        const item = prior || {
          card, x: axis(inGrid ? gx : start.x), y: axis(inGrid ? gy : start.y),
          width: axis(inGrid ? rect.width : start.width), opacity: axis(fromOpen || was >= 0 ? 1 : motion?.progress.value || 0)
        };
        item.gx = gx;
        item.gy = gy;
        item.gw = rect?.width;
        item.slot = slot;
        if (slot >= 0) item.home = compactSlot(featured, slot, full);
        else if (!prior) item.home = start;
        if (!origin && slot < 0) item.home.y = 0;
        if (!card.dataset.agyMoving) card.dataset.agyMoving = '1';
        items.push(item);
      }
      return items;
    }

    function paint() {
      const { grid, height, progress } = motion;
      deck.style.setProperty('--agy-deck-h', height.value + 'px');
      if (!grid.compact) {
        const p = Math.max(0, Math.min(1, progress.value));
        const fade = Math.max(0, Math.min(1, (p - 0.34) / 0.66));
        deck.style.setProperty('--agy-deck-p', String(p));
        deck.style.setProperty('--agy-deck-fade', String(fade));
        // Keep the stepper at its full size until the ink has faded. The
        // remaining space still follows the interruptible pager spring.
        const { pages } = grid;
        const ratio = pages ? Math.min(1, motion.pager.value / pages) : 0;
        motion.footer = pages ? pages * (1 - (1 - ratio) ** 4) : motion.pager.value;
        deck.style.setProperty('--agy-deck-pages', motion.footer + 'px');
      }
      for (const { card, x, y, width, opacity, gx, gy } of grid.items) {
        card.style.setProperty('--agy-card-x', (x.value - gx) + 'px');
        card.style.setProperty('--agy-card-y', (y.value - gy) + 'px');
        card.style.setProperty('--agy-card-w', width.value + 'px');
        card.style.setProperty('--agy-card-opacity', String(opacity.value));
      }
    }

    function clearItem(card) {
      delete card.dataset.agyMoving;
      for (const key of ['x', 'y', 'w', 'opacity']) card.style.removeProperty('--agy-card-' + key);
    }

    function settle() {
      if (!motion) return;
      cancelAnimationFrame(frame);
      const compact = motion.grid.compact;
      for (const item of motion.grid.items) clearItem(item.card);
      motion = frame = undefined;
      delete deck.dataset.agyDeckMotion;
      for (const key of ['h', 'p', 'fade', 'pages']) {
        deck.style.removeProperty('--agy-deck-' + key);
      }
      if (!expanded() && !compact) list.scrollTop = 0;
      reflectHeight(compact ? compactHeight() : undefined);
    }

    function schedule() {
      if (motion && !frame) frame = requestAnimationFrame(tick);
    }

    function tick(time) {
      frame = undefined;
      const m = motion;
      if (deck.hidden || sidebarVisible.matches || !panelVisible() || reduced.matches) return settle();
      const open = expanded();
      if (open && m.grid.compact) {
        rebase(true);
        if (!motion) return;
      }
      // Native pointer/keyboard handlers and ResizeObserver own this limit.
      const limit = parseFloat(list.style.getPropertyValue('--deck-height') ||
        deck.style.getPropertyValue('--deck-height')) || m.grid.height;
      const cap = Math.max(minFull, limit);
      // A pull or the newly visible pager can reduce the final viewport
      // after the first measurement. Retarget the live card, not the chat.
      if (open && cap < m.grid.height && m.grid.items.some(item =>
        item.card.classList.contains('is-selected') && item.gy + minFull > cap)) {
        rebase(true);
        if (!motion) return;
      }
      const g = m.grid;
      // As the pager unfolds, the host reduces the available list height.
      // Reserve the unrevealed part up front to avoid chasing a shrinking cap.
      const reserve = Math.max(0, g.pages - (m.footer ?? 0));
      const goal = open ? Math.min(Math.max(minFull, cap - reserve), g.content) : compactHeight();
      // Bring the closing spring within a few pixels of rest before the
      // detail wait expires. Keep the original opening and compact rates.
      const omega = 2 * Math.PI / (open || g.compact ? 0.26 : 0.20);
      // Blink may report the same (or almost the same) vsync on input.
      // Don't spend a long click handler's whole duration in the first paint.
      const maxStep = g.compact || m.first ? 1000 / 60 : 32;
      const dt = Math.max(m.first ? 1000 / 120 : 0, Math.min(maxStep, time - m.time)) / 1000;
      m.first = false;
      m.time = time;

      const advance = (axis, target, step, tolerance) => advanceSpring(axis, target, step, omega, tolerance);
      if (m.handoff !== undefined) {
        // A fast flick must not carry the separator beyond the resting edge.
        const distance = goal - m.height.value;
        const bound = omega * Math.abs(distance);
        // A one-row stop can be shorter than two compact rows.
        m.height.velocity = distance * m.handoff < 0 ? 0 : Math.max(-bound, Math.min(bound, m.handoff));
        m.handoff = undefined;
      }
      // A grabbed separator tracks the pointer directly. The other axes can
      // finish opening the card without fighting the user's hand.
      const tracking = drag?.grabbed && drag.moved;
      const atHeight = tracking || advance(m.height, goal, dt);
      const atProgress = advance(m.progress, open ? 1 : 0, dt, 0.0006);
      const atPager = advance(m.pager, open ? g.pages : 0, dt);
      let atCards = true;
      for (const item of g.items) {
        const atX = advance(item.x, open ? item.gx : item.home.x, dt);
        const atY = advance(item.y, open ? item.gy : item.home.y, dt);
        const atWidth = advance(item.width, open ? item.gw : item.home.width, dt);
        const leaving = !open && item.slot < 0;
        const visible = advance(item.opacity, leaving ? 0 : 1, leaving ? dt * 1.35 : dt, 0.0006);
        if (!atX || !atY || !atWidth || !visible) atCards = false;
      }
      // Paint the exact end coordinates once before handing layout back to
      // CSS. An intervening reversal simply changes the targets next frame.
      const atRest = atHeight && atProgress && atPager && atCards &&
        !contextBar?.hasAttribute('data-agy-context-motion');
      if (atRest && m.atRest && !tracking) return settle();
      m.atRest = atRest;
      paint();
      if (!atRest || !tracking) schedule();
    }

    function begin(fromOpen, compactFrom = null) {
      if (motion || sidebarVisible.matches || !panelVisible()) return;
      const reveal = !fromOpen && !compactFrom;
      if (reduced.matches) {
        if (reveal) requestAnimationFrame(() => {
          if (expanded()) list.querySelector('.is-selected')?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
        });
        return;
      }
      if (compactFrom && !cachedWidth) return;
      const grid = compactFrom ? compactGrid(compactFrom) : measureGrid(featured, fromOpen, reveal);
      if (!grid) return;
      motion = {
        grid, first: true, time: document.timeline.currentTime ?? performance.now(),
        height: axis(fromOpen ? grid.height : compactHeight(compactFrom || featured, grid.full)),
        progress: axis(fromOpen ? 1 : 0), pager: axis(fromOpen ? grid.pages : 0)
      };
      paint();
      schedule();
    }

    // Rebase translations in the host's mutation microtask, before a new
    // grid slot can be painted with the old offset. Keep all spring velocities.
    function rebase(reveal = false, previous = featured) {
      if (!motion) return;
      const grid = motion.grid.compact && !expanded()
        ? compactGrid(previous) : measureGrid(previous, false, reveal);
      if (!grid) return settle();
      if (motion.grid.pages && !grid.pages) motion.pager.value = motion.footer;
      motion.grid = grid;
      paint();
    }
    const gridObserver = new MutationObserver(records => {
      // Ignore timers and inner markup. A real row insertion, status change
      // or pager redraw may move *both* tracks, even with the same selection.
      // Assigning hidden=true again produces an attribute record even when
      // the host has not actually changed a single-page deck's geometry.
      const layout = records.some(r => r.target === list ||
        (r.target === pages && (r.type === 'childList' || r.oldValue !== pages.getAttribute('hidden'))) ||
        (r.attributeName === 'data-status' && (r.oldValue === 'running') !== (r.target.dataset.status === 'running')));
      if (!layout && !records.some(r => r.type === 'attributes' &&
          (r.target === deck || r.target.parentElement === list) &&
          r.oldValue !== r.target.getAttribute(r.attributeName))) return;
      if (!expanded() || deck.hidden) pinnedByResize = false;
      const previous = featured;
      syncFeatured();
      gridObserver.takeRecords();
      if (deck.hidden || !featured.length) return settle();
      const changed = previous.length !== featured.length || previous.some((card, i) => card !== featured[i]);
      if (motion) {
        // Polls often rewrite className and the pager without moving a slot.
        // A compact motion only depends on the two identities and cached width.
        if (changed || (!motion.grid.compact && layout)) {
          rebase(changed && expanded(), previous);
        }
      } else if (changed && !expanded() && previous.length && previous.some(card => list.contains(card))) {
        begin(false, previous);
      }
      if (!motion && changed) reflectHeight();
    });
    syncFeatured();
    gridObserver.observe(deck, { attributeFilter: ['hidden', 'class'], attributeOldValue: true });
    gridObserver.observe(list, { childList: true, subtree: true, attributeOldValue: true,
      attributeFilter: ['class', 'data-status', 'aria-pressed'] });
    if (pages) gridObserver.observe(pages, { childList: true, attributeFilter: ['hidden'], attributeOldValue: true });
    // The wide progress card is not a resizable grid. Discard narrow geometry
    // even if the same narrow width returns after a breakpoint crossing.
    sidebarVisible.addEventListener('change', () => {
      if (!sidebarVisible.matches) return;
      if (drag && grip.hasPointerCapture(drag.id)) grip.releasePointerCapture(drag.id);
      drag = undefined;
      cachedWidth = 0;
      pinnedByResize = false;
      settle();
      // Keep the host's deckExpanded flag in sync for the next narrow view.
      if (expanded()) toggle.click();
    });
    new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      if (!width || sidebarVisible.matches) {
        cachedWidth = 0;
        return settle();
      }
      if (width === cachedWidth) return;
      if (!cachedWidth) syncFeatured();
      cachedWidth = width;
      if (motion) rebase(expanded());
      else reflectHeight();
    }).observe(list);
    list.addEventListener('scroll', () => {
      if (!motion || list.scrollTop === motion.grid.scroll) return;
      if (expanded()) return rebase();
      // A clamped scroll offset translates every grid origin by the same amount.
      const grid = motion.grid;
      const delta = list.scrollTop - grid.scroll;
      grid.scroll = list.scrollTop;
      for (const item of grid.items) item.gy -= delta;
      paint();
    }, { passive: true });
    reduced.addEventListener('change', settle);
    document.addEventListener('visibilitychange', () => { if (document.hidden) settle(); });

    // The host caches the preferred height in a closure. Its double-click
    // handler resets both that cache and the current viewport's saved value.
    const resetHeight = () => grip.dispatchEvent(new MouseEvent('dblclick'));
    function clearShortHeights() {
      const active = innerWidth <= 780 ? 'ag_monitor_deck_narrow' : 'ag_monitor_deck_wide';
      try {
        for (const key of ['ag_monitor_deck_narrow', 'ag_monitor_deck_wide']) {
          const value = localStorage.getItem(key);
          if (value === null || Number(value) >= minSaved) continue;
          localStorage.removeItem(key);
          if (key === active) resetHeight();
        }
      } catch { /* Storage is optional in embedded panels. */ }
    }
    const clearStop = () => list.style.removeProperty('--deck-height');
    grip.addEventListener('dblclick', event => {
      if (event.isTrusted && expanded()) toggle.click();
      clearStop();
    }, true);
    clearShortHeights();
    // Measure the destination slots before selectSession rewrites the cards,
    // hides the meter or folds the deck itself on a browseOwner change.
    let cardClick;
    list.addEventListener('click', event => {
      const card = event.target.closest?.('.mt-card');
      // The sole visible card is already selected. Reselecting it can reset
      // the host's page while a detail request is still in flight.
      if (sidebarVisible.matches) {
        if (card) event.stopImmediatePropagation();
        return;
      }
      if (event.button !== 0 || !card?.dataset.sid || card.matches(':disabled, [aria-disabled="true"]') ||
          event.target.closest('button, a, input, [role="button"]') !== card) return;
      if (!expanded()) {
        if (!motion && featured.length === 2 && featured[0] === card) begin(false, featured);
        return;
      }
      if (pinnedByResize) return;
      cardClick = event;
      const previous = featured;
      syncFeatured(card);
      gridObserver.takeRecords();
      if (motion) rebase(false, previous);
      else begin(true);
    }, true);
    deck.addEventListener('click', event => {
      if (sidebarVisible.matches || event !== cardClick) return;
      if (expanded()) toggle.click();
      else schedule();
      cardClick = undefined;
    });
    // Capture the real expanded layout before Ke() folds it. In the other
    // direction read it immediately after the host commits, before paint.
    toggle.addEventListener('click', event => {
      if (sidebarVisible.matches && !expanded()) return event.stopImmediatePropagation();
      pinnedByResize = false;
      if (expanded()) {
        syncFeatured();
        if (!motion) begin(true);
        else if (!cardClick) rebase();
      } else clearShortHeights();
      clearStop();
    }, true);
    toggle.addEventListener('click', () => {
      syncExpandLabel();
      syncFeatured();
      if (expanded()) {
        if (motion) rebase(true);
        else begin(false);
      }
      schedule();
    });

    // The host reports the saved limit even when only the featured row is visible.
    function reflectHeight(knownHeight) {
      if (sidebarVisible.matches) return;
      const height = knownHeight ?? (motion?.grid.compact ? Math.round(motion.height.value) : list.clientHeight);
      if (!height) return;
      const minimum = Math.min(height, expanded() ? minFull : compactHeight());
      grip.setAttribute('aria-valuemin', String(minimum));
      if (Number(grip.getAttribute('aria-valuemax')) < Math.max(minFull, height)) {
        grip.setAttribute('aria-valuemax', String(Math.max(minFull, height)));
      }
      if (grip.getAttribute('aria-valuenow') !== String(height)) {
        grip.setAttribute('aria-valuenow', String(height));
      }
    }
    reflectHeight();
    new MutationObserver(() => reflectHeight()).observe(grip, { attributeFilter: ['aria-valuenow'] });

    // Scope the single-card stop to the list. The host still owns pointer
    // capture, available-space limits and persistence for ordinary resizing.
    function oneCard() {
      list.style.setProperty('--deck-height', minFull + 'px');
    }
    function collapse() {
      toggle.click();
      resetHeight();
    }
    function handoff(velocity) {
      if (!motion) return;
      motion.handoff = velocity;
      motion.time = document.timeline.currentTime ?? performance.now();
      schedule();
    }
    function pinIfResized(event, start, desired) {
      if (!event.isTrusted || constrained()) return;
      const max = Math.min(motion?.grid.content ?? list.scrollHeight, Number(grip.getAttribute('aria-valuemax')));
      const target = Math.min(max, Math.max(minFull, desired));
      if (Math.abs(target - start) >= 1) pinnedByResize = true;
    }
    grip.addEventListener('pointerdown', event => {
      if (event.button !== 0 || drag) return;
      drag = {
        id: event.pointerId, y: event.clientY, height: list.getBoundingClientRect().height,
        grabbed: Boolean(motion), folded: false, samples: [event]
      };
      // Freeze at the presentation value, not at the logical end of the toggle.
      if (motion) {
        cancelAnimationFrame(frame);
        frame = undefined;
      }
    }, true);
    grip.addEventListener('pointermove', event => {
      if (!drag || event.pointerId !== drag.id) return;
      const history = drag.samples;
      history.push(event);
      while (history.length > 2 && event.timeStamp - history[0].timeStamp > 65) history.shift();
      const dt = event.timeStamp - history[0].timeStamp;
      const velocity = dt > 0 && dt < 150 ? (event.clientY - history[0].clientY) * 1000 / dt : 0;
      const delta = event.clientY - drag.y;
      const desired = drag.height + delta;
      if (Math.abs(delta) < 3 && !drag.moved) return;
      // Two compact rows can be taller than the entire expanded two-column
      // grid. Require a deliberate pull in each direction and keep hysteresis.
      const compact = compactHeight();
      const collapseAt = Math.min(drag.height, Math.max(minFull, compact)) - 8;
      if (!expanded()) {
        if (desired < Math.max(minFull, compact + 8) + (drag.folded ? 6 : 0)) {
          event.stopImmediatePropagation();
          // A late grab can start between the compact and one-row stops.
          // Let the handle follow the finger without committing a new state.
          if (drag.grabbed && motion) {
            drag.moved = true;
            motion.height.value = Math.max(Math.min(compact, minFull), desired);
            motion.height.velocity = velocity;
            paint();
          }
          return;
        }
        toggle.click();
        if (!drag.grabbed) {
          drag.pull = true;
          handoff(velocity);
        }
      } else if (desired <= collapseAt && (delta < 0 || drag.pull)) {
        event.stopImmediatePropagation();
        drag.folded = true;
        drag.grabbed = false;
        drag.pull = false;
        drag.lastHeight = undefined;
        collapse();
        handoff(velocity);
        return;
      }
      pinIfResized(event, drag.height, desired);
      if (motion && (drag.grabbed || drag.pull)) {
        const max = Math.min(motion.grid.content, Number(grip.getAttribute('aria-valuemax')));
        const next = Math.min(max, Math.max(Math.min(minFull, drag.height), desired));
        if (drag.grabbed) {
          if (!drag.moved) motion.time = document.timeline.currentTime ?? performance.now();
          motion.height.value = next;
          motion.height.velocity = velocity;
          schedule();
        } else if (drag.lastHeight !== undefined) {
          // Move the spring's reference point with the pointer after crossing
          // the expansion threshold. Only the initial gap needs to catch up.
          motion.height.value = Math.max(Math.min(compact, minFull), motion.height.value + next - drag.lastHeight);
        }
        drag.lastHeight = next;
        paint();
      }
      drag.moved = true;
      // A short viewport can also make the native maximum just 56px.
      // In that case keep the CSS floor and leave the saved preference alone.
      if (constrained()) {
        event.stopImmediatePropagation();
        clearStop();
      } else if (desired < minSaved) {
        event.stopImmediatePropagation();
        oneCard();
      } else if (Math.abs(delta) >= 3) {
        // Match the host's drag threshold before releasing a single-card stop.
        clearStop();
      }
    }, true);
    const finish = event => {
      if (event.pointerId !== drag?.id) return;
      if (motion && (drag.grabbed || drag.pull)) {
        const recent = event.timeStamp - drag.samples.at(-1).timeStamp < 80;
        handoff(recent ? motion.handoff ?? motion.height.velocity : 0);
      }
      drag = undefined;
    };
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      grip.addEventListener(type, finish, true);
    }
    grip.addEventListener('keydown', event => {
      if (event.key === 'ArrowDown' || event.key === 'End') {
        if (!constrained()) {
          const start = list.clientHeight;
          if (!expanded()) begin(false);
          pinIfResized(event, start, event.key === 'End' ? Infinity : start + keyboardStep);
          return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!expanded()) toggle.click();
        clearStop();
        return;
      }
      if (event.key !== 'ArrowUp' && event.key !== 'Home') return;
      const height = list.clientHeight;
      if (expanded() && event.key === 'ArrowUp' && height - keyboardStep >= minSaved) {
        pinIfResized(event, height, height - keyboardStep);
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!expanded()) return;
      if (event.key === 'ArrowUp' && height <= Math.max(minSaved, compactHeight())) collapse();
      else {
        if (event.key === 'ArrowUp') pinIfResized(event, height, minFull);
        oneCard();
      }
    }, true);
    // Let the native key handler measure the visible row before it grows.
    grip.addEventListener('keydown', event => {
      if (event.key === 'ArrowDown' || event.key === 'End') clearStop();
    });
  }

  function watchRouteNotice() {
    const pane = document.getElementById('chat-pane');
    const notice = document.getElementById('route-notice');
    const msg = document.getElementById('route-message');
    if (!pane || !notice || !msg) return;
    let wasSaving = false;
    let holdTimer = 0;
    let fadeTimer = 0;

    function clearTimers() {
      clearTimeout(holdTimer);
      clearTimeout(fadeTimer);
      holdTimer = fadeTimer = 0;
      delete notice.dataset.agyHold;
      delete notice.dataset.agyFade;
      delete notice.dataset.agyLabel;
    }

    const sync = () => {
      const text = msg.textContent?.trim() || '';
      const retry = notice.querySelector('[data-retry]:not([hidden])');
      // The host can unhide the notice before supplying its next message.
      if (!notice.hidden && !text && !retry) return;
      const isSaving = text === '正在保存…' || text === 'Saving…' || text === '正在同步…' || text === 'Syncing…';
      if (!notice.hidden && isSaving) {
        clearTimers();
        wasSaving = true;
        notice.dataset.agyState = 'saving';
        if (text === '正在保存…' || text === 'Saving…') {
          msg.textContent = text === 'Saving…' ? 'Syncing…' : '正在同步…';
        }
        return;
      }
      if (!notice.hidden) {
        clearTimers();
        wasSaving = false;
        const isErr = Boolean(retry) || /失败|错误|无法|超时|failed|error|unable/i.test(text);
        notice.dataset.agyState = isErr ? 'error' : 'info';
        return;
      }
      if (wasSaving) {
        wasSaving = false;
        clearTimers();
        const en = /^en\b/i.test(document.documentElement.lang);
        // Keep the confirmation independent of the host's polling updates.
        notice.dataset.agyLabel = en ? 'Synced' : '已同步';
        notice.dataset.agyState = 'done';
        notice.dataset.agyHold = '1';
        holdTimer = setTimeout(() => {
          notice.dataset.agyFade = '1';
          fadeTimer = setTimeout(() => {
            clearTimers();
            delete notice.dataset.agyState;
          }, 240);
        }, 950);
      }
    };
    sync();
    new MutationObserver(sync).observe(notice, {
      childList: true, characterData: true, subtree: true, attributeFilter: ['hidden']
    });
  }

  function watchReleaseToast() {
    const pane = document.getElementById('chat-pane');
    const toast = document.getElementById('release-toast');
    if (!pane || !toast) return;
    // Keep the host's live region and its three-second timer intact.
    pane.append(toast);
    let lastWasChecking = false;
    let lastTerminalText = '';
    let lastTerminalState = '';
    let fadeTimer = 0;

    function reset() {
      clearTimeout(fadeTimer);
      fadeTimer = 0;
      lastWasChecking = false;
      lastTerminalText = lastTerminalState = '';
      delete toast.dataset.agyState;
      delete toast.dataset.agyHold;
      delete toast.dataset.agyFade;
      delete toast.dataset.agyLabel;
    }

    function sync() {
      const text = toast.textContent.trim();
      if (text) {
        reset();
        lastWasChecking = /正在检查|检查中|更新中|Checking|Updating/i.test(text);
        if (lastWasChecking) {
          toast.dataset.agyState = 'saving';
          return;
        }
        lastTerminalText = text;
        lastTerminalState = /失败|无法|错误|冲突|failed|unable|error|couldn['’]t check/i.test(text) ? 'error' : 'done';
        toast.dataset.agyState = lastTerminalState;
      } else if (lastWasChecking || !lastTerminalText) {
        // Opening the release dialog clears the checking message immediately.
        reset();
      } else if (!fadeTimer) {
        toast.dataset.agyLabel = lastTerminalText;
        toast.dataset.agyState = lastTerminalState;
        toast.dataset.agyHold = '1';
        toast.dataset.agyFade = '1';
        fadeTimer = setTimeout(reset, 220);
      }
    }
    sync();
    new MutationObserver(sync).observe(toast, { childList: true, subtree: true, characterData: true });
  }

  function enhanceModelChip() {
    const btn = document.getElementById('model-settings-btn');
    const val = document.getElementById('model-entry-value');
    const meta = document.getElementById('thread-meta');
    if (!btn || !val) return;
    const speed = document.getElementById('route-fast');
    const toggle = speed?.querySelector('[data-fast]');
    // The host measures layout after writing "Follow config" on every save.
    // Preserve its measured width until the final render restores the label.
    let previousSize;
    const release = () => {
      if (previousSize === undefined || toggle?.disabled) return;
      val.style.inlineSize = previousSize;
      previousSize = undefined;
    };
    speed?.addEventListener('click', event => {
      if (!btn.classList.contains('follows-config') || !event.target.closest('[data-fast], [data-reset-speed]')) return;
      const width = getComputedStyle(val).width;
      if (!parseFloat(width) || previousSize !== undefined) return;
      previousSize = val.style.inlineSize;
      val.style.inlineSize = width;
      requestAnimationFrame(release);
    }, true);
    const resolveLiveModel = () => {
      for (const sp of meta?.querySelectorAll('.thread-sub .info > span') || []) {
        const txt = sp.textContent?.trim() || '';
        if (isCodexModelId(txt)) return txt;
      }
      const sel = document.querySelector('#side-list .side-item.is-selected, #multi-deck-list .mt-card.is-selected, #task-options .task-option.is-selected');
      const selKey = sel?.dataset?.row || sel?.dataset?.sid || '';
      const selModel = historyRows.get(selKey)?.model || '';
      if (isCodexModelId(selModel)) return selModel;
      const feedTag = document.querySelector('#chat-feed .model-tag');
      if (feedTag) {
        const firstText = [...feedTag.childNodes].find(n => n.nodeType === 3 && n.textContent.trim())?.textContent?.trim() || '';
        const token = firstText.split(/[\s·•(（]/)[0]?.trim() || '';
        if (isCodexModelId(token)) return token;
      }
      if (isCodexModelId(resolvedCodexModel)) return resolvedCodexModel;
      for (const row of historyRows.values()) {
        if (row.executor !== 'dsh' && isCodexModelId(row.model)) return row.model;
      }
      return '';
    };
    const sync = () => {
      const cur = val.textContent?.trim() || '';
      if (cur === '跟随配置' || cur === 'Use config' || cur === 'Follow config') {
        const liveModel = resolveLiveModel();
        if (liveModel) {
          val.textContent = liveModel;
          if (btn.title && btn.title.includes(cur)) {
            btn.title = btn.title.replace(cur, liveModel);
            btn.setAttribute('aria-label', btn.title);
          }
        }
      } else if (btn.classList.contains('follows-config') && isCodexModelId(cur)) {
        resolvedCodexModel = cur;
      }
      for (const sp of meta?.querySelectorAll('.thread-sub .info > span') || []) {
        const txt = sp.textContent?.trim() || '';
        const isStat = /^\d[\d,.]*\s*(?:轮|turns?\b|rounds?\b)/i.test(txt) || /\btokens?\b/i.test(txt);
        if (isStat) {
          delete sp.dataset.agyDup;
          const compact = txt.replace(/(\btokens?\b)[，,].*$/i, '$1');
          if (compact !== txt) {
            sp.title = txt;
            sp.textContent = compact;
          }
        }
        else if (sp.dataset.agyDup !== '1') sp.dataset.agyDup = '1';
      }
      release();
    };
    syncModelChip = sync;
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(val, { childList: true, characterData: true, subtree: true });
    if (meta) observer.observe(meta, { childList: true, characterData: true, subtree: true });
    if (toggle) observer.observe(toggle, { attributeFilter: ['disabled'] });
  }

  function stabilizeModelSettings() {
    const dialog = document.getElementById('model-settings');
    const status = document.getElementById('catalog-status');
    const picker = document.getElementById('model-picker');
    const value = document.getElementById('model-picker-value');
    const inherit = dialog?.querySelector('[data-model-policy="inherit_only"]');
    if (!dialog || !status || !picker || !value || !inherit) return;

    // Keep the host's live region and aria-describedby target visible even
    // when the body scrolls. The host still owns its text and hidden state.
    const feedback = dialog.querySelector('#model-status');
    if (feedback) dialog.querySelector('.model-settings-footer')?.prepend(feedback);

    // Match the host's model ID grammar. Never borrow a custom or DSH preset.
    const modelId = text => /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(text) ? text : '';
    const headerModel = () => modelId(document.querySelector(
      '[data-route="codex"] #model-settings-btn.follows-config #model-entry-value'
    )?.textContent.trim() || '');
    let conversation;
    let configured = '';
    let placeholder = '';
    let slowTimer;

    function clearLoading() {
      if (!dialog.dataset.agyCatalogLoading) return;
      clearTimeout(slowTimer);
      delete dialog.dataset.agyCatalogLoading;
      delete dialog.dataset.agyCatalogSlow;
      picker.removeAttribute('aria-busy');
      placeholder = '';
    }

    // The host resets both notes and the picker in one turn. Reconcile their
    // final state in the mutation microtask, including policy changes mid-fetch.
    function sync() {
      if (!dialog.open || dialog.dataset.executor !== 'codex') return clearLoading();
      const message = status.textContent.trim();
      const follows = inherit.getAttribute('aria-pressed') === 'true';
      const label = value.textContent.trim();
      if (message !== '正在加载模型…' && message !== 'Loading models…') {
        if (!message && follows) {
          configured = modelId(label);
          if (isCodexModelId(configured)) {
            resolvedCodexModel = configured;
            syncModelChip();
          }
        }
        // On failure the host only writes the error, leaving our preview in place.
        if (message && follows && placeholder && label === configured) value.textContent = placeholder;
        clearLoading();
        return;
      }
      if (!dialog.dataset.agyCatalogLoading) {
        dialog.dataset.agyCatalogLoading = '1';
        picker.setAttribute('aria-busy', 'true');
        slowTimer = setTimeout(() => { dialog.dataset.agyCatalogSlow = '1'; }, 360);
      }
      if (follows && (label === 'Codex 默认模型' || label === 'Codex default model')) {
        configured ||= headerModel();
        placeholder = label;
        // An empty chat may have no chip yet. Show the name only once known.
        value.textContent = configured;
      }
    }

    dialog.addEventListener('beforetoggle', event => {
      if (event.newState === 'closed') return clearLoading();
      // Capture the chip before the host rewrites it during showModal().
      if (conversation !== dialog.dataset.conversation) {
        conversation = dialog.dataset.conversation;
        configured = '';
      }
      configured ||= headerModel();
    });
    const observer = new MutationObserver(sync);
    observer.observe(dialog, { attributeFilter: ['open', 'data-executor'] });
    observer.observe(inherit, { attributeFilter: ['aria-pressed'] });
    for (const node of [status, value]) {
      observer.observe(node, { childList: true, characterData: true, subtree: true });
    }
    sync();
  }

  function enhanceNarrowHistorySwitcher() {
    const picker = document.getElementById('task-picker');
    const popup = picker?.querySelector('.task-options');
    const search = document.getElementById('picker-search');
    const scope = document.getElementById('compact-scope');
    const expand = document.getElementById('mt-expand-btn');
    const single = document.getElementById('single-owner');
    const headings = [...document.querySelectorAll('#mt-heading, #single-heading')];
    if (!popup || !search || !scope || !expand || !single || headings.length !== 2) return;

    const narrow = matchMedia('(width < 820px)');
    for (const heading of headings) {
      heading.onclick = null;
      heading.tabIndex = -1;
      heading.setAttribute('role', 'heading');
      heading.setAttribute('aria-level', '2');
      heading.removeAttribute('aria-controls');
      heading.removeAttribute('aria-expanded');
    }
    let nativePlaceholder;
    const buttons = ['mt', 'single'].map(name => {
      const button = document.createElement('button');
      button.type = 'button';
      button.id = `agy-${name}-history-btn`;
      button.className = 'agy-history-btn';
      button.setAttribute('aria-controls', picker.id);
      // The host closes on both document pointerdown and picker focusout.
      // Keep the open state intact until the button's click toggles it once.
      button.addEventListener('pointerdown', event => {
        if (event.button !== 0 || !picker.open) return;
        event.preventDefault();
        event.stopPropagation();
      });
      button.addEventListener('click', () => {
        picker.open = !picker.open;
        if (!picker.open) button.focus({ preventScroll: true });
      });
      button.addEventListener('keydown', event => {
        if (event.key === 'Escape') picker.open = false;
      });
      button.addEventListener('focusout', event => {
        if (picker.open && event.relatedTarget && !picker.contains(event.relatedTarget)) picker.open = false;
      });
      return button;
    });

    // Treat keyboard focus returning to either disclosure as still inside the picker.
    picker.addEventListener('focusout', event => {
      if (buttons.includes(event.relatedTarget)) event.stopPropagation();
    }, true);
    function syncPicker() {
      // The native toggle listener rewrites these attributes on every transition.
      for (const heading of headings) heading.removeAttribute('aria-expanded');
      if (!narrow.matches) {
        if (picker.open) picker.open = false;
        return;
      }
      for (const button of buttons) button.setAttribute('aria-expanded', String(picker.open));
      if (picker.open) {
        // A previous selection may have left the search field above the scrollport.
        popup.scrollTop = 0;
        search.focus({ preventScroll: true });
      } else if (document.activeElement.matches('#mt-heading, #single-heading, #task-trigger')) {
        buttons.find(button => button.getClientRects().length)?.focus({ preventScroll: true });
      }
    }
    picker.addEventListener('toggle', syncPicker);

    const segment = document.createElement('div');
    segment.className = 'agy-scope-seg';
    segment.setAttribute('role', 'tablist');
    const tabs = ['current', 'all'].map((value, index) => {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-controls', 'task-options');
      tab.dataset.scope = value;
      tab.addEventListener('click', () => {
        if (scope.value === value) return;
        scope.value = value;
        scope.onchange?.();
      });
      tab.addEventListener('keydown', event => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        const next = tabs[1 - index];
        next.focus({ preventScroll: true });
        next.click();
      });
      segment.append(tab);
      return tab;
    });

    let english;
    function syncScope() {
      const en = /^en\b/i.test(document.documentElement.lang);
      const current = scope.value === 'current';
      if (english !== en) {
        english = en;
        for (const button of buttons) button.textContent = en ? 'History' : '历史对话';
        segment.setAttribute('aria-label', en ? 'Conversation scope' : '对话范围');
        tabs[0].textContent = en ? 'This chat' : '当前对话';
        tabs[1].textContent = en ? 'All history' : '全部历史';
      }
      for (const tab of tabs) {
        const selected = tab.dataset.scope === scope.value;
        tab.setAttribute('aria-selected', String(selected));
        tab.tabIndex = selected ? 0 : -1;
      }
      search.placeholder = current
        ? (en ? 'Search tasks in this chat…' : '搜索当前对话任务…')
        : (en ? 'Search all history…' : '搜索全部历史…');
    }
    const observer = new MutationObserver(syncScope);
    function syncLayout() {
      if (narrow.matches) {
        nativePlaceholder = search.placeholder;
        expand.before(buttons[0]);
        // The host updates the first button and span when task ownership changes.
        single.append(buttons[1]);
        scope.before(segment);
        syncScope();
        syncPicker();
        observer.observe(scope, { attributes: true, childList: true, characterData: true, subtree: true });
        observer.observe(document.documentElement, { attributeFilter: ['lang'] });
      } else {
        observer.disconnect();
        const focus = document.activeElement;
        const moveFocus = picker.contains(focus) || buttons.includes(focus) ||
          (picker.open && focus === document.body);
        picker.open = false;
        if (moveFocus) document.getElementById('side-search')?.focus({ preventScroll: true });
        if (!segment.isConnected) return;
        for (const button of buttons) button.remove();
        segment.remove();
        search.placeholder = nativePlaceholder;
      }
    }
    narrow.addEventListener('change', syncLayout);
    syncLayout();
  }

  function watchHistorySnapshots(accept) {
    if (window.parent !== window) {
      window.addEventListener('message', ({ source, data }) => {
        if (source !== window.parent) return;
        const snapshot = data?.result?.structuredContent || data?.params?.structuredContent ||
          data?.params?.result?.structuredContent;
        // Only tool-result notifications bind the pane. A poll in the
        // unbound overview also carries a conversation_id.
        if (data?.method === 'ui/notifications/tool-result' && Array.isArray(snapshot?.sessions)) {
          hostConversation = snapshot.conversation_id || '';
        }
        accept(snapshot);
      });
      return;
    }

    // The original inline script has already sent the bootstrap fetch. Catch
    // that one reader, then instrument only /api/state responses from fetch.
    const read = Response.prototype.json;
    const endpoint = location.origin + '/api/state';
    const stateURL = url => url === endpoint || url?.startsWith(endpoint + '?');
    function restore() {
      if (Response.prototype.json === bootstrap) Response.prototype.json = read;
      clearTimeout(timeout);
    }
    function bootstrap() {
      if (!stateURL(this.url)) return read.call(this);
      restore();
      return read.call(this).then(data => { accept(data); return data; });
    }
    const timeout = setTimeout(restore, 15000);
    Response.prototype.json = bootstrap;

    let selection = 0;
    document.addEventListener('click', event => {
      if (event.target.closest?.('.mt-card, .side-item, .task-option, .history-more, #mt-expand-btn[aria-expanded="false"]')) selection++;
    }, true);
    function waitForLanding(spring, current) {
      return new Promise(resolve => {
        let frame = requestAnimationFrame(check);
        const timer = setTimeout(finish, 180);
        function finish() {
          clearTimeout(timer);
          cancelAnimationFrame(frame);
          resolve();
        }
        function check() {
          if (current !== selection || spring !== closingSpring()) return finish();
          frame = requestAnimationFrame(check);
        }
      });
    }

    const fetch = window.fetch;
    let latest = 0;
    window.fetch = async function (input, ...args) {
      const pending = fetch.call(this, input, ...args);
      const path = typeof input === 'string' ? input : input?.url || input?.href;
      if (!path || (!stateURL(path) && path !== '/api/state' && !path.startsWith('/api/state?'))) return pending;
      const detail = new URL(path, location.href).searchParams.has('detail');
      const current = selection;
      const request = detail ? 0 : ++latest;
      const response = await pending;
      if (!response.ok) return response;
      restore();
      response.json = async function () {
        const data = await read.call(this);
        if (detail) {
          const spring = closingSpring();
          if (spring && current === selection) await waitForLanding(spring, current);
          // Keep the same per-turn token counts as the embedded host after hydration.
          if (current === selection && data?.detail_only) accept(data);
        } else if (request === latest) accept(data);
        return data;
      };
      return response;
    };
  }

  function watchDeckSelection(list, side, options) {
    const deck = document.getElementById('multi-task-deck');
    const pages = document.getElementById('deck-pages');
    const picker = document.getElementById('task-picker');
    const scope = document.getElementById('side-scope');
    const search = document.getElementById('side-search');
    if (!deck || !list || !pages) return;
    let positions, page, lastJump;

    // The host selects synchronously and may replace the clicked label.
    // Use the original path on bubble, then let changePage own the request
    // epoch, the selected detail and the two independent page indices.
    function followClick(event) {
      const item = event.composedPath().find(node => node.matches?.('.side-item[data-row], .task-option[data-row]'));
      if (!item || item.disabled || deck.hidden) return;
      const row = item.dataset.row;
      if (list.querySelector('.mt-card.is-selected')?.dataset.row === row) return;
      const target = positions?.[row];
      const index = pages.querySelector('.agy-pager-index strong');
      const current = index ? Number(index.textContent) - 1 : page;
      if (!Number.isSafeInteger(target) || target < 0 || target === current) return;
      const step = document.createElement('button');
      step.type = 'button';
      step.hidden = true;
      step.className = 'history-more';
      Object.assign(step.dataset, { deck: '1', page: String(target), action: '' });
      pages.append(step);
      try { step.click(); } finally { step.remove(); }
    }
    side?.addEventListener('click', followClick);
    options.addEventListener('click', followClick);

    function locateSelection() {
      if (deck.hidden || deck.classList.contains('is-deck-expanded') || list.querySelector('.mt-card.is-selected')) {
        lastJump = null;
        return;
      }
      if (deck.hasAttribute('data-agy-deck-motion')) return;
      // In unfiltered current-chat mode a deck jump also turns the history
      // page. Let the user finish browsing before restoring the compact card.
      if (scope?.value === 'current' && !search?.value.trim() && (sidebarVisible.matches || picker?.open)) return;
      const jump = pages.querySelector('button.history-more[data-deck="1"][data-action=""][data-agy-locate]');
      if (!jump || jump === lastJump || pages.querySelector('[data-action="retry"]')) return;
      lastJump = jump;
      jump.click();
    }
    const observer = new MutationObserver(locateSelection);
    observer.observe(deck, { attributeFilter: ['hidden', 'class', 'data-agy-deck-motion'] });
    observer.observe(pages, { childList: true });
    observer.observe(list, { childList: true });
    picker?.addEventListener('toggle', locateSelection);
    sidebarVisible.addEventListener('change', locateSelection);
    locateSelection();
    return data => {
      positions = data.deck_positions;
      page = data.deck_page;
    };
  }

  function elapsed(seconds, en) {
    if (seconds < 60) return seconds + (en ? 's' : '秒');
    const minutes = Math.floor(seconds / 60);
    const tail = String(seconds % 60).padStart(2, '0');
    return en ? minutes + 'm ' + tail + 's' : minutes + '分' + tail + '秒';
  }

  function installGlance() {
    const root = document.documentElement;
    const byId = id => document.getElementById(id);
    const pane = byId('chat-pane');
    const header = pane?.querySelector('.chat-header');
    const list = byId('multi-deck-list');
    const feed = byId('chat-feed');
    const more = byId('more-wrap');
    if (!header || !more || !list || !feed) return;
    const picker = byId('task-picker');
    const notices = byId('question-notices');
    const context = byId('codex-context');
    const pages = byId('deck-pages');
    const choice = byId('first-choice');
    const reopen = byId('reopen-choice');
    const tr = (zh, en) => root.lang.startsWith('en') ? en : zh;
    const text = node => node?.textContent.trim() || '';
    function write(node, value) {
      if (node.textContent !== value) node.textContent = value;
    }
    const make = (tag, id) => {
      const node = document.createElement(tag);
      if (tag === 'button') node.type = 'button';
      if (id) node.id = id;
      return node;
    };
    const brand = make('span', 'agy-glance-brand');
    header.prepend(brand);
    function setExecIcon(target, executor) {
      if (executor === 'dsh') {
        target.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><use href="#dsh-official"/></svg>';
      } else {
        const icon = byId('route-codex-icon')?.querySelector('svg')?.cloneNode(true);
        target.replaceChildren();
        if (icon) {
          icon.setAttribute('width', '14');
          icon.setAttribute('height', '14');
          target.append(icon);
        }
      }
    }
    function updateBrand(executor) {
      const name = executor === 'dsh' ? 'DSH' : 'Codex';
      if (brand.textContent === name && brand.firstElementChild) return;
      setExecIcon(brand, executor);
      brand.append(name);
    }
    const toggle = make('button', 'agy-glance-toggle');
    toggle.className = 'icon-btn';
    // Lucide square-arrow-up-right-exit / square-arrow-down-left-enter.
    toggle.innerHTML = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor"
      stroke-width="1.63" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <g><path d="M21 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h6"/><path d="m21 3-9 9"/><path d="M15 3h6v6"/></g>
      <g><path d="M11 7v6h6"/><path d="m20 4-9 9"/><path d="M21 8.67V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h10.33"/></g></svg>`;
    // Keep both utilities in one sticky box, leaving the quota in the scroll flow.
    more.prepend(toggle);
    const view = make('section', 'agy-glance');
    header.after(view);
    const arrow = lucideIcon(chevronRight, 13);
    view.innerHTML = `<p id="agy-glance-context" hidden></p>
      <article id="agy-glance-focus" aria-labelledby="agy-glance-title">
        <div class="ag-status-line">
          <span id="agy-glance-status" role="status"></span>
          <div class="ag-status-details">
            <span id="agy-glance-ctx" hidden>
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke-width="1.75" aria-hidden="true">
                <circle cx="8" cy="8" r="5.75"/>
                <circle cx="8" cy="8" r="5.75" transform="rotate(-90 8 8)" stroke-linecap="round"
                  stroke-dasharray="36.13" stroke-dashoffset="36.13"/>
              </svg>
              <span class="ag-ctx-label"></span><span class="ag-ctx-value"></span><span class="ag-ctx-tokens"></span>
            </span>
            <span id="agy-glance-time"></span>
          </div>
        </div>
        <h2 id="agy-glance-title"></h2><p id="agy-glance-summary"></p>
        <footer><span id="agy-glance-meta"></span><button type="button" id="agy-glance-action"><span></span>${arrow}</button></footer>
      </article>
      <button type="button" id="agy-glance-running" hidden><span></span>${arrow}</button>
      <section id="agy-glance-recent" hidden><h3></h3></section>`;
    const focus = byId('agy-glance-focus');
    const action = byId('agy-glance-action');
    const metaNode = byId('agy-glance-meta');
    const compactAction = matchMedia('(width < 400px)');
    compactAction.addEventListener('change', schedule);
    // Fit whole fields, including their leading dots, to the space left by the CTA.
    function fitMeta() {
      if (!glancing() || !metaNode.childElementCount) return;
      const fields = [...metaNode.children].slice(1);
      for (const field of fields) field.hidden = false;
      const edge = metaNode.getBoundingClientRect().right;
      const overflow = fields.findIndex(field => field.getBoundingClientRect().right > edge);
      if (overflow >= 0) {
        for (const field of fields.slice(overflow)) field.hidden = true;
      }
    }
    new ResizeObserver(fitMeta).observe(metaNode);
    document.fonts.ready.then(fitMeta);
    const runningLink = byId('agy-glance-running');
    const recent = byId('agy-glance-recent');
    const alert = byId('agy-glance-context');
    const statusLine = focus.querySelector('.ag-status-line');
    const statusPill = byId('agy-glance-status');
    const statusTime = byId('agy-glance-time');
    const ctx = byId('agy-glance-ctx');
    const ctxArc = ctx.querySelector('circle:last-child');
    const ctxLabel = ctx.querySelector('.ag-ctx-label');
    const ctxValue = ctx.querySelector('.ag-ctx-value');
    const ctxTokens = ctx.querySelector('.ag-ctx-tokens');
    const shell = pane.closest('.shell');
    const narrow = matchMedia('(width < 520px)');
    let manualFull = false, frame = 0, renderTimer = 0;
    let ready = false, rows = new Map(), keys, selected, historyTotal, currentAction;
    const questionRows = new Map();
    const readFailures = new Map();
    const glancing = () => root.dataset.agyMode === 'glance';
    const busy = () => document.querySelector('dialog[open], :popover-open, #task-picker[open]') ||
      document.activeElement?.matches('textarea, input:not([type="checkbox"], [type="radio"]), [contenteditable="true"]');
    function labels() {
      const title = glancing() ? tr('切换完整视图', 'Full view') : tr('切换速览视图', 'Glance view');
      toggle.title = title;
      toggle.setAttribute('aria-label', title);
      write(recent.firstElementChild, tr('最近任务', 'Recent tasks'));
    }
    function mode(force = false) {
      const wanted = narrow.matches && !manualFull;
      if (!force && wanted && !glancing() && busy()) return;
      if (shell && (wanted || !narrow.matches)) shell.scrollLeft = 0;
      const next = wanted ? 'glance' : 'full';
      if (root.dataset.agyMode === next) return;
      root.dataset.agyMode = next;
      labels();
      if (wanted) {
        cancelAnimationFrame(frame);
        render();
      }
    }
    narrow.addEventListener('change', () => {
      manualFull = false;
      mode();
    });
    const resume = () => { if (!glancing()) queueMicrotask(() => mode()); };
    document.addEventListener('focusout', resume);
    document.addEventListener('close', resume, true);
    document.addEventListener('toggle', e => {
      if (e.newState === 'closed' && e.target.matches('[popover], #task-picker, dialog')) resume();
    }, true);
    toggle.onclick = () => {
      if (glancing()) {
        remember(rows.get(activeKey()));
        return enter();
      }
      manualFull = false;
      mode(true);
    };
    function enter() {
      manualFull = true;
      mode(true);
      toggle.focus({ preventScroll: true });
    }
    runningLink.onclick = () => {
      enter();
      pages.querySelector('[data-action="running"]')?.click();
    };
    action.onclick = () => currentAction?.();
    function remember(row) {
      if (row?.status !== 'failed') return;
      readFailures.set(row.key, row.version);
      if (readFailures.size > 100) readFailures.delete(readFailures.keys().next().value);
    }
    document.addEventListener('click', e => {
      const item = e.target.closest?.('.mt-card, .side-item, .task-option');
      if (item) remember(rows.get(item.dataset.row));
    }, true);
    function openRow(row) {
      remember(row);
      enter();
      const match = el => el.dataset.row === row.key;
      const card = [...list.children].find(match);
      const option = [...byId('task-options').querySelectorAll('.task-option')].find(match);
      // Delegate page changes to the existing history synchronizer.
      if (!card?.classList.contains('is-selected')) {
        const target = option || card || [...notices.querySelectorAll('[data-target-question]')]
          .find(button => questionRows.get(button.dataset.targetQuestion) === row.key);
        target?.click();
      }
    }

    function contextInfo(source, compacting) {
      const { used, window: limit, compactions = 0 } = source || {};
      const measured = Number.isSafeInteger(used) && used >= 0 && Number.isSafeInteger(limit) && limit > 0;
      const percent = measured ? Math.min(100, 100 * used / limit) : null;
      return { used, limit, percent, compactions, compacting: compacting || !!source?.compacting };
    }

    // Keep only bounded display fields. Never keep a second copy of a log.
    function snapshot(data) {
      if (!Array.isArray(data.sessions)) return;
      if (!data.detail_only) {
        ready = true;
        keys = data.deck_keys?.map(k => JSON.stringify(k));
        questionRows.clear();
        for (const q of data.pending_questions || []) {
          const address = JSON.stringify([q.conversation_id, q.dispatch_id, q.question_id]);
          questionRows.set(address, JSON.stringify([q.executor || 'codex', q.conversation_id || '', q.session_id]));
        }
        selected = data.selected_key && JSON.stringify(data.selected_key);
        historyTotal = data.history_total ?? data.sessions.length;
        rows = new Map();
      }
      for (const s of data.sessions) {
        const t = s.turns?.at(-1);
        if (!t) continue;
        const key = JSON.stringify([s.executor || 'codex', s.conversation_id || '', s.session_id]);
        const prev = rows.get(key);
        if (data.detail_only && rows.size && !prev) continue;
        const stamp = Math.max(s.updated_ms || 0, t.last_event_ms || 0, t.started_ms || 0);
        const error = s.status === 'failed' && t.events?.findLast(e =>
          e.kind === 'command' && (e.phase === 'error' || e.exit_code > 0));
        const event = t.events?.at(-1);
        const modelName = t.model_display || t.model || s.model || '';
        const rawModel = /deepseek|dsh/i.test(modelName) ? '' : modelName;
        const rawEffort = t.effort || s.effort || '';
        const modelLabel = rawModel && rawEffort && !rawModel.toLowerCase().includes(rawEffort.toLowerCase())
          ? rawModel + ' · ' + rawEffort : (rawModel || rawEffort);
        rows.set(key, {
          key, stamp, status: s.status, executor: s.executor,
          turn: t.dispatch_id || t.turn_id,
          context: contextInfo(s.executor === 'dsh' ? t.dsh_context : t.codex_context,
            t.compact_action?.state === 'running'),
          inDeck: data.detail_only ? Boolean(prev?.inDeck) : Number.isInteger(data.deck_positions?.[key]),
          rounds: s.turn_count || s.turns.length,
          version: JSON.stringify([t.turn_id, t.dispatch_id, stamp, t.duration_s]),
          title: (s.display_title || s.first_prompt || t.prompt || '').slice(0, 250).split('\n', 1)[0],
          model: modelLabel || prev?.model || '',
          activity: (event?.text || event?.cmd || event?.changes?.[0]?.path || '').slice(0, 320),
          time: (s.updated_fmt || t.started_fmt || '').slice(11, 16),
          final: t.final_message?.trim().slice(0, 420), error: (error?.output || error?.cmd)?.slice(-300),
          files: t.files?.length, duration: t.duration_s, id: (t.dispatch_id || s.session_id).slice(-4)
        });
      }
      schedule();
    }

    function activeKey() {
      return list.querySelector('.is-selected')?.dataset.row ||
        document.querySelector('#side-list .side-item.active')?.dataset.row || selected;
    }
    function tasks() {
      const cards = new Map([...list.children].map(c => [c.dataset.row, c]));
      const active = activeKey();
      const order = new Set(cards.size ? cards.keys() : keys || (active ? [active] : []));
      // The history page can expose additional rows of this same chat. Only
      // include them if a real navigation target exists for the composite key.
      for (const item of byId('task-options').querySelectorAll('.task-option[data-row]')) {
        if (rows.get(item.dataset.row)?.inDeck) order.add(item.dataset.row);
      }
      const last = feed.lastElementChild;
      return [...order].map(key => {
        const card = cards.get(key);
        const row = rows.get(key);
        if (!row && !card) return;
        const here = active === key;
        const status = card?.dataset.status || row.status;
        const title = text(card?.querySelector('.mt-title')) || row?.title ||
          (here && text(byId('task-trigger')?.querySelector('.task-trigger-title'))) || tr('任务', 'Task');
        const clock = text(card?.querySelector('.live-timer')) ||
          (here && text(last?.querySelector('.turn-time'))) ||
          text(card?.querySelector('.mt-status')).replace(/^[^\d]+/, '') ||
          (row?.duration != null ? elapsed(Math.floor(row.duration), root.lang.startsWith('en')) : row?.time || '');
        const activity = text(card?.querySelector('.mt-activity')) ||
          (here && (text(last?.querySelector('.live-whisper')) ||
            text(last?.querySelector('.step:last-child :is(.step-text,.cmd-preview,.file-name)')))) || row?.activity;
        const result = here && text(last?.querySelector('.reply-card .rich-body p'));
        const tag = here && last?.querySelector('.speaker-line .model-tag');
        const speakerModel = tag && (tag.querySelector('.agy-run-effort')
          ? tag.title : runParts(text(tag))?.join(' · ') || text(tag));
        const model = row?.model || speakerModel || (here && text(byId('thread-meta').querySelector('.info span')));
        return { ...row, key, title, status, elapsed: clock, activity, result, here, model,
          executor: row?.executor || card?.dataset.executor,
          id: text(card?.querySelector('.mt-disambig')) || '#' + (row?.id || card.dataset.sid.slice(-4)) };
      }).filter(Boolean).sort((a, b) => b.stamp - a.stamp);
    }
    const statusCircle = symbol => lucideIcon('<circle cx="12" cy="12" r="10"/>' + symbol, 15, 1.85);
    const statusIcons = {
      running: statusCircle('<circle cx="12" cy="12" r="2" fill="currentColor"/>'),
      completed: statusCircle('<path d="m9 12 2 2 4-4"/>'),
      failed: statusCircle('<path d="m15 9-6 6"/><path d="m9 9 6 6"/>'),
      aborted: statusCircle('<rect x="9" y="9" width="6" height="6" rx="1"/>'),
      unverified: statusCircle('<circle cx="12" cy="12" r="1" fill="currentColor"/>')
    };
    const states = {
      running: ['运行中', 'Running'], completed: ['已完成', 'Completed'],
      failed: ['执行失败', 'Failed'], aborted: ['已中止', 'Stopped'],
      unverified: ['待核实', 'Unverified']
    };
    function writeMeta(node, meta, hasModel = false) {
      const parts = (Array.isArray(meta) ? meta : String(meta || '').split(/\s*·\s*/)).filter(Boolean);
      const value = parts.join(' · ');
      const showBox = Boolean(hasModel && parts.length);
      const key = (showBox ? '1:' : '0:') + value;
      if (node.dataset.key === key) return;
      node.dataset.key = key;
      node.replaceChildren(...parts.map((part, index) => {
        const item = make('span');
        if (showBox && index === 0) {
          item.className = 'ag-meta-model';
          item.innerHTML = modelBoxIcon;
          const name = make('span');
          name.className = 'ag-meta-model-name';
          name.textContent = part;
          item.append(name);
        } else {
          item.textContent = part;
        }
        return item;
      }));
      if (node === metaNode) {
        node.title = value;
        fitMeta();
      }
    }
    function show(kind, status, time, title, summary, meta, label, handler, hasModel = false) {
      focus.dataset.state = kind;
      write(statusPill, status);
      write(statusTime, time || '');
      const heading = byId('agy-glance-title');
      write(heading, title);
      heading.title = title;
      write(byId('agy-glance-summary'), summary || '');
      write(action.firstElementChild, label || '');
      action.hidden = !handler;
      currentAction = handler;
      writeMeta(metaNode, meta, hasModel);
    }
    function pending(items) {
      const choosing = choice.open || !reopen.hidden;
      const buttons = [...notices.querySelectorAll('[data-target-question]')];
      const forms = [...feed.querySelectorAll('form[data-question][data-open="true"]')];
      const ids = new Set([...buttons.map(b => b.dataset.targetQuestion), ...forms.map(f => f.dataset.question)]);
      const count = ids.size + Number(choosing);
      if (!count) return;
      const button = buttons[0], form = forms[0];
      const key = button && questionRows.get(button.dataset.targetQuestion);
      const row = button ? items.find(r => r.key === key) || rows.get(key) : items.find(r => r.here);
      const prompt = text(byId('choice-summary'));
      const question = text(button?.querySelector('small')) || text(form?.querySelector('legend'));
      const task = button && [...button.childNodes].find(n => n.nodeType === Node.TEXT_NODE)?.textContent.replace(/^[：:\s]+/, '');
      const title = choosing ? tr('确认 Codex 派单', 'Confirm Codex task') : task || row?.title || tr('待处理问题', 'Pending question');
      const confirm = choosing || form?.hasAttribute('data-native-approval');
      show('pending', confirm ? tr('待确认', 'Confirm') : tr('等待你回复', 'Awaiting reply'),
        count > 1 ? tr('共 ' + count + ' 项待处理', count + ' pending') : '', title,
        choosing ? prompt : question || tr('打开任务查看问题', 'Open the task to review the question'), '',
        choosing ? tr('查看派单', 'Review task') : tr('查看并回复', 'View and reply'), () => {
          enter();
          if (choosing) reopen.click();
          else if (button) button.click();
          else { form.focus({ preventScroll: true }); form.scrollIntoView({ block: 'center' }); }
        });
      if (count > 1) statusTime.dataset.count = count;
      return choosing ? '' : row?.key || '';
    }
    function present(items) {
      const waiting = pending(items);
      if (waiting !== undefined) return waiting;
      const offline = root.dataset.syncStatus === 'offline' && root.dataset.syncLabelKey !== '连接中';
      if (offline || !items.length) {
        const empty = ready && !offline;
        show('idle', offline ? tr('连接中断', 'Disconnected') : empty ? tr('空闲', 'Idle') : tr('正在同步…', 'Syncing…'),
          '', offline ? tr('正在尝试重新连接', 'Trying to reconnect') : empty ?
            tr('暂无运行中的任务', 'No tasks running') : tr('正在读取任务状态', 'Loading tasks'), '', '',
          tr('查看历史对话', 'View history'), empty && historyTotal ? () => { enter(); picker.open = true; } : null);
        return '';
      }
      const running = items.find(r => r.status === 'running' && r.here) || items.find(r => r.status === 'running');
      const latest = items[0];
      const failed = latest.status === 'failed' && readFailures.get(latest.key) !== latest.version;
      const row = running || (failed ? latest : items.find(r => r.status !== 'failed') || latest);
      const kind = row.status === 'failed' && !failed ? 'reviewed' : row.status;
      const state = states[kind] || states.unverified;
      const label = kind === 'reviewed' ? tr('失败 · 已查看', 'Failed · Seen') : tr(...state);
      const summary = running ? row.activity || tr('等待执行器返回活动', 'Waiting for activity') :
        row.result || row.final || row.error || row.activity || label;
      const facts = [
        row.model,
        !running && row.files && tr(row.files + ' 个文件', row.files + (row.files === 1 ? ' file' : ' files')),
        !running && row.rounds && tr(row.rounds + ' 轮', row.rounds + (row.rounds === 1 ? ' turn' : ' turns'))
      ].filter(Boolean).join(' · ');
      const changes = compactAction.matches ? tr('变更与日志', 'Changes') : tr('查看变更与日志', 'Changes and log');
      const cta = kind === 'failed' ? tr('查看原因', 'View reason') :
        ['completed', 'aborted'].includes(kind) ? changes : tr('查看日志', 'View log');
      show(kind, label, kind === 'running' ? row.elapsed : '', row.title, summary, facts, cta,
        () => openRow(row), Boolean(String(row.model || '').trim()));
      return row.key;
    }
    // A preview meter can still be showing while the host replaces the selected turn.
    function ownsContext(row) {
      if (context.hidden || context.inert || !context.dataset.turn) return false;
      return !row.turn || context.dataset.turn.startsWith('[' + JSON.stringify(row.turn) + ',');
    }
    function shortTokens(n) {
      if (n < 1000) return String(n);
      return (n < 100000 ? Math.round(n / 100) / 10 : Math.round(n / 1000)) + 'k';
    }

    // Measure the complete right-hand group, including the timer and its dot.
    // Leave at least 4px between it and the status pill at every width.
    function fitContext() {
      if (!glancing() || ctx.hidden) return;
      ctxLabel.hidden = ctx.dataset.tone === 'compacting';
      ctxTokens.hidden = !ctxTokens.textContent;
      ctxValue.hidden = false;
      const available = statusLine.getBoundingClientRect().width - statusPill.getBoundingClientRect().width - 4;
      const details = ctx.parentElement;
      // At the physical limit keep the ring and exact tooltip beside the clock.
      for (const field of [ctxLabel, ctxTokens, ctxValue]) {
        if (details.getBoundingClientRect().width <= available) break;
        field.hidden = true;
      }
    }
    const statusObserver = new ResizeObserver(fitContext);
    for (const node of [statusLine, statusPill, statusTime]) statusObserver.observe(node);
    document.fonts.ready.then(fitContext);

    function renderContext(row) {
      const usage = text(context.querySelector('strong'));
      const compacting = /压缩中|正在压缩|compacting/i.test(usage);
      const high = context.dataset.tone === 'high' || (usage.endsWith('%') && parseFloat(usage) >= 85);
      alert.hidden = !!row || context.hidden || !(compacting || high);
      if (!alert.hidden) {
        if (compacting) write(alert, usage);
        else {
          const prefix = tr('上下文已用 ', 'Context used ');
          if (alert.textContent !== prefix + usage) {
            const percent = make('strong');
            percent.textContent = usage;
            alert.replaceChildren(prefix, percent);
          }
        }
      }

      const info = row?.context;
      const live = row?.here && ownsContext(row);
      const busy = info?.compacting || (live && compacting);
      const meter = live && context.querySelector('meter:not([hidden])');
      const percent = meter ? meter.value : info?.percent;
      if (!info || (!busy && percent == null)) {
        if (!ctx.hidden) {
          ctx.hidden = true;
          ctx.removeAttribute('title');
          delete ctx.dataset.tone;
        }
        return;
      }

      const tone = busy ? 'compacting' : percent >= 85 ? 'high' : percent >= 70 ? 'warn' : 'normal';
      const value = busy ? tr('压缩中…', 'Compacting…') : Number(percent.toFixed(1)) + '%';
      const progress = busy ? 30 : percent > 0 ? Math.max(4, percent) : 0;
      if (ctx.hidden) ctx.hidden = false;
      if (ctx.dataset.tone !== tone) ctx.dataset.tone = tone;
      const offset = (36.13 * (1 - progress / 100)).toFixed(3);
      if (ctxArc.getAttribute('stroke-dashoffset') !== offset) {
        ctxArc.setAttribute('stroke-dashoffset', offset);
        ctxArc.style.opacity = progress ? '1' : '0';
      }
      write(ctxLabel, tr('上下文', 'Ctx'));
      write(ctxValue, value);

      let title = busy ? tr('正在压缩上下文…', 'Compacting context…') :
        tr('上下文已用 ', 'Context used ') + value;
      const measured = info.percent != null && (!meter || info.percent === percent);
      write(ctxTokens, !busy && measured ? '(' + shortTokens(info.used) + '/' + shortTokens(info.limit) + ')' : '');
      if (measured) {
        const counts = info.used.toLocaleString('en-US') + ' / ' + info.limit.toLocaleString('en-US') + ' tokens';
        title += tr('（' + counts + '）', ' (' + counts + ')');
      }
      if (info.compactions > 0) title += tr(' · 已压缩 ' + info.compactions + ' 次', ' · Compactions: ' + info.compactions);
      if (ctx.title !== title) {
        ctx.title = title;
        fitContext();
      }
    }
    function render() {
      clearTimeout(renderTimer);
      cancelAnimationFrame(frame);
      frame = renderTimer = 0;
      if (!glancing()) return;
      const items = tasks();
      const active = items.find(r => r.here);
      const route = root.dataset.route;
      updateBrand(route === 'neutral' || !route ? active?.executor : route);
      const key = present(items);
      focus.dataset.row = key;
      renderContext(items.find(row => row.key === key) || rows.get(key));
      const jump = pages.querySelector('button[data-action="running"]');
      runningLink.hidden = !jump || pages.hidden || jump.hidden || byId('multi-task-deck').hidden;
      if (!runningLink.hidden) {
        const n = (jump.title || text(jump)).match(/\d+/)?.[0];
        write(runningLink.firstElementChild, n ? tr('另有 ' + n + ' 笔任务运行中', n + ' running on other pages') : jump.title);
      }
      const others = items.length > 1 ? items.filter(r => r.key !== key).slice(0, 3) : [];
      recent.hidden = !others.length;
      while (recent.childElementCount > others.length + 1) recent.lastElementChild.remove();
      others.forEach((row, i) => {
        let button = recent.children[i + 1];
        if (!button) {
          button = make('button');
          button.innerHTML = `<span class="ag-recent-exec" aria-hidden="true"></span><span class="ag-recent-body">
            <span class="ag-recent-title"></span><span class="ag-recent-meta"></span>
          </span><span class="ag-recent-status" aria-hidden="true"></span>`;
          recent.append(button);
        }
        const state = states[row.status] || states.unverified;
        const iconKey = statusIcons[row.status] ? row.status : 'unverified';
        const execKey = row.executor === 'dsh' ? 'dsh' : 'codex';
        const suffix = items.some(r => r !== row && r.title === row.title) ? row.id : '';
        const title = [row.title, suffix].filter(Boolean).join(' ');
        const model = row.model || (execKey === 'dsh' ? 'DSH' : 'Codex');
        const label = [tr(...state), title, model].join(' · ');
        button.dataset.row = row.key;
        button.dataset.state = row.status;
        button.title = label;
        button.setAttribute('aria-label', label);
        if (button.dataset.executor !== execKey) {
          button.dataset.executor = execKey;
          setExecIcon(button.querySelector('.ag-recent-exec'), execKey);
        }
        if (button.dataset.icon !== iconKey) {
          button.dataset.icon = iconKey;
          button.querySelector('.ag-recent-status').innerHTML = statusIcons[iconKey];
        }
        write(button.querySelector('.ag-recent-title'), title);
        writeMeta(button.querySelector('.ag-recent-meta'), model);
        button.onclick = () => openRow(row);
      });
    }
    function schedule() {
      if (!glancing() || frame) return;
      frame = requestAnimationFrame(render);
      // A freshly restored iframe can receive state before its first paint.
      renderTimer = setTimeout(render, 120);
    }
    const observer = new MutationObserver(schedule);
    for (const node of [list, pages, notices, context, feed, byId('thread-meta'), byId('task-trigger'), byId('choice-summary')]) {
      observer.observe(node, { subtree: true, childList: true, characterData: true,
        attributeFilter: ['hidden', 'data-status', 'aria-pressed', 'data-tone', 'data-open', 'data-turn', 'inert'] });
    }
    observer.observe(choice, { attributeFilter: ['open'] });
    observer.observe(reopen, { attributeFilter: ['hidden'] });
    observer.observe(root, { attributeFilter: ['data-sync-status', 'data-sync-label-key', 'data-route'] });
    new MutationObserver(() => { labels(); schedule(); }).observe(root, { attributeFilter: ['lang'] });
    mode(true);
    return snapshot;
  }

  function watchHistoryStatus() {
    const options = document.getElementById('task-options');
    const side = document.getElementById('side-list');
    const deck = document.getElementById('multi-deck-list');
    if (!options || (!side && !deck)) return;
    const states = ['running', 'done', 'completed', 'failed', 'aborted', 'unverified'];

    let counts, activeProjects;
    const updateGlance = installGlance();
    document.addEventListener('agx-demo-ready', event => updateGlance?.(event.detail), { once: true });
    const updatePositions = watchDeckSelection(deck, side, options);
    watchHistorySnapshots(data => {
      if (!data) return;
      // Glance also receives restored tool results directly, before the next filtered poll.
      if (Array.isArray(data.sessions)) {
        data = {...data, sessions: data.sessions.filter(s => s?.executor !== 'dsh'
          && s?.direction !== 'ag_to_dsh' && !s?.turns?.some(t => t.executor === 'dsh')),
          deck_keys: data.deck_keys?.filter(key => key[0] !== 'dsh'),
          pending_questions: data.pending_questions?.filter(q => q.executor !== 'dsh')};
      }
      // Match the host's migration from a pending dispatch to a session id.
      for (const s of Array.isArray(data.sessions) ? data.sessions : []) {
        if (!Array.isArray(s?.dispatch_ids)) continue;
        const rowKey = id => JSON.stringify([s.executor || 'codex', s.conversation_id || '', id]);
        for (const id of s.dispatch_ids) {
          if (id !== s.session_id && renderedTasks.delete(rowKey(id))) renderedTasks.add(rowKey(s.session_id));
        }
      }
      if (typeof data.configured === 'string' && isCodexModelId(data.configured)) {
        resolvedCodexModel = data.configured.trim();
        syncModelChip();
      } else if (Array.isArray(data.models)) {
        const def = data.models.find(m => m?.isDefault)?.model || data.models.find(m => m?.isDefault)?.id || '';
        if (isCodexModelId(def)) {
          resolvedCodexModel = def.trim();
          syncModelChip();
        }
      }
      updateGlance?.(data);
      if (data.detail_only) {
        for (const row of Array.isArray(data.sessions) ? data.sessions : []) {
          const m = (row?.turns?.at?.(-1)?.model || row?.model || '').trim();
          if (row?.executor !== 'dsh' && isCodexModelId(m)) {
            resolvedCodexModel = m;
            break;
          }
        }
        syncModelChip();
        return;
      }
      if (data.deck_positions || data.supports_task_paging) updatePositions?.(data);
      if (!Array.isArray(data.sessions)) return;
      historyRows.clear();
      let latestModel = '';
      for (const row of data.sessions) {
        const turn = row?.turns?.at?.(-1);
        if (!row) continue;
        const executor = row.executor || 'codex';
        const key = JSON.stringify([executor, row.conversation_id || '', row.session_id]);
        const rowModel = (turn?.model || row.model || '').trim();
        if (executor !== 'dsh' && !latestModel && isCodexModelId(rowModel)) latestModel = rowModel;
        historyRows.set(key, {
          owner: row.display_owner ?? turn?.session_owner ?? row.conversation_id,
          executor, context: executor === 'dsh' ? turn?.dsh_context : turn?.codex_context,
          running: turn?.status === 'running' || turn?.worker_running,
          model: rowModel,
          rounds: row.turn_count ?? row.turns?.length, tokens: turn?.tokens?.total, total: row.tokens_used
        });
      }
      if (latestModel) resolvedCodexModel = latestModel;
      syncModelChip();
      if (!data.history_project_counts) return;
      counts = data.history_project_counts;
      activeProjects = new Set(Array.isArray(data.history_project_running) ? data.history_project_running : []);
      // The host can reuse both menus when only an off-page task changed.
      sync();
      observer.takeRecords();
    });

    function syncGroups(root, selector, running) {
      if (!root) return;
      const heads = root.querySelectorAll(selector);
      let fallback;
      if (!counts && heads.length === 1) {
        const pager = root.querySelector('.history-pager');
        const text = (pager?.querySelector('.agy-pager-total') || pager)?.textContent || '';
        fallback = text.match(/(?:历史共?|共|匹配)\s*(\d+)\s*笔/i)?.[1] ||
          text.match(/(\d+)\s+(?:in history|tasks?|matches|total)/i)?.[1];
      }
      for (const head of heads) {
        const key = head.parentElement.dataset.key.slice(5);
        const badge = head.querySelector(':scope > .proj-count');
        const total = counts?.[key] ?? fallback;
        if (badge && total != null && badge.textContent !== String(total)) badge.textContent = String(total);
        if (!counts && root === side && head.querySelector(':scope > .status-dot.running')) running.add(key);
        setDot(head, running.has(key) ? 'running' : null, badge);
      }
    }

    function setDot(parent, state, before = null) {
      let dot = parent.querySelector(':scope > .status-dot');
      if (!state) {
        dot?.remove();
        return;
      }
      if (!dot) dot = document.createElement('span');
      if (dot.getAttribute('aria-hidden') !== 'true') dot.setAttribute('aria-hidden', 'true');
      const name = 'status-dot ' + (state === 'completed' ? 'done' : state);
      if (dot.className !== name) dot.className = name;
      if (!dot.parentNode || (before && dot.nextElementSibling !== before)) parent.insertBefore(dot, before);
    }

    function sync() {
      // Match the full serialized row key. The sidebar includes local sessions
      // and takes precedence over the current conversation's deck.
      const rows = new Map();
      for (const card of deck?.querySelectorAll('.mt-card[data-row][data-status]') || []) {
        if (states.includes(card.dataset.status)) rows.set(card.dataset.row, card.dataset.status);
      }
      for (const item of side?.querySelectorAll('.side-item[data-row]') || []) {
        const dot = item.querySelector('.status-dot');
        const state = dot && states.find(value => dot.classList.contains(value));
        if (state) rows.set(item.dataset.row, state);
      }
      for (const option of options.querySelectorAll('.task-option[data-row]')) {
        setDot(option, rows.get(option.dataset.row));
      }

      const running = activeProjects || new Set();
      syncGroups(side, '.proj-group[data-key^="proj:"] > summary.proj-head', running);
      syncGroups(options, '.task-section[data-key^="proj:"] > summary.task-group', running);
    }

    // A host redraw can reuse a button but remove its trailing dot. Reconcile
    // once after both lists update, ignoring timer text and unchanged deck keys.
    const observer = new MutationObserver(records => {
      if (!records.some(m => {
        if (m.type === 'characterData') return m.target.parentElement?.matches('.proj-count, .agy-pager-total');
        if (m.type === 'childList') return !m.target.closest('.mt-card');
        return m.oldValue !== m.target.getAttribute(m.attributeName);
      })) return;
      sync();
      observer.takeRecords(); // Discard our own dot insertions and class changes.
    });
    const config = { subtree: true, childList: true, attributeOldValue: true };
    sync();
    for (const list of [side, options]) {
      if (list) observer.observe(list, { ...config, characterData: true, attributeFilter: ['class', 'data-row', 'data-key'] });
    }
    if (deck) observer.observe(deck, { ...config, attributeFilter: ['data-row', 'data-status'] });
  }

  function installSmartHistoryScope() {
    const scope = document.getElementById('side-scope') || document.getElementById('compact-scope');
    const sideList = document.getElementById('side-list');
    const refresh = document.getElementById('refresh-btn');
    if (!scope || !sideList) return;
    const prefKey = 'agy_monitor_history_scope_v1';
    let preference;
    try { preference = localStorage.getItem(prefKey); } catch { /* Opaque origin. */ }
    let restoreAll = preference === 'all';
    let fallbackTimer;
    let lastSwitch = -Infinity;
    const searches = [...document.querySelectorAll('#side-search, #picker-search')];
    const searching = () => searches.some(input => input.value.trim());
    const empty = () => sideList.querySelector('.empty-side') && !sideList.querySelector('.side-item');
    const canSwitch = () => preference !== 'current' && scope.value === 'current' &&
      !searching() && (restoreAll || empty());

    // The initial unbound result has no pager. A real zero count does, and
    // must immediately restore the host's empty copy. Keep its text nodes so
    // assistive technology hears the same loading state as sighted users.
    const startupEnd = 2200;
    const refreshDelays = [30, 350, 1000];
    let attempts = 0;
    const timers = new Set();
    const originals = new WeakMap();
    const isStub = () => performance.now() < startupEnd && !searching() &&
      empty() && !sideList.querySelector('.history-pager');

    function loadingCopy(loading) {
      const root = document.documentElement;
      const state = loading ? 'loading' : 'ready';
      if (!loading && root.dataset.agyHistory === state) return;
      if (root.dataset.agyHistory !== state) root.dataset.agyHistory = state;
      const label = /^en\b/i.test(root.lang) ? 'Loading history…' : '正在同步历史对话…';
      for (const el of document.querySelectorAll('#side-list .empty-side, #task-options .empty-side, .empty-chat .empty-title')) {
        const text = el.firstChild;
        if (text?.nodeType !== Node.TEXT_NODE) continue;
        if (loading && !originals.has(text)) originals.set(text, text.data);
        if (originals.has(text)) text.data = loading ? label : originals.get(text);
      }
    }

    function syncStartup() {
      const loading = isStub();
      loadingCopy(loading);
      if (!loading) {
        timers.forEach(clearTimeout);
        timers.clear();
        return;
      }
      if (timers.size || !refresh) return;
      for (const delay of refreshDelays.slice(attempts)) {
        const timer = setTimeout(() => {
          timers.delete(timer);
          if (!isStub() || !panelVisible()) return;
          attempts++;
          const spinning = refresh.classList.contains('spinning');
          refresh.click();
          if (!spinning) refresh.classList.remove('spinning');
        }, delay);
        timers.add(timer);
      }
    }

    function reconcile() {
      syncStartup();
      if (!canSwitch()) {
        clearTimeout(fallbackTimer);
        fallbackTimer = undefined;
        return;
      }
      if (fallbackTimer !== undefined) return;
      // A late tool result can reset both native buttons without changing
      // the list at all. Debounce each such reset, never latch the first one.
      const delay = Math.max(restoreAll ? 150 : 450, lastSwitch + 800 - performance.now());
      fallbackTimer = setTimeout(() => {
        fallbackTimer = undefined;
        if (!canSwitch() || !panelVisible() || typeof scope.onchange !== 'function') return;
        restoreAll = false;
        lastSwitch = performance.now();
        scope.value = 'all';
        scope.onchange();
      }, delay);
    }

    document.addEventListener('click', event => {
      const choice = event.target.closest?.(
        '.agy-scope-seg [data-scope], [data-history-scope] + .picker-options [role="option"]'
      );
      const value = choice?.dataset.scope || choice?.dataset.value;
      if (value !== 'current' && value !== 'all') return;
      preference = value;
      restoreAll = false;
      clearTimeout(fallbackTimer);
      fallbackTimer = undefined;
      try { localStorage.setItem(prefKey, value); } catch { /* Optional storage. */ }
    }, true);

    const observer = new MutationObserver(reconcile);
    observer.observe(sideList, { childList: true });
    observer.observe(scope, { attributeFilter: ['value'], childList: true, subtree: true });
    const startup = new MutationObserver(syncStartup);
    for (const el of document.querySelectorAll('#chat-feed, #task-options')) {
      startup.observe(el, { childList: true });
    }
    startup.observe(document.documentElement, { attributeFilter: ['lang'] });
    setTimeout(() => {
      startup.disconnect();
      timers.forEach(clearTimeout);
      timers.clear();
      loadingCopy(false);
    }, Math.max(0, startupEnd - performance.now()));
    for (const input of searches) input.addEventListener('input', reconcile);
    document.addEventListener('visibilitychange', reconcile);
    window.addEventListener('pageshow', reconcile);
    reconcile();
  }

  // A history preview can replace a running card and return before the host
  // ticks its clocks and meters. Fill only those gaps, before the next paint.
  function watchLiveIndicators(feed) {
    const selector = '#multi-deck-list .mt-status.st-done, .live-timer[data-start], .quiet-time[data-since], ' +
      '.turn-progress.is-waiting .turn-fill[data-meter-key]';
    const recent = new Map();
    const remember = (key, value) => {
      recent.delete(key);
      recent.set(key, value);
      if (recent.size > 512) recent.delete(recent.keys().next().value);
    };

    function sync(nodes) {
      if (!nodes.size) return;
      const root = document.documentElement;
      const en = /^en/i.test(root.lang);
      const frozen = root.classList.contains('clocks-frozen');
      const now = frozen ? null : Date.now();
      for (const el of nodes) {
        if (el.classList.contains('st-done')) {
          const match = /^(✓ (?:已完成|Completed))\s+((?:\d+分)?\d+秒|(?:\d+m\s+)?\d+s)$/.exec(el.textContent.trim());
          if (match) {
            el.title = (match[1] === '✓ Completed' ? 'Last turn: ' : '最近一轮耗时 ') + match[2];
            el.textContent = match[1];
          }
          continue;
        }
        if (el.classList.contains('turn-fill')) {
          if (!el.dataset.meterKey) continue;
          const key = 'width:' + el.dataset.meterKey;
          if (el.style.width) remember(key, el.style.width);
          else if (el.isConnected && recent.has(key)) el.style.width = recent.get(key);
          continue;
        }
        const quiet = el.classList.contains('quiet-time');
        const stamp = quiet ? el.dataset.since : el.dataset.start;
        if (!stamp || !Number.isFinite(Number(stamp))) continue;
        const first = el.dataset.first === 'true';
        const key = [en, quiet ? (first ? 'waiting' : 'update') : 'timer', stamp].join(':');
        let text = el.textContent;
        if (!text && el.isConnected) {
          if (frozen) text = recent.get(key);
          else {
            const seconds = Math.max(0, Math.floor((now - Number(stamp)) / 1000));
            if (quiet && seconds < 15) continue;
            text = elapsed(seconds, en);
            if (quiet) {
              const prefix = en ? (first ? ', Waiting for ' : ', Last update ')
                : (first ? '，已等待 ' : '，距上次更新 ');
              text = prefix + text;
            }
          }
          if (text) el.textContent = text;
        }
        if (text) remember(key, text);
      }
    }

    const observer = new MutationObserver(records => {
      const changed = new Set();
      for (const record of records) {
        const el = record.type === 'characterData' ? record.target.parentElement : record.target;
        if (el?.matches(selector)) changed.add(el);
        for (const node of record.addedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          if (node.matches(selector)) changed.add(node);
          if (node.childElementCount) node.querySelectorAll(selector).forEach(child => changed.add(child));
        }
      }
      sync(changed);
      observer.takeRecords(); // Our text and width repairs are already cached.
    });
    for (const root of [document.getElementById('multi-deck-list'), feed]) {
      if (!root) continue;
      sync(new Set(root.querySelectorAll(selector)));
      observer.observe(root, {
        childList: true, subtree: true, characterData: true,
        attributeFilter: ['style', 'data-start', 'data-since', 'data-meter-key']
      });
    }
  }

  function watchContextStability() {
    const ctx = document.getElementById('codex-context');
    const notice = document.getElementById('route-notice');
    const chatFeed = document.getElementById('chat-feed');
    const chatScroll = document.getElementById('chat-scroll');
    const route = document.getElementById('route-control');
    const meta = document.getElementById('thread-meta');
    const dock = document.getElementById('branch-dock');
    const deckList = document.getElementById('multi-deck-list');
    const deck = document.getElementById('multi-task-deck');
    const sideList = document.getElementById('side-list');
    if (!ctx) return;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const graceMs = 360;
    let feedFade;
    let contextFrame = 0;
    let contextHeight = 0;
    let showingContext = false;
    let holdUntil = 0;
    let releaseTimer = 0;
    let preview;
    let lastSessionKey = '';
    let userSwitchedSession = false;

    // Focusing a cropped row should not scroll a list out from under the pointer.
    for (const list of [deckList, sideList]) {
      list?.addEventListener('mousedown', event => {
        const card = event.target.closest?.('.mt-card, .side-item, .conversation-more');
        if (event.button !== 0 || !card || card.disabled) return;
        event.preventDefault();
        card.focus({ preventScroll: true });
      }, true);
    }

    // The host temporarily detaches rows above the focused button while
    // reconciling history. Blink can clamp scrollTop during that focusout,
    // even with preventScroll. Restore it after the rows return, before paint.
    if (sideList) {
      let top = sideList.scrollTop;
      const remember = () => { top = sideList.scrollTop; };
      sideList.addEventListener('scroll', remember, { passive: true });
      sideList.addEventListener('click', remember, true);
      new MutationObserver(() => {
        if (document.activeElement?.matches('#side-list .side-item') && sideList.scrollTop !== top) {
          sideList.scrollTop = top;
        }
      }).observe(sideList, { childList: true });
    }

    function activeSessionRow() {
      return document.querySelector('#side-list .side-item.active, #multi-task-deck .mt-card.is-selected, #task-options .task-option[aria-current="true"]');
    }

    function activeSessionKey() {
      const sel = activeSessionRow();
      if (sel) {
        return sel.dataset.row || sel.dataset.sid || sel.dataset.session || sel.dataset.key ||
          sel.dataset.dispatch || sel.textContent?.slice(0, 64) || '';
      }
      return document.querySelector('#thread-meta .thread-name')?.textContent?.trim() || '';
    }

    // In the overview a detail read replaces only the row. syncRouteUi()
    // runs once against the previous owner, then again after the owner poll.
    // Keep the existing controls painted but non-interactive across both reads.
    let routeHold;
    const routeObserver = new MutationObserver(() => {
      // Every data-route write is paired with fresh native hidden flags.
      // Respect real changes of executor, availability and conversation.
      const { target, visible } = routeHold;
      routeHold.unbound = false;
      // menu-detect is hidden exactly while unbound in the embedded app.
      // A late poll can reach the message listener but fail the host's epoch check.
      if (!route.hidden || hostConversation || !document.getElementById('menu-detect')?.hidden ||
          activeSessionKey() !== target || document.documentElement.dataset.route !== 'neutral') {
        releaseRoute();
        return;
      }
      routeHold.unbound = true;
      for (const node of visible) node.hidden = false;
    });

    function releaseRoute() {
      if (!routeHold) return;
      clearTimeout(routeHold.timer);
      routeObserver.disconnect();
      if (routeHold.unbound) {
        for (const node of routeHold.visible) node.hidden = true;
      }
      route.inert = false;
      routeHold = undefined;
    }

    function holdRoute(target, current, owner) {
      if (!routeHold) {
        if (!route || route.hidden || route.inert || hostConversation || !owner || owner === historyRows.get(current)?.owner ||
            document.documentElement.dataset.route !== 'codex') return;
        const visible = [route, ...route.querySelectorAll('#route-fast, #model-settings-btn, #workspace-btn')]
          .filter(node => !node.hidden);
        routeHold = { visible };
        route.inert = true;
        routeObserver.observe(document.documentElement, { attributeFilter: ['data-route'] });
      }
      // A second click can supersede either request.
      routeHold.target = target;
      clearTimeout(routeHold.timer);
      routeHold.timer = setTimeout(releaseRoute, 15000);
    }

    // Match the compact stats in render() without exposing the preview title
    // or carrying the previous row's counts into the newly selected task.
    function showPreviewStats(row) {
      if (!meta || !row || !Number.isInteger(row.rounds)) return;
      const en = /^en/i.test(document.documentElement.lang);
      const sub = document.createElement('div');
      sub.className = 'thread-sub';
      const info = document.createElement('span');
      info.className = 'info';
      const add = value => {
        const part = document.createElement('span');
        part.textContent = value;
        info.append(part);
      };
      add(row.rounds + (en ? ' rounds' : ' 轮'));
      const tokens = row.tokens ?? row.total;
      if (Number.isFinite(tokens) && (row.tokens != null || tokens > 0)) {
        const prefix = row.tokens != null ? '' : en ? 'Session total ' : '会话累计 ';
        add(prefix + (tokens >= 1000 ? (tokens / 1000).toFixed(1) + 'k' : tokens) + ' tokens');
      }
      sub.append(info);
      meta.replaceChildren(sub);
    }

    // Remember the last presented height before renderContext() changes hidden.
    // Only measure an incoming bar once. A reversal starts at its live height.
    new ResizeObserver(([entry]) => {
      if (!contextFrame) contextHeight = entry.borderBoxSize[0].blockSize;
    }).observe(ctx);

    function finishContext() {
      cancelAnimationFrame(contextFrame);
      contextFrame = 0;
      delete ctx.dataset.agyContextMotion;
      ctx.style.removeProperty('--agy-context-h');
      ctx.style.removeProperty('--agy-context-opacity');
    }

    // The host deliberately calls renderContext() without a turn on a
    // preview. Supply only the summary, leaving all actions to full detail.
    function showPreviewMeter({ context, executor, running }) {
      if (!ctx.hidden) return;
      const { used, window: limit, compactions = 0 } = context || {};
      const compacting = context?.compacting && running;
      const measured = !compacting && Number.isSafeInteger(used) && used >= 0 &&
        Number.isSafeInteger(limit) && limit > 0;
      const tokens = executor === 'dsh' && typeof used === 'number';
      // Missing preview usage is inconclusive. Keep only a neutral summary
      // until detail confirms whether the bar should actually collapse.
      const unknown = !measured && !tokens && !compactions && !compacting;
      if (unknown && !contextHeight) return;
      const percent = measured ? Math.min(100, used * 100 / limit) : 0;
      const en = /^en/i.test(document.documentElement.lang);
      const tone = percent >= 85 ? 'high' : percent >= 70 ? 'warn' : 'normal';
      ctx.dataset.tone = tone;
      ctx.querySelector('.ctx-label').textContent = en ? 'Context' : '上下文';
      ctx.querySelector('strong').textContent = unknown ? '…' : compacting ? (en ? 'Compacting…' : '正在压缩…') :
        measured ? Number(percent.toFixed(1)) + '%' : tokens ? used.toLocaleString() + ' tokens' :
        (en ? 'Compacted' : '已压缩');
      const meter = ctx.querySelector('meter');
      meter.hidden = !measured;
      meter.value = percent;
      ctx.querySelector('.ctx-hint').textContent = tone === 'high' ? (en ? 'Consider compacting' : '建议压缩') :
        tone === 'warn' ? (en ? 'Running low' : '留意余量') :
        measured && compactions ? (en ? 'Compacted ×' + compactions : '已压缩 ' + compactions + ' 次') : '';
      ctx.inert = true;
      ctx.hidden = false;
    }

    function moveContext() {
      const visible = !ctx.hidden || ctx.dataset.agyHold === '1';
      if (contextFrame && visible === showingContext) return;
      const from = contextHeight;
      const fromOpacity = Number(ctx.style.getPropertyValue('--agy-context-opacity') || (from ? 1 : 0));
      if (contextFrame) finishContext();
      const to = visible ? ctx.getBoundingClientRect().height : 0;
      if (reduced.matches || !panelVisible() || Math.abs(to - from) < 0.1) {
        contextHeight = to;
        return;
      }
      showingContext = visible;
      ctx.dataset.agyContextMotion = visible ? 'enter' : 'exit';
      let last = document.timeline.currentTime ?? performance.now();
      let elapsed = 0;
      const duration = Math.min(230, 120 + Math.abs(to - from));
      function tick(now) {
        elapsed += Math.max(0, Math.min(22, now - last));
        last = now;
        const t = Math.min(1, elapsed / duration);
        const progress = t * t * (3 - 2 * t);
        contextHeight = from + (to - from) * progress;
        if (t === 1 || reduced.matches || !panelVisible()) {
          contextHeight = to;
          finishContext();
          return;
        }
        ctx.style.setProperty('--agy-context-h', contextHeight + 'px');
        const opacity = fromOpacity + ((visible ? 1 : 0) - fromOpacity) * progress;
        ctx.style.setProperty('--agy-context-opacity', String(opacity));
        contextFrame = requestAnimationFrame(tick);
      }
      tick(last);
    }

    // Keep just the rounds intersecting the panel. Store references until
    // the host actually requests detail, so a cached switch never clones a log.
    function visibleRounds(feedTop) {
      if (!chatScroll || !chatFeed.firstElementChild) return [];
      const bottom = chatScroll.getBoundingClientRect().bottom;
      const rows = [];
      for (const row of chatFeed.children) {
        const rect = row.getBoundingClientRect();
        if (rect.top >= bottom) break;
        if (rect.bottom > 0 && row.matches('.round-pair')) rows.push({ row, top: rect.top - feedTop });
      }
      return rows;
    }

    function showStill(pending) {
      if (!pending.rows.length) return;
      const still = document.createElement('div');
      still.className = 'agy-feed-still';
      still.inert = true;
      still.setAttribute('aria-hidden', 'true');
      still.style.width = pending.width + 'px';
      still.style.height = pending.height + 'px';
      for (const { row, top } of pending.rows) {
        const copy = row.cloneNode(true);
        // No live forms, duplicate IDs or keys for the host's global scans.
        copy.querySelectorAll('details:not([open]) > :not(summary), form, [popover], iframe').forEach(el => el.remove());
        for (const el of copy.querySelectorAll('[id], [data-key], [data-meter-key], [data-editor], [autofocus]')) {
          for (const name of ['id', 'data-key', 'data-meter-key', 'data-editor', 'autofocus']) el.removeAttribute(name);
        }
        copy.style.top = top + 'px';
        still.append(copy);
      }
      pending.rows = [];
      pending.still = still;
      chatScroll.append(still);
      if (!reduced.matches) still.animate([{ opacity: 1 }, { opacity: 0.8 }], { duration: graceMs, fill: 'forwards' });
    }

    function fadeFeed(from) {
      feedFade?.cancel();
      if (!reduced.matches) feedFade = chatFeed.animate([{ opacity: from }, { opacity: 1 }],
        { duration: 90, easing: 'ease-out' });
    }

    function endGrace(pending, slow = false) {
      clearTimeout(pending.graceTimer);
      delete chatFeed.dataset.agyLoadingGrace;
      const still = pending.still;
      if (slow && still && !reduced.matches) {
        still.animate([{ opacity: 0.8 }, { opacity: 0 }], { duration: 80, fill: 'forwards' })
          .onfinish = () => still.remove();
      } else {
        still?.remove();
        pending.still = null;
      }
    }

    function loadingDetail() {
      return !chatFeed.firstElementChild &&
        /^(?:正在加载执行记录|Loading(?: execution log)?)(?:…|\.\.\.)$/.test(chatFeed.textContent.trim());
    }

    function startGrace(pending) {
      clearTimeout(pending.graceTimer);
      chatFeed.dataset.agyLoadingGrace = '1';
      showStill(pending);
      function finishGrace() {
        if (preview !== pending || !loadingDetail()) return;
        // A slow detail can outlast the grace period. Don't expose the
        // loading label during the last few frames of a closing deck.
        if (deck?.dataset.agyDeckMotion === 'moving' && !deck.classList.contains('is-deck-expanded')) {
          pending.graceTimer = setTimeout(finishGrace, 80);
          return;
        }
        endGrace(pending, true);
        fadeFeed(0);
      }
      pending.graceTimer = setTimeout(finishGrace, Math.max(0, graceMs - (performance.now() - pending.started)));
    }

    function release() {
      clearTimeout(releaseTimer);
      releaseTimer = 0;
      if (preview?.active) {
        if (ctx.inert) {
          ctx.inert = false;
          if (!ctx.dataset.turn) ctx.hidden = true;
        }
        endGrace(preview);
        for (const { node, previous } of preview.boxes) node.style.minHeight = previous;
        chatFeed.style.removeProperty('--agy-preview-scroll');
        if (dock) delete dock.dataset.agyHold;
      }
      preview = undefined;
      const held = ctx.hidden && ctx.dataset.agyHold === '1';
      delete ctx.dataset.agyHold;
      if (held && deck?.hasAttribute('data-agy-deck-motion')) moveContext();
    }

    function armHold(ms = 2600) {
      if (preview) return;
      userSwitchedSession = false;
      holdUntil = Math.max(holdUntil, Date.now() + ms);
    }

    function beginPreview(item) {
      const target = item.dataset.row || item.dataset.sid;
      const current = activeSessionKey();
      if (target && target === current) return;
      const row = historyRows.get(target);
      holdRoute(target, current, row?.owner);
      if (!contextFrame) contextHeight = ctx.getBoundingClientRect().height;
      userSwitchedSession = true;
      holdUntil = 0;
      feedFade?.cancel();
      if (!chatFeed) {
        release();
        return;
      }
      // Route-save holds must never reveal the previous session's meter.
      delete ctx.dataset.agyHold;
      // Reuse the original still if another card wins an in-flight request.
      if (!preview) {
        const box = chatFeed.getBoundingClientRect();
        preview = {
          active: false,
          open: !ctx.hidden && ctx.open,
          started: performance.now(),
          rows: visibleRounds(box.top), width: box.width, height: box.height,
          scroll: chatScroll?.scrollTop || 0,
          boxes: [chatFeed, ctx.open && ctx, dock].filter(Boolean).map(node => ({
            node, height: node === chatFeed ? box.height : node.getBoundingClientRect().height, previous: node.style.minHeight
          })).filter(box => box.height > 0)
        };
      } else if (preview.active && chatFeed.dataset.agyLoadingGrace) {
        preview.started = performance.now();
        startGrace(preview);
      }
      preview.row = row;
      preview.statsReady = false;
      clearTimeout(releaseTimer);
      // Normal completion releases on the feed mutation below. Only abandon a
      // stalled preview at the host's detail-request timeout, never mid-load.
      releaseTimer = setTimeout(release, 15000);
      // A cached or already selected session may not mutate the feed at all.
      requestAnimationFrame(() => { if (preview && !preview.active) reconcile(); });
    }

    function inSyncWindow() {
      if (userSwitchedSession) return false;
      if (Date.now() < holdUntil) return true;
      return Boolean(notice && (!notice.hidden || notice.dataset.agyHold === '1'));
    }

    function sync() {
      if (preview) {
        if (loadingDetail()) {
          if (!preview.statsReady) {
            showPreviewStats(preview.row);
            preview.statsReady = true;
          }
          showPreviewMeter(preview.row || {});
          if (!preview.active) {
            preview.active = true;
            startGrace(preview);
            // The deck's ResizeObserver also counts the space freed by the hidden dock.
            for (const { node, height } of preview.boxes) {
              node.style.minHeight = height + 'px';
              if (node === dock) dock.dataset.agyHold = '1';
            }
            if (preview.scroll > 0) {
              chatFeed.style.setProperty('--agy-preview-scroll', preview.scroll + 'px');
              // A list reflow may have clamped the empty feed to its top.
              chatScroll.scrollTop = preview.scroll;
            }
          }
          return;
        }
        // Only reopen after the host has replaced the previous controls.
        if (preview.open && !ctx.hidden && !ctx.open) ctx.open = true;
        if (preview.active && chatFeed.firstElementChild) fadeFeed(0.8);
        // A completed session without a meter must not inherit a route-save hold.
        if (ctx.hidden) {
          release();
          return;
        }
      }
      if (!ctx.hidden) {
        release();
        userSwitchedSession = false;
        lastSessionKey = activeSessionKey();
        return;
      }
      const curKey = activeSessionKey();
      const switched = Boolean(lastSessionKey && curKey && curKey !== lastSessionKey);
      const isEmpty = Boolean(document.querySelector('#chat-feed .empty-chat'));
      const hasMeter = Boolean(ctx.querySelector('.ctx-pct, strong')?.textContent?.trim());
      if (!inSyncWindow() || switched || isEmpty || !hasMeter) {
        release();
        return;
      }
      ctx.dataset.agyHold = '1';
      clearTimeout(releaseTimer);
      const wait = Math.min(2600, Math.max(320, holdUntil - Date.now()));
      releaseTimer = setTimeout(release, wait);
    }

    document.addEventListener('click', e => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (target.closest('[data-fast], [data-reset-speed], [data-route-pick], #model-confirm, #workspace-dialog [data-chat-ws]')) {
        if (!ctx.hidden) lastSessionKey = activeSessionKey();
        armHold(2600);
        return;
      }
      const item = target.closest('.side-item, .mt-card, .task-option');
      if (item) beginPreview(item);
    }, true);

    if (notice) {
      new MutationObserver(() => {
        if (!notice.hidden || notice.dataset.agyHold === '1') {
          if (!ctx.hidden) lastSessionKey = activeSessionKey();
          armHold(2000);
        }
      }).observe(notice, { attributes: true, attributeFilter: ['hidden', 'data-agy-hold'] });
    }
    function reconcile() {
      const moving = preview || contextFrame || deck?.hasAttribute('data-agy-deck-motion');
      sync();
      if (moving) moveContext();
    }
    // The host restores saved offsets itself, but leaves the old offset in
    // place on first visit. Ignore loading text and empty states. Never use
    // a mutable title or a turn id as the identity of a streaming session.
    function startNewTaskAtTop() {
      if (!chatScroll || !chatFeed?.firstElementChild?.matches('.round-pair')) return;
      const key = activeSessionRow()?.dataset.row;
      if (!key || renderedTasks.has(key)) return;
      renderedTasks.add(key);
      chatScroll.scrollTop = 0;
    }
    const observer = new MutationObserver(records => {
      if (preview || records.some(record => record.target === ctx &&
          record.oldValue !== ctx.getAttribute('hidden'))) reconcile();
      if (records.some(record => record.target === chatFeed)) startNewTaskAtTop();
    });
    observer.observe(ctx, { attributeFilter: ['hidden'], attributeOldValue: true });
    if (chatFeed) observer.observe(chatFeed, { childList: true });
    sync();
    startNewTaskAtTop();
  }

  function stabilizeQuotaAnchor() {
    const button = document.getElementById('codex-quota-btn');
    const card = document.getElementById('codex-quota-card');
    if (!button || !card) return;

    // A refresh or resize can run the host positioner during the press spring.
    const observer = new MutationObserver(() => {
      if (getComputedStyle(button).scale !== 'none') place();
    });

    function place() {
      const rect = button.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      // Center scaling preserves the midpoint. offsetWidth rounds fractional
      // border boxes, so keep Blink's layout precision through the rebound.
      const style = getComputedStyle(button);
      const width = parseFloat(style.width) || button.offsetWidth;
      const height = parseFloat(style.height) || button.offsetHeight;
      const snap = px => Math.round(px * 64) / 64;
      const right = snap(cx + width / 2);
      const top = snap(cy - height / 2);
      const bottom = snap(cy + height / 2);

      // Mirror the host's gap, edge clamp and short-viewport flip.
      const { clientWidth, clientHeight } = document.documentElement;
      const gap = 7, edge = 8;
      const below = clientHeight - bottom - gap - edge;
      const above = top - gap - edge;
      const full = card.scrollHeight + card.offsetHeight - card.clientHeight;
      const room = Math.max(above, below) >= 96;
      const flip = room && full > below && above > below;
      const y = room ? Math.max(edge, flip ? top - gap - full : bottom + gap) : edge;
      const maxHeight = flip ? above : clientHeight - y - edge;
      card.style.setProperty('--quota-right', (clientWidth - right) + 'px');
      card.style.setProperty('--quota-top', y + 'px');
      card.style.setProperty('--quota-max-height', Math.max(0, maxHeight) + 'px');
      observer.takeRecords();
    }

    // Seed the toolbar anchor even in an iframe that suppresses autofocus.
    // Once visible, use the full card height for flips. The host's toggle
    // callback can run one frame later and measure the still-pressed button.
    card.addEventListener('beforetoggle', event => {
      observer.disconnect();
      if (event.newState !== 'open') return;
      place();
      observer.observe(card, { attributeFilter: ['style'] });
    });
    card.addEventListener('focusin', place);
    button.closest('.shell')?.addEventListener('scroll', () => {
      if (card.matches(':popover-open')) place();
    }, { passive: true });
    card.addEventListener('toggle', () => {
      if (card.matches(':popover-open')) place();
    });
  }

  function installAppearance() {
    const root = document.documentElement;
    const pane = document.getElementById('chat-pane');
    const entry = document.querySelector('#more-menu [data-target="theme-btn"]');
    const themeButton = document.getElementById('theme-btn');
    const languageError = document.getElementById('language-error');
    if (!pane || !entry || !themeButton || !languageError) return;

    const themeKey = 'ag_agy_theme_mode';
    const fontKey = 'ag_agy_ui_font';
    const isTheme = value => value === 'dark' || value === 'light';
    const isFont = value => value === 'system' || value === 'google-sans' || value === 'pingfang-sc';
    const osDark = matchMedia('(prefers-color-scheme: dark)');
    let hostTheme, theme = 'system';
    let font = 'system';
    try {
      const savedFont = localStorage.getItem(fontKey);
      if (isFont(savedFont)) font = savedFont;
      const savedTheme = localStorage.getItem(themeKey);
      const stored = savedTheme ?? localStorage.getItem('ag_cx_theme');
      if (isTheme(stored)) theme = stored;
      if (theme !== savedTheme) localStorage.setItem(themeKey, theme);
      localStorage.removeItem('ag_cx_theme');
      if (font !== savedFont) localStorage.setItem(fontKey, font);
    } catch { /* Opaque panels can still use session preferences. */ }
    root.dataset.agyFont = font;

    function applyTheme() {
      const resolved = theme === 'system' ? hostTheme || (osDark.matches ? 'dark' : 'light') : theme;
      if (root.dataset.theme !== resolved) root.dataset.theme = resolved;
      if (root.style.colorScheme !== resolved) root.style.colorScheme = resolved;
    }
    // Native reconnects can still reapply a pin read before the extension ran.
    new MutationObserver(applyTheme).observe(root, { attributeFilter: ['data-theme', 'style'] });
    osDark.addEventListener('change', applyTheme);
    window.addEventListener('message', ({ source, data }) => {
      if (source !== window.parent) return;
      // A reconnect supplies a complete context. A partial change may omit theme.
      const context = data?.result?.hostContext;
      if (context) hostTheme = isTheme(context.theme) ? context.theme : undefined;
      else if (data?.method === 'ui/notifications/host-context-changed' && isTheme(data.params?.theme)) {
        hostTheme = data.params.theme;
      } else return;
      applyTheme();
    }, true);
    applyTheme();

    // Detach the theme text captured by bindShell, keeping the native menu
    // button and its close-and-forward behavior. Lucide palette and x.
    const palette = lucideIcon(`<path d="M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z"/>
      <circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/>
      <circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/>`, 14, 1.8);
    const x = lucideIcon('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>', 16, 2.1);
    const dialog = document.createElement('dialog');
    dialog.id = 'agy-appearance-dialog';
    dialog.className = 'choice';
    dialog.setAttribute('aria-labelledby', 'agy-appearance-title');
    dialog.innerHTML = `<div class="choice-head">
      <h2 id="agy-appearance-title" tabindex="-1" autofocus></h2>
      <button id="agy-appearance-close" type="button" class="icon-btn">${x}</button>
    </div>
    <p id="agy-appearance-error" class="choice-notice" role="alert" hidden></p>`;
    pane.append(dialog);
    const title = dialog.querySelector('h2');
    const close = dialog.querySelector('#agy-appearance-close');
    const error = dialog.querySelector('[role="alert"]');
    entry.innerHTML = palette + '<span></span>';
    entry.setAttribute('aria-haspopup', 'dialog');
    entry.setAttribute('aria-controls', dialog.id);

    const english = () => /^en\b/i.test(root.lang);
    const tr = (zh, en = zh) => english() ? en : zh;
    const fields = [
      { key: 'theme', label: ['主题模式', 'Theme'], value: () => theme,
        choices: [['system', '跟随系统', 'System'], ['light', '浅色', 'Light'], ['dark', '深色', 'Dark']] },
      { key: 'font', label: ['界面字体', 'UI font'], value: () => font,
        choices: [['system', '跟随系统', 'System'], ['google-sans', 'Google Sans'], ['pingfang-sc', 'PingFang SC']] },
      { key: 'language', label: ['语言', 'Language'], value: () => english() ? 'en' : 'zh-CN',
        choices: [['zh-CN', '简体中文'], ['en', 'English']] }
    ];
    for (const field of fields) {
      const id = 'agy-appearance-' + field.key;
      const row = document.createElement('div');
      row.className = 'agy-appearance-row';
      row.innerHTML = `<label for="${id}" id="${id}-label"></label>
        <button type="button" id="${id}" class="picker-trigger field-picker" aria-haspopup="listbox"
          aria-expanded="false" aria-controls="${id}-options" aria-labelledby="${id}-label ${id}-value"><span id="${id}-value"></span></button>
        <div id="${id}-options" class="picker-options" role="listbox" popover="manual" aria-labelledby="${id}-label" hidden></div>`;
      error.before(row);
      [field.caption, field.trigger, field.menu] = row.children;
      for (const [value] of field.choices) {
        const option = document.createElement('button');
        option.type = 'button';
        option.tabIndex = -1;
        option.dataset.value = value;
        if (field.key === 'language') option.lang = value;
        option.setAttribute('role', 'option');
        field.menu.append(option);
      }
    }

    function refresh() {
      entry.title = entry.ariaLabel = entry.lastElementChild.textContent = title.textContent = tr('外观', 'Appearance');
      close.title = close.ariaLabel = tr('关闭', 'Close');
      for (const { caption, label, trigger, menu, choices, value } of fields) {
        caption.textContent = tr(...label);
        trigger.value = value();
        choices.forEach(([key, zh, en], i) => {
          const option = menu.children[i];
          option.textContent = tr(zh, en);
          option.setAttribute('aria-selected', String(key === trigger.value));
          if (key === trigger.value) trigger.firstElementChild.textContent = option.textContent;
        });
      }
    }

    const languageTrigger = dialog.querySelector('#agy-appearance-language');
    function languageResult(message = '') {
      languageTrigger.removeAttribute('aria-busy');
      error.textContent = message;
      error.hidden = !message;
      refresh();
    }
    new MutationObserver(() => languageResult()).observe(root, { attributeFilter: ['lang'] });
    new MutationObserver(() => {
      if ((dialog.open || languageTrigger.hasAttribute('aria-busy')) && languageError.textContent) {
        languageResult(languageError.textContent);
      }
    }).observe(languageError, { childList: true, subtree: true, characterData: true });

    function select(field, next) {
      if (field.value() === next) return;
      if (field.key === 'language') {
        // Only the native save result changes lang. Keep the current selection
        // until that happens so a rejected request never displays a false locale.
        const option = document.querySelector('#language-dialog button[data-language="' + next + '"]');
        if (!option) return;
        error.hidden = true;
        languageTrigger.setAttribute('aria-busy', 'true');
        option.click();
        return;
      }
      if (field.key === 'theme') {
        theme = next;
        applyTheme();
      } else {
        font = next;
        root.dataset.agyFont = font;
      }
      try { localStorage.setItem(field.key === 'theme' ? themeKey : fontKey, next); } catch {}
      refresh();
    }

    bindAppearancePickers(dialog, fields, select);
    close.onclick = () => dialog.close();
    themeButton.addEventListener('click', event => {
      event.stopImmediatePropagation();
      if (dialog.open) return;
      error.hidden = true;
      dialog.showModal();
    }, true);
    refresh();
  }

  // The bundled picker functions are private. Mirror their top-layer geometry
  // and keep a single open list for the three appearance fields.
  function bindAppearancePickers(dialog, fields, select) {
    let active;
    function hide(restore = false) {
      if (!active) return;
      const { trigger, menu } = active;
      active = null;
      trigger.setAttribute('aria-expanded', 'false');
      if (menu.matches(':popover-open')) menu.hidePopover();
      menu.hidden = true;
      if (restore) trigger.focus({ preventScroll: true });
    }
    function position() {
      if (!active) return;
      const { trigger, menu } = active;
      const anchor = trigger.getBoundingClientRect();
      const bounds = dialog.getBoundingClientRect();
      if (anchor.bottom <= bounds.top || anchor.top >= bounds.bottom) return hide();
      const { clientWidth, clientHeight } = document.documentElement;
      const width = Math.min(clientWidth - 16, anchor.width);
      menu.style.width = width + 'px';
      menu.style.left = Math.max(8, Math.min(anchor.left, clientWidth - width - 8)) + 'px';
      const below = clientHeight - anchor.bottom - 14;
      const above = anchor.top - 14;
      const up = below < Math.min(270, menu.scrollHeight + 2) && above > below;
      menu.style.maxHeight = Math.max(0, Math.min(270, up ? above : below)) + 'px';
      menu.style.top = up ? 'auto' : anchor.bottom + 6 + 'px';
      menu.style.bottom = up ? clientHeight - anchor.top + 6 + 'px' : 'auto';
    }
    function show(field, key) {
      if (field.trigger.hasAttribute('aria-busy')) return;
      hide();
      active = field;
      const { trigger, menu } = field;
      trigger.setAttribute('aria-expanded', 'true');
      menu.hidden = false;
      menu.showPopover();
      position();
      const target = key === 'Home' ? menu.firstElementChild : key === 'End' ? menu.lastElementChild
        : menu.querySelector('[aria-selected="true"]');
      target.focus();
    }
    for (const field of fields) {
      const { trigger, menu } = field;
      trigger.onclick = () => active === field ? hide(true) : show(field);
      trigger.onkeydown = event => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        show(field, event.key);
      };
      menu.onclick = event => {
        const option = event.target.closest('[role="option"]');
        if (!option) return;
        hide(true);
        select(field, option.dataset.value);
      };
      menu.onkeydown = event => {
        const option = event.target;
        const next = { ArrowDown: option.nextElementSibling, ArrowUp: option.previousElementSibling,
          Home: menu.firstElementChild, End: menu.lastElementChild };
        if (event.key === 'Tab') return hide(true);
        if (!Object.hasOwn(next, event.key)) return;
        event.preventDefault();
        next[event.key]?.focus();
      };
    }
    function dismiss(event) {
      if (!active) return;
      event.preventDefault();
      event.stopPropagation();
      hide(true);
    }
    dialog.addEventListener('keydown', event => {
      if (event.key === 'Escape') dismiss(event);
    }, true);
    dialog.addEventListener('cancel', dismiss);
    dialog.addEventListener('beforetoggle', event => {
      if (event.newState === 'closed') hide();
    });
    dialog.addEventListener('close', () => hide());
    const outside = event => {
      if (active && !active.trigger.contains(event.target) && !active.menu.contains(event.target)) hide();
    };
    dialog.addEventListener('pointerdown', outside, true);
    dialog.addEventListener('focusin', outside);
    window.addEventListener('resize', position);
    dialog.addEventListener('scroll', position);
    // A delayed language error can resize and recenter the dialog under an open list.
    new ResizeObserver(position).observe(dialog);
  }

  function enhancePopups() {
    const picker = document.getElementById('task-picker');
    const effort = document.getElementById('effort-options');
    const conversation = document.getElementById('conversation-menu');
    const focus = button => button?.focus({ preventScroll: true });
    const opener = popup => document.querySelector(
      'button[aria-controls="' + CSS.escape(popup.id) + '"][aria-expanded="true"]'
    );
    const historyButton = () => document.querySelector('#multi-task-deck:not([hidden]) .agy-history-btn, #single-owner:not([hidden]) .agy-history-btn');
    const floating = '#conversation-menu:not([hidden]), #more-menu:not([hidden]), ' +
      '#codex-quota-card:popover-open, #effort-options:not([hidden]), .picker-options:not([hidden])';

    // Native light dismissal owns closing. Only restore focus when a click on
    // blank space lost it; never steal a click meant for another control.
    document.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      const popup = document.querySelector(floating);
      const outsideHistory = picker?.open && !picker.contains(event.target) &&
        !conversation?.contains(event.target) && !event.target.closest('.agy-history-btn');
      const trigger = outsideHistory ? historyButton() : popup && !popup.contains(event.target) && opener(popup);
      if (!trigger || trigger.contains(event.target)) return;
      requestAnimationFrame(() => {
        if (document.activeElement === document.body || document.activeElement === trigger.closest('dialog')) {
          focus(trigger);
        }
      });
    }, true);

    // A menu button can regain keyboard focus while its list is still open.
    document.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.key !== 'Escape') return;
      const popup = document.querySelector(floating);
      if (!popup || !event.target.matches('button[aria-expanded="true"]') || opener(popup) !== event.target) return;
      event.preventDefault();
      event.target.click();
      focus(event.target);
    });
    effort?.addEventListener('keydown', event => {
      const items = [...effort.querySelectorAll('button:enabled:not([hidden])')];
      const index = items.indexOf(document.activeElement);
      const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: items.length - 1 }[event.key];
      if (typeof next !== 'number' || !items.length) return;
      event.preventDefault();
      items[(next + items.length) % items.length].focus();
    });
    picker?.addEventListener('toggle', () => {
      if (!picker.open && conversation && !conversation.hidden) {
        const button = opener(conversation);
        if (picker.contains(button)) button.click();
      }
    });

    document.addEventListener('beforetoggle', event => {
      if (event.newState !== 'open') return;
      // showPopover fires before the host measures and clamps the menu.
      if (event.target.matches('.recipient-choice > .field-picker + .picker-options')) {
        event.target.previousElementSibling.dataset.pickerMinWidth = '280';
      }
      // Keep modal backdrop dismissal on the host's guarded cancel path.
      if (event.target.matches(
        '#agy-appearance-dialog, #model-settings, #defaults-dialog, #workspace-dialog, dialog.native-resume, #delete-dialog, #tools-dialog, #first-choice'
      )) event.target.setAttribute('closedby', 'any');
    }, true);

    // Tools opens inside a menu that disappears on the very same click.
    // The pending-choice dialog may also open without a focusable invoker.
    document.addEventListener('close', event => {
      const dialog = event.target;
      if (!dialog.matches?.('dialog') || dialog.open) return;
      if (document.activeElement !== document.body && !dialog.contains(document.activeElement)) return;
      if (dialog.id === 'first-choice') focus(document.getElementById('reopen-choice'));
      else if (dialog.matches('#agy-appearance-dialog, #tools-dialog, #defaults-dialog, #language-dialog, .native-resume')) {
        focus(document.getElementById('more-btn'));
      }
    }, true);
  }

  function installSidebarResizer() {
    const shell = document.querySelector('.shell');
    const sidebar = shell?.querySelector(':scope > .sidebar');
    if (!shell || !sidebar || shell.querySelector('.agy-sidebar-resizer')) return;

    const key = 'agy_monitor_sidebar_w_v1';
    const MIN_W = 264;
    const MAX_CAP = 480;
    const MIN_CHAT_W = 556;
    const getMaxW = () => Math.max(MIN_W, Math.min(MAX_CAP, Math.floor((shell.clientWidth || innerWidth) - MIN_CHAT_W)));
    const applyWidth = px => {
      if (!px || !(px > 0)) {
        shell.style.removeProperty('--agy-sidebar-w');
        return;
      }
      const clamped = Math.max(MIN_W, Math.min(getMaxW(), Math.round(px)));
      shell.style.setProperty('--agy-sidebar-w', `${clamped}px`);
    };

    try {
      const saved = Number(localStorage.getItem(key));
      if (saved > 0) {
        const migrated = Math.max(MIN_W, Math.round(saved));
        shell.style.setProperty('--agy-sidebar-w', `${migrated}px`);
        if (migrated !== saved) localStorage.setItem(key, String(migrated));
      }
    } catch { /* Optional storage. */ }

    const handle = document.createElement('div');
    handle.className = 'agy-sidebar-resizer';
    handle.tabIndex = 0;
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', 'vertical');
    handle.setAttribute('aria-valuemin', String(MIN_W));
    const label = () => {
      handle.title = /^en\b/i.test(document.documentElement.lang)
        ? 'Drag to resize sidebar (min 264px), double-click to reset'
        : '左右拖动调整侧栏宽度（最小 264px），双击恢复默认比例';
      handle.setAttribute('aria-label', handle.title);
    };
    label();
    new MutationObserver(label).observe(document.documentElement, { attributeFilter: ['lang'] });
    shell.append(handle);

    let pointerId = null;
    let startX = 0;
    let startW = 0;
    let currentW = 0;

    const syncLimitState = (rawW, maxW, dragging) => {
      const limit = rawW <= MIN_W ? 'min' : rawW >= maxW ? 'max' : '';
      handle.setAttribute('aria-valuenow', String(Math.max(MIN_W, Math.min(maxW, Math.round(rawW)))));
      handle.setAttribute('aria-valuemax', String(maxW));
      if (limit) handle.dataset.limit = limit;
      else delete handle.dataset.limit;
      if (dragging) document.documentElement.dataset.agySidebarDrag = limit || 'free';
    };

    const syncWidth = () => {
      if (pointerId !== null || !sidebar.clientWidth) return;
      syncLimitState(Math.round(sidebar.getBoundingClientRect().width), getMaxW(), false);
    };
    new ResizeObserver(syncWidth).observe(sidebar);
    window.addEventListener('resize', syncWidth);
    handle.addEventListener('pointerenter', syncWidth);
    handle.addEventListener('keydown', event => {
      const w = sidebar.getBoundingClientRect().width;
      const max = getMaxW();
      const next = { Home: MIN_W, End: max, ArrowLeft: w - 12, ArrowRight: w + 12 }[event.key];
      if (typeof next !== 'number') return;
      event.preventDefault();
      applyWidth(next);
      syncLimitState(next, max, false);
      try { localStorage.setItem(key, handle.getAttribute('aria-valuenow')); } catch {}
    });

    handle.addEventListener('pointerdown', e => {
      if (e.button !== 0 || pointerId !== null) return;
      e.preventDefault();
      pointerId = e.pointerId;
      startX = e.clientX;
      startW = Math.max(MIN_W, sidebar.getBoundingClientRect().width);
      currentW = startW;
      handle.classList.add('is-dragging');
      syncLimitState(startW, getMaxW(), true);
      handle.setPointerCapture(pointerId);
    });

    handle.addEventListener('pointermove', e => {
      if (e.pointerId !== pointerId) return;
      const maxW = getMaxW();
      const rawW = startW + (e.clientX - startX);
      currentW = Math.max(MIN_W, Math.min(maxW, rawW));
      syncLimitState(rawW, maxW, true);
      applyWidth(currentW);
    });

    const endDrag = e => {
      if (e.pointerId !== pointerId) return;
      pointerId = null;
      handle.classList.remove('is-dragging');
      delete document.documentElement.dataset.agySidebarDrag;
      if (getMaxW() !== MIN_W) syncLimitState(Math.round(currentW), getMaxW(), false);
      if (currentW >= MIN_W) {
        try { localStorage.setItem(key, String(Math.round(currentW))); } catch {}
      }
    };
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      handle.addEventListener(type, endDrag);
    }

    handle.addEventListener('dblclick', () => {
      applyWidth(0);
      syncLimitState(Math.round(sidebar.getBoundingClientRect().width), getMaxW(), false);
      try { localStorage.removeItem(key); } catch {}
    });
  }

  function collapseAutoOpenedCalls(feed) {
    if (!feed) return;
    const userOpenedCalls = new Set();

    feed.addEventListener('click', event => {
      if (event.defaultPrevented || (event.button && event.button !== 0)) return;
      const summary = event.target.closest?.('details.step-box[data-call] > summary');
      const details = summary?.parentElement;
      const key = details?.dataset?.key;
      if (!details || !key) return;
      if (!details.open) {
        if (userOpenedCalls.size >= 600) {
          userOpenedCalls.delete(userOpenedCalls.values().next().value);
        }
        userOpenedCalls.add(key);
      } else {
        userOpenedCalls.delete(key);
      }
    }, true);

    const collapseIfAuto = details => {
      const key = details.dataset?.key;
      if (!key || !userOpenedCalls.has(key)) details.open = false;
    };

    const scan = node => {
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (node.matches?.('details.step-box[data-call][open]')) collapseIfAuto(node);
      node.querySelectorAll?.('details.step-box[data-call][open]').forEach(collapseIfAuto);
    };

    new MutationObserver(records => {
      for (const record of records) {
        if (record.type === 'attributes') {
          const target = record.target;
          if (target.matches?.('details.step-box[data-call][open]')) collapseIfAuto(target);
        } else if (record.type === 'childList') {
          for (const node of record.addedNodes) scan(node);
        }
      }
    }).observe(feed, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });

    scan(feed);
  }

  const feed = document.getElementById('chat-feed');
  if (feed) {
    watchFeedContent(feed);
    collapseAutoOpenedCalls(feed);
  }
  installAppearance();
  installSidebarResizer();
  enhanceContextCounts();
  enhanceTaskInfo();
  watchNativeResumeEngine();
  stabilizeNativeResume();
  watchHistoryPagers();
  enhanceDeckResize();
  watchRouteNotice();
  watchReleaseToast();
  watchLiveIndicators(feed);
  watchContextStability();
  function enhancePersistentEffort() {
    const persistentOption = document.querySelector('#effort-options button[data-effort="persistent"]');
    if (persistentOption && !persistentOption.querySelector('.agy-inf-icon')) {
      const icon = document.createElement('span');
      icon.className = 'agy-inf-icon';
      icon.setAttribute('aria-hidden', 'true');
      persistentOption.prepend(icon);
    }

    const entryEffort = document.getElementById('model-entry-effort');
    const nextEffort = document.getElementById('next-effort');
    const effortValue = document.getElementById('effort-value');
    const choiceEffort = document.getElementById('choice-effort');
    const choiceLabel = document.getElementById('choice-effort-label');

    const toggleFlag = (el, on) => {
      if (!el) return;
      if (on) {
        if (el.dataset.agyPersistent !== '1') el.dataset.agyPersistent = '1';
      } else if (el.dataset.agyPersistent) {
        delete el.dataset.agyPersistent;
      }
    };

    const sync = () => {
      toggleFlag(entryEffort, entryEffort?.textContent?.trim().toLowerCase() === 'persistent');
      toggleFlag(nextEffort, effortValue?.textContent?.trim().toLowerCase() === 'persistent');
      toggleFlag(choiceEffort, /\bpersistent\s*$/i.test(choiceLabel?.textContent || ''));
    };

    sync();
    const observer = new MutationObserver(sync);
    for (const node of [entryEffort, effortValue, choiceLabel]) {
      if (node) observer.observe(node, { childList: true, characterData: true, subtree: true });
    }
  }

  function enhanceCliBadge() {
    const badge = document.getElementById('cli-badge');
    const ver = document.getElementById('cli-version');
    if (!badge || !ver) return;
    const sync = () => {
      const missing = /(?:未检测到|not detected|missing)/i.test(ver.textContent || '');
      if (missing) badge.dataset.agyMissing = '1';
      else delete badge.dataset.agyMissing;
    };
    sync();
    new MutationObserver(sync).observe(ver, { childList: true, characterData: true, subtree: true });
  }

  function enhanceWorkspaceMenuBadge() {
    const el = document.getElementById('menu-workspace-value');
    if (!el) return;
    const sync = () => {
      const txt = (el.textContent || '').trim();
      const kind = /worktree/i.test(txt) ? 'worktree'
        : /^(?:原地|in-place)$/i.test(txt) ? 'in-place' : 'auto';
      if (el.dataset.wsKind !== kind) el.dataset.wsKind = kind;
    };
    sync();
    new MutationObserver(sync).observe(el, { childList: true, characterData: true, subtree: true });
  }

  enhanceModelChip();
  enhanceCliBadge();
  enhanceWorkspaceMenuBadge();
  stabilizeModelSettings();
  enhancePersistentEffort();
  installSmartHistoryScope();
  enhanceNarrowHistorySwitcher();
  watchHistoryStatus();
  stabilizeQuotaAnchor();
  enhancePopups();
  cleanSessionLabels(document.getElementById('side-list'));
  cleanSessionLabels(document.getElementById('task-options'));
})();
