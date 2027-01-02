/* Ableton Tracker — Plain-language Guide modal & first-run intro card
 *
 * Exposes window.Guide = { open, close, maybeShowIntro, dismissIntro }.
 * Uses localStorage key 'ableton_tracker_guide_seen_v1' (all reads/writes guarded).
 */
(function () {
  'use strict';

  const STORAGE_KEY = 'ableton_tracker_guide_seen_v1';

  const GUIDE_STEPS = [
    {
      text: 'Projects is home. Browse your tracks in Gallery by default, or switch to List or Board side by side.',
      linkLabel: 'Open Projects',
      targetView: 'board',
    },
    {
      text: 'Your priority track stays in Up next at the top with its next step and Open in Ableton. Plan a new track anytime with + New project.',
    },
    {
      text: 'Newly tracked Ableton sets appear in New from Live so you can save them to Potential, link them to an existing project, or keep them only in Activity.',
    },
    {
      text: 'Click any cover or title to open its project page: change status or stage, edit next steps, listen to your latest export, and open linked Live sets.',
    },
    {
      text: 'Activity brings together your recorded studio hours, weekly pace, studio streak, session notes, and monthly Studio Rewind.',
      linkLabel: 'Open Activity',
      targetView: 'dashboard',
    },
    {
      text: 'Press ⌘K from anywhere to search projects and actions, and use Settings or the Mac menu bar to set goals, themes, and pinned folders.',
      linkLabel: 'Open Settings',
      targetView: 'settings',
    },
  ];

  let lastFocusedEl = null;
  let keydownHandler = null;

  function isGuideSeen() {
    try {
      const val = window.localStorage.getItem(STORAGE_KEY);
      return Boolean(val && val !== '0' && val !== 'false');
    } catch {
      return false;
    }
  }

  function markGuideSeen() {
    try {
      window.localStorage.setItem(STORAGE_KEY, '1');
    } catch {
      // Ignore storage errors (private mode, quota, or disabled storage)
    }
  }

  function el(tag, attrs, text) {
    const node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach((key) => {
        if (key === 'className') {
          node.className = attrs[key];
        } else if (attrs[key] !== undefined && attrs[key] !== null) {
          node.setAttribute(key, String(attrs[key]));
        }
      });
    }
    if (text !== undefined) {
      node.textContent = text;
    }
    return node;
  }

  function focusSafely(node) {
    if (!node || typeof node.focus !== 'function') return;
    try {
      node.focus({ preventScroll: true });
    } catch {
      node.focus();
    }
  }

  function getFocusableElements(container) {
    const selector = [
      'button:not([disabled])',
      '[href]',
      'input:not([disabled])',
      'select:not([disabled])',
      'textarea:not([disabled])',
      '[tabindex]:not([tabindex="-1"])'
    ].join(', ');

    return Array.from(container.querySelectorAll(selector)).filter((node) => {
      if (node.hasAttribute('hidden')) return false;
      const style = window.getComputedStyle(node);
      return style.display !== 'none' && style.visibility !== 'hidden';
    });
  }

  async function navigateToStep(targetView) {
    close({ restoreFocus: false });
    if (typeof window.setActiveView === 'function') {
      await window.setActiveView(targetView);
    }
    const navTarget = document.querySelector(`#headerNav [data-view-target="${CSS.escape(targetView)}"]`);
    if (navTarget && !navTarget.closest('[hidden]')) {
      focusSafely(navTarget);
    }
  }

  function ensureModal() {
    let backdrop = document.getElementById('guideBackdrop');
    if (backdrop) return backdrop;

    backdrop = el('div', {
      id: 'guideBackdrop',
      className: 'guide-backdrop',
      hidden: ''
    });

    const dialog = el('div', {
      id: 'guideDialog',
      className: 'guide-dialog',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'guideTitle',
      tabindex: '-1'
    });

    const head = el('div', { className: 'guide-dialog-head' });
    const title = el('h2', {
      id: 'guideTitle',
      className: 'guide-dialog-title'
    }, 'How Tracker works');

    const closeIconBtn = el('button', {
      id: 'guideHeaderCloseBtn',
      type: 'button',
      className: 'guide-icon-close',
      'aria-label': 'Close guide'
    });
    closeIconBtn.innerHTML =
      '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
      '<path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/>' +
      '</svg>';

    head.appendChild(title);
    head.appendChild(closeIconBtn);

    const list = el('ol', {
      id: 'guideSteps',
      className: 'guide-steps'
    });

    GUIDE_STEPS.forEach((step, idx) => {
      const item = el('li', { className: 'guide-step' });
      const badge = el('span', {
        className: 'guide-step-badge',
        'aria-hidden': 'true'
      }, String(idx + 1));
      const body = el('div', { className: 'guide-step-body' });
      const text = el('p', { className: 'guide-step-text' }, step.text);
      body.appendChild(text);

      if (step.linkLabel && step.targetView) {
        const jumpBtn = el('button', {
          type: 'button',
          className: 'guide-step-link',
          'data-guide-target': step.targetView
        }, step.linkLabel);
        jumpBtn.addEventListener('click', () => {
          navigateToStep(step.targetView);
        });
        body.appendChild(jumpBtn);
      }

      item.appendChild(badge);
      item.appendChild(body);
      list.appendChild(item);
    });

    const foot = el('div', { className: 'guide-dialog-foot' });
    const closeBtn = el('button', {
      id: 'guideCloseBtn',
      type: 'button',
      className: 'guide-btn guide-btn-primary'
    }, 'Got it');
    foot.appendChild(closeBtn);

    dialog.appendChild(head);
    dialog.appendChild(list);
    dialog.appendChild(foot);
    backdrop.appendChild(dialog);

    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) {
        close();
      }
    });
    closeBtn.addEventListener('click', () => close());
    closeIconBtn.addEventListener('click', () => close());

    document.body.appendChild(backdrop);
    return backdrop;
  }

  function attachKeydownHandler(dialog) {
    detachKeydownHandler();
    keydownHandler = (event) => {
      const backdrop = document.getElementById('guideBackdrop');
      if (!backdrop || backdrop.hidden) return;

      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      }

      if (event.key === 'Tab') {
        const focusables = getFocusableElements(dialog);
        if (focusables.length === 0) {
          event.preventDefault();
          focusSafely(dialog);
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;

        if (event.shiftKey) {
          if (active === first || !dialog.contains(active)) {
            event.preventDefault();
            focusSafely(last);
          }
        } else if (active === last || !dialog.contains(active)) {
          event.preventDefault();
          focusSafely(first);
        }
      }
    };
    document.addEventListener('keydown', keydownHandler, true);
  }

  function detachKeydownHandler() {
    if (keydownHandler) {
      document.removeEventListener('keydown', keydownHandler, true);
      keydownHandler = null;
    }
  }

  function open(triggerEl) {
    const backdrop = ensureModal();
    const dialog = document.getElementById('guideDialog');
    const closeBtn = document.getElementById('guideCloseBtn');

    if (backdrop.hidden) {
      const candidate =
        triggerEl && triggerEl instanceof Element
          ? triggerEl
          : document.activeElement;
      if (candidate && candidate !== document.body && !dialog.contains(candidate)) {
        lastFocusedEl = candidate;
      } else {
        lastFocusedEl = document.querySelector('#headerNav .is-active') || null;
      }
    }

    backdrop.hidden = false;
    backdrop.classList.add('is-open');
    document.documentElement.classList.add('guide-modal-open');

    attachKeydownHandler(dialog);
    focusSafely(closeBtn || dialog);
  }

  function close({ restoreFocus = true } = {}) {
    const backdrop = document.getElementById('guideBackdrop');
    if (backdrop && !backdrop.hidden) {
      backdrop.classList.remove('is-open');
      backdrop.hidden = true;
    }
    document.documentElement.classList.remove('guide-modal-open');
    detachKeydownHandler();
    markGuideSeen();

    const target = lastFocusedEl;
    lastFocusedEl = null;
    if (restoreFocus && target && target.isConnected && !target.closest('[hidden]') && typeof target.focus === 'function') {
      focusSafely(target);
    }
  }

  function dismissIntro() {
    const card = document.getElementById('guideIntroCard');
    if (card && card.parentNode) {
      card.parentNode.removeChild(card);
    }
    markGuideSeen();
  }

  function maybeShowIntro(slotEl) {
    if (!slotEl || !(slotEl instanceof Element)) return null;
    if (isGuideSeen()) return null;

    const existing = document.getElementById('guideIntroCard');
    if (existing) return existing;

    const card = el('section', {
      id: 'guideIntroCard',
      className: 'guide-intro-card',
      'aria-labelledby': 'guideIntroTitle'
    });

    const body = el('div', { className: 'guide-intro-body' });
    const title = el('h2', {
      id: 'guideIntroTitle',
      className: 'guide-intro-title'
    }, 'Welcome to Tracker');
    const copy = el('p', {
      className: 'guide-intro-copy'
    }, 'Browse tracks in Gallery, switch to List or Board anytime, and keep your next step ready in Up next.');

    body.appendChild(title);
    body.appendChild(copy);

    const actions = el('div', { className: 'guide-intro-actions' });
    const openBtn = el('button', {
      id: 'guideIntroOpenBtn',
      type: 'button',
      className: 'guide-btn guide-btn-primary'
    }, 'Read 1-minute guide');
    const dismissBtn = el('button', {
      id: 'guideIntroDismissBtn',
      type: 'button',
      className: 'guide-btn guide-btn-secondary'
    }, 'Dismiss');

    openBtn.addEventListener('click', () => {
      const fallbackTrigger =
        document.querySelector('[data-board="guide"]') ||
        document.querySelector('#headerNav .is-active');
      dismissIntro();
      open(fallbackTrigger);
    });
    dismissBtn.addEventListener('click', () => {
      dismissIntro();
      const fallback = document.querySelector('#projectQuery, [data-board="guide"], #headerNav .is-active');
      focusSafely(fallback);
    });

    actions.appendChild(openBtn);
    actions.appendChild(dismissBtn);

    card.appendChild(body);
    card.appendChild(actions);

    slotEl.appendChild(card);
    return card;
  }

  window.Guide = {
    open,
    close,
    maybeShowIntro,
    dismissIntro
  };
})();
