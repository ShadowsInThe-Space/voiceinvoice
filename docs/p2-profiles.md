# Mandanten und verschlüsselte Sicherungen

Die installierte Electron-App verwaltet lokale Mandanten unter **Finanzbüro → Verwaltung → Mandanten**. Der Browser und der Entwicklungsserver haben keinen Zugriff auf die native Mandantenverwaltung.

## Arbeiten mit mehreren Firmen

1. **Hauptmandant** verwendet das bisherige Desktop-Profil. Der Name im Fenstertitel zeigt die aktive Firma.
2. Unter **Neuer Mandant** einen eindeutigen Namen eingeben und **Leeren Mandanten anlegen** wählen. Die App legt eine Kopie der leeren Datenbank aus dem Installationspaket an.
3. **Ab Neustart verwenden** wählen, die aktuelle Arbeit speichern, VoiceInvoice vollständig beenden und wieder öffnen. Bis dahin bleibt die aktuelle Firma aktiv. Die vorgemerkte Auswahl lässt sich vor dem Neustart zurücknehmen.
4. Vor der ersten Buchung den Fenstertitel und unter **Kennung für Integrationen** die aktive Kennung prüfen.

Die Auswahl steht in `companies.json` im bisherigen Electron-Benutzerverzeichnis. Die Firma `default` behält ihre vorhandenen Pfade. Weitere Firmen erhalten unter `companies/<UUID>` jeweils eine eigene SQLite-Datei, eigene Aufnahmen, Dokumente, Chromium-Daten, lokale Einstellungen und Agentenrechte. Bei einem beschädigten ausgewählten Profil bricht der Start ab. Vor jeder manuellen Reparatur das gesamte Benutzerverzeichnis sichern.

Der Desktop setzt `VOICEINVOICE_PROFILE_ID` und die Datenbankadresse beim Start. Der lokale Server erhält nur die zum Profil gehörenden Einträge aus `VOICEINVOICE_CONNECTIONS`. Globale Einstellungen für n8n, Supabase und die gemeinsame Dokumentensuche werden für zusätzliche Firmen herausgefiltert. Die Modellkonfiguration des Hosts gilt weiterhin für alle Firmen. Ein separat gestarteter MCP-Server bleibt an seine eigene Konfiguration gebunden. Beim Firmenwechsel seinen Datenbankpfad und seine Freigaben separat prüfen.

### Vertrauensgrenze

Die Firmen sind für eine Person innerhalb ihres lokalen Betriebssystemkontos gedacht. Wer dieses Konto bedienen oder dessen Dateien lesen kann, kann auch die anderen Firmen öffnen. Für voneinander unabhängige Benutzer getrennte Betriebssystemkonten, passende Dateirechte und Laufwerksverschlüsselung verwenden.

## Sichern und wiederherstellen

- **Einmalig** wählen, ein langes, separates Passwort festlegen und den Zielordner über den nativen Dialog auswählen. Mindestens 14 Zeichen sind erforderlich. Passwort sicher getrennt von den Sicherungsdateien verwahren.
- **Täglich** legt sofort eine geprüfte Sicherung an. Nach 24 Stunden wird erneut gesichert. Die Prüfung läuft beim Öffnen dieser Firma und stündlich, solange sie aktiv ist. Nach einem Fehler versucht es die App beim nächsten Prüftermin erneut. Für die Automatik benötigen Passwort und Zielordner Schutz durch den Systemschlüsselbund. Unter Linux sind Secret Service oder KWallet erforderlich. Der unsichere Textspeicher wird abgelehnt.
- **Automatik deaktivieren** entfernt den verschlüsselten Zeitplan. Vorhandene Sicherungen bleiben erhalten. Es gibt keine automatische Löschung. Aufbewahrung und freien Speicherplatz überwachen.
- Unter **Wiederherstellen** einen neuen Firmennamen und das ursprüngliche Passwort eingeben und eine vertrauenswürdige `.vib`-Datei wählen. Die App authentifiziert den Inhalt vor dem Öffnen und stellt eine neue Firma mit eigener Kennung bereit. Bestehende Daten bleiben unverändert. Konten und andere Zugriffe für die Kopie bewusst neu konfigurieren. Den alten Mandanten erst nach Prüfung der neuen Daten außer Betrieb nehmen.

## Umfang und technische Prüfung

Die Sicherung enthält einen konsistenten SQLite-Snapshot einschließlich Kunden, Rechnungen, Agentenprotokoll, Finanzjournal und archivierter Originale. Die App erfasst zusätzlich reguläre Dateien mit app-eigenen Dateinamen aus `recordings` und `data/documents` mit bis zu 64 MiB je Datei. Während der Sicherung laufende Dateiimporte können erst in der nächsten Sicherung enthalten sein. Browserdaten, externe Dienste, Umgebungsvariablen und der Systemschlüsselbund gehören nicht zum Archiv.

Das Format `VI-BK-01` verwendet scrypt mit N = 131072, r = 8, p = 1 und einem zufälligen 16-Byte-Salt. AES-256-GCM schützt Inhalt und Header mit einer zufälligen 12-Byte-Nonce und einem 16-Byte-Tag. Die App prüft SQLite-Integrität, Fremdschlüssel, Journalverkettung und Originalprüfsummen. Eine weitere Entschlüsselung mit SHA-256-Vergleich muss gelingen, bevor die Zieldatei ihren endgültigen Namen erhält. Temporäre Datenbankkopien im privaten Profil benötigen freien Platz. Die lokale Arbeitsdatenbank selbst bleibt im bisherigen SQLite-Format.

Mindestens eine Kopie auf ein getrenntes Medium legen und regelmäßig die Wiederherstellung testen. Eine Dateisicherung allein erfüllt keine vollständigen Archivierungs- und Aufbewahrungspflichten.

## Tests

Aus `apps/desktop` mit der vorgesehenen Node-22-Version ausführen. Für den letzten Schritt ein unverändertes Electron 44 unter Linux verwenden.

```sh
pnpm exec vitest run tests/finance/profiles* tests/electron/preload-api.test.ts
node scripts/build-electron.mjs
node scripts/e2e/smoke_profiles.mjs /pfad/zu/electron
```

Der Electron-Test startet vier isolierte Sitzungen mit synthetischen Daten und prüft das leere zweite Profil, die verschlüsselte Wiederherstellung in ein drittes Profil und die Rückkehr zur ersten Firma. Er verwendet den echten Preload und IPC, simuliert native Dateiauswahl und Paketmodus und ersetzt die Oberfläche durch eine lokale Testseite. Systemschlüsselbund und native Dateidialoge vor produktiver Nutzung auf dem Zielgerät prüfen.
