"""Run a packaged Linux executable with a synthetic microphone and loopback model fixtures.

Requires Python Playwright. Pass the path to linux-unpacked/voiceinvoice-enterprise.
The packaged server requires a free port 3000. No user profile or model credentials are needed.
"""

import os
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
from email.parser import BytesParser
from email.policy import default
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright
from smoke_voice_multipart import model_fixture


def exercise(page, audio):
    def intercept(route):
        if urlparse(route.request.url).hostname != "127.0.0.1":
            route.abort()
            return
        if route.request.url.endswith("/api/voice/process"):
            header = f'Content-Type: {route.request.headers["content-type"]}\r\n\r\n'
            data = BytesParser(policy=default).parsebytes(header.encode() + route.request.post_data_buffer)
            audio.extend(next(data.iter_parts()).get_payload(decode=True))
        route.continue_()

    page.set_default_timeout(15000)
    page.wait_for_url("http://127.0.0.1:3000/**")
    page.route("**/*", intercept)
    page.goto("http://127.0.0.1:3000/invoices/new")
    page.get_by_role("button", name="Aufnahme starten").click()
    stop = page.get_by_role("button", name="Aufnahme stoppen")
    expect(stop).to_be_visible()
    page.wait_for_timeout(1200)  # Capture several MediaRecorder frames.
    with page.expect_response("**/api/voice/process") as response:
        stop.click()
    assert response.value.status == 200 and len(audio) > 100
    expect(page.get_by_text("DEMO-NEO-1", exact=True)).to_be_visible()
    total = page.get_by_test_id("invoice-total")
    expect(total).to_have_text("190,40 €")
    page.get_by_role("button", name="Manuell anpassen").click()
    page.locator("#taxRate").select_option("0")
    page.get_by_role("button", name="Rechnung erstellen", exact=True).click()
    expect(total).to_have_text("160,00 €")
    with page.expect_response("**/api/invoices/save") as saved:
        page.get_by_role("button", name="Dokument Finalisieren").click()
    assert saved.value.status == 200 and saved.value.json()["success"]


def main(executable):
    audio = bytearray()
    with tempfile.TemporaryDirectory() as tmp, ThreadingHTTPServer(
        ("127.0.0.1", 0), model_fixture(audio)
    ) as models:
        Thread(target=models.serve_forever, daemon=True).start()
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        env = {
            "PATH": os.environ["PATH"], "HOME": tmp, "XDG_CONFIG_HOME": tmp, "XDG_CACHE_HOME": tmp,
            "NODE_ENV": "production", "VOICE_STT_PROVIDER": "neobox",
            "NEOBOX_BASE_URL": f"http://127.0.0.1:{models.server_port}/v1",
            "NEOBOX_STT_MODEL": "fixture-speech", "NEOBOX_TEXT_MODEL": "fixture-text",
        }
        child = subprocess.Popen([
            executable, "--ozone-platform=headless", "--disable-gpu",
            f"--remote-debugging-port={port}", "--use-fake-device-for-media-stream",
            "--use-fake-ui-for-media-stream", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
        ], env=env)
        try:
            with sync_playwright() as pw:
                for _ in range(100):
                    if child.poll() is not None:
                        raise RuntimeError("Electron stopped during startup")
                    try:
                        with socket.create_connection(("127.0.0.1", port), timeout=1):
                            break
                    except OSError:
                        time.sleep(0.2)
                browser = pw.chromium.connect_over_cdp(f"http://127.0.0.1:{port}")
                context = browser.contexts[0]
                page = context.pages[0] if context.pages else context.wait_for_event("page")
                exercise(page, audio)
                database, = Path(tmp).rglob("voiceinvoice.db")
                with sqlite3.connect(database) as db:
                    rows = db.execute('SELECT number, taxRate, total FROM "Invoice"').fetchall()
                    assert rows == [("DEMO-NEO-1", 0, 160)]
                print("Electron verified: identical audio, 190.40 EUR preview, 0% edit, 160 EUR saved.")
        finally:
            child.terminate()
            try:
                child.wait(timeout=10)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
            models.shutdown()


if __name__ == "__main__":
    main(sys.argv[1])
