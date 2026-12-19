#!/usr/bin/env python3
"""
Automated test runner and headless browser verifier for Kubo PWA.
Uses ONLY Python 3.12 standard library (zero external pip installs).
"""

from __future__ import annotations

import argparse
import base64
import functools
import hashlib
import http.server
import json
import os
import re
import shutil
import socket
import socketserver
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
DEFAULT_SCREENSHOTS_DIR = Path(
    r"C:\Users\Juan Stockl\.gemini\antigravity\brain\2a0fbcd8-d1b3-4780-8449-e5e0941cc403\screenshots"
)

ROUTES = [
    "dashboard",
    "movements",
    "accounts",
    "budgets",
    "recurring",
    "debts",
    "rules",
    "importer",
    "capture",
    "settings",
]

MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".ico": "image/x-icon",
    ".md": "text/plain; charset=utf-8",
}

CHROME_CANDIDATES = [
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
]


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def guess_type(self, path: str) -> str:
        ext = Path(urllib.parse.urlsplit(path).path).suffix.lower()
        return MIME_TYPES.get(ext, super().guess_type(path))

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        super().end_headers()

    def log_message(self, format: str, *args: Any) -> None:
        pass


class ThreadedHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def start_server(root: Path) -> tuple[ThreadedHTTPServer, int]:
    handler = functools.partial(QuietHandler, directory=str(root))
    server = ThreadedHTTPServer(("127.0.0.1", 0), handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, port


def find_browser() -> str:
    for path in CHROME_CANDIDATES:
        if os.path.isfile(path):
            return path
    for name in ("google-chrome", "chromium", "chrome", "msedge"):
        found = shutil.which(name)
        if found:
            return found
    raise RuntimeError("Could not find Chrome or Edge executable.")


# --- Minimal RFC 6455 WebSocket Client (stdlib only) ---

class SimpleCDPClient:
    def __init__(self, ws_url: str, timeout: float = 30.0) -> None:
        parsed = urllib.parse.urlsplit(ws_url)
        host = parsed.hostname or "127.0.0.1"
        port = parsed.port or 80
        path = parsed.path + (f"?{parsed.query}" if parsed.query else "")

        self.sock = socket.create_connection((host, port), timeout=timeout)
        self.sock.settimeout(timeout)
        self.buf = bytearray()
        self._id = 0
        self.events: list[dict[str, Any]] = []

        # Handshake
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        req = (
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {host}:{port}\r\n"
            f"Upgrade: websocket\r\n"
            f"Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            f"Sec-WebSocket-Version: 13\r\n\r\n"
        )
        self.sock.sendall(req.encode("ascii"))

        header_end = -1
        while header_end == -1:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise RuntimeError("WebSocket handshake closed unexpectedly")
            self.buf.extend(chunk)
            header_end = self.buf.find(b"\r\n\r\n")

        header_bytes = bytes(self.buf[:header_end])
        del self.buf[: header_end + 4]
        header_text = header_bytes.decode("iso-8859-1")
        if " 101 " not in header_text.splitlines()[0]:
            raise RuntimeError(f"WebSocket handshake failed: {header_text}")

        expected_accept = base64.b64encode(
            hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode("ascii")).digest()
        ).decode("ascii")
        if expected_accept not in header_text:
            raise RuntimeError("Invalid Sec-WebSocket-Accept header")

    def _read_exact(self, n: int) -> bytes:
        while len(self.buf) < n:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise RuntimeError("WebSocket connection closed while reading")
            self.buf.extend(chunk)
        data = bytes(self.buf[:n])
        del self.buf[:n]
        return data

    def _send_frame(self, opcode: int, payload: bytes) -> None:
        mask = os.urandom(4)
        header = bytearray([0x80 | opcode])
        length = len(payload)
        if length < 126:
            header.append(0x80 | length)
        elif length < 65536:
            header.append(0x80 | 126)
            header.extend(struct.pack("!H", length))
        else:
            header.append(0x80 | 127)
            header.extend(struct.pack("!Q", length))
        header.extend(mask)
        masked = bytearray(length)
        for i, b in enumerate(payload):
            masked[i] = b ^ mask[i & 3]
        self.sock.sendall(bytes(header) + bytes(masked))

    def _recv_message(self) -> str:
        fragments = bytearray()
        while True:
            b1, b2 = self._read_exact(2)
            fin = (b1 & 0x80) != 0
            opcode = b1 & 0x0F
            masked = (b2 & 0x80) != 0
            length = b2 & 0x7F
            if length == 126:
                length = struct.unpack("!H", self._read_exact(2))[0]
            elif length == 127:
                length = struct.unpack("!Q", self._read_exact(8))[0]
            mask = self._read_exact(4) if masked else b""
            payload = self._read_exact(length)
            if masked:
                payload = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))

            if opcode == 0x8:  # Close
                raise RuntimeError("WebSocket closed by remote")
            if opcode == 0x9:  # Ping
                self._send_frame(0xA, payload)
                continue
            if opcode == 0xA:  # Pong
                continue
            fragments.extend(payload)
            if fin:
                return fragments.decode("utf-8", errors="replace")

    def call(self, method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        self._id += 1
        cmd_id = self._id
        msg = {"id": cmd_id, "method": method}
        if params:
            msg["params"] = params
        self._send_frame(0x1, json.dumps(msg).encode("utf-8"))

        while True:
            raw = self._recv_message()
            data = json.loads(raw)
            if data.get("id") == cmd_id:
                if "error" in data:
                    raise RuntimeError(f"CDP error in {method}: {data['error']}")
                return data.get("result", {})
            else:
                self.events.append(data)

    def eval_js(self, expression: str, await_promise: bool = True) -> Any:
        res = self.call(
            "Runtime.evaluate",
            {
                "expression": expression,
                "returnByValue": True,
                "awaitPromise": await_promise,
            },
        )
        if "exceptionDetails" in res:
            details = res["exceptionDetails"]
            text = details.get("text", "JS exception")
            exc = details.get("exception", {})
            desc = exc.get("description") or exc.get("value") or text
            raise RuntimeError(f"JS evaluation error: {desc}")
        return res.get("result", {}).get("value")

    def close(self) -> None:
        try:
            self._send_frame(0x8, b"")
        except OSError:
            pass
        try:
            self.sock.close()
        except OSError:
            pass


# --- Static Checks ---

IMPORT_RE = re.compile(
    r"""(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.{1,2}/[^'"]+)['"]|import\(\s*['"](\.{1,2}/[^'"]+)['"]\s*\)""",
    re.MULTILINE,
)


def strip_comments(src: str) -> str:
    src = re.sub(r"/\*[\s\S]*?\*/", "", src)
    src = re.sub(r"//[^\n]*", "", src)
    return src


def run_static_checks(root: Path) -> dict[str, Any]:
    errors: list[str] = []
    warnings: list[str] = []
    checked_files = 0
    checked_imports = 0

    # 1. manifest.json
    manifest_path = root / "manifest.json"
    if not manifest_path.is_file():
        errors.append("Missing manifest.json")
    else:
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            for key in ("name", "short_name", "start_url", "display", "icons"):
                if key not in manifest:
                    errors.append(f"manifest.json missing required key: {key}")
            for icon in manifest.get("icons", []):
                src = icon.get("src", "").lstrip("./")
                if src and not (root / src).is_file():
                    errors.append(f"manifest.json icon missing on disk: {src}")
        except json.JSONDecodeError as exc:
            errors.append(f"manifest.json invalid JSON: {exc}")

    # 2. sw.js
    sw_path = root / "sw.js"
    if not sw_path.is_file():
        errors.append("Missing sw.js")
    else:
        sw_text = sw_path.read_text(encoding="utf-8")
        if "addEventListener" not in sw_text:
            warnings.append("sw.js does not appear to register service worker event listeners")
        for m in re.finditer(r"""['"](\./[^'"*?#]+\.(?:js|css|json|html|svg|png|webmanifest))['"]""", sw_text):
            rel = m.group(1)[2:]
            if not (root / rel).is_file():
                warnings.append(f"sw.js references missing asset: ./{rel}")

    # 3. ES Module import resolution
    js_files: list[Path] = []
    for folder in ("src", "tests"):
        base = root / folder
        if base.is_dir():
            js_files.extend(sorted(base.rglob("*.js")))

    for js_file in js_files:
        checked_files += 1
        content = strip_comments(js_file.read_text(encoding="utf-8"))
        for match in IMPORT_RE.finditer(content):
            spec = match.group(1) or match.group(2)
            if not spec:
                continue
            checked_imports += 1
            if not spec.endswith(".js"):
                errors.append(f"{js_file.relative_to(root)}: import '{spec}' missing .js extension")
            target = (js_file.parent / spec).resolve()
            if not target.is_file():
                errors.append(f"{js_file.relative_to(root)}: broken import '{spec}' -> {target}")

    return {
        "ok": len(errors) == 0,
        "checked_files": checked_files,
        "checked_imports": checked_imports,
        "errors": errors,
        "warnings": warnings,
    }


def extract_console_issues(events: list[dict[str, Any]]) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    for ev in events:
        method = ev.get("method")
        params = ev.get("params", {})
        if method == "Runtime.exceptionThrown":
            details = params.get("exceptionDetails", {})
            exc = details.get("exception", {})
            desc = exc.get("description") or details.get("text") or "Uncaught exception"
            url = details.get("url", "")
            line = details.get("lineNumber", "")
            errors.append(f"Exception: {desc} ({url}:{line})")
        elif method == "Runtime.consoleAPICalled":
            ctype = params.get("type")
            args = params.get("args", [])
            text = " ".join(str(a.get("value", a.get("description", ""))) for a in args)
            if ctype == "error":
                errors.append(f"ConsoleError: {text}")
            elif ctype == "warning":
                warnings.append(f"ConsoleWarning: {text}")
        elif method == "Log.entryAdded":
            entry = params.get("entry", {})
            if entry.get("level") == "error":
                errors.append(f"LogError: {entry.get('text')} ({entry.get('url', '')})")
    return errors, warnings


def launch_browser(browser_path: str, user_data_dir: str) -> tuple[subprocess.Popen[Any], int]:
    args = [
        browser_path,
        "--headless=new",
        "--disable-gpu",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-networking",
        "--disable-sync",
        "--remote-debugging-port=0",
        f"--user-data-dir={user_data_dir}",
        "about:blank",
    ]
    proc = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    port_file = Path(user_data_dir) / "DevToolsActivePort"
    deadline = time.time() + 15.0
    while time.time() < deadline:
        if port_file.is_file():
            lines = port_file.read_text(encoding="utf-8", errors="ignore").splitlines()
            if lines and lines[0].strip().isdigit():
                return proc, int(lines[0].strip())
        if proc.poll() is not None:
            stderr = proc.stderr.read().decode("utf-8", errors="replace") if proc.stderr else ""
            raise RuntimeError(f"Browser exited early ({proc.returncode}): {stderr}")
        time.sleep(0.1)
    raise RuntimeError("Timed out waiting for DevToolsActivePort")


def get_page_ws_url(debug_port: int) -> str:
    url = f"http://127.0.0.1:{debug_port}/json/list"
    deadline = time.time() + 10.0
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=3) as resp:
                targets = json.loads(resp.read().decode("utf-8"))
                for t in targets:
                    if t.get("type") == "page" and t.get("webSocketDebuggerUrl"):
                        return t["webSocketDebuggerUrl"]
        except Exception:
            time.sleep(0.1)
    raise RuntimeError("Could not retrieve CDP page WebSocket URL")


def wait_for(cdp: SimpleCDPClient, js_expr: str, timeout: float = 20.0, label: str = "condition") -> Any:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            val = cdp.eval_js(js_expr, await_promise=False)
            if val:
                return val
        except Exception:
            pass
        time.sleep(0.15)
    raise RuntimeError(f"Timed out waiting for {label}")


def save_screenshot(cdp: SimpleCDPClient, out_path: Path) -> None:
    res = cdp.call("Page.captureScreenshot", {"format": "png", "fromSurface": True})
    data = base64.b64decode(res["data"])
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(data)


def set_viewport(cdp: SimpleCDPClient, width: int, height: int, mobile: bool, dpr: float = 1.0) -> None:
    cdp.call(
        "Emulation.setDeviceMetricsOverride",
        {
            "width": width,
            "height": height,
            "deviceScaleFactor": dpr,
            "mobile": mobile,
        },
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Run Kubo PWA unit & E2E verification")
    parser.add_argument("--screenshots-dir", type=Path, default=DEFAULT_SCREENSHOTS_DIR)
    parser.add_argument("--skip-e2e", action="store_true", help="Only run unit tests & static checks")
    args = parser.parse_args()

    print("=== [1/4] Static Checks (manifest.json, sw.js, ES module imports) ===")
    static_res = run_static_checks(ROOT_DIR)
    print(f"Checked {static_res['checked_files']} JS files, {static_res['checked_imports']} relative imports")
    for w in static_res["warnings"]:
        print(f"  WARN: {w}")
    for e in static_res["errors"]:
        print(f"  ERROR: {e}")

    server, port = start_server(ROOT_DIR)
    base_url = f"http://127.0.0.1:{port}"
    browser_path = find_browser()
    temp_dir = tempfile.mkdtemp(prefix="kubo_verify_")
    proc: subprocess.Popen[Any] | None = None
    cdp: SimpleCDPClient | None = None

    unit_results: dict[str, Any] = {"total": 0, "passed": 0, "failed": 0, "failures": []}
    e2e_routes: dict[str, Any] = {}
    overflow_issues: list[str] = []
    console_errors: list[str] = []
    console_warnings: list[str] = []
    screenshots: list[str] = []

    try:
        proc, debug_port = launch_browser(browser_path, temp_dir)
        ws_url = get_page_ws_url(debug_port)
        cdp = SimpleCDPClient(ws_url, timeout=30.0)
        cdp.call("Page.enable")
        cdp.call("Runtime.enable")
        cdp.call("Log.enable")

        # 2. Unit tests
        print(f"\n=== [2/4] Unit Tests ({base_url}/tests/runner.html) ===")
        cdp.events.clear()
        cdp.call("Page.navigate", {"url": f"{base_url}/tests/runner.html"})
        wait_for(cdp, "window.__TEST_DONE__ === true", timeout=25.0, label="unit test suite")
        unit_results = cdp.eval_js("window.__TEST_RESULTS__", await_promise=False) or unit_results
        u_err, u_warn = extract_console_issues(cdp.events)
        console_errors.extend([f"[tests] {e}" for e in u_err])
        console_warnings.extend([f"[tests] {w}" for w in u_warn])

        print(f"Unit Tests: {unit_results['passed']}/{unit_results['total']} passed, {unit_results['failed']} failed")
        for f in unit_results.get("failures", []):
            print(f"  FAIL [{f['suite']}] {f['test']}: {f['error']}")

        # 3. E2E Routes & Visual Verification
        if not args.skip_e2e:
            print(f"\n=== [3/4] E2E Route & Viewport Verification ({base_url}/index.html) ===")
            cdp.events.clear()
            set_viewport(cdp, 390, 844, mobile=True, dpr=2.0)
            cdp.call("Page.navigate", {"url": f"{base_url}/index.html"})
            try:
                wait_for(cdp, "Boolean(window.__kubo && window.__kubo.seed)", timeout=20.0, label="Kubo app bootstrap")
            except Exception as exc:
                err_now, warn_now = extract_console_issues(cdp.events)
                print(f"  BOOTSTRAP FAILED: {exc}")
                for e in err_now:
                    print(f"    {e}")
                for w in warn_now:
                    print(f"    {w}")
                console_errors.extend([f"[app] {e}" for e in err_now])
                raise

            # Wait briefly for initial render
            time.sleep(0.5)
            # Load demo data & refresh
            cdp.eval_js(
                "(async () => { await window.__kubo.seed.loadDemoData({ replace: true }); await window.__kubo.refresh(); return true; })()",
                await_promise=True,
            )
            time.sleep(0.5)

            # Mobile checks for all 9 routes
            mobile_shots = {"dashboard", "movements", "accounts", "budgets", "capture", "settings"}
            for route in ROUTES:
                cdp.eval_js(f"window.__kubo.navigate('{route}')", await_promise=False)
                time.sleep(0.4)
                metrics = cdp.eval_js(
                    """(() => {
                        const main = document.getElementById('kubo-view');
                        return {
                            scrollWidth: document.documentElement.scrollWidth,
                            clientWidth: document.documentElement.clientWidth,
                            bodyTextLen: main ? main.innerText.trim().length : 0,
                            hash: location.hash,
                        };
                    })()""",
                    await_promise=False,
                )
                overflow = metrics["scrollWidth"] > metrics["clientWidth"] + 1
                if overflow:
                    overflow_issues.append(
                        f"mobile 390px route '{route}': scrollWidth={metrics['scrollWidth']} > clientWidth={metrics['clientWidth']}"
                    )
                e2e_routes[f"mobile:{route}"] = {
                    "overflow": overflow,
                    "scrollWidth": metrics["scrollWidth"],
                    "clientWidth": metrics["clientWidth"],
                    "textLen": metrics["bodyTextLen"],
                }
                status = "OVERFLOW" if overflow else ("EMPTY" if metrics["bodyTextLen"] < 10 else "OK")
                print(f"  mobile 390x844  /{route:<10} -> {status} (w={metrics['scrollWidth']}/{metrics['clientWidth']}, chars={metrics['bodyTextLen']})")
                if route in mobile_shots:
                    out = args.screenshots_dir / f"mobile_{route}.png"
                    save_screenshot(cdp, out)
                    screenshots.append(str(out))

            # Desktop checks for all 9 routes
            set_viewport(cdp, 1280, 800, mobile=False, dpr=1.0)
            desktop_shots = {"dashboard", "movements", "accounts", "budgets", "importer", "rules", "recurring"}
            for route in ROUTES:
                cdp.eval_js(f"window.__kubo.navigate('{route}')", await_promise=False)
                time.sleep(0.4)
                metrics = cdp.eval_js(
                    """(() => {
                        const main = document.getElementById('kubo-view');
                        return {
                            scrollWidth: document.documentElement.scrollWidth,
                            clientWidth: document.documentElement.clientWidth,
                            bodyTextLen: main ? main.innerText.trim().length : 0,
                        };
                    })()""",
                    await_promise=False,
                )
                overflow = metrics["scrollWidth"] > metrics["clientWidth"] + 1
                if overflow:
                    overflow_issues.append(
                        f"desktop 1280px route '{route}': scrollWidth={metrics['scrollWidth']} > clientWidth={metrics['clientWidth']}"
                    )
                e2e_routes[f"desktop:{route}"] = {
                    "overflow": overflow,
                    "scrollWidth": metrics["scrollWidth"],
                    "clientWidth": metrics["clientWidth"],
                    "textLen": metrics["bodyTextLen"],
                }
                status = "OVERFLOW" if overflow else ("EMPTY" if metrics["bodyTextLen"] < 10 else "OK")
                print(f"  desktop 1280x800 /{route:<10} -> {status} (w={metrics['scrollWidth']}/{metrics['clientWidth']}, chars={metrics['bodyTextLen']})")
                if route in desktop_shots:
                    out = args.screenshots_dir / f"desktop_{route}.png"
                    save_screenshot(cdp, out)
                    screenshots.append(str(out))

            # Verify both light and dark themes on desktop dashboard
            cdp.eval_js("window.__kubo.navigate('dashboard'); window.__kubo.state.applyTheme('light');", await_promise=False)
            time.sleep(0.35)
            out_light = args.screenshots_dir / "desktop_dashboard_light.png"
            save_screenshot(cdp, out_light)
            screenshots.append(str(out_light))

            cdp.eval_js("window.__kubo.navigate('dashboard'); window.__kubo.state.applyTheme('dark');", await_promise=False)
            time.sleep(0.35)
            out_dark = args.screenshots_dir / "desktop_dashboard_dark.png"
            save_screenshot(cdp, out_dark)
            screenshots.append(str(out_dark))

            a_err, a_warn = extract_console_issues(cdp.events)
            console_errors.extend([f"[app] {e}" for e in a_err])
            console_warnings.extend([f"[app] {w}" for w in a_warn])

    finally:
        if cdp:
            cdp.close()
        if proc:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
        server.shutdown()
        shutil.rmtree(temp_dir, ignore_errors=True)

    print("\n=== [4/4] Summary ===")
    empty_routes = [k for k, v in e2e_routes.items() if v["textLen"] < 10]
    summary = {
        "static_ok": static_res["ok"],
        "static_errors": static_res["errors"],
        "static_warnings": static_res["warnings"],
        "unit_total": unit_results["total"],
        "unit_passed": unit_results["passed"],
        "unit_failed": unit_results["failed"],
        "unit_failures": unit_results.get("failures", []),
        "routes_checked": len(e2e_routes),
        "empty_routes": empty_routes,
        "overflow_issues": overflow_issues,
        "console_errors": console_errors,
        "console_warnings": console_warnings,
        "screenshots": screenshots,
    }
    print(f"Console errors: {len(console_errors)} | warnings: {len(console_warnings)}")
    for e in console_errors:
        print(f"  ERROR: {e}")
    for o in overflow_issues:
        print(f"  OVERFLOW: {o}")
    for er in empty_routes:
        print(f"  EMPTY ROUTE: {er}")
    print(f"Screenshots saved: {len(screenshots)} in {args.screenshots_dir}")
    print("KUBO_VERIFY_SUMMARY:" + json.dumps(summary, ensure_ascii=False))

    ok = (
        static_res["ok"]
        and unit_results["failed"] == 0
        and unit_results["total"] > 0
        and len(overflow_issues) == 0
        and len(empty_routes) == 0
        and len(console_errors) == 0
    )
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
