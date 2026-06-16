// Fetch Mock for TP-7 Transcriber Tests
// =======================================
// Intercepts window.fetch with configurable responses.
// Exposes window.__fetchMock for test control.

(function () {
  'use strict';

  const originalFetch = window.fetch;

  const defaultResponse = {
    text: 'Hello world this is a test transcription.',
    words: [
      { word: 'Hello', text: 'Hello', start: 0, end: 0.5 },
      { word: 'world', text: 'world', start: 0.5, end: 1.0 },
      { word: 'this', text: 'this', start: 1.1, end: 1.3 },
      { word: 'is', text: 'is', start: 1.3, end: 1.5 },
      { word: 'a', text: 'a', start: 1.5, end: 1.6 },
      { word: 'test', text: 'test', start: 1.6, end: 2.0 },
      { word: 'transcription.', text: 'transcription.', start: 2.0, end: 3.0 }
    ],
    segments: [
      { text: 'Hello world', start: 0, end: 1.0 },
      { text: 'this is a test transcription.', start: 1.1, end: 3.0 }
    ]
  };

  let errorPatterns = {};
  let delayMs = 0;
  let allRequests = [];
  let lastRequest = null;
  let passthrough = false;

  async function mockFetch(url, options) {
    const urlStr = typeof url === 'string' ? url : url.toString();

    // Pass through local requests (serve.py, module loading)
    if (urlStr.startsWith('/') || urlStr.includes('localhost') || urlStr.includes('127.0.0.1')) {
      return originalFetch(url, options);
    }

    // Capture request details
    const req = {
      url: urlStr,
      method: (options && options.method) || 'GET',
      redirect: options && options.redirect,
      headers: {},
      body: options && options.body,
      bodyEntries: null
    };

    // Extract headers
    if (options && options.headers) {
      if (options.headers instanceof Headers) {
        options.headers.forEach((v, k) => { req.headers[k] = v; });
      } else {
        Object.assign(req.headers, options.headers);
      }
    }

    // Extract FormData entries
    if (options && options.body instanceof FormData) {
      req.bodyEntries = {};
      options.body.forEach((value, key) => {
        if (value instanceof File || value instanceof Blob) {
          req.bodyEntries[key] = { name: value.name, type: value.type, size: value.size };
        } else {
          req.bodyEntries[key] = value;
        }
      });
    }

    lastRequest = req;
    allRequests.push(req);

    // Check error patterns
    for (const [pattern, errorConfig] of Object.entries(errorPatterns)) {
      if (urlStr.includes(pattern)) {
        if (errorConfig.throw) {
          throw new TypeError(errorConfig.throw);
        }
        if (delayMs > 0) await new Promise(r => setTimeout(r, delayMs));
        return new Response(errorConfig.text || 'Error', {
          status: errorConfig.status || 500,
          statusText: errorConfig.statusText || 'Internal Server Error'
        });
      }
    }

    // Default: return transcription response
    if (delayMs > 0) await new Promise(r => setTimeout(r, delayMs));

    return new Response(JSON.stringify(defaultResponse), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  window.fetch = mockFetch;

  window.__fetchMock = {
    get lastRequest() { return lastRequest; },
    get allRequests() { return allRequests; },
    get defaultResponse() { return defaultResponse; },
    __originalFetch: originalFetch,

    /** Configure an error response for URLs matching pattern */
    setError(pattern, status, text) {
      errorPatterns[pattern] = { status, text, statusText: `Error ${status}` };
    },

    /** Configure a network-level error (fetch throws) */
    setNetworkError(pattern, message) {
      errorPatterns[pattern] = { throw: message || 'Failed to fetch' };
    },

    /** Set artificial delay for all mock responses */
    setDelay(ms) { delayMs = ms; },

    /** Clear all error patterns */
    clearErrors() { errorPatterns = {}; },

    /** Clear request history */
    clearRequests() {
      allRequests = [];
      lastRequest = null;
    },

    /** Reset everything */
    reset() {
      allRequests = [];
      lastRequest = null;
      errorPatterns = {};
      delayMs = 0;
      passthrough = false;
    }
  };

})();
