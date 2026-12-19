# Persönliche Dokumentfreigaben im Kundenportal

Die Desktop-App erstellt pro Freigabe einen befristeten Link für **genau eine Angebotsversion oder eine archivierte Rechnungsdatei**. Die Kundenansicht funktioniert im Browser. Der Desktop braucht dafür keinen eingehenden Netzwerkzugriff. Ein eigener Portalserver ist optional. Ohne Konfiguration bleibt das Veröffentlichen deaktiviert.

## Den Portalserver einrichten

Den Ordner `apps/portal` auf einem vertrauenswürdigen Server, etwa am vorgesehenen Standort Frankfurt, bereitstellen. Die vier Dateien verwenden nur eingebaute Node-Module. Eine aktuelle gepatchte Node-22-Version ab 22.13 ist erforderlich. Das Modul `node:sqlite` ist in Node 22 experimentell. Pro Portal wird genau ein Node-Prozess benötigt.

1. Einen zufälligen Token mit mindestens 32 Byte erzeugen, etwa über einen Secret Manager. Das Format ist Base64url ohne Padding mit 43 bis 128 Zeichen. Nur der Portalprozess und die Desktop-Server der berechtigten Betreiber erhalten diesen Wert als `VOICEINVOICE_PORTAL_TOKEN`. Token aus Protokollen, Versionsverwaltung, Client-Konfiguration und Chat heraushalten.
2. Dem Prozess ein separates, geschütztes Datenverzeichnis zuweisen. `VOICEINVOICE_PORTAL_DB` enthält den absoluten Dateipfad, beispielsweise `/var/lib/voiceinvoice-portal/portal.sqlite`. Den Prozess ohne Root-Rechte unter einem eigenen Dienstkonto mit `node apps/portal/server.mjs` starten. Er lauscht nur auf `127.0.0.1`, standardmäßig auf Port 3909. `PORT` kann den Port ändern.
3. Eine dedizierte HTTPS-Domain über einen Reverse Proxy auf diesen lokalen Port führen. Nur das Portal weiterleiten. Den gesamten Pfad ab `/` unverändert lassen. TLS, HSTS, Raten- und Verbindungslimits, eine Größe von höchstens 16 MiB pro Anfrage und kurze Zeitlimits konfigurieren. Den Authorization-Header durchreichen. Wenn möglich `/publish`, `/status` und `/revoke` zusätzlich auf das Verwaltungsnetz beschränken. Zugriffsprotokolle minimieren, weder Header noch Anfragekörper aufzeichnen. Kein Caching, keine fremden Skripte oder Analysewerkzeuge einsetzen.
4. Auf dem Desktop-Server dieselbe geheime Variable und `VOICEINVOICE_PORTAL_URL` mit der Basisdomain setzen, z. B. `https://portal.example.invalid`. Sitzung neu starten. Für lokale Tests ist auch `http://127.0.0.1:3909` möglich. Diese Links funktionieren nur auf dem Testrechner. Im Produktivbetrieb den tatsächlichen HTTPS-Host und die Zuständigkeit für dessen Betrieb prüfen.

Die Zuordnung der Links im Desktop ist an Profil und Portaladresse gebunden. Bei einem Serverwechsel alte Links zuerst widerrufen oder ablaufen lassen. Ein wiederhergestelltes Profil hat eine andere Mandantenkennung. Für rechtlich getrennte Betreiber je einen eigenen Portaldienst, Token und Speicher verwenden.

## Vorführung mit fiktiven Daten

- Ein noch gültiges Angebot für „Musterfalter GmbH“ veröffentlichen oder eine ausgehende Rechnung freigeben, als XRechnung oder ZUGFeRD exportieren und archivieren.
- Im Tab **Kundenportal** die genaue Angebotsversion oder den gewünschten Dateiexport auswählen. Die Gültigkeit beträgt einen, drei oder sieben Tage und endet spätestens mit der Angebotsfrist. Bei offenen Rechnungen lässt sich nach Kontrolle der Empfängerdaten ein GiroCode für den zum Freigabezeitpunkt offenen Betrag ergänzen.
- **Link erstellen** bestätigen. Der persönliche Link wird nur einmal angezeigt. Den gesamten Link mit dem Abschnitt nach dem Rautezeichen über einen vertraulichen Kanal an den überprüften Empfänger geben. Bereits der Besitz genügt für den Zugriff und die Angebotsannahme. Nachrichtenweiterleitung, Zwischenablagen, Linksammler und Browsererweiterungen können den Link offenlegen.
- Den Testlink im Browser aufrufen. Der Kunde kann das Dokument lesen und die originale Rechnungsdatei herunterladen. Eine Zahlung erfordert den Scan mit einer kompatiblen Banking-App, Gegenprüfung aller Daten sowie Freigabe bei der Bank. Der Code löst weder Überweisung noch Buchung aus. Nach einer Teilzahlung, einem Storno oder einer Angebotsänderung alte Freigaben sofort widerrufen. Der veröffentlichte Stand aktualisiert sich nicht automatisch.
- Eine Annahme wird nach Bestätigung im Browser zum Portal übertragen. Der Betreiber ruft sie bei der betreffenden Freigabe über **Annahme abrufen und übernehmen** ab. Der Desktop prüft Link, Signatur, Frist und die weiterhin gültige Angebotsversion. Erst ein eigener Schritt erzeugt daraus einen Rechnungsentwurf. Unklare Annahmen persönlich abgleichen.

## Daten und Grenzen

Der Desktop verschlüsselt jede Freigabe mit einem frischen 256-Bit-Schlüssel und AES-GCM. Im regulären Betrieb erhält der Dienst verschlüsselte Dokumentdaten, zufällige Freigabekennung, Ablaufzeit und bei Angeboten einen öffentlichen P-256-Schlüssel sowie nach Annahme die Signatur mit Eingangszeit. Der Entschlüsselungsschlüssel steht im URL-Fragment und wird vom Browser nicht als Teil der HTTP-Anfrage versendet. Der Browser entfernt das Fragment nach dem Laden. Bei erneutem Aufruf wird der ursprüngliche Link benötigt. Desktop und Portal speichern keine Kopie des Entschlüsselungsschlüssels.

Die Angebotsannahme signiert die einmalige Freigabekennung mit dem über die verschlüsselte Freigabe verfügbaren Schlüssel. Sie belegt den Besitz des Links und ist kein Identitätsnachweis oder qualifizierte elektronische Signatur. Den Portalserver einschließlich des ausgelieferten Browsercodes vertrauenswürdig betreiben. Ein kompromittierter Server könnte den Browsercode austauschen. Auch Transportmetadaten und IP-Adressen können Personenbezug haben.

Abgelaufene oder widerrufene Inhalte kann das Portal nicht erneut ausliefern. Beim Widerruf entfernt es den verschlüsselten Inhalt sofort, bei Ablauf beim nächsten minütlichen Aufräumen oder Prozessstart. Für den nachträglichen Abruf von Annahmen verbleiben die zugehörigen Metadaten bis 30 Tage nach Ablauf. Bereits gespeicherte Kopien, Datenbanksicherungen sowie geöffnet gebliebene Ansichten können fortbestehen. Das lokale Freigaberegister bleibt im jeweiligen Profil. Zugriffsrechte, Datenschutzvereinbarungen, Backups, Löschfristen und die rechtliche Eignung des Angebotsprozesses vor dem Produktiveinsatz prüfen.

## Automatisierte Prüfung

Nach dem Workspace-Build im Verzeichnis `apps/desktop` den Befehl `pnpm exec vitest run tests/finance/portal*` ausführen. Die Tests starten einen eigenen lokalen Portalprozess mit temporärer SQLite-Datenbank. Mit installiertem Playwright und Chromium aktiviert `PORTAL_BROWSER=1` zusätzlich die echte Kundenansicht für die Angebotsannahme und den Download der XML-Datei. Mit `PORTAL_VERIFY_GIROCODE=1` und den Python-Paketen `Pillow` und `zxing-cpp` wird der erzeugte GiroCode unabhängig ausgelesen und mit den erwarteten SEPA-Feldern verglichen. Alle Daten sind synthetisch.
