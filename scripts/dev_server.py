#!/usr/bin/env python3
"""Minimal zero-dependency local dev server for Kubo PWA."""

import argparse
import functools
import mimetypes
import os
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

# Explicit MIME types so ES modules and manifests always load reliably on Windows
EXPLICIT_MIME_TYPES = {
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".html": "text/html; charset=utf-8",
    ".woff2": "font/woff2",
    ".wasm": "application/wasm",
}

for ext, mime in EXPLICIT_MIME_TYPES.items():
    mimetypes.add_type(mime, ext)


class KuboRequestHandler(SimpleHTTPRequestHandler):
    def guess_type(self, path):
        _, ext = os.path.splitext(path)
        ext = ext.lower()
        if ext in EXPLICIT_MIME_TYPES:
            return EXPLICIT_MIME_TYPES[ext]
        return super().guess_type(path)

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def do_GET(self):
        # Cleanly serve index.html for root or query-string entry URLs (e.g. /?share=1)
        clean_path = self.path.split("?", 1)[0].split("#", 1)[0]
        if clean_path == "/" or clean_path == "":
            self.path = "/index.html" + (
                "?" + self.path.split("?", 1)[1] if "?" in self.path else ""
            )
        super().do_GET()

    def log_message(self, format_str, *args):
        sys.stdout.write(f"[kubo] {self.address_string()} - {format_str % args}\n")
        sys.stdout.flush()


def main():
    parser = argparse.ArgumentParser(description="Servidor local de desarrollo para Kubo PWA")
    parser.add_argument("--host", default="127.0.0.1", help="Host de escucha (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8000, help="Puerto HTTP (default: 8000)")
    args = parser.parse_args()

    # Serve repository root regardless of current working directory
    repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    handler = functools.partial(KuboRequestHandler, directory=repo_root)

    server = ThreadingHTTPServer((args.host, args.port), handler)
    print(f"Kubo dev server activo en http://{args.host}:{args.port}")
    print(f"Sirviendo archivos desde: {repo_root}")
    print("Presiona Ctrl+C para detener.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nDeteniendo servidor...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
