# Angebote und Projektzeiten

Beide Ansichten im **Finanzbüro** verwenden die Kundendaten des geöffneten Desktop-Profils. Vor dem ersten Angebot den Kunden samt Anschrift anlegen. Die Annahme eines Angebots oder das Stoppen der Uhr löst weder Versand noch Rechnungsfreigabe aus.

## Vom Gespräch zum Entwurf

1. **Angebote** öffnen. Kunde und Angaben zum Anbieter eintragen. Gültigkeit, Steuer und Zahlungsziel festlegen.
2. Gesprächsnotizen eintippen oder nach Einwilligung diktieren. Ein Beispielsatz lautet „Zwei Stunden Satzarbeiten zu je 80 Euro netto“. Eine Aufnahme dauert höchstens zwei Minuten und verwendet die konfigurierte Spracherkennung.
3. Das Transkript prüfen. **Positionen mit Neobox vorschlagen** sendet die bereinigten Notizen an den selbst gehosteten Textdienst. Bekannte Kundennamen und erkannte personenbezogene Angaben werden maskiert. Im Freitext können trotzdem personenbezogene Informationen verbleiben. Der Dienst erhält keine Kundenliste. Es gibt keinen automatischen Cloud-Ersatz. Positionen lassen sich auch vollständig manuell erstellen.
4. Texte, Mengen und Einzelpreise prüfen. Bei 19 % erwartet die Anwendung für das Beispiel 160,00 € netto und 190,40 € brutto. Die gemeinsame Rechenbibliothek berechnet die Beträge. Die Modellantwort darf keine Summen oder Aktionen vorgeben. Pro Angebot gilt ein Steuersatz.
5. **Angebot ausstellen** hält die Version einschließlich Anschrift und Bedingungen lokal fest. Im **Angebotsverlauf** ist die Druckansicht verfügbar. Für Änderungen an einem offenen Angebot eine neue Version ausstellen. Ersetzte und abgelaufene Versionen lassen sich nicht mehr annehmen.
6. Eine außerhalb der App erfolgte Annahme mit **Annahme erfassen** bestätigen oder die signierte Antwort über das Kundenportal abrufen. Eine Portalannahme muss zum Zeitpunkt des Eingangs gültig gewesen sein. Die Prüfung verwendet den Berliner Kalendertag. Nach jedem Abruf die Liste aktualisieren.
7. **Rechnungsentwurf erstellen** übernimmt die angenommenen Positionen einmalig. Unter **Zum Rechnungsentwurf** den neuen Beleg prüfen und separat freigeben. Änderungen am Entwurf lassen das ursprüngliche Angebot unverändert. Bereits abgerechnete Quellen bleiben auch beim Löschen des Entwurfs gesperrt.

## Projektzeiten abrechnen

Ein Projekt speichert Kunde, Stundensatz, Steuersatz und Zahlungsziel. Für geänderte Konditionen ein neues Projekt anlegen. Bei **Projektzeiten** stehen drei Wege bereit.

- Datum, Tätigkeit und Minuten manuell eintragen.
- „90 Minuten Webdesign“ diktieren. Die App wertet die Dauer lokal aus. Mehrdeutige Angaben prüfen und die Dauer gegebenenfalls manuell setzen. Der Leistungstag wird im Formular gewählt.
- Tätigkeit eintragen und die Stoppuhr starten. Pro Profil läuft eine Uhr. Sie misst auch bei geschlossener App weiter. Beim Stoppen zählt der Starttag, die Dauer wird auf ganze Minuten gerundet, mindestens eine Minute. Bei mehr als 24 Stunden oder falsch eingestellter Systemzeit die Uhr verwerfen und die Dauer manuell aufteilen.

Für die Abrechnung bis zu 100 offene Einträge eines Projekts auswählen. Jede Position enthält die erfassten Minuten und den Stundensatz. Der Betrag wird pro Eintrag aus Minuten × Stundensatz in Cent ÷ 60 berechnet und auf volle Cent gerundet. Bei 100 €/h kosten 45 Minuten 75,00 € netto. Durch die Bestätigung entsteht ein Entwurf, und die ausgewählten Einträge werden in derselben SQLite-Transaktion gesperrt. Offene Zeiten können vor der Abrechnung entfernt werden.

Angebote und Zeitnachweise sind unabhängige Abrechnungsquellen. Wenn ein angenommenes Festpreisangebot die erfassten Stunden bereits umfasst, darf die Leistung nicht nochmals über die Zeitauswahl abgerechnet werden.

## Prüfung

Im Verzeichnis `apps/desktop` führt `pnpm exec vitest run tests/finance/offers*` die UI- und Integrationstests aus. Sie verwenden ein temporäres SQLite-Profil, einen synthetischen Kunden und simulierte Modellantworten.
