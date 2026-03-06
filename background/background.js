/**
 * background/background.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Manifest V3 service-worker.
 *
 * Responsibilities:
 *  • Keep track of which tabs are currently recording.
 *  • Update the extension badge (shows "REC" in red while recording).
 *  • Forward stop-recording requests from the popup to the active tab's
 *    content script.
 *  • Clean up state when a recorded tab is closed.
 * ─────────────────────────────────────────────────────────────────────────────
 */

'use strict';

/**
 * Map of tabId → { startTime: number }
 * @type {Map<number, {startTime: number}>}
 */
const recordingTabs = new Map();

// ── Message handler ──────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const tabId = sender.tab?.id;

  switch (message.type) {
    // ── Sent by content.js when recording begins ──────────────────────────
    case 'RECORDING_STARTED': {
      if (!tabId) break;
      recordingTabs.set(tabId, { startTime: Date.now() });
      setBadge(tabId, true);
      console.info('[MeetRecorder BG] Recording started – tab', tabId);
      break;
    }

    // ── Sent by content.js when recording stops ───────────────────────────
    case 'RECORDING_STOPPED': {
      if (!tabId) break;
      recordingTabs.delete(tabId);
      setBadge(tabId, false);
      console.info('[MeetRecorder BG] Recording stopped – tab', tabId);
      break;
    }

    // ── Requested by the popup to check whether the active tab is recording ─
    case 'POPUP_GET_STATUS': {
      // The popup asks: "is the active tab recording?"
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        const activeId = tabs[0]?.id;
        if (!activeId) {
          sendResponse({ isRecording: false, elapsed: '00:00:00' });
          return;
        }

        if (recordingTabs.has(activeId)) {
          // Relay to content script for live elapsed time
          chrome.tabs.sendMessage(
            activeId,
            { type: 'GET_STATUS' },
            (res) => {
              if (chrome.runtime.lastError) {
                sendResponse({ isRecording: true, elapsed: '00:00:00' });
              } else {
                sendResponse(res || { isRecording: true, elapsed: '00:00:00' });
              }
            }
          );
        } else {
          sendResponse({ isRecording: false, elapsed: '00:00:00' });
        }
      });
      return true; // async
    }

    // ── Requested by the popup to stop recording in the active tab ─────────
    case 'POPUP_STOP_RECORDING': {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        const activeId = tabs[0]?.id;
        if (!activeId) { sendResponse({ success: false }); return; }

        chrome.tabs.sendMessage(
          activeId,
          { type: 'STOP_RECORDING' },
          (res) => {
            sendResponse(res || { success: false });
          }
        );
      });
      return true; // async
    }

    default:
      break;
  }
});

// ── Tab lifecycle cleanup ────────────────────────────────────────────────────

chrome.tabs.onRemoved.addListener((tabId) => {
  if (recordingTabs.has(tabId)) {
    recordingTabs.delete(tabId);
    console.info('[MeetRecorder BG] Recorded tab closed – cleaned up', tabId);
  }
});

// ── Badge helpers ────────────────────────────────────────────────────────────

/**
 * Show / hide the "REC" badge on the extension icon for a specific tab.
 * @param {number}  tabId
 * @param {boolean} recording
 */
function setBadge(tabId, recording) {
  chrome.action.setBadgeText({
    text:  recording ? 'REC' : '',
    tabId
  });
  chrome.action.setBadgeBackgroundColor({
    color: '#ea4335',
    tabId
  });
}

console.info('[MeetRecorder BG] Service worker initialised.');
