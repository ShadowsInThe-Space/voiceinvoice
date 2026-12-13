# VoiceInvoice als MCP-Server

Ein Agent gibt Positionen und Steuersatz an. VoiceInvoice berechnet die Beträge mit Dezimalarithmetik und liefert sie als JSON zurück. Die Standardeinstellung braucht weder ein Modell noch eine Datenbank oder Netzwerkzugriff. Der Desktop-Ablauf bleibt unverändert.

## Lokal ausprobieren

Im Repository mit Node 20.20.2 und pnpm 8.15.0 ausführen. Der SQLite-Adapter benötigt den generierten Desktop-Client auch beim Build für den reinen Rechenbetrieb.

```sh
pnpm install --frozen-lockfile
pnpm --filter @voiceinvoice/desktop exec prisma generate
pnpm --filter '@voiceinvoice/mcp-server...' run build
node apps/mcp-server/scripts/smoke.mjs
node apps/mcp-server/scripts/smoke-database.mjs
```

Der zweite Test erzeugt und entfernt ein temporäres Desktop-Profil. Der Agent sucht die fiktive Musterfalter GmbH und legt zweimal mit derselben Anfrage-ID einen Entwurf über zwei Stunden zu je 80 € netto an. Das Ergebnis ist ein Entwurf über 190,40 € brutto.

Für einen MCP-Client mit stdio den absoluten Pfad anpassen und den Client neu starten. Der Client muss die Umgebung und das ausführbare Programm kontrollieren.

```json
{
  "mcpServers": {
    "voiceinvoice": {
      "command": "node",
      "args": ["/ABSOLUT/voiceinvoice/apps/mcp-server/dist/index.js"],
      "env": { "MCP_SCOPES": "finance:calculate" }
    }
  }
}
```

## Agenten-Kontrollzentrum

Im Desktop unter **Agenten** (`/agents`) werden Sprachrechnung, Dokumentenchat, gegebenenfalls Google-Sprachausgabe und die zuletzt am selben SQLite-Profil aufgetretenen MCP-Identitäten angezeigt. Der Desktop zeigt die konfigurierten Anbieter und Datenarten an. Ein MCP-Aufrufer erhält das Ergebnis seiner Werkzeuge. Sein Modell und die Weiterverwendung der Daten sind für den Server unbekannt.

- `MCP_DATABASE_PATH` muss auf dieselbe **beschreibbare** lokale SQLite-Datei zeigen. Auch Leseaufrufe protokollieren Aktivität im Profil. Die Tabelle wird bei älteren Installationen beim ersten Zugriff angelegt. Eine nicht lesbare Richtlinie blockiert den Aufruf. Pro Agent eine eigene stabile `MCP_AGENT_ID` setzen. Bei HTTP bestimmt der verifizierte Token die Identität.
- Die Oberfläche kann die zuletzt erteilten Rechte einschränken. Bereits verbundene Agenten werden bei jedem Werkzeugaufruf geprüft. Die Oberfläche kann keine zusätzlichen Host- oder Token-Rechte erteilen.
- **Jeden MCP-Entwurf vor dem Speichern freigeben** ist optional und standardmäßig aus. Wenn aktiviert, erhält der erste Aufruf `APPROVAL_REQUIRED`. Im Kontrollzentrum Positionenzahl, Brutto und Agent prüfen. Nach Freigabe den identischen Aufruf mit derselben UUID wiederholen. Die Freigabe ist an Agent, Kunde, UUID und sämtliche validierten Rechnungsdaten gebunden. Sie gilt für einen Versuch und höchstens zehn Minuten ab Anfrage. Änderungen erfordern eine neue Entscheidung. `APPROVAL_DENIED` bedeutet abgelehnt. Keine automatischen Wiederholungsschleifen starten. Die vollständige fachliche Prüfung erfolgt anschließend am Entwurf. Versand bleibt ausgeschlossen.
- **Notstopp** sperrt neue MCP- und Modellaufrufe dieses Profils, einschließlich der integrierten Sprach-, Chat- und Sprachausgaberouten. Bereits gestartete Aufrufe können abschließen. Änderungen der Richtlinien verwerfen die Warteschlange. Die Anzeige aktualisiert sich alle fünf Sekunden. Nach zwei Minuten wird bei fehlender Rückmeldung eine Zeitüberschreitung angezeigt.
- Die Tabelle hält die letzten 100 Aktivitäten, bis zu 100 zuletzt gesehene Agenten und bis zu 50 aktuelle Anfragen. Sie enthält Pseudonyme, technische Aktionen, Zeiten, Rechte und für Freigaben den Fingerabdruck, die Positionszahl und die Bruttosumme. Keine Prompt-, Audio-, Adress- oder Positionsinhalte. Das ist eine betriebliche Anzeige ohne revisionssichere Historie.

Das Kontrollzentrum verwaltet weder profilfreie MCP-Rechner noch andere Profile, unabhängige Proxy- oder n8n-Prozesse oder direkte Datenbankzugriffe. Dateirechte und vertrauenswürdige lokale Prozesse bleiben Voraussetzung. Ein Betreiber mit Schreibzugriff auf SQLite kann die Richtlinie ändern.

## Welche Werkzeuge darf der Agent nutzen?

| Werkzeug                | Freigabe            | Ein- und Ausgabe                                                                                                                                                                      |
| ----------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `invoice_calculate`     | `finance:calculate` | Positionen wie unten. Liefert Beträge je Position, Netto, Umsatzsteuer und Brutto.                                                                                                    |
| `invoice_validate`      | `finance:calculate` | Zusätzlich `expected` mit `subtotal`, `taxAmount` und `total` als Dezimalstrings mit zwei Nachkommastellen. Liefert Abweichungen und korrekte Beträge. Prüft nur die Rechnungssummen. |
| `finance_calculate_vat` | `finance:calculate` | Aus `{"net":"160","taxRate":"19"}` werden 30,40 € Umsatzsteuer und 190,40 € brutto.                                                                                                   |
| `customer_search`       | `customers:lookup`  | Exakter `name`, maximal zwei IDs. Bei mehreren Treffern die Zuordnung mit dem Menschen klären.                                                                                        |
| `finance_briefing`      | `finance:summary`   | Tagesüberblick ohne Parameter. Summen und Anzahlen ohne Kundennamen oder Belegtexte.                                                                                                  |
| `finance_tax_forecast`  | `finance:summary`   | Zeitraum `month`, `quarter` oder `year`, optionale Gewinnrücklage und erwartete Beträge. Planung nach Belegdatum.                                                                     |
| `invoice_search`        | `invoices:lookup`   | Exakte `number`, liefert ID, Status, Währung und Bruttobetrag oder `null`.                                                                                                            |
| `invoice_create_draft`  | `invoices:draft`    | Positionen, `customerId` und eine neue `requestId` (UUID). Liefert ID, vorläufige Nummer, `replayed` und `requiresReview`.                                                            |

Beispiel für `invoice_calculate`

```json
{
  "currency": "EUR",
  "taxRate": "19",
  "items": [
    {
      "description": "Beratung",
      "quantity": "37.5",
      "unitPrice": "125.00",
      "discountPercent": "7.5"
    },
    { "description": "Fahrtkosten", "quantity": "1", "unitPrice": "185.00" }
  ]
}
```

Die Beratung kostet 4.687,50 € abzüglich 351,56 € Rabatt. Mit den Fahrtkosten ergeben sich **4.520,94 € netto, 858,98 € Steuer und 5.379,92 € brutto**.

Das Paket `@voiceinvoice/financial-engine` rundet Positionswert und Rabatt jeweils kaufmännisch auf Cent und die Steuer einmal auf die Nettosumme. Es unterstützt 1 bis 100 Positionen in EUR mit einem Steuersatz von 0, 7 oder 19 %. Für Mengen sind bis zu fünf Vor- und vier Nachkommastellen erlaubt, für Nettopreise acht Vor- und zwei Nachkommastellen. Rabatte liegen zwischen 0 und 100 % mit bis zu zwei Nachkommastellen. Der Dezimaltrenner ist ein Punkt. Die Nettosumme ist auf 99.999.999.999,99 € begrenzt.

### Geschäftsberichte erlauben

Das zusätzliche Recht `finance:summary` gibt aggregierte Unternehmenszahlen frei. Dafür das Finanzbüro des vorgesehenen Mandanten einmal öffnen und dessen SQLite-Datei separat konfigurieren. Ein Wechsel der Firma im Desktop schaltet den MCP-Prozess nicht um. Das reine Rechenrecht `finance:calculate` genügt für Berichte nicht. Der Notstopp und Einzelrechte gelten auch für die beiden Berichtswerkzeuge. Die übermittelten Summen bleiben vertrauliche Finanzdaten.

Beispiel für `finance_tax_forecast` mit einem Quartalsszenario in Euro. Die Annahmen verändern keine Buchung.

```json
{
  "period": "quarter",
  "reservePercent": 20,
  "expected": {
    "sales": { "net": 200, "rate": 19 },
    "costs": { "net": 100, "rate": 7 }
  }
}
```

## Optional mit einem Desktop-Profil arbeiten

Zuerst mit einer isolierten Testdatenbank im Format von [Desktop-Prisma](../desktop/prisma/schema.prisma) prüfen. Der Server greift direkt auf SQLite zu. Er startet kein Electron, führt keine Migrationen aus und hat keinen Zugriff auf die Schlüssel für verschlüsselte Kundenfelder. Eine Suche im Klartext kann verschlüsselte Namen nicht finden.

- Pro Prozess genau einen Mandanten und eine Datenbank mit passenden Dateirechten bereitstellen. `MCP_TENANT` fest vorgeben und `MCP_DATABASE_PATH` auf den absoluten Pfad der vorhandenen Datei setzen. Die Mandantentrennung beruht auf getrennten Dateien und Prozessen.
- Für stdio pro Agent eine stabile, eigene `MCP_AGENT_ID` setzen (Standard `local`). Nur vertrauenswürdige Hosts dürfen Server, Dateipfad und Umgebung konfigurieren. Den Agenten selbst vom Dateisystem und von Shell-Zugriff fernhalten.
- `MCP_SCOPES` enthält die erlaubten Rechte mit Leerzeichen getrennt. Nur für einen Test mit Entwurf etwa `finance:calculate customers:lookup invoices:draft` vergeben. Eine Schreibfreigabe erlaubt das Anlegen ohne weitere Rückfrage.
- Bei Wiederholungen dieselbe UUID und unveränderte Eingaben verwenden. Der Server erkennt Wiederholungen pro Agent anhand der gespeicherten ID und vorläufigen Nummer. Geänderte Eingaben, gelöschte oder bereits ausgestellte Entwürfe führen zum Konflikt, solange der Datensatz besteht. Eine neue UUID bezeichnet einen neuen Vorgang.
- Der Server speichert Rechnung und Positionen zusammen als `DRAFT`. Rabatte werden als negative Positionen gespeichert. Erst an der Datenbankgrenze erfolgt die Umwandlung in die vorhandenen SQLite-Gleitkommafelder. Ein Mensch muss Zuordnung, Positionen, Steuer, finale Nummer und Pflichtangaben vor der Ausstellung prüfen. MCP bietet keine Werkzeuge zum Ausstellen, Versenden, Bezahlen oder Löschen.

Werkzeugaufrufe protokolliert der Server auf stderr mit Zeit, pseudonymisierter Kennung, Werkzeug und Ergebniscode. Der Client sieht die übergebenen Werte und die Ergebnisse. Berechtigungen, Aufbewahrung, Protokolle des Clients und des Reverse-Proxys sowie eine mögliche Weitergabe an Modelle separat prüfen. Auch pseudonymisierte Protokolle schützen.

## Neobox mit einem selbst gehosteten Modell

Das Beispiel benötigt einen OpenAI-kompatiblen Endpunkt mit Tool-Aufrufen, etwa auf llama.cpp oder Ollama. `NEOBOX_BASE_URL` einschließlich `/v1` und `NEOBOX_TEXT_MODEL` im Prozess setzen. Falls nötig `NEOBOX_API_KEY` über einen Secret-Manager bereitstellen. Nur HTTPS oder HTTP auf Loopback sind zugelassen.

```sh
printf '%s' 'Zwei Stunden Beratung zu je 80 Euro netto mit 19 Prozent Umsatzsteuer' | node apps/mcp-server/examples/neobox.mjs
```

**Nur synthetische oder zuvor anonymisierte Texte verwenden.** Das Beispiel sendet den eingegebenen Text direkt an den konfigurierten Dienst unter `/chat/completions`. Es nutzt keine automatische Anonymisierung. Es akzeptiert genau einen Aufruf von `invoice_calculate`, gibt das Rechenergebnis direkt aus und bricht bei Fehlern ab. Es gibt keinen Modellwechsel oder Audio-Upload. Auch bei korrekten Summen die vom Modell erkannten Werte mit der Eingabe abgleichen.

## Container und optionaler HTTP-Zugang

Der Build auf Linux x64 mit Debian-kompatiblem Prisma-Client für OpenSSL 3 benötigt eine installierte Workspace-Umgebung und Docker. Das Image verwendet Node 22 als unprivilegierter Benutzer. Für stdio genügt nach dem Build ein Container ohne Netzwerk.

```sh
apps/mcp-server/scripts/build-image.sh
docker run --rm -i --read-only --network=none --cap-drop=ALL voiceinvoice-mcp:local
```

[Compose](compose.yaml) startet optional einen reinen Rechendienst mit Streamable HTTP auf dem lokalen Hostport 8787. Für entfernte Clients einen TLS-Reverse-Proxy mit unverändertem öffentlichem Host, Größen- und Ratenlimits sowie einen eigenen OAuth-Autorisierungsserver bereitstellen. Den internen Port vor direktem Zugriff schützen. Vor `docker compose -f apps/mcp-server/compose.yaml up -d` diese Variablen setzen.

| Variable       | Bedeutung                                                           |
| -------------- | ------------------------------------------------------------------- |
| `MCP_TENANT`   | Feste Mandanten-ID                                                  |
| `MCP_RESOURCE` | Exakte öffentliche HTTPS-Adresse mit Pfad `/mcp`, zugleich Audience |
| `MCP_ISSUER`   | HTTPS-Issuer des Autorisierungsservers                              |
| `MCP_JWKS_URL` | Feste HTTPS-Adresse der öffentlichen Signaturschlüssel              |

Ohne Compose aktiviert `MCP_TRANSPORT=http` den Listener auf `127.0.0.1:8787`. `MCP_BIND` ändert die Bindeadresse. Discovery erfolgt über `GET /.well-known/oauth-protected-resource/mcp`. Für `POST /mcp` sind maximal 128 KiB JSON und ein Bearer-Zugriffstoken erlaubt. Host und ein gegebenenfalls vorhandener Origin müssen zur Ressource passen. Der Server unterstützt keine dauerhaften SSE-Sitzungen.

Der Autorisierungsserver muss JWTs mit `typ=at+jwt`, ES256 oder RS256 sowie `iss`, `aud`, `sub`, `iat`, `exp`, `tenant_id` und `scope` ausstellen. Laufzeit maximal 900 Sekunden. Nur Rechte aus der Schnittmenge von Serverfreigaben und Token sind wirksam. Der MCP-Server stellt selbst keine Tokens aus.

## Tests nach dem Build

```sh
pnpm --filter '@voiceinvoice/mcp-server...' run lint
pnpm --filter '@voiceinvoice/mcp-server...' run typecheck
pnpm --filter '@voiceinvoice/mcp-server...' run test --coverage
node apps/mcp-server/scripts/test-neobox.mjs
node apps/mcp-server/scripts/smoke.mjs voiceinvoice-mcp:local
node apps/mcp-server/scripts/smoke-database.mjs voiceinvoice-mcp:local
```

Der Neobox-Test startet eine lokale HTTP-Attrappe. Die Container-Tests benötigen das oben erzeugte Image. Alle Tests verwenden synthetische Daten.
