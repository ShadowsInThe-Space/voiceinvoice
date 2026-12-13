# Teilzahlungen, Korrekturen und mehrere Steuersätze

Die Funktionen laufen im Desktop unter **Finanzbüro**. Der Bankabgleich ordnet bereits gebuchte Umsätze zu. Er stößt keine Überweisungen an.

## Abschlag und Schlussrechnung

1. Einen Entwurf mit dem vollständigen Leistungsumfang und einem einheitlichen Steuersatz speichern. Für einen Test eignen sich 200 € netto zu 19 %.
2. Unter **Freigabe** den Bereich **Abschlagsrechnung erstellen** aufklappen, zum Beispiel 50 € netto eingeben und bestätigen.
3. Die neue Abschlagsrechnung über 59,50 € ist jetzt freigegeben. Der ursprüngliche Entwurf enthält die abgezogene Abschlagsposition und beträgt noch 178,50 €. Bei einem Rundungsunterschied bricht der Vorgang ohne Buchung ab.
4. Den Zahlungseingang zuordnen. Erst nach vollständigem Ausgleich lässt sich der Schlussentwurf freigeben. Kundenbezug, Steuersatz und Abzugsposition müssen erhalten bleiben.

Die App unterstützt einen Abschlag pro Entwurf. Ein Storno des unbeglichenen Abschlags entfernt die Abzugsposition. Ein verknüpfter Schlussentwurf kann während eines aktiven Abschlags nicht gelöscht werden. Die steuerliche Behandlung von Anzahlungen, Leistungszeitpunkten und der Umsatzsteuerentstehung mit der Kanzlei klären. Der DATEV-Stapel verwendet das Belegdatum und die bestehenden Erlöskonten.

## Teilzahlungen und Gutschriften

Im **Bankabgleich** die Rechnung auswählen und die Teilzahlung ausdrücklich bestätigen. Ein positiver Betrag reduziert eine Forderung, ein negativer eine Verbindlichkeit. Nur ein vollständiger Ausgleich schließt den Posten. Die ursprüngliche Rechnung behält ihren Bruttowert. Der Finanzdialog, die Liquiditätsplanung und die Erinnerungsentwürfe nutzen den Restbetrag. Teilzahlungen erfordern eine im Finanzbüro gebuchte Rechnung. Die App teilt einen einzelnen Umsatz nicht automatisch auf mehrere Rechnungen auf.

Unter **Archiv** die Rechnung öffnen, **Kaufmännische Gutschrift** wählen, Steuergruppe, Nettobetrag und Korrekturgrund prüfen und bestätigen. Gemeint ist eine Preisminderung zur Rechnung. Bei einem offenen Posten darf die Korrektur höchstens den ausstehenden Betrag umfassen. Bei einer vollständig ausgeglichenen Rechnung entsteht eine gesondert zuzuordnende Erstattung in umgekehrter Zahlungsrichtung. Die App erzeugt einen lokalen Korrekturbeleg mit Referenz und protokolliert die Gegenbuchung. Es gibt keinen automatischen Versand, keinen Gutschriftsexport als E-Rechnung und keine umsatzsteuerliche Selbstfakturierung. Für Abschlagsrechnungen ist diese Preisminderung gesperrt.

## Mehrere Steuersätze

- **Freigabe** ermöglicht 0, 7 oder 19 Prozent pro Position. Die Steuer wird einmal pro Nettosumme derselben Steuergruppe gerundet. Die Zusammenfassung und das Archiv zeigen die Aufteilung. DATEV erhält eine getrennte Zeile pro Steuergruppe, auch beim Storno.
- **Eingang** liest die Steuergruppen aus UBL- und CII-Rechnungen einschließlich eingebettetem CII in ZUGFeRD. Bei einem Bildbeleg **Mehrere Steuersätze erfassen** auswählen, Nettoanteile eingeben und die berechneten Beträge mit dem Original vergleichen. Steuergruppen eines strukturierten Originals bleiben bei der Freigabe geschützt.
- **E-Rechnung exportieren** in den Rechnungsdetails unterstützt 7 und 19 Prozent auch gemeinsam. Das ZUGFeRD-PDF zeigt Positionssteuersätze und Steuerbeträge je Bemessungsgrundlage. Der alte einfache PDF-Export ist für gemischte Sätze gesperrt. Fälle mit 0 Prozent erfordern eine fachliche Einordnung und bleiben vom strukturierten Export ausgeschlossen.

Die SQLite-Spalte `Invoice.taxRate` hat bei einer Rechnung mit mehreren Steuersätzen den Markierungswert `-1`. Maßgeblich sind dann `lineRates` und `fields.breakdown` im zugehörigen Journalbeleg. Der Wert darf niemals als Prozentsatz in eine Berechnung eingehen.

## Reproduzierbare Tests

Die Tests verwenden ausschließlich fiktive Rechnungsdaten. Im Verzeichnis `apps/desktop` ausführen. Für die letzte Zeile sind die lokalen Validatoren aus der [Formatprüfung](e-rechnung.md) nötig.

```sh
fixtures=$(mktemp -d)
TZ=Europe/Berlin EINVOICE_FIXTURES="$fixtures" pnpm exec vitest run tests/finance/accounting* tests/finance/ledger.test.ts tests/export/einvoice.test.ts tests/integration/banking-reconciliation.test.ts tests/integration/invoice-detail.test.ts
scripts/e2e/validate_einvoice.sh /tmp/kosit "$fixtures/mixed"
```
