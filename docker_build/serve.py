#!/usr/bin/env python3

import os
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path

ROOT_DIR = Path(os.environ.get("WEB_ROOT", "/srv/web/dist")).resolve()
PORT = int(os.environ.get("PORT", "8080"))
ENABLE_PERF_HEADERS = os.environ.get("WEB_KERNEL_PERF_HEADERS", "0") == "1"


class KernelStaticHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT_DIR), **kwargs)

    def end_headers(self):
        path = self.path.split("?", 1)[0]

        if path.startswith("/apps/sha256/"):
            self.send_header("Cache-Control", "public, max-age=31536000, immutable")
        elif path.startswith("/channels/"):
            self.send_header("Cache-Control", "public, max-age=60, must-revalidate")

        if ENABLE_PERF_HEADERS:
            self.send_header("Cross-Origin-Opener-Policy", "same-origin")
            self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
            self.send_header("Cross-Origin-Resource-Policy", "same-origin")

        super().end_headers()


if __name__ == "__main__":
    if not ROOT_DIR.exists():
        raise SystemExit(f"missing static root: {ROOT_DIR}")

    server = ThreadingHTTPServer(("0.0.0.0", PORT), KernelStaticHandler)
    print(f"serving {ROOT_DIR} on http://0.0.0.0:{PORT} (perf_headers={'on' if ENABLE_PERF_HEADERS else 'off'})")
    server.serve_forever()
