# Postfach und Bank mit dem Finanzbüro verbinden

Die Desktop-App liest bei Bedarf einen eigenen Rechnungsordner in Microsoft 365 und die gebuchten Umsätze eines bereits autorisierten GoCardless-Kontos. Beide Quellen sind optional. Ohne Einrichtung erfolgt kein Zugriff auf externe Dienste.

## Einrichtung pro Mandant

1. Einen isolierten Testmandanten anlegen. Die Profilkennung des ursprünglichen Profils ist `default`. Für weitere Mandanten die UUID des jeweiligen Profils verwenden.
2. Für den Posteingang die Microsoft-Entra-Anwendung auf die Leseoperationen des vorgesehenen Postfachs beschränken. Die Anwendung braucht Zugriff entsprechend **Mail.Read** für die deklarierten Ressourcen. Das Exchange-Team sollte den Anwendungszugriff per Exchange Online RBAC auf das dedizierte Postfach begrenzen und die wirksamen Rechte prüfen. Ein gewählter Ordner allein begrenzt die Zugriffsrechte der Anwendung beim Anbieter nicht. In `mailboxId` gehört die Objekt-ID des Postfachbenutzers, in `folderId` die ID des Rechnungsordners oder der Wert `inbox` bei einem ausschließlich dafür vorgesehenen Posteingang.
3. Für den Bankabruf braucht es einen bestehenden Zugang zu **GoCardless Bank Account Data**, die dortige Kontokennung und eine aktuelle Zustimmung des Kontoinhabers. Die erstmalige Bankauswahl, starke Kundenauthentifizierung und Erneuerung erfolgen beim Anbieter. Zugangsdaten für die Zahlungs-API sind ungeeignet.
4. Über einen geschützten Prozessstarter die Variable `VOICEINVOICE_CONNECTIONS` mit einem JSON-Objekt an Electron übergeben. Beispiel mit ausschließlich fiktiven Werten, die vor Benutzung ersetzt werden müssen. Nicht benötigte Teilobjekte weglassen.

```json
{
  "default": {
    "mail": {
      "tenantId": "00000000-0000-4000-8000-000000000001",
      "clientId": "00000000-0000-4000-8000-000000000002",
      "clientSecret": "<aus dem Secret-Store>",
      "mailboxId": "00000000-0000-4000-8000-000000000003",
      "folderId": "inbox"
    },
    "bank": {
      "accountId": "00000000-0000-4000-8000-000000000004",
      "secretId": "<Bank Account Data Secret ID>",
      "secretKey": "<Bank Account Data Secret Key>"
    }
  }
}
```

5. App neu starten. Unter **Finanzbüro → Verwaltung → Datenquellen** zunächst manuell abrufen. Vollständigkeit mit den Quelldaten abgleichen und erst dann die jeweilige Automatik einschalten. Das Kontrollzentrum erlaubt das Sperren neuer Aufrufe.

Den JSON-Wert weder in Git noch im Browser oder in einer `NEXT_PUBLIC_*`-Variablen ablegen. Electron gibt dem Desktop-Server nur die aktiven Mandanteneinstellungen. Jeder konfigurierte Ordner und jedes Konto haben ihren eigenen Abrufstand im jeweiligen Profil. Neue Verbindungen sind standardmäßig manuell.

## Was während eines Abrufs passiert

- Microsoft Graph fragt Änderungen der Nachrichten im konfigurierten Ordner ab. Die App fordert dafür nur die Nachrichtenkennung und die Information über vorhandene Anhänge an. Sie liest die Metadaten von Anhängen und lädt nicht eingebettete XML-, PDF-, PNG- und JPEG-Dateien bis 8 MiB. Ein identisches Original wird per SHA-256 erkannt. Unterstützte strukturierte Rechnungen werden ausgelesen. Fotos und unstrukturierte PDFs sind manuell zu ergänzen. Jeder Eingang bleibt ungeprüft, bis eine Person entscheidet. Keine automatische KI-Übermittlung, keine Markierung als gelesen, kein Verschieben oder Löschen in der Mailbox.
- GoCardless liefert gebuchte und vorgemerkte Vorgänge. In den Bankabgleich gelangen ausschließlich gebuchte EUR-Umsätze mit unterstütztem Datum, Betrag und stabiler Kennung. Der Import bildet aus Konto- und Umsatzkennung eine eindeutige lokale ID. Gleich hohe Zahlungen mit unterschiedlichen IDs bleiben getrennt. Auch bezahlte und gelöschte Vorgänge werden beim erneuten Abruf nicht erneut angelegt. Den gleichen Zeitraum nicht zusätzlich per CSV importieren, da CSV-Dateien die PSD2-Kennungen nicht enthalten. Die Zuordnung zu Rechnungen bleibt manuell.
- Nur die Tokenanforderungen erfolgen per POST an die offiziellen Anbieter. Die Datenabfragen nutzen GET, feste HTTPS-Ziele und keine Weiterleitungen. Die App übermittelt keine lokalen Rechnungs- oder Kundendaten an die Anbieter. Berechtigungen, Verträge und Verarbeitungsorte vor dem Einsatz mit Echtdaten prüfen.
- Der erste Abruf fragt etwa 30 Tage an. Anschließend nutzt Graph einen lokalen Delta-Abrufstand und die Bankabfrage eine Überlappung von sieben Tagen. Die App prüft beim Start und alle fünf Minuten die lokale Fälligkeit. Automatische Abrufe erfolgen frühestens nach 15 Minuten für das Postfach und 12 Stunden für die Bank. Manuelles Abrufen unterliegt ebenfalls den Limits der Anbieter. Die App muss geöffnet sein.
- Die Oberfläche zeigt den letzten Versuch, neue und übersprungene Einträge sowie Fehler ohne Anbieterdetails. Bei vielen Nachrichten werden höchstens vier Graph-Nachrichtenseiten pro Lauf übernommen. Im nächsten Lauf geht es mit der Folgeseite weiter. Pro Nachricht sind bis zu fünf Anhangsseiten und pro Bankabruf bis zu 3.000 gebuchte Vorgänge vorgesehen. Jeder Dienst hat ein Zeitbudget von 60 Sekunden für den Netzwerkabruf.
- Bei Fehlern zuerst Zugriffe, Kontrollzentrum und Quelle prüfen. Übersprungene Inhalte mit dem Originalbestand abgleichen. Ein Fehler im Journal oder beim Speichern unterbricht den Abruf vor dem nächsten Kontrollpunkt. Nach Behebung erneut abrufen. **Abrufstand zurücksetzen** deaktiviert die Automatik und setzt den jeweiligen Startzeitraum zurück. Importe und Freigaben bleiben erhalten. Ältere Lücken müssen separat nacherfasst werden.

## Prüfung ohne externe Dienste

In `apps/desktop` mit `TZ=Europe/Berlin pnpm exec vitest run tests/finance/connectors*` ausführen. Die Tests verwenden ein temporäres SQLite-Profil, fiktive Daten und simulierte HTTP-Antworten. Vor dem produktiven Einsatz mit autorisierten Testzugängen die Anmeldung, die Ordnerrechte, das Fortsetzen beim Blättern, Wiederholung, Kontozustimmung und den Widerruf prüfen.
