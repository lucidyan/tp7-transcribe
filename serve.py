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

    def do_GET(self):
        from posixpath import normpath
        from urllib.parse import unquote
        # Lowercase: macOS filesystem is case-insensitive, so /key.PeM would
        # otherwise bypass the deny check and serve the private key.
        clean = normpath(unquote(self.path.split('?', 1)[0].split('#', 1)[0])).lower()
        parts = clean.split('/')
        if any(p.startswith('.') for p in parts if p) or clean.endswith('.pem'):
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
httpd.socket = context.wrap_socket(httpd.socket, server_side=True)

print(f"TP-7 Transcriber running on https://{HOST}:{PORT}")
print("(Accept the self-signed certificate warning in your browser)")
httpd.serve_forever()
