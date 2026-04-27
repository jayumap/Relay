/**
 * Relay Extension - ChatGPT Content Script
 *
 * Multi-strategy scraper with progressive fallbacks.
 */

(function () {
    'use strict';

    const PLATFORM = 'chatgpt';
    let triggerSent = false;
    let toastElement = null;

    // -------------------------------------------------------
    // Scraping - multi-strategy
    // -------------------------------------------------------

    function scrapeConversation() {
        return (
            strategyAuthorRole()  ||
            strategyArticles()    ||
            strategyGenericMain() ||
            []
        );
    }

    /**
     * Strategy 1: data-message-author-role attribute (most reliable for ChatGPT)
     */
    function strategyAuthorRole() {
        const turns = document.querySelectorAll('[data-message-author-role]');
        if (turns.length === 0) return null;

        const messages = [];
        turns.forEach((turn) => {
            const attr = turn.getAttribute('data-message-author-role');
            const role = attr === 'user' ? 'user' : 'assistant';
            pushContent(messages, turn, role);
        });

        return messages.length > 0 ? messages : null;
    }

    /**
     * Strategy 2: ChatGPT renders turns inside <article> elements
     * with data-testid="conversation-turn-X"
     */
    function strategyArticles() {
        const articles = document.querySelectorAll(
            'article[data-testid*="conversation-turn"]'
        );
        if (articles.length === 0) return null;

        const messages = [];
        articles.forEach((article, idx) => {
            // Odd-indexed turns are typically user, even are assistant
            // But also check for role indicators in the article
            const roleEl = article.querySelector('[data-message-author-role]');
            let role = 'user';
            if (roleEl) {
                role = roleEl.getAttribute('data-message-author-role') === 'user'
                    ? 'user' : 'assistant';
            } else {
                // Alternate: user starts first
                role = idx % 2 === 0 ? 'user' : 'assistant';
            }
            pushContent(messages, article, role);
        });

        return messages.length > 0 ? messages : null;
    }

    /**
     * Strategy 3: Generic fallback - find all markdown/text blocks
     */
    function strategyGenericMain() {
        const messages = [];
        const main = document.querySelector('main, [role="main"], #__next main') ||
                     document.body;

        // ChatGPT wraps message content in .markdown class
        const blocks = main.querySelectorAll(
            '.markdown, .whitespace-pre-wrap, [class*="prose"], [class*="message-content"]'
        );

        if (blocks.length === 0) return null;

        // Deduplicate and assign alternating roles
        const seen = new Set();
        let altRole = 'user';

        blocks.forEach((block) => {
            // Skip if this block is a child of another block we've already seen
            let isChild = false;
            blocks.forEach((other) => {
                if (other !== block && other.contains(block)) isChild = true;
            });
            if (isChild) return;

            const text = (block.innerText || block.textContent || '').trim();
            if (!text || text.length < 10 || seen.has(text)) return;

            seen.add(text);
            const role = inferRole(block) || altRole;
            pushContent(messages, block, role);
            altRole = role === 'user' ? 'assistant' : 'user';
        });

        return messages.length > 0 ? messages : null;
    }

    /**
     * Walk up ancestors to infer role
     */
    function inferRole(el) {
        let node = el;
        while (node && node !== document.body) {
            const attr = node.getAttribute && node.getAttribute('data-message-author-role');
            if (attr === 'user') return 'user';
            if (attr && attr !== 'user') return 'assistant';

            const cls = (node.className || '').toLowerCase();
            if (cls.includes('user')) return 'user';
            if (cls.includes('assistant') || cls.includes('gpt')) return 'assistant';

            node = node.parentElement;
        }
        return null;
    }

    /**
     * Extract text and code blocks from an element
     */
    function pushContent(messages, el, role) {
        const codeBlocks = [];
        el.querySelectorAll('pre code, pre').forEach((code) => {
            const text = (code.innerText || code.textContent || '').trim();
            if (text.length > 10) codeBlocks.push(text);
        });

        const clone = el.cloneNode(true);
        clone.querySelectorAll('pre, code').forEach((c) => c.remove());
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
        'conversation is getting long', 'context length',
        'message cap', 'usage cap', 'limit reached',
        'too many messages', "you've reached", 'try again later',
        'rate limit', 'reduce the length', 'conversation too long'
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
