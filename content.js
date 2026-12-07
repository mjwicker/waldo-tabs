// content.js — Readability-powered content extraction for WaldoTabs
(function () {
  'use strict';

  window._waldoTabsExtract = async function (options = {}) {
    const { maxLength = 6000 } = options;
    if (typeof window.Readability !== 'undefined') {
      try {
        const article = new window.Readability(document.body.cloneNode(true)).parse();
        if (article?.textContent) {
          return {
            title: article.title || document.title,
            byline: article.byline || null,
            content: article.textContent.substring(0, maxLength),
            excerpt: article.excerpt || '',
            length: article.length || 0,
            source: 'readability'
          };
        }
      } catch (e) { console.warn('[WaldoTabs] Readability failed:', e); }
    }
    // Fallback: innerText
    const raw = document.body?.innerText || '';
    const lines = raw.split('\n').filter(l => l.trim().length > 20);
    return {
      title: document.title,
      byline: null,
      content: lines.join('\n').substring(0, maxLength),
      excerpt: lines.join('\n').substring(0, 200) + '...',
      length: lines.join('\n').length,
      source: 'innerText'
    };
  };

  // ── Agentic action primitives ────────────────────────────────────────────────
  // Called by background.js via executeScript after user approves each action.
  // All return a plain observation string so the model can reason about the result.

  /** Default cap for on-demand page read / inspect_tab (T-TABS-INSPECT-1). */
  const READ_CONTENT_MAX = 4000;

  /**
   * Shared handler for read_content and inspect_tab alias.
   * Always returns title + URL; body is capped Readability (or innerText) text.
   */
  async function buildPageReadResult(maxLength) {
    const cap = typeof maxLength === 'number' && maxLength > 0 ? maxLength : READ_CONTENT_MAX;
    const article = await window._waldoTabsExtract({ maxLength: cap });
    const title = (article && article.title) || document.title || '(no title)';
    const label = article && article.byline ? `${title} (by ${article.byline})` : title;
    const url = location.href || '';
    const bodyRaw = article && article.content != null ? String(article.content) : '';
    const body = bodyRaw.trim()
      ? bodyRaw.substring(0, cap)
      : '(no readable content found on this page)';
    return {
      ok: true,
      observation: `Page: ${label} — ${url}\n\n${body}`,
      title,
      url,
    };
  }

  window._waldoTabsAction = async function (tool, args) {
    // T-TABS-INSPECT-1: inspect_tab is a registry alias of read_content
    if (tool === 'read_content' || tool === 'inspect_tab') {
      // On-demand page reading for the agentic loop — separate from the "Use this page"
      // toggle (which proactively injects content into every turn). Lets the model answer
      // "what does this page say" even when that toggle is off, instead of only ever
      // seeing interactive-element labels via list_interactive.
      return buildPageReadResult(READ_CONTENT_MAX);
    }

    if (tool === 'list_interactive') {
      // Index every visible interactive element; stamp data-waldo-idx for stable addressing
      const SELECTORS = 'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [role="button"]';
      const elements = Array.from(document.querySelectorAll(SELECTORS))
        .filter(el => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0; // visible only
        })
        .slice(0, 50); // cap at 50 to avoid overwhelming context

      elements.forEach((el, i) => { el.dataset.waldoIdx = String(i); });

      const items = elements.map((el, i) => {
        const tag  = el.tagName.toLowerCase();
        const type = el.getAttribute('type') || '';
        const text = (el.textContent || el.value || el.placeholder || el.getAttribute('aria-label') || '').trim().substring(0, 60);
        return `[${i}] ${tag}${type ? ':' + type : ''} — ${text || '(no label)'}`;
      });

      // Page identity first — without this the model has no way to know what page it's
      // on (title/URL aren't in "Use this page" context unless that toggle is on) and
      // will confidently hallucinate a guess instead of saying it doesn't know.
      const pageLine = `Page: ${document.title || '(no title)'} — ${location.href}`;
      return { ok: true, observation: items.length
        ? `${pageLine}\n\nInteractive elements (use index to act):\n${items.join('\n')}`
        : `${pageLine}\n\nNo interactive elements found on this page.` };
    }

    if (tool === 'click') {
      const el = document.querySelector(`[data-waldo-idx="${args.index}"]`);
      if (!el) return { ok: false, observation: `Element [${args.index}] not found. Call list_interactive first.` };
      el.click();
      return { ok: true, observation: `Clicked [${args.index}]: ${(el.textContent || '').trim().substring(0, 40)}` };
    }

    if (tool === 'fill') {
      const el = document.querySelector(`[data-waldo-idx="${args.index}"]`);
      if (!el) return { ok: false, observation: `Element [${args.index}] not found. Call list_interactive first.` };
      const value = String(args.value ?? '');
      if (el.tagName === 'SELECT') {
        el.value = value;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        el.focus();
        // React-controlled inputs: a plain `.value=` is intercepted by React's value
        // tracker and reverts on the next re-render. Use the native setter instead,
        // then let React observe the change via the synthetic input/change events.
        const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
        const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value').set;
        nativeSetter.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return { ok: true, observation: `Filled [${args.index}] with value (${value.length} chars)` };
    }

    if (tool === 'scroll') {
      if (args.index !== undefined) {
        const el = document.querySelector(`[data-waldo-idx="${args.index}"]`);
        if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); return { ok: true, observation: `Scrolled to [${args.index}]` }; }
        return { ok: false, observation: `Element [${args.index}] not found.` };
      }
      const dir = args.direction || 'down';
      const delta = args.pixels || 400;
      window.scrollBy(0, dir === 'up' ? -delta : delta);
      return { ok: true, observation: `Scrolled ${dir} by ${delta}px` };
    }

    return {
      ok: false,
      observation:
        `Unknown tool: ${tool}. Available: read_content, inspect_tab, list_interactive, click, fill, scroll` +
        ' (screenshot tools run in the background, not the content script)',
    };
  };

  window._waldoTabsQuickExtract = function (maxLength = 4000) {
    if (typeof window.Readability !== 'undefined') {
      try {
        const article = new window.Readability(document.body.cloneNode(true)).parse();
        if (article?.textContent) return article.textContent.substring(0, maxLength);
      } catch (_) {}
    }
    return (document.body?.innerText || '').substring(0, maxLength);
  };
})();