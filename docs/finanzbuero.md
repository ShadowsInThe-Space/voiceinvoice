# Finanzbüro

In der Desktop-App unter **Finanzbüro** arbeiten alle Ansichten mit dem ausgewählten lokalen SQLite-Profil. Der Agentenmonitor, die Spracherkennung und die Bildanalyse lassen sich unabhängig voneinander nutzen. Im Produktionsbetrieb braucht die API die lokale Electron-Sitzung. Der Entwicklungsserver ist nur für ein vertrauenswürdiges lokales System vorgesehen.

## Geschäftsabläufe einrichten

| Bereich                                     | Was Sie hier tun können                                                                                     |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| [Buchhaltung](p2-accounting.md)             | Abschläge, Teilzahlungen, kaufmännische Gutschriften und mehrere Umsatzsteuersätze je Rechnung verwalten    |
| [Angebote und Projektzeiten](p2-offers.md)  | Aus Gesprächsnotizen ein Angebot erstellen, die Annahme dokumentieren und geleistete Zeit abrechnen         |
| [Datenquellen](p2-connectors.md)            | Einen Rechnungsordner in Microsoft 365 oder ein autorisiertes PSD2-Konto bei GoCardless zum Lesen verbinden |
| [Kundenportal](p2-portal.md)                | Verschlüsselte Einzelfreigaben bereitstellen, eine Annahme prüfen oder einen GiroCode erzeugen              |
| [Mobil](p2-mobile.md)                       | Eine Offline-Web-App installieren und verschlüsselte Fotos und Diktate auf den Desktop übernehmen           |
| [Mandanten und Sicherungen](p2-profiles.md) | Firmen lokal trennen, Backups verschlüsseln und in einem neuen Profil wiederherstellen                      |

## Briefing und Steuerplanung

**Briefing** zeigt offene Forderungen, fällige Zahlungen, Entwürfe, ungeprüfte Eingänge und Kündigungsfristen der nächsten 30 Tage. Der Bericht lässt sich für den laufenden Monat, das Quartal oder das Kalenderjahr abrufen. Auf Wunsch erscheint ab 7 Uhr Berliner Zeit einmal täglich ein Überblick, sobald die App geöffnet und sichtbar ist. Die Einstellung und das Datum bleiben im jeweiligen Browserprofil. Das Kontrollzentrum kann den Geschäftsassistenten sowie die optionale Priorisierung separat sperren.

Für die **Gewinnrücklage** geben Sie selbst einen Planwert in Prozent vor. Nur positive Überschüsse gehen in diese Rücklage ein. Hinzu kommt der positive USt.-Saldo nach Belegdatum. Ein möglicher Vorsteuerüberhang wird separat ausgewiesen. Eingangsrechnungen sind nach Aufwandskonto gruppiert. Noch zu erwartende Nettoerlöse und Ausgaben lassen sich pro Szenario mit je einem Steuersatz ergänzen. Ein Szenario von 200 € Umsatz zu 19 % und 100 € Aufwand zu 7 % ergibt ohne weitere Belege 31 € USt.-Saldo und bei 20 % Gewinnrücklage insgesamt 51 €. Im Journal entstehen dadurch keine Buchungen. Die Rechnung berücksichtigt keine individuellen Steuermerkmale, Vorauszahlungen, Abzugsbeschränkungen oder Ist-Versteuerung.

Die Neobox kann auf ausdrückliche Auswahl die Reihenfolge der anstehenden Aufgaben bestimmen. Sie erhält ausschließlich vorgegebene Aufgabenbezeichnungen. Zahlen und Buchungen erzeugt die Anwendung lokal. Die [MCP-Werkzeuge](../apps/mcp-server/README.md) verwenden dieselbe Finanzbibliothek und benötigen für Berichte das eigene Recht `finance:summary`.

## Erste Rechnung mit Testdaten

1. Eine Rechnung für „Musterfalter GmbH, zwei Stunden Wartung zu je 80 Euro netto, 19 Prozent Umsatzsteuer“ diktieren oder von Hand erfassen. Vor dem Speichern müssen netto 160,00 €, Steuer 30,40 € und brutto 190,40 € erscheinen.
2. **Entwurf speichern** und **Zur Freigabe** wählen. Positionen und Zahlungsziel prüfen. **Verbindlich freigeben** setzt das Rechnungsdatum auf den heutigen Berliner Kalendertag. Die Rechnung ist jetzt offen. Die App verschickt nichts.
3. Über die Rechnungsdetails eine XRechnung oder ein ZUGFeRD-PDF erstellen. Pflichtfelder und Lieferdatum mit synthetischen Angaben ergänzen. Das Archiv enthält die freigegebenen Rechnungsdaten und die anschließend über diese Ansicht ausgegebenen E-Rechnungen. Downloads aus der Entwurfsansicht sind keine Freigabe.
4. Eine der Dateien in einem separaten Testprofil unter **Eingang** ablegen. Positionen, Steuer, Konto und Bankverbindung am Original prüfen. Freigeben und danach die zweite Datei mit derselben Rechnungsnummer laden. Die Dublette darf sich nicht erneut buchen lassen.
5. Im ersten Profil unter **Bankabgleich** eine UTF-8-Datei mit den folgenden beiden Zeilen laden. Datum und Rechnungsnummer im Beispiel anpassen.

```csv
Datum;Betrag;Name;Verwendungszweck
03.02.2027;190,40;Musterfalter GmbH;DEMO-NEO-1
```

Der Import überspringt identische Zeilen. Nur EUR-Beträge mit passender Zahlungsrichtung kommen infrage. Für im Finanzbüro gebuchte Belege sind auch Teilzahlungen möglich. Rechnungsnummer und Name sortieren die Treffer. Erst die bestätigte vollständige Zahlung schließt einen Posten. Negative Zahlungen gehören zu Eingangsbelegen. Für Teilzahlungen und Erstattungen gibt es [eigene Prüfungen](p2-accounting.md). Sammelzahlungen müssen separat geklärt werden.

## Was wird geprüft?

- **Eingang** liest reguläre Rechnungen (Typ 380) in UBL oder CII sowie einen direkt eingebetteten XML-Anhang in einem ZUGFeRD-PDF. Unterstützt sind EUR, Steuergruppen zu 0, 7 und 19 Prozent und ein Zahlbetrag in Höhe des Bruttobetrags. Die App prüft unter anderem Summen, Pflichtfelder, IBAN-Prüfziffern, geänderte Bankverbindungen und Dubletten. Hinweise müssen ausdrücklich bestätigt werden. Eine geänderte IBAN immer über einen unabhängigen Kontakt prüfen.
- Dateien sind auf 8 MiB begrenzt, XML auf 2 MB. Für Fotos und normale PDFs gibt es die manuelle Erfassung oder die optionale Erkennung über die Neobox. Die Bildanalyse unterstützt JPEG, PNG und bis zu fünf PDF-Seiten. Bei Abweichungen zwischen Sichtbeleg und XML vor der Buchung Rücksprache halten. Die Eingangsprüfung ersetzt keine vollständige Schema- und Schematron-Validierung.
- **Archiv** prüft die SHA-256-Kette der Ereignisse und auf Anforderung die gespeicherten Dateien. Offene Freigaben lassen sich mit Begründung stornieren. Bei einer Ausgangsrechnung entsteht auf Wunsch ein verknüpfter Korrekturentwurf. Das Original bleibt erhalten. Bei einer kaufmännischen Gutschrift für eine bereits bezahlte Rechnung wird die ausstehende Erstattung separat zugeordnet.
- Das angezeigte Aufbewahrungsdatum zählt acht Jahre ab dem späteren Jahresende von Beleg und Erfassung. Es gibt keine automatische Löschung. Profil und Sicherungen zugriffsgeschützt und verschlüsselt aufbewahren. Regelmäßig im geschlossenen Zustand sichern und die Wiederherstellung testen. Eine lokal gespeicherte Prüfsumme schützt nicht vor dem vollständigen Austausch der Datenbank. Aufbewahrungsfristen und Verfahrensdokumentation mit der Kanzlei klären.
- **DATEV** erzeugt pro Monat einen EXTF-Buchungsstapel in EUR für SKR03 mit vierstelligen Sachkonten und Sammelkonten für Debitoren und Kreditoren. Grundlage sind freigegebene Belege und Stornos nach Beleg- bzw. Stornodatum. Bankbewegungen werden nicht doppelt gebucht. Beraternummer, Mandant, Konten, Steuerschlüssel und Steuerbefreiungen mit der Kanzlei prüfen. Vor dem ersten produktiven Import in einem Testmandanten abstimmen. Ein wiederholter Export umfasst den ganzen Monat.

## Kundenwissen und Verträge

Unter **Kundenwissen** einen Kunden auswählen. Aus bisherigen Rechnungen lassen sich Leistungspositionen übernehmen. Preis, Menge, Zahlungsziel, Steuersatz, Rabatt, Formulierung und Angebotsnotiz prüfen und lokal freigeben. Das Profil lässt sich wieder entfernen. Bereits gebuchte Dokumente bleiben erhalten.

Unter **Verträge** Beginn, Leistung, Preis, Intervall (monatlich, vierteljährlich oder jährlich), optional Vertragsende, Kündigungsfrist, Verbrauch und Preisänderung hinterlegen. Die App schlägt die nächste fällige Periode vor. Einen Verbrauch vor der Übernahme eingeben. Jede Periode erzeugt höchstens einen Vertragsentwurf. Die Freigabe bleibt ein eigener Schritt. Das Startdatum bestimmt den Abrechnungstag auch nach kurzen Monaten.

## Finanzdialog und sechs Agenten

Im **Finanzdialog** eine Frage tippen oder diktieren. Zuerst das Transkript prüfen. Beispiele für die lokale Auswertung sind „Welche Rechnungen sind offen?“, „Wie viel Umsatzsteuer muss ich zurücklegen?“, „Die übliche Rechnung für Musterfalter“ oder „Für Musterfalter dieselbe Rechnung wie letzten Monat, zwölf statt acht Stunden“. Für eine geänderte Menge muss die Vorlage genau eine Position haben. Vorschläge vor der Übernahme prüfen.

Die App nutzt dieselbe Rechenbibliothek wie der MCP-Server. Der Dialog liest das lokale Profil direkt. Beträge werden im Code berechnet. Die USt.-Schätzung berücksichtigt die im Finanzbüro gebuchten Belege nach Belegdatum, vor fachlicher Prüfung des Vorsteuerabzugs. Die Liquiditätsvorschau enthält fällige Posten einschließlich Rückständen, ohne Bankbestand. Beide Ansichten sind Planungshilfen.

Die sechs Agenten prüfen Abrechnungszeiträume und Kündigungsfristen, formulieren Mahnentwürfe, berechnen den Saldo für 30, 60 und 90 Tage, sortieren Belege, melden Auffälligkeiten und bereiten den Monatsabschluss vor. Die geöffnete Agentenansicht aktualisiert sich alle fünf Minuten. Optional läuft bei geöffneter App alle 15 Minuten eine lokale Prüfung mit Aufgabenanzahl in der Seitenleiste. Das Kontrollzentrum bietet Einzelrechte, Aktivitätsverlauf und Notstopp. Kein Agent bucht, zahlt oder verschickt eigenständig etwas.

## Datenwege und Modelle

- Für Diktate gelten die [Spracheinstellungen](../README.md#sprachverarbeitung-konfigurieren). Bei einem Ausfall der Neobox-Spracherkennung bleibt das Audio vom Google-Dienst getrennt. Nur die ausdrückliche Auswahl von Chirp schickt eine Aufnahme dorthin.
- Für die optionale Interpretation im Finanzdialog erhält die Neobox den Fragetext. Die optionale Belegprüfung verwendet Beträge, Steuersatz, Datum, Fälligkeit und einen aus der Beschreibung abgeleiteten Kontovorschlag. Beide verwenden `NEOBOX_TEXT_MODEL`.
- Die Bilderkennung übermittelt die ausgewählten Fotos bzw. gerenderten Seiten einschließlich der sichtbaren personenbezogenen Daten an den konfigurierten Dienst. `NEOBOX_VISION_MODEL` auf ein bildfähiges Modell setzen. `NEOBOX_VISION_BASE_URL` oder ersatzweise `NEOBOX_BASE_URL` muss die vertrauenswürdige OpenAI-kompatible Basis inklusive `/v1` enthalten. Der Server ergänzt `/chat/completions`. Der optionale Schlüssel `NEOBOX_API_KEY` gilt auch für diesen Dienst. HTTPS ist außerhalb von Loopback erforderlich.
- Für diese Finanzfunktionen gibt es keinen automatischen Cloud-Ersatz. Das optionale regionale Gemini bleibt auf die bestehende Textextraktion der Sprachrechnung begrenzt. Betriebsort, Protokollierung der eigenen Server, Zugriffsschutz und Datenschutzvereinbarungen vor dem Einsatz mit Echtdaten verifizieren.

## Reproduzierbare Prüfung

Node 22 und pnpm 8.15.0 verwenden. Der Browserdurchlauf braucht FFmpeg, Playwright 1.62.1 und Chromium. Er legt ein temporäres Profil an, nutzt synthetische Daten und ersetzt die Modelldienste auf Loopback. Die vollständige Einrichtung steht in der [Workspace-CI](../.github/workflows/validate.yml).

```sh
pnpm install --frozen-lockfile
pnpm ci:validate
cd apps/desktop
TZ=Europe/Berlin pnpm exec vitest run tests/finance tests/integration/banking-reconciliation.test.ts
node scripts/prepare-standalone.mjs
fixtures=$(mktemp -d)
python3 -B scripts/e2e/smoke_voice_multipart.py --with-mcp --export-dir "$fixtures" --finance
```

Für die zusätzliche Formatprüfung mit den lokalen KoSIT- und Mustang-Dateien `scripts/e2e/validate_einvoice.sh /pfad/zu/validatoren "$fixtures/approved"` ausführen.
