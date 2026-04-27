/**
 * Relay Extension - Background Service Worker
 * 
 * Handles extension lifecycle, badge updates, side panel management,
 * and message routing between content scripts and the side panel.
 */

// Open side panel when extension icon is clicked
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

// Track pending auto-generation requests per tab
const pendingAutoGenerate = new Set();

/**
 * Central message handler for extension-wide communication.
 * Routes messages between content scripts, side panel, and background.
 */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    switch (message.action) {

        // Content script detected a conversation limit warning
        case 'triggerDetected':
            handleTriggerDetected(message, sender);
            break;

        // User clicked "Generate Now" in the toast notification
        case 'openSidePanelAndGenerate':
            handleOpenSidePanelAndGenerate(sender);
            break;

        // Side panel requests to clear the badge
        case 'clearBadge':
            chrome.action.setBadgeText({ text: '' });
            break;

        // Side panel checks if it should auto-start generation
        case 'checkAutoGenerate':
            handleCheckAutoGenerate(message, sendResponse);
            return true;

        // Side panel requests the currently active tab info.
        // Search current window first, then fall back to all windows.
        // This ensures we get the AI platform tab, not the side panel itself.
        case 'getActiveTab':
            findSupportedTab(sendResponse);
            return true;

        // Side panel requests conversation scraping from a tab.
        // Uses inject-then-retry: if content script is not running (tab was open
        // before extension loaded), inject it programmatically first.
        case 'scrapeConversation':
            injectAndScrape(message.tabId, sendResponse);
            return true;
    }
});

/**
 * Set badge to alert user and tell content script to show toast
 */
function handleTriggerDetected(message, sender) {
    chrome.action.setBadgeText({ text: '!' });
    chrome.action.setBadgeBackgroundColor({ color: '#f85149' });

    if (sender.tab) {
        chrome.tabs.sendMessage(sender.tab.id, {
            action: 'showToast',
            platform: message.platform
        });
    }
}

/**
 * Open side panel and flag the tab for auto-generation
 */
async function handleOpenSidePanelAndGenerate(sender) {
    if (!sender.tab) return;

    pendingAutoGenerate.add(sender.tab.id);

    try {
        await chrome.sidePanel.open({ tabId: sender.tab.id });
    } catch (err) {
        console.error('Relay: Failed to open side panel:', err);
    }
}

/**
 * Check if a tab has a pending auto-generate request
 */
function handleCheckAutoGenerate(message, sendResponse) {
    const tabId = message.tabId;
    const shouldGenerate = pendingAutoGenerate.has(tabId);

    if (shouldGenerate) {
        pendingAutoGenerate.delete(tabId);
    }

    sendResponse({ autoGenerate: shouldGenerate });
}

/**
 * Returns the content script file path for a given URL, or null if unsupported.
 */
function getScriptForUrl(url) {
    if (!url) return null;
    if (url.includes('claude.ai'))          return 'content/claude.js';
    if (url.includes('chatgpt.com'))        return 'content/chatgpt.js';
    if (url.includes('gemini.google.com')) return 'content/gemini.js';
    return null;
}

/**
 * Find a tab on a supported AI platform.
 * Strategy:
 *   1. Active tab in current window that is a supported URL
 *   2. Any supported URL tab in current window
 *   3. Any supported URL tab across all windows
 *   4. Fallback to whatever is active in current window
 */
function findSupportedTab(sendResponse) {
    chrome.tabs.query({ currentWindow: true }, (currentTabs) => {
        const active = currentTabs.find((t) => t.active && isSupportedUrl(t.url));
        if (active) { sendResponse({ tab: active }); return; }

        const anyCurrent = currentTabs.find((t) => isSupportedUrl(t.url));
        if (anyCurrent) { sendResponse({ tab: anyCurrent }); return; }

        // Search all windows
        chrome.tabs.query({}, (allTabs) => {
            const anyAll = allTabs.find((t) => isSupportedUrl(t.url));
            if (anyAll) { sendResponse({ tab: anyAll }); return; }

            // Last resort: the active tab from current window
            const fallback = currentTabs.find((t) => t.active) || currentTabs[0] || null;
            sendResponse({ tab: fallback });
        });
    });
}

/**
 * Returns true if the URL is a supported AI platform.
 */
function isSupportedUrl(url) {
    return !!getScriptForUrl(url);
}

/**
 * Try to scrape by messaging the content script.
 * If the content script is not running (tab was open before extension loaded),
 * inject it programmatically with chrome.scripting.executeScript, then retry.
 */
async function injectAndScrape(tabId, sendResponse) {
    // Step 1: Try messaging the already-running content script
    const firstTry = await tryMessage(tabId);

    if (firstTry.ok) {
        sendResponse(firstTry.response);
        return;
    }

    // Step 2: Content script not found - get the tab URL and inject the right script
    let tab;
    try {
        tab = await chrome.tabs.get(tabId);
    } catch (err) {
        sendResponse({ error: 'Could not access tab. Try closing and reopening the side panel.' });
        return;
    }

    const scriptFile = getScriptForUrl(tab.url || '');

    if (!scriptFile) {
        sendResponse({
            error: 'Not on a supported platform. Open claude.ai, chatgpt.com, or gemini.google.com first.'
        });
        return;
    }

    // Step 3: Inject the content script into the tab
    try {
        await chrome.scripting.executeScript({
            target: { tabId: tabId },
            files: [scriptFile]
        });
    } catch (injectErr) {
        sendResponse({
            error: 'Could not inject script: ' + injectErr.message +
                   '. Try refreshing the page and clicking Generate again.'
        });
        return;
    }

    // Step 4: Give the script a moment to set up its message listener
    await new Promise((r) => setTimeout(r, 400));

    // Step 5: Retry the scrape
    const retry = await tryMessage(tabId);
    if (retry.ok) {
        sendResponse(retry.response);
    } else {
        sendResponse({
            error: 'Script injected but scrape failed. Try refreshing the page.'
        });
    }
}

/**
 * Send a scrape message to the content script and return { ok, response }.
 * Never throws - errors are caught and returned as ok:false.
 */
function tryMessage(tabId) {
    return new Promise((resolve) => {
        chrome.tabs.sendMessage(tabId, { action: 'scrape' }, (response) => {
            if (chrome.runtime.lastError || !response) {
                resolve({ ok: false, response: null });
            } else {
                resolve({ ok: true, response: response });
            }
        });
    });
}


chrome.runtime.onInstalled.addListener(() => {
    const today = new Date().toISOString().split('T')[0];

    chrome.storage.local.get(
        ['isPro', 'dailyCount', 'lastResetDate', 'snapshots'],
        (data) => {
            const defaults = {};

            if (data.isPro === undefined) defaults.isPro = false;
            if (data.dailyCount === undefined) defaults.dailyCount = 0;
            if (data.lastResetDate === undefined) defaults.lastResetDate = today;
            if (data.snapshots === undefined) defaults.snapshots = [];

            if (Object.keys(defaults).length > 0) {
                chrome.storage.local.set(defaults);
            }
        }
    );
});
