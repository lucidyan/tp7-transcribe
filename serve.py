#!/usr/bin/env python3
"""HTTPS server for TP-7 Transcriber (required for Web Bluetooth)."""
import http.server
import ssl

PORT = 8443

server_address = ('0.0.0.0', PORT)
httpd = http.server.HTTPServer(server_address, http.server.SimpleHTTPRequestHandler)

context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain('cert.pem', 'key.pem')
httpd.socket = context.wrap_socket(httpd.socket, server_side=True)

print(f"TP-7 Transcriber running on https://localhost:{PORT}")
print("(Accept the self-signed certificate warning in your browser)")
httpd.serve_forever()
