/**
 * Relay Extension - Model Worker (ES Module)
 *
 * This file MUST be loaded as a module worker ({type: 'module'}).
 * It imports Transformers.js from the locally bundled copy so that
 * Chrome's extension CSP (script-src 'self') is satisfied.
 *
 * The model weights are still downloaded from HuggingFace at runtime
 * via fetch() - that is data, not scripts, so CSP does not block it.
 *
 * Communication protocol (postMessage):
 *   IN:  { type: 'generate', conversation: [...], systemPrompt: '...' }
 *   OUT: { type: 'status',   message: '...' }
 *   OUT: { type: 'progress', data: { status, file, progress, loaded, total } }
 *   OUT: { type: 'result',   snapshot: '...' }
 *   OUT: { type: 'error',    message: '...' }
 */

// Static import from the locally bundled file.
// 'self' origin is allowed by the extension CSP.
import { pipeline, env } from './transformers.min.js';

// -------------------------------------------------------
// Transformers.js environment configuration
// -------------------------------------------------------

// Allow model downloads from HuggingFace Hub (fetch, not script, so CSP allows it)
env.allowRemoteModels = true;
env.allowLocalModels  = false;

// Point the ONNX WASM runtime to the same package version on jsDelivr.
// These are fetched as binary data via fetch(), NOT as scripts,
// so they are NOT blocked by script-src CSP.
env.backends.onnx.wasm.wasmPaths =
    'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3/dist/';

// Use single thread for stability in extension workers
env.backends.onnx.wasm.numThreads = 1;

// -------------------------------------------------------
// Constants
// -------------------------------------------------------

const MODEL_ID = 'HuggingFaceTB/SmolLM2-360M-Instruct';

// Maximum characters fed to the model (keeps within SmolLM2's 8192 token window)
const MAX_INPUT_CHARS = 20000;

// -------------------------------------------------------
// State
// -------------------------------------------------------

let generator = null;

// -------------------------------------------------------
// Model initialization
// -------------------------------------------------------

/**
 * Initialize the text-generation pipeline.
 * Downloads the model on first use (shows progress), then caches in IndexedDB.
 */
async function initModel() {
    if (generator) return;

    self.postMessage({ type: 'status', message: 'Loading AI model (first time downloads ~300 MB)...' });

    generator = await pipeline('text-generation', MODEL_ID, {
        dtype: 'q4',        // Quantized for smaller download and faster inference
        progress_callback: (progressData) => {
            self.postMessage({ type: 'progress', data: progressData });
        },
    });

    self.postMessage({ type: 'status', message: 'Model ready.' });
}

// -------------------------------------------------------
// Conversation preparation
// -------------------------------------------------------

/**
 * Smart truncation for long conversations:
 *   first 15% + all code blocks from middle + last 35%
 * Stays within the model's context window.
 */
function prepareConversationText(conversation) {
    if (!conversation || conversation.length === 0) return '';

    const total = conversation.length;

    if (total <= 30) {
        return conversation.map(formatMessage).join('\n\n');
    }

    const firstCount = Math.ceil(total * 0.15);
    const lastCount  = Math.ceil(total * 0.35);
    const firstSlice = conversation.slice(0, firstCount);
    const lastSlice  = conversation.slice(total - lastCount);
    const middleCode = conversation
        .slice(firstCount, total - lastCount)
        .filter((m) => m.isCode);

    const parts = [];
    parts.push('--- Beginning of conversation ---');
    firstSlice.forEach((m) => parts.push(formatMessage(m)));

    if (middleCode.length > 0) {
        parts.push('\n--- Key code from middle ---');
        middleCode.forEach((m) => parts.push(formatMessage(m)));
    }

    parts.push('\n--- Recent conversation ---');
    lastSlice.forEach((m) => parts.push(formatMessage(m)));

    let text = parts.join('\n\n');

    if (text.length > MAX_INPUT_CHARS) {
        text = text.slice(0, MAX_INPUT_CHARS) + '\n\n[Truncated]';
    }

    return text;
}

function formatMessage(msg) {
    const label = msg.role === 'user' ? '[Human]' : '[Assistant]';
    return msg.isCode
        ? label + ' (code):\n```\n' + msg.content + '\n```'
        : label + ': ' + msg.content;
}

// -------------------------------------------------------
// Snapshot generation
// -------------------------------------------------------

async function generateSnapshot(conversation, systemPrompt) {
    self.postMessage({ type: 'status', message: 'Reading conversation...' });

    const conversationText = prepareConversationText(conversation);
    if (!conversationText) {
        throw new Error('No conversation content to process.');
    }

    self.postMessage({ type: 'status', message: 'Generating snapshot...' });

    const userMessage =
        'Here is the conversation to create a snapshot for:\n\n' +
        conversationText +
        '\n\nGenerate the structured snapshot now.';

    const output = await generator(
        [
            { role: 'system', content: systemPrompt },
            { role: 'user',   content: userMessage  },
        ],
        {
            max_new_tokens: 1200,
            temperature:    0.3,
            do_sample:      true,
            top_p:          0.9,
        }
    );

    // Extract the generated text - handle both chat and plain formats
    let result = '';

    if (Array.isArray(output) && output.length > 0) {
        const generated = output[0].generated_text;
        if (Array.isArray(generated)) {
            // Chat format: array of {role, content} objects
            // The assistant's reply is always the last entry
            const last = generated[generated.length - 1];
            result = (last && last.role === 'assistant')
                ? (last.content || '')
                : (last && last.text) || '';
        } else if (typeof generated === 'string') {
            result = generated;
        }
    }

    if (!result || result.trim().length === 0) {
        throw new Error('Model returned an empty response. Try regenerating.');
    }

    return result.trim();
}

// -------------------------------------------------------
// Message handler
// -------------------------------------------------------

self.onmessage = async function (e) {
    const { type, conversation, systemPrompt } = e.data;
    if (type !== 'generate') return;

    try {
        await initModel();
        const snapshot = await generateSnapshot(conversation, systemPrompt);
        self.postMessage({ type: 'result', snapshot });
    } catch (err) {
        self.postMessage({
            type: 'error',
            message: err.message || 'An unknown error occurred in the AI worker.'
        });
    }
};
