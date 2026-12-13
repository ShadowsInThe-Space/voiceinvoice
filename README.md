# 🎙️ VoiceInvoice

> Dictate an invoice, review its line items and save it locally. The desktop invoice flow supports self-hosted German speech recognition and invoice extraction.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Status: Production Beta](https://img.shields.io/badge/Status-Production%20Beta-success)](#status)

Die Desktop-App erzeugt aus einer Aufnahme zunächst einen prüfbaren Entwurf. Erst die Bestätigung speichert die Rechnung und ihre Positionen in SQLite.

## Sprachverarbeitung konfigurieren

Der Desktop-Server liest die Variablen aus seiner Prozessumgebung. Für die Neobox in Frankfurt braucht er `NEOBOX_BASE_URL` (inklusive `/v1`), `NEOBOX_STT_MODEL` und `NEOBOX_TEXT_MODEL`. Die Modellnamen müssen zu den dort geladenen Modellen passen. Ein eigener Sprachserver kann über `NEOBOX_STT_BASE_URL` angebunden werden. Beispiele stehen in [.env.example](.env.example).

- Standardmäßig verarbeitet die Neobox das Audio über `POST /v1/audio/transcriptions` und den Rechnungstext über `POST /v1/chat/completions`. Ein Fehler der lokalen Spracherkennung beendet die Anfrage. Eine neue Aufnahme lässt sich manuell starten.
- `VOICE_STT_PROVIDER=chirp` wählt Google für die Spracherkennung aus. Dabei erhält der Frankfurter Recognizer die Aufnahme. Dafür werden `GOOGLE_CLOUD_PROJECT`, Application Default Credentials und ein verfügbarer Chirp-Recognizer benötigt.
- `VOICE_VERTEX_GEMINI_MODEL` aktiviert optional Gemini als Ersatz für die **Textextraktion**. Vor der Übertragung an Vertex AI in `europe-west3` maskiert die App erkannte Kontaktdaten und lokal bekannte Kundennamen. Freitext kann weiterhin Personenbezug enthalten. Ohne brauchbare Modellantwort bleibt der Text als manuell bearbeitbare Position erhalten.

## Features

Das [Finanzbüro](docs/finanzbuero.md) verbindet Belegeingang, Freigabe, Archiv, Bankabgleich und DATEV-Export. Unter **Briefing** zeigt es offene Posten, Fristen und Steuerszenarien. Kundenprofile und Verträge liefern Vorlagen für den Finanzdialog.

- [Angebote und Projektzeiten](docs/p2-offers.md) sowie [Teilzahlungen, Gutschriften und Abschläge](docs/p2-accounting.md)
- [Postfach und PSD2-Bankabruf](docs/p2-connectors.md) und [verschlüsseltes Kundenportal](docs/p2-portal.md)
- [Mobile Offline-App](docs/p2-mobile.md) sowie [Mandanten und verschlüsselte Backups](docs/p2-profiles.md)

- **[E-Rechnung](docs/e-rechnung.md)** — Gespeicherte Rechnungen lokal als XRechnung oder ZUGFeRD herunterladen.
- **[Agenten-Kontrollzentrum](apps/mcp-server/README.md#agenten-kontrollzentrum)** — Zugriffe im Desktop-Profil einschränken, Entwürfe freigeben und neue Aufrufe sperren.
- **[MCP für KI-Agenten](apps/mcp-server/README.md)** — Rechnungen lokal berechnen und prüfen. Zugriff auf das Desktop-Profil und das Anlegen von Entwürfen erfordern eine separate Freigabe.
- **Voice-to-Invoice** — Rechnungen per Sprache erstellen (Neobox, optional regionale Google-Dienste)
- **Datenschutz im Rechnungsablauf** — serverseitige Redaktion und getrennte Anbieterwahl für Audio und Text
- **RAG-Chat** — Fragen zu eigenen Rechnungen und Dokumenten stellen
- **Offline-First** — SQLite lokal. Ohne authentifizierten Mandanten bleibt der Desktop-Sync offline
- **Workflow-Automatisierung** — Zahlungserinnerungen und Business-Logik via n8n; Telefon-Agent vorbereitet
- **Lizenzierung** — Stripe-Integration mit automatischer Lizenzgenerierung

## Tech Stack

| Komponente | Technologie                                           |
| ---------- | ----------------------------------------------------- |
| Desktop    | Electron, Next.js, React, Tailwind, shadcn/ui         |
| Backend    | Fastify, Node.js                                      |
| KI         | Neobox, optional Chirp und regionales Vertex AI       |
| Datenbank  | Prisma, SQLite (lokal), PostgreSQL (Cloud, mTLS-Sync) |
| Workflow   | n8n, Stripe                                           |

## Struktur

```
apps/
├── desktop/           # Electron + Next.js Desktop-App
├── mcp-server/        # Werkzeuge für KI-Agenten
└── proxy-server/      # Fastify-Backend
packages/
├── agent-control/     # Rechte und Freigaben im lokalen Profil
├── ai-orchestrator/   # Gemini + Chirp-3-Integration
├── database/          # Prisma-Clients (SQLite + PostgreSQL)
├── financial-engine/  # Dezimalberechnung für Desktop, Backend und MCP
├── privacy-engine/    # Dual-Layer-Anonymisierung
└── shared-types/      # Zod-Schemas + TypeScript-Typen
```

## Entwicklung

Die Workspace-CI verwendet Node 22 und pnpm 8.15.0. Für die Entwicklung mit Electron und den Installer wird mindestens Node 22.12 benötigt. Der separate MCP-Workflow testet zusätzlich mit Node 20.20.2. Die Paketierung erzeugt eine leere SQLite-Datenbank aus dem Prisma-Schema. Die installierte App kopiert sie nur beim ersten Start ins Benutzerverzeichnis.

Im Paket erzeugt Electron bei jedem Start einen zufälligen API-Schlüssel. Nur das App-Fenster erhält ihn über die Netzwerkebene für den lokalen API-Aufruf. Der separat gestartete Entwicklungsserver ist für lokale Tests vorgesehen. Er hat keine solche Anmeldung und darf nicht ins Netz freigegeben werden.

```bash
pnpm install
pnpm db:generate
pnpm build --filter="./packages/*"
# In apps/desktop/.env die lokale DATABASE_URL und die Neobox-Werte setzen.
pnpm --filter @voiceinvoice/desktop db:push
pnpm --filter @voiceinvoice/desktop dev

pnpm ci:validate            # Prisma, Lint, Typecheck, Tests mit Coverage, Build
pnpm --filter @voiceinvoice/desktop build:electron   # Release-Build
```

## Gemeinsamer Test für Desktop und MCP

Nach `pnpm ci:validate` startet `python3 apps/desktop/scripts/e2e/smoke_voice_multipart.py --with-mcp` den gebauten Desktop-Server und zwei lokale KI-Testendpunkte. Der Test lädt eine synthetische Aufnahme hoch, bestätigt eine Rechnung über 190,40 € und liest sie über den echten MCP-Client. Der Client legt für denselben Kunden einen weiteren Entwurf über 80,00 € mit 0 % Umsatzsteuer an. Die Desktop-API prüft den Entwurf. Die temporäre SQLite-Datenbank wird danach gelöscht. Der MCP-Server erhält keinen Desktop-API-Schlüssel.

## Status

Der Sprachablauf lässt sich nach dem Build mit `python3 apps/desktop/scripts/e2e/smoke_voice_multipart.py` prüfen. Der Test benötigt Python 3.10+, curl und ffmpeg mit flite und libopus. Für den verpackten Linux-Desktop gibt es zusätzlich `python3 -B apps/desktop/scripts/e2e/smoke_voice_electron.py /pfad/zu/linux-unpacked/voiceinvoice-enterprise` mit Python Playwright. Beide verwenden synthetische Daten und lokale Testdienste.

Der Desktop-IPC-Sync bleibt bis zur Anbindung einer authentifizierten Sitzung inaktiv. Die Speicherung verschlüsselter Dokumente im Proxy ist derzeit flüchtig. Der autonome Telefon-Agent ist nicht aktiviert. Die Serverrouten für Dokumente und Workflows benötigen für eine Weiterleitung explizite HTTPS-Webhooks aus der Prozessumgebung (siehe `.env.example`).

## Lizenz

[MIT](LICENSE) — Shadows-In-The-Space
