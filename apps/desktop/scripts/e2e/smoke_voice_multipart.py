"""Exercise the built invoice API with synthetic speech, local model fixtures and disposable SQLite.

From the repository root, build @voiceinvoice/desktop, then run this file with Python 3.10+.
Requires Node, pnpm, curl and ffmpeg (flite and libopus). No deployment credentials required.
"""

import argparse
import json
import os
import secrets
import socket
import sqlite3
import subprocess
import tempfile
import time
from email.parser import BytesParser
from email.policy import default
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.error import HTTPError
from urllib.request import Request, urlopen


DESKTOP = Path(__file__).resolve().parents[2]
TRANSCRIPT = "Rechnung an Musterfalter GmbH, demo@example.invalid, zwei Stunden zu je achtzig Euro."
EXTRACTION = {
    "customerName": "Musterfalter GmbH",
    "invoiceNumber": "DEMO-NEO-1",
    "items": [{"description": "Beratung", "quantity": 2, "unitPrice": 80}],
}


def model_fixture(audio):
    class Model(BaseHTTPRequestHandler):
        def do_POST(self):
            body = self.rfile.read(int(self.headers["Content-Length"]))
            if self.path == "/v1/audio/transcriptions":
                header = f'Content-Type: {self.headers["Content-Type"]}\r\n\r\n'
                parts = BytesParser(policy=default).parsebytes(header.encode() + body)
                fields = {p.get_param("name", header="content-disposition"): p.get_payload(decode=True)
                          for p in parts.iter_parts()}
                assert fields["file"] == audio and fields["language"] == b"de"
                assert fields["model"] == b"fixture-speech"
                reply = {"text": TRANSCRIPT}
            elif self.path == "/v1/chat/completions":
                chat = json.loads(body)
                prompt = chat["messages"][0]["content"]
                if chat["model"] == "fixture-vision":
                    assert prompt[1]["image_url"]["url"].startswith("data:image/jpeg;base64,")
                    receipt = dict(party="Papierprobe GmbH", number="PB-01", issue="2027-01-03",
                                   due="2027-01-15", description="Papier", net=10, rate=19, tax=1.9,
                                   gross=11.9, iban="", currency="EUR")
                    reply = {"choices": [{"message": {"content": json.dumps(receipt)}}]}
                else:
                    assert chat["model"] == "fixture-text"
                    assert "[EMAIL]" in prompt and "demo@example.invalid" not in prompt
                    reply = {"choices": [{"message": {"content": json.dumps(EXTRACTION)}}]}
            else:
                self.send_error(404)
                return
            encoded = json.dumps(reply).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(encoded)))
            self.end_headers()
            self.wfile.write(encoded)

    return Model


def exercise(origin, audio_path, db_path, token):
    auth = {"X-VoiceInvoice-Desktop": token}

    def denied(request, status):
        try:
            urlopen(request, timeout=10).close()
        except HTTPError as error:
            assert error.code == status, (error.code, status)
        else:
            raise AssertionError(f"Expected HTTP {status}")

    for headers in ({}, {"X-VoiceInvoice-Desktop": "invalid"}):
        denied(Request(origin + "/api/voice/process", data=b"", headers=headers), 401)
        denied(Request(origin + "/api/agents", headers=headers), 401)
    denied(Request(origin + "/api/agents", data=b'{"type":"grant"}',
                   headers={**auth, "Content-Type": "application/json"}), 400)
    denied(Request(origin + "/api/agents", data=b'{"type":"stop","enabled":true}',
                   headers={**auth, "Origin": "https://example.invalid", "Content-Type": "application/json"}), 403)
    denied(Request(origin + "/api/invoices/save", data=b"",
                   headers={**auth, "Origin": "https://example.invalid"}), 403)
    result = subprocess.check_output(["curl", "--noproxy", "*", "--fail", "--silent", "--show-error",
                                      "-H", f"X-VoiceInvoice-Desktop: {token}",
                                      "-F", f"audio=@{audio_path};type=audio/webm",
                                      origin + "/api/voice/process"])
    # The explicitly unconfigured document route must keep the attachment in the test profile.
    document = json.loads(subprocess.check_output([
        "curl", "--noproxy", "*", "--fail", "--silent", "--show-error",
        "-H", f"X-VoiceInvoice-Desktop: {token}", "-F", "file=@-;filename=demo.txt;type=text/plain",
        origin + "/api/documents/upload"
    ], input=b"synthetic document"))
    stored = db_path.parent / "documents" / (document["documentId"] + ".txt")
    assert document["success"] and document["n8nResponse"] is None
    assert stored.read_bytes() == b"synthetic document"

    draft = json.loads(result)
    invoice = draft["invoice"]
    assert draft["success"] and "[EMAIL]" in draft["transcription"]
    assert invoice["customer"]["name"] == EXTRACTION["customerName"]
    assert (invoice["subtotal"], invoice["taxAmount"], invoice["total"]) == (160, 30.4, 190.4)

    def save_request():
        return Request(origin + "/api/invoices/save", data=json.dumps(draft).encode(),
                          headers={**auth, "Content-Type": "application/json"})

    def save():
        with urlopen(save_request(), timeout=10) as response:
            return json.load(response)

    for field in ("total", "taxAmount", "subtotal"):
        original = invoice[field]
        invoice[field] += 1
        denied(save_request(), 400)
        invoice[field] = original
    invoice["items"][0]["total"] += 1
    denied(save_request(), 400)
    invoice["items"][0]["total"] -= 1
    saved = save()
    assert saved["success"]
    invoice["customer"]["name"] = "Kartonplanet KG"
    try:
        save()
    except HTTPError as error:
        assert error.code == 500
    else:
        raise AssertionError("Duplicate invoice number was accepted")
    with sqlite3.connect(db_path) as db:
        for table in ("Customer", "Invoice", "InvoiceItem"):
            assert db.execute(f'SELECT count(*) FROM "{table}"').fetchone() == (1,)
    print("HTTP 401/403, inconsistent amounts rejected, HTTP 200, identical audio, redacted transcript, 190.40 EUR, save and rollback verified.")
    return saved["invoiceId"]


def check_mcp(origin, db, token, invoice_id):
    script = DESKTOP.parent / "mcp-server/scripts/smoke-voice.mjs"
    draft_id = subprocess.check_output(
        ["node", str(script), str(db), EXTRACTION["customerName"], EXTRACTION["invoiceNumber"], invoice_id],
        text=True, timeout=30
    )
    request = Request(origin + "/api/invoices/" + draft_id, headers={"X-VoiceInvoice-Desktop": token})
    with urlopen(request, timeout=10) as response:
        draft = json.load(response)["invoice"]
    assert draft["id"] == draft_id and draft["status"] == "DRAFT"
    assert draft["customer"]["name"] == EXTRACTION["customerName"]
    assert (draft["netAmount"], draft["taxAmount"], draft["grossAmount"]) == (80, 0, 80)
    assert [item["description"] for item in draft["items"]] == ["Folgetermin"]
    print("MCP read the saved voice invoice. Desktop read the follow-up draft for the same customer.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--with-mcp", action="store_true", help="Check both directions with the built MCP server")
    parser.add_argument("--export-dir", type=Path, help="Check the control center and download synthetic files with Playwright")
    parser.add_argument("--finance", action="store_true", help="Exercise approvals, imports, matching, contracts and accounting")
    args = parser.parse_args()
    if args.finance and not args.export_dir:
        parser.error("--finance needs --export-dir")
    entry = DESKTOP / ".next/standalone/apps/desktop/server.js"
    if not entry.is_file():
        raise SystemExit("Build the desktop app before running this smoke test.")
    with tempfile.TemporaryDirectory() as temp:
        audio = Path(temp, "speech.webm")
        db = Path(temp, "invoice.db")
        db.touch()
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                        "flite=text='Invoice for Example Studio. Two hours at eighty euros.'",
                        "-ar", "48000", "-c:a", "libopus", str(audio)], check=True)
        with ThreadingHTTPServer(("127.0.0.1", 0), model_fixture(audio.read_bytes())) as models:
            Thread(target=models.serve_forever, daemon=True).start()
            token = secrets.token_hex(32)
            env = {**os.environ, "VOICEINVOICE_DESKTOP_TOKEN": token,
                   "VOICEINVOICE_DATA_DIR": temp, "N8N_INGEST_WEBHOOK": "", "DATABASE_URL": "file:" + db.as_posix(), "VOICE_STT_PROVIDER": "neobox",
                   "NEOBOX_VISION_MODEL": "fixture-vision", "NEOBOX_VISION_BASE_URL": "",
                   "NEOBOX_BASE_URL": f"http://127.0.0.1:{models.server_port}/v1",
                   "NEOBOX_STT_BASE_URL": "", "NEOBOX_API_KEY": "", "VOICE_VERTEX_GEMINI_MODEL": "",
                   "NEOBOX_STT_MODEL": "fixture-speech", "NEOBOX_TEXT_MODEL": "fixture-text",
                   "HOSTNAME": "127.0.0.1", "NEXT_TELEMETRY_DISABLED": "1"}
            subprocess.run(["pnpm", "exec", "prisma", "db", "push", "--skip-generate"],
                           env=env, cwd=DESKTOP, check=True)
            with socket.socket() as listener:
                listener.bind(("127.0.0.1", 0))
                port = listener.getsockname()[1]
            origin = f"http://127.0.0.1:{port}"
            child = subprocess.Popen(["node", str(entry)], env={**env, "PORT": str(port)}, cwd=entry.parent)
            try:
                for _ in range(100):
                    if child.poll() is not None:
                        raise RuntimeError("Standalone server exited during startup")
                    try:
                        with socket.create_connection(("127.0.0.1", port), timeout=1):
                            break
                    except OSError:
                        time.sleep(0.1)
                invoice_id = exercise(origin, audio, db, token)
                if args.with_mcp:
                    check_mcp(origin, db, token, invoice_id)
                if args.export_dir:
                    args.export_dir.mkdir(exist_ok=True, parents=True)
                    subprocess.run(["node", str(Path(__file__).with_name("smoke_einvoice.mjs")),
                                    origin, invoice_id, str(args.export_dir)], env=env, check=True, timeout=90)
                    if args.finance:
                        subprocess.run(["node", str(Path(__file__).with_name("smoke_finance.mjs")),
                                        origin, invoice_id, str(args.export_dir)], env=env, check=True, timeout=100)
                        subprocess.run(["node", str(DESKTOP / "tests/finance/mobile-desktop.mjs"),
                                        origin, str(audio)], env=env, check=True, timeout=90)
            finally:
                child.terminate()
                child.wait(timeout=10)
                models.shutdown()


if __name__ == "__main__":
    main()
