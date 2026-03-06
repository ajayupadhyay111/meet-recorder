/**
 * popup/popup.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Controls the extension popup UI.
 *
 * Queries the background service-worker for the active tab's recording status,
 * renders the correct view, and handles the Stop button.
 * ─────────────────────────────────────────────────────────────────────────────
 */

'use strict';

// ── DOM refs ─────────────────────────────────────────────────────────────────
const views = {
  loading:  document.getElementById('view-loading'),
  notMeet:  document.getElementById('view-not-meet'),
  meet:     document.getElementById('view-meet')
};

const statusDot   = document.getElementById('status-dot');
const statusLabel = document.getElementById('status-label');
const statusMeta  = document.getElementById('status-meta');
const timerEl     = document.getElementById('timer');

const actionsIdle      = document.getElementById('actions-idle');
const actionsRecording = document.getElementById('actions-recording');
const btnStop          = document.getElementById('btn-stop');

/** @type {number|null} – setInterval handle for live timer updates */
let liveTimerHandle = null;

// ── Initialise ────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', init);

async function init() {
  // 1. Check whether the active tab is a Google Meet page
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab || !tab.url?.startsWith('https://meet.google.com/')) {
    showView('notMeet');
    return;
  }

  // 2. Ask the background worker for recording status
  try {
    const status = await sendBgMessage({ type: 'POPUP_GET_STATUS' });
    showView('meet');
    renderStatus(status);
  } catch (_) {
    // Content script may not be ready yet (e.g. page just loading)
    showView('meet');
    renderStatus({ isRecording: false, elapsed: '00:00:00' });
  }
}

// ── Stop button ───────────────────────────────────────────────────────────────

btnStop.addEventListener('click', async () => {
  btnStop.disabled    = true;
  btnStop.textContent = '⏳  Saving…';

  try {
    await sendBgMessage({ type: 'POPUP_STOP_RECORDING' });
  } catch (_) {
    // Content script will handle saving even if this message is missed
  }

  // Let the content script finish; close popup after short delay
  setTimeout(() => window.close(), 800);
});

// ── Rendering helpers ─────────────────────────────────────────────────────────

/**
 * Display the correct top-level view section.
 * @param {'loading'|'notMeet'|'meet'} name
 */
function showView(name) {
  for (const [key, el] of Object.entries(views)) {
    el.style.display = key === name ? '' : 'none';
  }
}

/**
 * Update the status card to reflect current recording state.
 * @param {{ isRecording: boolean, elapsed: string }} status
 */
function renderStatus({ isRecording, elapsed }) {
  if (isRecording) {
    // Recording state
    statusDot.className   = 'status-dot recording';
    statusDot.textContent = '🔴';
    statusLabel.className = 'status-label recording';
    statusLabel.textContent = 'Recording in progress';
    statusMeta.style.display   = 'none';
    timerEl.className          = 'timer visible';
    timerEl.textContent        = elapsed || '00:00:00';

    actionsIdle.style.display      = 'none';
    actionsRecording.style.display = '';

    // Update timer in real time from the background
    clearInterval(liveTimerHandle);
    liveTimerHandle = setInterval(async () => {
      try {
        const s = await sendBgMessage({ type: 'POPUP_GET_STATUS' });
        if (s?.isRecording) {
          timerEl.textContent = s.elapsed;
        } else {
          clearInterval(liveTimerHandle);
          renderStatus({ isRecording: false, elapsed: '00:00:00' });
        }
      } catch (_) {
        clearInterval(liveTimerHandle);
      }
    }, 1000);

  } else {
    // Idle state
    statusDot.className   = 'status-dot idle';
    statusDot.textContent = '⚫';
    statusLabel.className = 'status-label';
    statusLabel.textContent = 'Not Recording';
    statusMeta.style.display   = '';
    timerEl.className          = 'timer';

    actionsIdle.style.display      = '';
    actionsRecording.style.display = 'none';

    clearInterval(liveTimerHandle);
  }
}

// ── Message helpers ───────────────────────────────────────────────────────────

/**
 * Send a message to the background service-worker and return a Promise.
 * @param {object} message
 * @returns {Promise<any>}
 */
function sendBgMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve(response);
      }
    });
  });
}
