/**
 * content/content.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Injected into every https://meet.google.com/* page.
 *
 * Responsibilities:
 *  1. Use MutationObserver to detect Google Meet's "Join now" / "Ask to join"
 *     buttons the moment they appear in the DOM.
 *  2. Intercept the join click and show a confirmation dialog.
 *  3. If the user opts to record, start MeetRecorder (recorder/recorder.js)
 *     and show the floating recording overlay.
 *  4. Handle Stop → save file.
 *  5. Relay status messages to/from the popup.
 * ─────────────────────────────────────────────────────────────────────────────
 */

(function () {
  'use strict';

  // ── Guard against double-injection ───────────────────────────────────────
  if (window.__meetRecorderLoaded) return;
  window.__meetRecorderLoaded = true;

  // ── Singleton recorder instance ──────────────────────────────────────────
  const recorder = new window.MeetRecorder();

  /** Reference to the floating overlay DOM node while recording. */
  let overlayEl    = null;
  let timerInterval = null;

  // ─────────────────────────────────────────────────────────────────────────
  // 1.  JOIN-BUTTON DETECTION
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Google Meet renders buttons dynamically.  We search by visible text content
   * because attribute-based selectors (jsname, data-*) change without notice.
   *
   * @returns {HTMLButtonElement|null}
   */
  function findJoinButton() {
    const JOIN_LABELS = new Set([
      'join now',
      'ask to join',
      'start meeting',
      'join meeting'
    ]);

    for (const btn of document.querySelectorAll('button')) {
      // Use innerText so hidden/aria text is excluded
      if (JOIN_LABELS.has(btn.innerText.trim().toLowerCase())) {
        return btn;
      }
    }
    return null;
  }

  /**
   * Attach a capturing click listener to `btn` (once only).
   * @param {HTMLButtonElement} btn
   */
  function attachListener(btn) {
    if (btn.__mrListenerAttached) return;
    btn.__mrListenerAttached = true;
    btn.addEventListener('click', handleJoinClick, { capture: true });
    console.info('[MeetRecorder] Watching join button:', btn.innerText.trim());
  }

  /**
   * Intercept join button click: stop propagation, show confirmation dialog.
   * @param {MouseEvent} evt
   */
  function handleJoinClick(evt) {
    // If we're already recording we don't need to intercept again
    if (recorder.isRecording) return;

    evt.preventDefault();
    evt.stopImmediatePropagation();

    showConfirmDialog(evt.currentTarget);
  }

  // MutationObserver watches for Google Meet's dynamic DOM
  const domObserver = new MutationObserver(() => {
    const btn = findJoinButton();
    if (btn) attachListener(btn);
  });

  domObserver.observe(document.documentElement, {
    childList: true,
    subtree:   true
  });

  // Immediate check for pages that are already rendered
  const earlyBtn = findJoinButton();
  if (earlyBtn) attachListener(earlyBtn);

  // ─────────────────────────────────────────────────────────────────────────
  // 2.  CONFIRMATION DIALOG
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Render a polished modal asking the user whether to record.
   * @param {HTMLButtonElement} joinBtn – we'll programmatically click it after.
   */
  function showConfirmDialog(joinBtn) {
    // Remove stale dialog if present
    document.getElementById('mr-dialog-root')?.remove();

    /* ── Backdrop ── */
    const backdrop = document.createElement('div');
    backdrop.id = 'mr-dialog-root';
    applyStyles(backdrop, {
      position:       'fixed',
      inset:          '0',
      background:     'rgba(0,0,0,0.55)',
      display:        'flex',
      alignItems:     'center',
      justifyContent: 'center',
      zIndex:         '2147483647',
      fontFamily:     "'Google Sans', Roboto, Arial, sans-serif",
      backdropFilter: 'blur(3px)'
    });

    /* ── Card ── */
    const card = document.createElement('div');
    applyStyles(card, {
      background:   '#1e1f22',
      borderRadius: '16px',
      padding:      '36px 32px 28px',
      width:        'min(440px, 92vw)',
      boxShadow:    '0 24px 64px rgba(0,0,0,0.6)',
      color:        '#e8eaed',
      textAlign:    'center',
      border:       '1px solid rgba(255,255,255,0.08)',
      position:     'relative',
      overflow:     'hidden'
    });

    /* Accent bar at top */
    const accentBar = document.createElement('div');
    applyStyles(accentBar, {
      position:   'absolute',
      top:        '0',
      left:       '0',
      right:      '0',
      height:     '3px',
      background: 'linear-gradient(90deg, #ea4335 0%, #fbbc04 50%, #34a853 100%)'
    });
    card.appendChild(accentBar);

    /* Icon */
    const icon = document.createElement('div');
    icon.textContent = '⏺';
    applyStyles(icon, {
      fontSize:    '44px',
      marginBottom:'12px',
      lineHeight:  '1',
      filter:      'drop-shadow(0 0 12px rgba(234,67,53,0.7))'
    });
    card.appendChild(icon);

    /* Title */
    const title = document.createElement('h2');
    title.textContent = 'Record this meeting?';
    applyStyles(title, {
      margin:      '0 0 10px',
      fontSize:    '22px',
      fontWeight:  '600',
      color:       '#e8eaed',
      letterSpacing:'-0.2px'
    });
    card.appendChild(title);

    /* Body text */
    const body = document.createElement('p');
    body.textContent =
      'The recording will be saved directly to your Downloads folder in WebM format.';
    applyStyles(body, {
      margin:     '0 0 18px',
      fontSize:   '14px',
      color:      '#9aa0a6',
      lineHeight: '1.6'
    });
    card.appendChild(body);

    /* Consent warning */
    const warning = document.createElement('div');
    warning.innerHTML = '⚠️ &nbsp;Ensure all participants have consented to being recorded.';
    applyStyles(warning, {
      background:   'rgba(234,67,53,0.12)',
      border:       '1px solid rgba(234,67,53,0.3)',
      borderRadius: '8px',
      padding:      '10px 14px',
      fontSize:     '12.5px',
      color:        '#f28b82',
      marginBottom: '24px',
      lineHeight:   '1.5'
    });
    card.appendChild(warning);

    /* Button row */
    const btnRow = document.createElement('div');
    applyStyles(btnRow, {
      display:        'flex',
      gap:            '12px',
      justifyContent: 'center'
    });

    const skipBtn  = createDialogButton('Join Without Recording', 'ghost');
    const startBtn = createDialogButton('⏺  Start Recording',      'primary');

    btnRow.appendChild(skipBtn);
    btnRow.appendChild(startBtn);
    card.appendChild(btnRow);

    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    // ── Event handlers ──

    /** Close dialog and just join (no recording). */
    skipBtn.addEventListener('click', () => {
      backdrop.remove();
      triggerJoinButton(joinBtn);
    });

    /** Start recording, then join. */
    startBtn.addEventListener('click', async () => {
      backdrop.remove();
      await initiateRecording(joinBtn);
    });

    /** Click outside card = "join without recording" */
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) {
        backdrop.remove();
        triggerJoinButton(joinBtn);
      }
    });

    /** Escape key = dismiss */
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        backdrop.remove();
        triggerJoinButton(joinBtn);
        document.removeEventListener('keydown', onKeyDown);
      }
    };
    document.addEventListener('keydown', onKeyDown);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 3.  RECORDING FLOW
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Show an ephemeral "preparing" toast, start the recorder, then join.
   * @param {HTMLButtonElement} joinBtn
   */
  async function initiateRecording(joinBtn) {
    const preparing = showToast('⏳  Select the window / tab to capture…', '#1a73e8', 0);

    try {
      await recorder.startRecording();
      preparing.remove();
      showRecordingOverlay();
      // Join the meeting now that recording has started
      triggerJoinButton(joinBtn);
    } catch (err) {
      preparing.remove();
      console.error('[MeetRecorder] Could not start recording:', err);
      showToast('❌  Recording could not start — joining without recording.', '#b31412', 5000);
      // Still join the meeting
      triggerJoinButton(joinBtn);
    }
  }

  /**
   * Click the join button without our interceptor firing again.
   * @param {HTMLButtonElement} btn
   */
  function triggerJoinButton(btn) {
    // Remove our listener before re-clicking
    btn.__mrListenerAttached = false;
    btn.removeEventListener('click', handleJoinClick, { capture: true });
    btn.click();
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 4.  FLOATING RECORDING OVERLAY
  // ─────────────────────────────────────────────────────────────────────────

  function showRecordingOverlay() {
    if (overlayEl) return; // already showing

    /* Inject animation keyframes once */
    if (!document.getElementById('mr-styles')) {
      const style = document.createElement('style');
      style.id = 'mr-styles';
      style.textContent = `
        @keyframes mr-pulse {
          0%, 100% { opacity: 1;   transform: scale(1);   }
          50%       { opacity: 0.3; transform: scale(0.75); }
        }
        @keyframes mr-fadein {
          from { opacity: 0; transform: translateX(-50%) translateY(16px); }
          to   { opacity: 1; transform: translateX(-50%) translateY(0);    }
        }
        #mr-overlay-root:hover #mr-stop-btn {
          background: #c62828 !important;
        }
        #mr-stop-btn:active {
          transform: scale(0.96) !important;
        }
      `;
      document.head.appendChild(style);
    }

    overlayEl = document.createElement('div');
    overlayEl.id = 'mr-overlay-root';
    applyStyles(overlayEl, {
      position:       'fixed',
      bottom:         '28px',
      left:           '50%',
      transform:      'translateX(-50%)',
      background:     'rgba(15,15,17,0.88)',
      backdropFilter: 'blur(12px)',
      border:         '1px solid rgba(255,255,255,0.1)',
      borderRadius:   '40px',
      padding:        '10px 18px 10px 16px',
      display:        'flex',
      alignItems:     'center',
      gap:            '12px',
      zIndex:         '2147483646',
      fontFamily:     "'Google Sans', Roboto, Arial, sans-serif",
      fontSize:       '14px',
      color:          '#e8eaed',
      boxShadow:      '0 8px 32px rgba(0,0,0,0.5)',
      animation:      'mr-fadein 0.35s ease',
      userSelect:     'none',
      whiteSpace:     'nowrap'
    });

    /* Pulsing red dot */
    const dot = document.createElement('span');
    dot.id = 'mr-dot';
    applyStyles(dot, {
      display:         'inline-block',
      width:           '10px',
      height:          '10px',
      borderRadius:    '50%',
      background:      '#ea4335',
      animation:       'mr-pulse 1.4s ease-in-out infinite',
      flexShrink:      '0'
    });
    overlayEl.appendChild(dot);

    /* REC label */
    const recLabel = document.createElement('span');
    recLabel.textContent = 'REC';
    applyStyles(recLabel, {
      color:          '#ea4335',
      fontWeight:     '700',
      fontSize:       '11px',
      letterSpacing:  '0.8px'
    });
    overlayEl.appendChild(recLabel);

    /* Separator */
    const sep = document.createElement('span');
    applyStyles(sep, {
      width:      '1px',
      height:     '18px',
      background: 'rgba(255,255,255,0.15)',
      flexShrink: '0'
    });
    overlayEl.appendChild(sep);

    /* Timer */
    const timer = document.createElement('span');
    timer.id = 'mr-timer';
    timer.textContent = '00:00:00';
    applyStyles(timer, {
      fontVariantNumeric: 'tabular-nums',
      fontSize:           '15px',
      minWidth:           '74px',
      textAlign:          'center',
      color:              '#e8eaed'
    });
    overlayEl.appendChild(timer);

    /* Stop button */
    const stopBtn = document.createElement('button');
    stopBtn.id          = 'mr-stop-btn';
    stopBtn.textContent = '⏹  Stop';
    applyStyles(stopBtn, {
      background:    '#ea4335',
      color:         '#fff',
      border:        'none',
      borderRadius:  '20px',
      padding:       '7px 18px',
      fontSize:      '13px',
      fontWeight:    '600',
      cursor:        'pointer',
      fontFamily:    'inherit',
      transition:    'background 0.18s ease, transform 0.12s ease',
      flexShrink:    '0'
    });

    stopBtn.addEventListener('click', () => {
      stopAndSave();
    });

    overlayEl.appendChild(stopBtn);
    document.body.appendChild(overlayEl);

    /* Update timer every second */
    timerInterval = setInterval(() => {
      const el = document.getElementById('mr-timer');
      if (el) el.textContent = recorder.getElapsedTime();
    }, 1000);
  }

  function hideRecordingOverlay() {
    clearInterval(timerInterval);
    timerInterval = null;
    overlayEl?.remove();
    overlayEl = null;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 5.  STOP + SAVE
  // ─────────────────────────────────────────────────────────────────────────

  function stopAndSave() {
    recorder.stopRecording(); // triggers _saveRecording internally
    hideRecordingOverlay();
    showToast('✅  Recording saved to your Downloads folder!', '#137333', 4000);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 6.  POPUP / BACKGROUND MESSAGE RELAY
  // ─────────────────────────────────────────────────────────────────────────

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    switch (msg.type) {
      case 'GET_STATUS':
        sendResponse({
          isRecording: recorder.isRecording,
          elapsed:     recorder.getElapsedTime()
        });
        return true; // keep channel open for async

      case 'STOP_RECORDING':
        if (recorder.isRecording) {
          stopAndSave();
          sendResponse({ success: true });
        } else {
          sendResponse({ success: false, reason: 'not recording' });
        }
        return true;

      default:
        break;
    }
  });

  // ─────────────────────────────────────────────────────────────────────────
  // UTILITY HELPERS
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Apply an object of camelCase CSS properties to an element.
   * @param {HTMLElement} el
   * @param {Record<string,string>} styles
   */
  function applyStyles(el, styles) {
    Object.assign(el.style, styles);
  }

  /**
   * Create a styled dialog button.
   * @param {string} label
   * @param {'primary'|'ghost'} variant
   * @returns {HTMLButtonElement}
   */
  function createDialogButton(label, variant) {
    const btn = document.createElement('button');
    btn.textContent = label;

    const base = {
      padding:     '10px 22px',
      borderRadius:'8px',
      fontSize:    '14px',
      fontWeight:  '600',
      cursor:      'pointer',
      fontFamily:  'inherit',
      transition:  'all 0.15s ease',
      border:      'none',
      outline:     'none'
    };

    const variants = {
      primary: {
        background: '#1a73e8',
        color:      '#fff'
      },
      ghost: {
        background: 'rgba(255,255,255,0.06)',
        color:      '#9aa0a6',
        border:     '1px solid rgba(255,255,255,0.12)'
      }
    };

    applyStyles(btn, { ...base, ...variants[variant] });

    btn.addEventListener('mouseenter', () => {
      if (variant === 'primary') btn.style.background = '#1557b0';
      if (variant === 'ghost')   btn.style.background = 'rgba(255,255,255,0.1)';
    });
    btn.addEventListener('mouseleave', () => {
      if (variant === 'primary') btn.style.background = '#1a73e8';
      if (variant === 'ghost')   btn.style.background = 'rgba(255,255,255,0.06)';
    });

    return btn;
  }

  /**
   * Display a toast notification.
   * @param {string}  message
   * @param {string}  bgColor   – CSS colour
   * @param {number}  duration  – ms; 0 = persistent (caller must remove)
   * @returns {HTMLElement}     – the toast element
   */
  function showToast(message, bgColor, duration) {
    const toast = document.createElement('div');
    applyStyles(toast, {
      position:       'fixed',
      bottom:         '88px',
      left:           '50%',
      transform:      'translateX(-50%) translateY(14px)',
      background:     bgColor,
      color:          '#fff',
      padding:        '11px 22px',
      borderRadius:   '24px',
      fontFamily:     "'Google Sans', Roboto, Arial, sans-serif",
      fontSize:       '14px',
      fontWeight:     '500',
      zIndex:         '2147483647',
      boxShadow:      '0 6px 20px rgba(0,0,0,0.35)',
      opacity:        '0',
      transition:     'opacity 0.25s ease, transform 0.25s ease',
      whiteSpace:     'nowrap'
    });
    toast.textContent = message;
    document.body.appendChild(toast);

    // Animate in
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        toast.style.opacity   = '1';
        toast.style.transform = 'translateX(-50%) translateY(0)';
      });
    });

    if (duration > 0) {
      setTimeout(() => {
        toast.style.opacity   = '0';
        toast.style.transform = 'translateX(-50%) translateY(14px)';
        setTimeout(() => toast.remove(), 300);
      }, duration);
    }

    return toast;
  }

  console.info('[MeetRecorder] Content script ready on', window.location.href);
})();
