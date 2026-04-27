/**
 * Relay Extension - Side Panel Controller
 *
 * Orchestrates the entire UI: scraping, model inference, snapshot
 * rendering, history management, and monetization hooks.
 */

(function () {
    'use strict';

    // -------------------------------------------------------
    // Constants
    // -------------------------------------------------------

    const SYSTEM_PROMPT = [
        'You are a conversation snapshot generator. Given a conversation',
        'between a user and an AI assistant, generate a structured snapshot',
        'with these exact sections:',
        '',
        'MISSION: What problem was being solved (2-3 sentences)',
        'DECISIONS MADE: Bullet list of conclusions and decisions reached',
        'CURRENT STATE: Exactly where conversation stopped, what was just discussed',
        'OPEN THREADS: Unresolved questions or next steps pending',
        'ARTIFACTS: All code, schemas, configs produced - include VERBATIM',
        'TONE & STYLE: How the AI was responding, depth level, any user preferences noted',
        'CONTINUE FROM HERE: One clear instruction to new AI on what to do next',
        '',
        'Be concise but complete. Do not lose any technical detail.',
        'Preserve all code exactly as written.',
    ].join('\n');

    const COPY_PREFIXES = {
        chatgpt:
            'Continue this conversation. Here is the full context snapshot:\n\n',
        gemini:
            'Please read this conversation snapshot and continue from where it left off:\n\n',
        claude:
            'Here is a snapshot of a previous conversation. Please continue it:\n\n',
    };

    const FREE_DAILY_LIMIT = 3;
    const MAX_HISTORY = 20;

    // -------------------------------------------------------
    // DOM refs
    // -------------------------------------------------------

    const $ = (sel) => document.querySelector(sel);
    const screens = {
        idle: $('#screen-idle'),
        loading: $('#screen-loading'),
        snapshot: $('#screen-snapshot'),
        history: $('#screen-history'),
        error: $('#screen-error'),
    };

    const els = {
        // Nav
        navHome: $('#btn-nav-home'),
        navHistory: $('#btn-nav-history'),
        // Idle
        platform: $('#detected-platform'),
        lastSnap: $('#last-snapshot-time'),
        dailyUsage: $('#daily-usage'),
        btnGenerate: $('#btn-generate'),
        shortWarning: $('#short-warning'),
        upgradeBanner: $('#upgrade-banner'),
        btnUpgrade: $('#btn-upgrade'),
        // Loading
        loadingStatus: $('#loading-status'),
        downloadProgress: $('#download-progress'),
        progressFill: $('#progress-fill'),
        progressText: $('#progress-text'),
        // Snapshot
        snapshotContent: $('#snapshot-content'),
        btnCopyChatgpt: $('#btn-copy-chatgpt'),
        btnCopyGemini: $('#btn-copy-gemini'),
        btnCopyClaude: $('#btn-copy-claude'),
        btnSave: $('#btn-save'),
        btnRegenerate: $('#btn-regenerate'),
        // History
        historyList: $('#history-list'),
        btnClearHistory: $('#btn-clear-history'),
        // Error
        errorMessage: $('#error-message'),
        btnRetry: $('#btn-retry'),
        btnBackHome: $('#btn-back-home'),
        // Modal
        proModal: $('#pro-modal'),
        btnCloseModal: $('#btn-close-modal'),
    };

    // -------------------------------------------------------
    // State
    // -------------------------------------------------------

    let currentSnapshot = '';
    let currentConversation = null;
    let worker = null;
    let activeTabId = null;

    // -------------------------------------------------------
    // Screen management
    // -------------------------------------------------------

    function showScreen(name) {
        Object.values(screens).forEach((s) => s.classList.remove('active'));
        if (screens[name]) screens[name].classList.add('active');

        // Update nav button state
        els.navHome.classList.toggle('active', name !== 'history');
        els.navHistory.classList.toggle('active', name === 'history');
    }

    // -------------------------------------------------------
    // Navigation
    // -------------------------------------------------------

    els.navHome.addEventListener('click', () => {
        showScreen('idle');
        refreshIdleScreen();
    });

    els.navHistory.addEventListener('click', () => {
        showScreen('history');
        renderHistory();
    });

    // -------------------------------------------------------
    // Idle screen
    // -------------------------------------------------------

    async function refreshIdleScreen() {
        // Detect platform from active tab URL
        try {
            const tab = await getActiveTab();
            if (tab && tab.url) {
                activeTabId = tab.id;
                if (tab.url.includes('claude.ai')) {
                    els.platform.textContent = 'Claude';
                } else if (tab.url.includes('chatgpt.com')) {
                    els.platform.textContent = 'ChatGPT';
                } else if (tab.url.includes('gemini.google.com')) {
                    els.platform.textContent = 'Gemini';
                } else {
                    els.platform.textContent = 'Not on a supported platform';
                }
            } else {
                els.platform.textContent = 'Unknown';
            }
        } catch (_) {
            els.platform.textContent = 'Unknown';
        }

        // Load storage data
        const data = await getStorage(['dailyCount', 'lastResetDate', 'isPro', 'snapshots']);
        resetDailyIfNeeded(data);

        const count = data.dailyCount || 0;
        const isPro = data.isPro || false;
        const limit = isPro ? 'unlimited' : FREE_DAILY_LIMIT;

        els.dailyUsage.textContent = isPro
            ? count + ' snapshots (Pro)'
            : count + ' / ' + FREE_DAILY_LIMIT + ' snapshots';

        // Last snapshot time
        const snaps = data.snapshots || [];
        if (snaps.length > 0) {
            const lastTime = new Date(snaps[0].timestamp);
            els.lastSnap.textContent = formatTimestamp(lastTime);
        } else {
            els.lastSnap.textContent = 'None';
        }

        // Show/hide upgrade banner
        if (!isPro && count >= FREE_DAILY_LIMIT) {
            els.upgradeBanner.classList.remove('hidden');
            els.btnGenerate.disabled = true;
        } else {
            els.upgradeBanner.classList.add('hidden');
            els.btnGenerate.disabled = false;
        }

        // Hide warnings
        els.shortWarning.classList.add('hidden');
    }

    // -------------------------------------------------------
    // Generate flow
    // -------------------------------------------------------

    els.btnGenerate.addEventListener('click', startGeneration);
    els.btnRegenerate.addEventListener('click', startGeneration);
    els.btnRetry.addEventListener('click', startGeneration);
    els.btnBackHome.addEventListener('click', () => {
        showScreen('idle');
        refreshIdleScreen();
    });

    async function startGeneration() {
        // Check daily limit
        const data = await getStorage(['dailyCount', 'lastResetDate', 'isPro']);
        resetDailyIfNeeded(data);

        const isPro = data.isPro || false;
        const count = data.dailyCount || 0;

        if (!isPro && count >= FREE_DAILY_LIMIT) {
            els.upgradeBanner.classList.remove('hidden');
            return;
        }

        showScreen('loading');
        els.loadingStatus.textContent = 'Connecting to page...';
        els.downloadProgress.classList.add('hidden');

        // Clear badge
        chrome.runtime.sendMessage({ action: 'clearBadge' });

        try {
            // Step 1: Get the active tab
            const tab = await getActiveTab();
            if (!tab) throw new Error('No active tab found.');
            activeTabId = tab.id;

            // Step 2: Scrape conversation from the content script
            els.loadingStatus.textContent = 'Reading conversation...';
            const scrapeResult = await scrapeFromTab(tab.id);

            if (scrapeResult.error) {
                throw new Error(scrapeResult.error);
            }

            const messages = scrapeResult.messages || [];

            if (messages.length === 0) {
                throw new Error('No conversation found on this page.');
            }

            // Warn if too short
            if (messages.length < 10) {
                // We still proceed but show warning on the idle screen next time
                currentConversation = messages;
            } else {
                currentConversation = messages;
            }

            // Step 3: Run model inference in Web Worker
            els.loadingStatus.textContent = 'Initializing AI model...';
            await runModelInference(messages);
        } catch (err) {
            showError(err.message);
        }
    }

    /**
     * Spawn (or reuse) the Web Worker and run inference
     */
    function runModelInference(conversation) {
        return new Promise((resolve, reject) => {
            if (!worker) {
                try {
                    worker = new Worker(
                        chrome.runtime.getURL('worker/model.worker.js'),
                        { type: 'module' }   // required: worker uses ES module imports
                    );
                } catch (err) {
                    reject(new Error('Failed to start AI worker: ' + err.message));
                    return;
                }
            }

            worker.onmessage = async (e) => {
                const msg = e.data;

                switch (msg.type) {
                    case 'status':
                        els.loadingStatus.textContent = msg.message;
                        break;

                    case 'progress':
                        handleProgress(msg.data);
                        break;

                    case 'result':
                        currentSnapshot = msg.snapshot;

                        // Increment daily count
                        const stored = await getStorage(['dailyCount']);
                        await setStorage({
                            dailyCount: (stored.dailyCount || 0) + 1,
                        });

                        renderSnapshot(currentSnapshot);
                        showScreen('snapshot');
                        refreshIdleScreen();
                        resolve();
                        break;

                    case 'error':
                        reject(new Error(msg.message));
                        break;
                }
            };

            worker.onerror = (err) => {
                reject(new Error('Worker error: ' + (err.message || 'Unknown')));
            };

            worker.postMessage({
                type: 'generate',
                conversation: conversation,
                systemPrompt: SYSTEM_PROMPT,
            });
        });
    }

    /**
     * Handle model download progress events
     */
    function handleProgress(data) {
        if (!data) return;

        // Show progress bar for model downloads
        if (data.status === 'progress' || data.status === 'download') {
            els.downloadProgress.classList.remove('hidden');

            const pct = data.progress != null
                ? Math.round(data.progress)
                : 0;

            els.progressFill.style.width = pct + '%';

            if (data.loaded && data.total) {
                const loadedMB = (data.loaded / (1024 * 1024)).toFixed(1);
                const totalMB = (data.total / (1024 * 1024)).toFixed(1);
                els.progressText.textContent =
                    pct + '% (' + loadedMB + ' / ' + totalMB + ' MB)';
            } else {
                els.progressText.textContent = pct + '%';
            }
        } else if (data.status === 'done' || data.status === 'ready') {
            els.downloadProgress.classList.add('hidden');
            els.loadingStatus.textContent = 'Model loaded. Generating snapshot...';
        } else if (data.status === 'initiate') {
            els.loadingStatus.textContent = 'Downloading: ' + (data.file || 'model files') + '...';
        }
    }

    // -------------------------------------------------------
    // Snapshot rendering
    // -------------------------------------------------------

    const SECTION_ORDER = [
        'MISSION',
        'DECISIONS MADE',
        'CURRENT STATE',
        'OPEN THREADS',
        'ARTIFACTS',
        'TONE & STYLE',
        'CONTINUE FROM HERE',
    ];

    /**
     * Parse the raw snapshot text into sections and render as cards
     */
    function renderSnapshot(text) {
        els.snapshotContent.innerHTML = '';

        // Try to parse structured sections
        const sections = parseSections(text);

        if (sections.length > 0) {
            sections.forEach((sec) => {
                const card = document.createElement('div');
                card.className = 'snapshot-section';
                card.innerHTML =
                    '<div class="snapshot-section-title">' +
                    escapeHTML(sec.title) +
                    '</div>' +
                    '<div class="snapshot-section-body">' +
                    formatBody(sec.body) +
                    '</div>';
                els.snapshotContent.appendChild(card);
            });
        } else {
            // Fallback: render as a single block
            const card = document.createElement('div');
            card.className = 'snapshot-section';
            card.innerHTML =
                '<div class="snapshot-section-title">Snapshot</div>' +
                '<div class="snapshot-section-body">' +
                formatBody(text) +
                '</div>';
            els.snapshotContent.appendChild(card);
        }
    }

    /**
     * Parse "SECTION_NAME:" patterns from the snapshot text
     */
    function parseSections(text) {
        const sections = [];
        const lines = text.split('\n');
        let current = null;

        for (const line of lines) {
            // Check if line starts with a known section title
            let matched = false;
            for (const title of SECTION_ORDER) {
                if (
                    line.trim().toUpperCase().startsWith(title + ':') ||
                    line.trim().toUpperCase().startsWith(title)
                ) {
                    if (current) sections.push(current);
                    const bodyStart = line.indexOf(':');
                    current = {
                        title: title,
                        body:
                            bodyStart >= 0
                                ? line.slice(bodyStart + 1).trim()
                                : '',
                    };
                    matched = true;
                    break;
                }
            }

            if (!matched && current) {
                current.body += '\n' + line;
            }
        }

        if (current) sections.push(current);
        return sections;
    }

    function formatBody(text) {
        // Convert code blocks
        let html = escapeHTML(text.trim());

        // Detect ``` code blocks
        html = html.replace(
            /```[\s\S]*?```/g,
            (match) =>
                '<pre>' +
                match.replace(/```\w*/g, '').replace(/```/g, '') +
                '</pre>'
        );

        return html;
    }

    function escapeHTML(str) {
        const div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    }

    // -------------------------------------------------------
    // Copy buttons
    // -------------------------------------------------------

    [els.btnCopyChatgpt, els.btnCopyGemini, els.btnCopyClaude].forEach(
        (btn) => {
            btn.addEventListener('click', () => {
                const target = btn.getAttribute('data-target');
                const prefix = COPY_PREFIXES[target] || '';
                const fullText = prefix + currentSnapshot;

                navigator.clipboard.writeText(fullText).then(() => {
                    btn.classList.add('copied');
                    const originalText = btn.textContent;
                    btn.textContent = 'Copied!';
                    setTimeout(() => {
                        btn.classList.remove('copied');
                        btn.textContent = originalText;
                    }, 1500);
                });
            });
        }
    );

    // -------------------------------------------------------
    // Save snapshot
    // -------------------------------------------------------

    els.btnSave.addEventListener('click', async () => {
        if (!currentSnapshot) return;

        const data = await getStorage(['snapshots']);
        const snaps = data.snapshots || [];

        // Extract mission line for title
        const missionMatch = currentSnapshot.match(/MISSION[:\s]*(.*)/i);
        const title = missionMatch
            ? missionMatch[1].trim().slice(0, 80)
            : 'Snapshot';

        snaps.unshift({
            id: Date.now().toString(36),
            title: title,
            content: currentSnapshot,
            timestamp: new Date().toISOString(),
        });

        // Keep only last MAX_HISTORY
        if (snaps.length > MAX_HISTORY) {
            snaps.length = MAX_HISTORY;
        }

        await setStorage({ snapshots: snaps });

        els.btnSave.textContent = 'Saved!';
        setTimeout(() => {
            els.btnSave.textContent = 'Save Snapshot';
        }, 1500);
    });

    // -------------------------------------------------------
    // History
    // -------------------------------------------------------

    async function renderHistory() {
        const data = await getStorage(['snapshots']);
        const snaps = data.snapshots || [];

        if (snaps.length === 0) {
            els.historyList.innerHTML =
                '<p class="history-empty">No saved snapshots yet.</p>';
            return;
        }

        els.historyList.innerHTML = '';

        snaps.forEach((snap) => {
            const item = document.createElement('div');
            item.className = 'history-item';
            item.innerHTML =
                '<div class="history-item-title">' +
                escapeHTML(snap.title || 'Snapshot') +
                '</div>' +
                '<div class="history-item-meta">' +
                '<span class="history-item-time">' +
                formatTimestamp(new Date(snap.timestamp)) +
                '</span>' +
                '<button class="history-item-delete" data-id="' +
                snap.id +
                '">Delete</button>' +
                '</div>';

            // Click to view snapshot
            item.addEventListener('click', (e) => {
                if (e.target.classList.contains('history-item-delete')) return;
                currentSnapshot = snap.content;
                renderSnapshot(snap.content);
                showScreen('snapshot');
            });

            // Delete button
            item.querySelector('.history-item-delete').addEventListener(
                'click',
                async (e) => {
                    e.stopPropagation();
                    await deleteSnapshot(snap.id);
                    renderHistory();
                }
            );

            els.historyList.appendChild(item);
        });
    }

    async function deleteSnapshot(id) {
        const data = await getStorage(['snapshots']);
        const snaps = (data.snapshots || []).filter((s) => s.id !== id);
        await setStorage({ snapshots: snaps });
    }

    els.btnClearHistory.addEventListener('click', async () => {
        await setStorage({ snapshots: [] });
        renderHistory();
    });

    // -------------------------------------------------------
    // Error handling
    // -------------------------------------------------------

    function showError(message) {
        els.errorMessage.textContent = message;
        showScreen('error');
    }

    // -------------------------------------------------------
    // Pro modal
    // -------------------------------------------------------

    els.btnUpgrade.addEventListener('click', () => {
        els.proModal.classList.remove('hidden');
    });

    els.btnCloseModal.addEventListener('click', () => {
        els.proModal.classList.add('hidden');
    });

    els.proModal.addEventListener('click', (e) => {
        if (e.target === els.proModal) {
            els.proModal.classList.add('hidden');
        }
    });

    // -------------------------------------------------------
    // Helpers
    // -------------------------------------------------------

    function getActiveTab() {
        return new Promise((resolve) => {
            chrome.runtime.sendMessage({ action: 'getActiveTab' }, (resp) => {
                resolve(resp?.tab || null);
            });
        });
    }

    function scrapeFromTab(tabId) {
        return new Promise((resolve) => {
            chrome.runtime.sendMessage(
                { action: 'scrapeConversation', tabId: tabId },
                (resp) => {
                    resolve(resp || { error: 'No response from page.' });
                }
            );
        });
    }

    function getStorage(keys) {
        return new Promise((resolve) => {
            chrome.storage.local.get(keys, resolve);
        });
    }

    function setStorage(obj) {
        return new Promise((resolve) => {
            chrome.storage.local.set(obj, resolve);
        });
    }

    /**
     * Reset daily count if the date has changed
     */
    async function resetDailyIfNeeded(data) {
        const today = new Date().toISOString().split('T')[0];
        if (data.lastResetDate !== today) {
            data.dailyCount = 0;
            data.lastResetDate = today;
            await setStorage({ dailyCount: 0, lastResetDate: today });
        }
    }

    function formatTimestamp(date) {
        const now = new Date();
        const diff = now - date;

        if (diff < 60000) return 'Just now';
        if (diff < 3600000) return Math.floor(diff / 60000) + 'm ago';
        if (diff < 86400000) return Math.floor(diff / 3600000) + 'h ago';

        return date.toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
        });
    }

    // -------------------------------------------------------
    // Initialization
    // -------------------------------------------------------

    async function init() {
        refreshIdleScreen();

        // Check if we should auto-generate (triggered from toast notification)
        const tab = await getActiveTab();
        if (tab) {
            chrome.runtime.sendMessage(
                { action: 'checkAutoGenerate', tabId: tab.id },
                (resp) => {
                    if (resp?.autoGenerate) {
                        startGeneration();
                    }
                }
            );
        }
    }

    init();
})();
