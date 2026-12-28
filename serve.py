#!/usr/bin/env python3
"""HTTPS server for TP-7 Transcriber (required for Web Bluetooth)."""
import http.server
import ssl
import os
from datetime import datetime

HOST = os.environ.get('HOST', '127.0.0.1')
PORT = int(os.environ.get('PORT', '8443'))

class DevHandler(http.server.SimpleHTTPRequestHandler):
    """Injects build timestamp into app.js for local dev."""

    def end_headers(self):
        # Cross-origin isolation: without these two headers the browser gives the page no shared memory,
        # and the in-browser speech model runs on one processor thread instead of several.
        # A static host that cannot send them (GitHub Pages) still works: WebGPU is unaffected, the processor path is slower.
        # Anything under /noiso/ is the same site without the headers, for trying a page with no shared memory.
        if not getattr(self, 'plain', False):
            self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
            self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
        # A dev server must never hand out yesterday's script: Safari otherwise reuses cached modules and workers.
        if 'Cache-Control' not in getattr(self, '_headers_buffer', [b''])[-1].decode('latin-1', 'ignore'):
            self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def setup(self):
        # See the note where the listening socket is wrapped. A connection that never completes the
        # handshake only costs its own thread, and gives up after a while.
        self.request.settimeout(30)
        try:
            self.request.do_handshake()
        except (ssl.SSLError, OSError):
            pass  # the read that follows fails and closes this connection
        self.request.settimeout(None)
        super().setup()

    def do_POST(self):
        # Dev only: a test page reports its progress here, so a run on a phone can be followed from the
        # computer even when the phone kills the page. Off unless TP7_REPORT_FILE names a file to append to.
        self.plain = self.path.startswith('/noiso/')
        target = os.environ.get('TP7_REPORT_FILE')
        body = self.rfile.read(min(int(self.headers.get('Content-Length') or 0), 20000))
        if target and self.path.rstrip('/').endswith('/__report'):
            with open(target, 'a') as f:
                f.write(datetime.now().strftime('%H:%M:%S ') + body.decode('utf-8', 'replace').replace('\n', ' | ') + '\n')
        self.send_response(204)
        self.end_headers()

    def denied(self):
        from posixpath import normpath
        from urllib.parse import unquote
        # Lowercase: macOS filesystem is case-insensitive, so /key.PeM would
        # otherwise bypass the deny check and serve the private key.
        clean = normpath(unquote(self.path.split('?', 1)[0].split('#', 1)[0])).lower()
        return any(p.startswith('.') for p in clean.split('/') if p) or clean.endswith('.pem')

    def do_HEAD(self):
        self.plain = self.path.startswith('/noiso/')
        if self.plain:
            self.path = self.path[6:]
        if self.denied():
            self.send_error(404)
            return
        return super().do_HEAD()

    def do_GET(self):
        self.plain = self.path.startswith('/noiso/')
        if self.plain:
            self.path = self.path[6:]
        if self.denied():
            self.send_error(404)
            return

        if self.path == '/js/main.js':
            # Inject build time
            try:
                with open('js/main.js', 'r') as f:
                    content = f.read()

                now = datetime.now()
                build_js = f'''const BUILD_TIME = new Date('{now.isoformat()}');
(function showBuildInfo() {{
    const el = document.getElementById('build-info');
    if (!el) return;
    const now = new Date();
    const delta = Math.floor((now - BUILD_TIME) / 1000);
    let ago;
    if (delta < 60) ago = delta + 's ago';
    else if (delta < 3600) ago = Math.floor(delta/60) + 'm ago';
    else if (delta < 86400) ago = Math.floor(delta/3600) + 'h ago';
    else ago = Math.floor(delta/86400) + 'd ago';
    el.textContent = 'Build: ' + BUILD_TIME.toLocaleString() + ' (' + ago + ')';
}})();'''

                content = content.replace('// __BUILD_TIME_INJECT__', build_js)

                self.send_response(200)
                self.send_header('Content-type', 'application/javascript')
                self.send_header('Content-Length', len(content.encode()))
                self.send_header('Cache-Control', 'no-cache')
                self.end_headers()
                self.wfile.write(content.encode())
                return
            except Exception as e:
                print(f"Error injecting build time: {e}")

        return super().do_GET()

class DevServer(http.server.ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True
    # Chromium opens several parallel TLS connections for ES modules.
    request_queue_size = 32


server_address = (HOST, PORT)
httpd = DevServer(server_address, DevHandler)

context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain('cert.pem', 'key.pem')
# The handshake is left to each connection's own thread (DevHandler.setup). Done here, on accept, one
# connection that a browser opens and leaves idle would hold up every request behind it.
httpd.socket = context.wrap_socket(httpd.socket, server_side=True, do_handshake_on_connect=False)

print(f"TP-7 Transcriber running on https://{HOST}:{PORT}")
print("(Accept the self-signed certificate warning in your browser)")
httpd.serve_forever()
