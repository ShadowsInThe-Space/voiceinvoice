# VoiceInvoice

**Turn a spoken invoice into a draft you can review before saving.** VoiceInvoice is a desktop prototype for freelancers and small teams. It focuses on German-language dictation and keeps invoice storage in a local SQLite database.

## From voice to invoice

1. Record a short description of the work, quantities and prices.
2. Transcribe the recording and extract structured invoice fields and line items.
3. Check and correct the draft before confirming it. Only confirmation saves the invoice and its line items in the desktop database.

The repository also includes [XRechnung and ZUGFeRD export](docs/e-rechnung.md) and an [MCP server](apps/mcp-server/README.md) for invoice calculations and validation. Access to a desktop profile and creation of drafts through MCP require explicit permissions. MCP does not issue or send invoices. The desktop's **Agenten** view shows configured services and manages supported agent permissions for the local profile.

## Local storage and configurable speech services

Local storage does not mean all processing runs offline. For dictation and extraction, the desktop server can use a self-hosted OpenAI-compatible service. Configure the service URL (including `/v1`) and the speech and text models through the server environment. The `NEOBOX_*` variable names in [the environment template](.env.example) are configuration names, not a requirement to use a specific machine. Keep service credentials on the server.

Google speech recognition and Vertex AI text extraction are optional and configured separately. If you enable a remote speech provider, it receives the audio. The optional Vertex AI extraction masks recognised contact details and locally known customer names before sending text, but free text can still contain personal information. Use synthetic data for evaluation.

## Finanzbüro

Das [Finanzbüro](docs/finanzbuero.md) verbindet Belegeingang, Freigabe, Archiv, Bankabgleich und DATEV-Export. Unter **Briefing** zeigt es offene Posten, Fristen und Steuerszenarien. Kundenprofile und Verträge liefern Vorlagen für den Finanzdialog.

- [Angebote und Projektzeiten](docs/p2-offers.md) sowie [Teilzahlungen, Gutschriften und Abschläge](docs/p2-accounting.md)
- [Postfach und PSD2-Bankabruf](docs/p2-connectors.md) und [verschlüsseltes Kundenportal](docs/p2-portal.md)
- [Mobile Offline-App](docs/p2-mobile.md) sowie [Mandanten und verschlüsselte Backups](docs/p2-profiles.md)

## Development

The monorepo uses TypeScript, Electron, Next.js, React and pnpm. Prisma manages SQLite for the desktop; a separate Fastify proxy includes PostgreSQL and integration scaffolding.

Use Node.js 22.12 or later in the Node 22 series for Electron development and pnpm 8.15.0. From the repository root:

```sh
pnpm install
pnpm db:generate
pnpm build --filter="./packages/*"

# Use a fresh local database for development.
export DATABASE_URL="file:$(mktemp -d)/voiceinvoice-dev.db"
pnpm --filter @voiceinvoice/desktop db:push
pnpm --filter @voiceinvoice/desktop dev
```

The development server binds to `127.0.0.1:3002`. Keep it local; it is not a public deployment. For live speech processing, set the model-service variables in the server environment before starting the app. To package Electron, use `pnpm --filter @voiceinvoice/desktop build:electron`.

## Tests and limits

```sh
pnpm ci:validate
python3 apps/desktop/scripts/e2e/smoke_voice_multipart.py --with-mcp
```

The [smoke test](apps/desktop/scripts/e2e/smoke_voice_multipart.py) exercises the built desktop API with synthetic speech, local model fixtures and a temporary SQLite database. With `--with-mcp` it also checks the desktop-to-MCP and MCP-to-desktop draft flow. It requires Python 3.10+, curl and FFmpeg with Flite and libopus. A separate [packaged Linux smoke test](apps/desktop/scripts/e2e/smoke_voice_electron.py) uses a synthetic microphone.

VoiceInvoice is a prototype, not a production accounting service. Desktop sync stays inactive without an authenticated session. Proxy document storage is currently temporary, and the autonomous phone agent is not enabled. Review invoice fields and tax information before issuing anything.

## License

[MIT](LICENSE).
