/**
 * Relay Extension - Gemini Content Script
 *
 * Multi-strategy scraper with progressive fallbacks.
 */

(function () {
    'use strict';

    const PLATFORM = 'gemini';
    let triggerSent = false;
    let toastElement = null;

    // -------------------------------------------------------
    // Scraping - multi-strategy
    // -------------------------------------------------------

    function scrapeConversation() {
        return (
            strategyCustomElements() ||
            strategyDataAttributes()  ||
            strategyClassNames()      ||
            strategyGenericMain()     ||
            []
        );
    }

    /**
     * Strategy 1: Custom HTML elements Gemini uses
     * Gemini uses web components: user-query, model-response
     */
    function strategyCustomElements() {
        const userEls  = document.querySelectorAll('user-query');
        const modelEls = document.querySelectorAll('model-response');

        if (userEls.length === 0 && modelEls.length === 0) return null;

        const messages = [];
        const all = [];

        userEls.forEach((el)  => all.push({ el, role: 'user' }));
        modelEls.forEach((el) => all.push({ el, role: 'assistant' }));
        all.sort((a, b) =>
            a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
        );

        all.forEach(({ el, role }) => pushContent(messages, el, role));
        return messages.length > 0 ? messages : null;
    }

    /**
     * Strategy 2: Data attributes Gemini may use
     */
    function strategyDataAttributes() {
        const turns = document.querySelectorAll('[data-turn-role], [data-speaker]');
        if (turns.length === 0) return null;

        const messages = [];
        turns.forEach((turn) => {
            const r = turn.getAttribute('data-turn-role') ||
                      turn.getAttribute('data-speaker') || '';
            const role = r === 'user' || r === 'human' ? 'user' : 'assistant';
            pushContent(messages, turn, role);
        });

        return messages.length > 0 ? messages : null;
    }

    /**
     * Strategy 3: Class and tag name patterns used by Gemini
     */
    function strategyClassNames() {
        const userSels  = '.user-query, .query-content, [class*="user-query"], [class*="UserQuery"]';
        const modelSels = '.model-response, .response-content, [class*="model-response"], ' +
                          '[class*="ModelResponse"], .conversation-bard-response';

        const userEls  = document.querySelectorAll(userSels);
        const modelEls = document.querySelectorAll(modelSels);

        if (userEls.length === 0 && modelEls.length === 0) return null;

        const messages = [];
        const all = [];

        userEls.forEach((el)  => all.push({ el, role: 'user' }));
        modelEls.forEach((el) => all.push({ el, role: 'assistant' }));
        all.sort((a, b) =>
            a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
        );

        all.forEach(({ el, role }) => pushContent(messages, el, role));
        return messages.length > 0 ? messages : null;
    }

    /**
     * Strategy 4: Generic - scan main conversation area
     * Find all visible text blocks and alternate roles
     */
    function strategyGenericMain() {
        const messages = [];

        // Gemini's main conversation pane
        const main = document.querySelector(
            'chat-window, conversation-container, main, [role="main"]'
        ) || document.body;

        // Look for the conversation turns container
        const turnContainer = main.querySelector(
            '[class*="conversation-turn"], [class*="ConversationTurn"], ' +
            '[class*="chat-turn"], [class*="response-container"]'
        ) || main;

        // Grab paragraphs and response blocks
        const blocks = turnContainer.querySelectorAll(
            'p, [class*="response"], [class*="Response"], ' +
            'message-content, .message-bubble'
        );

        if (blocks.length === 0) return null;

        const seen = new Set();
        let altRole = 'user';

        blocks.forEach((block) => {
            let isChild = false;
            blocks.forEach((other) => {
                if (other !== block && other.contains(block)) isChild = true;
            });
            if (isChild) return;

            const text = (block.innerText || block.textContent || '').trim();
            if (!text || text.length < 10 || seen.has(text)) return;

            seen.add(text);
            messages.push({ role: altRole, content: text, isCode: false });
            altRole = altRole === 'user' ? 'assistant' : 'user';
        });

        return messages.length > 0 ? messages : null;
    }

    /**
     * Extract text and code blocks from an element
     */
    function pushContent(messages, el, role) {
        const codeBlocks = [];
        el.querySelectorAll('pre code, pre, code-block').forEach((code) => {
            const text = (code.innerText || code.textContent || '').trim();
            if (text.length > 10) codeBlocks.push(text);
        });

        const clone = el.cloneNode(true);
        clone.querySelectorAll('pre, code, code-block').forEach((c) => c.remove());
        const text = (clone.innerText || clone.textContent || '').trim();

        if (text.length > 5) {
            messages.push({ role, content: text, isCode: false });
        }
        codeBlocks.forEach((code) => {
            messages.push({ role, content: code, isCode: true });
        });
    }

    // -------------------------------------------------------
    // Trigger detection
    // -------------------------------------------------------

    const TRIGGER_PHRASES = [
        'context window', 'memory limit', 'conversation is long',
        'too long', 'context length', 'exceeds the limit',
        'start a new chat', 'token limit', 'reaching the limit'
    ];

    function isLimitWarning(text) {
        return TRIGGER_PHRASES.some((p) => text.toLowerCase().includes(p));
    }

    function setupObserver() {
        const observer = new MutationObserver((mutations) => {
            if (triggerSent) return;
            for (const m of mutations) {
                for (const node of m.addedNodes) {
                    if (node.nodeType === Node.ELEMENT_NODE &&
                        isLimitWarning(node.textContent || '')) {
                        triggerSent = true;
                        chrome.runtime.sendMessage({ action: 'triggerDetected', platform: PLATFORM });
                        return;
                    }
                }
            }
        });
        observer.observe(document.body, { childList: true, subtree: true });
    }

    // -------------------------------------------------------
    // Toast notification
    // -------------------------------------------------------

    function showToast() {
        if (toastElement) return;
        toastElement = document.createElement('div');
        toastElement.id = 'relay-toast-container';
        toastElement.innerHTML = getToastHTML();
        document.body.appendChild(toastElement);
        toastElement.querySelector('.relay-btn-generate').addEventListener('click', () => {
            chrome.runtime.sendMessage({ action: 'openSidePanelAndGenerate' });
            removeToast();
        });
        toastElement.querySelector('.relay-btn-dismiss').addEventListener('click', removeToast);
    }

    function removeToast() {
        if (toastElement) { toastElement.remove(); toastElement = null; }
    }

    function getToastHTML() {
        return `
            <style>
                #relay-toast-container {
                    position: fixed; bottom: 24px; right: 24px; z-index: 2147483647;
                    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
                }
                .relay-toast {
                    background: #1c2128; border: 1px solid #30363d; border-radius: 12px;
                    padding: 16px 20px; display: flex; align-items: center; gap: 12px;
                    box-shadow: 0 8px 32px rgba(0,0,0,0.4); max-width: 420px;
                    animation: relay-fade-in 0.3s ease-out;
                }
                @keyframes relay-fade-in {
                    from { transform: translateY(16px); opacity: 0; }
                    to   { transform: translateY(0);    opacity: 1; }
                }
                .relay-toast-icon { font-size: 22px; flex-shrink: 0; }
                .relay-toast-body { flex: 1; }
                .relay-toast-title { color: #e6edf3; font-weight: 600; font-size: 14px; }
                .relay-toast-msg   { color: #8b949e; font-size: 13px; margin-top: 2px; }
                .relay-toast-actions { display: flex; gap: 8px; margin-top: 10px; }
                .relay-btn-generate {
                    background: #58a6ff; color: #0d1117; border: none; border-radius: 6px;
                    padding: 6px 14px; font-size: 13px; font-weight: 600; cursor: pointer;
                }
                .relay-btn-generate:hover { background: #79c0ff; }
                .relay-btn-dismiss {
                    background: transparent; color: #8b949e; border: 1px solid #30363d;
                    border-radius: 6px; padding: 6px 14px; font-size: 13px; cursor: pointer;
                }
                .relay-btn-dismiss:hover { color: #e6edf3; border-color: #8b949e; }
            </style>
            <div class="relay-toast">
                <div class="relay-toast-icon">&#128260;</div>
                <div class="relay-toast-body">
                    <div class="relay-toast-title">Relay</div>
                    <div class="relay-toast-msg">Context limit detected - Generate Snapshot?</div>
                    <div class="relay-toast-actions">
                        <button class="relay-btn-generate">Generate Now</button>
                        <button class="relay-btn-dismiss">Dismiss</button>
                    </div>
                </div>
            </div>`;
    }

    // -------------------------------------------------------
    // Message listener
    // -------------------------------------------------------

    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
        if (msg.action === 'scrape') {
            const data = scrapeConversation();
            sendResponse({ platform: PLATFORM, messages: data });
        } else if (msg.action === 'showToast') {
            showToast();
        }
        return true;
    });

    if (document.body) setupObserver();
    else document.addEventListener('DOMContentLoaded', setupObserver);
})();
