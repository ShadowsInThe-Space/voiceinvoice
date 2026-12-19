# VoiceInvoice mobil

Auf dem Smartphone lässt sich ein Beleg fotografieren oder eine Rechnung diktieren. Die App arbeitet nach der Ersteinrichtung ohne Netz. Pro Vorgang erzeugt sie eine verschlüsselte Datei. Der Desktop prüft und entschlüsselt sie lokal. Ein Mandantenwechsel, Versand oder eine Freigabe erfolgt dabei nicht automatisch.

## Installation

1. Den Inhalt von [apps/mobile](../apps/mobile/) unverändert auf einem vertrauenswürdigen eigenen HTTPS-Server in einem separaten Ursprung bereitstellen. Dieses Verzeichnis reicht aus. Kein Build, kein öffentlich erreichbarer Desktop-Server und keine Neobox-Schlüssel auf dem Telefon sind erforderlich.
2. `index.html` als Startseite unter dem Verzeichnispfad mit abschließendem Schrägstrich ausliefern. Für `.mjs` den MIME-Typ `text/javascript` und für `.webmanifest` den Typ `application/manifest+json` setzen. Bei einer Aktualisierung die Cache-Version in `sw.mjs` erhöhen und dieses Skript mit `Cache-Control: no-cache` ausliefern. Kein Tracking oder fremde Skripte einfügen. Als HTTP-Header empfehlen sich `Content-Security-Policy: frame-ancestors 'none'` und `Permissions-Policy: microphone=(self), camera=(self), geolocation=()`.
3. Die Seite in Chrome unter Android oder Safari unter iOS öffnen. „App installieren“ oder „Zum Home-Bildschirm“ wählen. Die installierte App einmal online öffnen. Vor dem ersten Einsatz die Anzeige „Offline bereit“ abwarten und anschließend im Flugmodus testen.

## Aufnahme und Übernahme

1. **Rechnung diktieren** wählen und z. B. „Zwei Stunden Beratung zu je 80 Euro netto für Musterfalter GmbH, 19 Prozent Umsatzsteuer“ sprechen. Nach spätestens zwei Minuten oder beim Wechsel in den Hintergrund endet die Aufnahme. Unterstützt sind WebM und MP4 mit Audio. Alternativ ein Foto als JPEG oder PNG aufnehmen oder auswählen. Pro Vorgang sind bis zu 8 MiB möglich. Für HEIC die Kamera vorher auf JPEG umstellen.
2. Die Aufnahme prüfen und **Datei verschlüsseln** wählen. Die Datei mit der Endung `.vimobile` speichern und beispielsweise per USB übertragen. Den Übertragungscode getrennt sichern. Die App verwendet für jede Datei einen neuen zufälligen AES-128-Schlüssel mit GCM und einem zufälligen 96-Bit-Nonce. Der 32-stellige Hex-Code ist der Schlüssel und bleibt bis zum Löschen oder Verlassen der Seite im Arbeitsspeicher. Wer Datei und Code besitzt, kann sie erneut öffnen. Ohne Code ist keine Wiederherstellung möglich.
3. Am Desktop den aktiven Mandanten prüfen. Unter **Finanzbüro → Mobil** die Datei auswählen, den Code eingeben und **Lokal entschlüsseln** wählen. Der Code bleibt im Browser der Desktop-App. Die Datei ist keinem Mandanten fest zugeordnet.
4. Das Foto als ungeprüften Beleg übernehmen und im **Eingang** prüfen. Die optionale Bilderkennung übermittelt das vollständige Foto einschließlich möglicher Standortdaten an die Neobox. Ohne Häkchen ist die manuelle Belegbearbeitung möglich.
5. Bei einem Diktat die Wiedergabe prüfen, dann **Diktat auf der Neobox auswerten** wählen. Dafür braucht der Desktop die [Neobox-Konfiguration](../README.md#sprachverarbeitung-konfigurieren) mit Sprach- und Textmodell. Für diesen Import bleibt die Verarbeitung auch bei konfiguriertem Chirp oder Gemini auf die Neobox begrenzt. Der Notstopp und die Agentenrechte für Audio und Text gelten auch hier. Bei Fehlern mit der Originaldatei erneut versuchen.
6. Erst nach Prüfung des Empfängers und der Beträge **Als lokalen Entwurf speichern** wählen. Die Beispielrechnung ergibt 190,40 € brutto. Der Desktop leitet die vorläufige Nummer aus dem Inhalt der Aufnahme ab, damit eine unverändert importierte Aufnahme keine zweite Rechnung mit derselben Nummer erzeugt. Unter **Entwurf bearbeiten** lassen sich die Angaben vor der separaten Freigabe ändern.

Im Service-Worker-Cache liegen nur App-Dateien. Lokal heruntergeladene Dateien, vom Betriebssystem gespeicherte Kamerabilder und Sicherungskopien außerhalb der App getrennt schützen. Bei einem Seitenwechsel ohne vorherige Sicherung gehen ungespeicherte Aufnahmen und Codes verloren.

## Tests

Mit Node 22.24.0, pnpm 8.15.0, Playwright 1.62.1 und installiertem Chromium aus dem Repository-Stamm ausführen. Für einen separat installierten Playwright-Runner dessen `node_modules` über `NODE_PATH` bereitstellen.

```sh
pnpm --filter @voiceinvoice/desktop exec vitest run tests/finance/mobile.test.ts tests/finance/mobile-ui.test.tsx
node --experimental-strip-types apps/desktop/tests/finance/mobile-smoke.mjs
```

Der Browser-Test startet einen temporären Loopback-Webserver. Nach der Installation des Service Workers wird das Netz abgeschaltet. Der Test entschlüsselt das synthetische Belegbild und die simulierte Tonaufnahme mit dem Desktop-Code. Auf echten Geräten müssen Installation, Kameraformat, Speicher- bzw. Teilen-Dialog, Mikrofon und die Ausgabe des eigenen Neobox-Modells separat geprüft werden.
