/**
 * Relay Extension - Claude.ai Content Script
 *
 * Multi-strategy scraper with progressive fallbacks.
 * Claude's DOM changes often - we try specific selectors first,
 * then progressively more generic approaches.
 */

(function () {
    'use strict';

    const PLATFORM = 'claude';
    let triggerSent = false;
    let toastElement = null;

    // -------------------------------------------------------
    // Scraping - multi-strategy
    // -------------------------------------------------------

    function scrapeConversation() {
        // Try each strategy in order until we get messages
        return (
            strategyTestId()         ||
            strategyClasses()        ||
            strategyProseBlocks()    ||
            strategyGenericMain()    ||
            []
        );
    }

    /**
     * Strategy 1: data-testid attributes (most specific)
     * Claude uses "human-turn" and "claude-turn" (NOT "assistant-turn")
     */
    function strategyTestId() {
        const messages = [];

        // Try human-turn / claude-turn  (primary)
        const humanTurns     = document.querySelectorAll('[data-testid="human-turn"]');
        const claudeTurns    = document.querySelectorAll('[data-testid="claude-turn"]');

        // Also try contains-style variants
        const humanContains  = document.querySelectorAll('[data-testid*="human-turn"]');
        const claudeContains = document.querySelectorAll('[data-testid*="claude-turn"], [data-testid*="assistant-turn"]');

        const userEls  = humanTurns.length  ? humanTurns  : humanContains;
        const aiEls    = claudeTurns.length ? claudeTurns : claudeContains;

        if (userEls.length === 0 && aiEls.length === 0) return null;

        // Merge and sort by DOM order
        const all = [];
        userEls.forEach((el) => all.push({ el, role: 'user' }));
        aiEls.forEach((el)   => all.push({ el, role: 'assistant' }));
        all.sort((a, b) => a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);

        all.forEach(({ el, role }) => pushContent(messages, el, role));
        return messages.length > 0 ? messages : null;
    }

    /**
     * Strategy 2: Common Claude class names
     */
    function strategyClasses() {
        const messages = [];

        // Various class patterns Claude has used over time
        const selectors = [
            '.human-turn',
            '.assistant-turn',
            '[class*="HumanTurn"]',
            '[class*="AssistantTurn"]',
            '[class*="human_turn"]',
            '[class*="assistant_turn"]',
        ];

        const userSels = '.human-turn, [class*="HumanTurn"], [class*="human_turn"]';
        const aiSels   = '.assistant-turn, [class*="AssistantTurn"], [class*="assistant_turn"]';

        const userEls = document.querySelectorAll(userSels);
        const aiEls   = document.querySelectorAll(aiSels);

        if (userEls.length === 0 && aiEls.length === 0) return null;

        const all = [];
        userEls.forEach((el) => all.push({ el, role: 'user' }));
        aiEls.forEach((el)   => all.push({ el, role: 'assistant' }));
        all.sort((a, b) => a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);

        all.forEach(({ el, role }) => pushContent(messages, el, role));
        return messages.length > 0 ? messages : null;
    }

    /**
     * Strategy 3: Find prose/markdown blocks and infer roles from their containers
     * Claude wraps responses in .prose class elements
     */
    function strategyProseBlocks() {
        const messages = [];

        // Find .prose elements - these are Claude's response blocks
        const proseBlocks = document.querySelectorAll('.prose');
        if (proseBlocks.length === 0) return null;

        proseBlocks.forEach((prose) => {
            const role = inferRoleFromAncestors(prose);
            pushContent(messages, prose, role);
        });

        return messages.length > 0 ? messages : null;
    }

    /**
     * Strategy 4: Generic scan of the main conversation area.
     * Finds all substantial text blocks and alternates user/assistant.
     */
    function strategyGenericMain() {
        const messages = [];

        // Claude renders everything in the main element
        const main = document.querySelector('main') ||
                     document.querySelector('[class*="conversation"]') ||
                     document.querySelector('[class*="thread"]') ||
                     document.body;

        if (!main) return null;

        // Grab all significant text containers that are direct children or
        // near-direct children of the conversation wrapper
        const candidates = main.querySelectorAll(
            'div > p, div > pre, [class*="message"], [class*="Message"], ' +
            '[class*="turn"], [class*="Turn"], [class*="chat"]'
        );

        if (candidates.length === 0) return null;

        // Deduplicate by only taking nodes that have substantial text
        // and aren't parents/children of each other
        const seen = new Set();
        let altRole = 'user';

        candidates.forEach((el) => {
            const text = (el.innerText || el.textContent || '').trim();
            if (!text || text.length < 20 || seen.has(text)) return;

            // Skip if this element entirely contains another candidate (parent check)
            let isParent = false;
            candidates.forEach((other) => {
                if (other !== el && el.contains(other)) isParent = true;
            });
            if (isParent) return;

            seen.add(text);
            messages.push({ role: altRole, content: text, isCode: false });
            altRole = altRole === 'user' ? 'assistant' : 'user';
        });

        return messages.length > 0 ? messages : null;
    }

    /**
     * Walk up an element's ancestors to guess user vs assistant role
     */
    function inferRoleFromAncestors(el) {
        let node = el;
        while (node && node !== document.body) {
            const testId  = (node.getAttribute('data-testid') || '').toLowerCase();
            const cls     = (node.className || '').toLowerCase();
            const tagName = (node.tagName || '').toLowerCase();

            if (testId.includes('human') || cls.includes('human') || cls.includes('user-')) return 'user';
            if (testId.includes('claude') || testId.includes('assistant') ||
                cls.includes('assistant') || cls.includes('claude-')) return 'assistant';

            node = node.parentElement;
        }
        return 'assistant'; // default: assume it's an AI response
    }

    /**
     * Extract text and code blocks from an element, push to messages array.
     * Avoids duplicating code blocks that are already inside the text.
     */
    function pushContent(messages, el, role) {
        // Extract code blocks verbatim first
        const codeBlocks = [];
        el.querySelectorAll('pre code, pre').forEach((code) => {
            const text = (code.innerText || code.textContent || '').trim();
            if (text.length > 10) codeBlocks.push(text);
        });

        // Get plain text by cloning and removing code elements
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
        'usage limit', 'message limit', 'rate limit',
        "you've reached", 'limit reached', 'running low',
        '90%', 'almost out of', 'upgrade to continue',
        'context window', 'conversation is getting long'
    ];

    function isLimitWarning(text) {
        const lower = text.toLowerCase();
        return TRIGGER_PHRASES.some((p) => lower.includes(p));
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
