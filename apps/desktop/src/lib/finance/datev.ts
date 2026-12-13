import { revenueAccount, requireThat, type TaxConfig, type Doc } from './model';

// DATEV Buchungsstapel v13. Do not silently shift the columns used by Kanzlei-Rechnungswesen.
const headers = [
  'Umsatz (ohne Soll/Haben-Kz)',
  'Soll/Haben-Kennzeichen',
  'WKZ Umsatz',
  'Kurs',
  'Basis-Umsatz',
  'WKZ Basis-Umsatz',
  'Konto',
  'Gegenkonto (ohne BU-Schlüssel)',
  'BU-Schlüssel',
  'Belegdatum',
  'Belegfeld 1',
  'Belegfeld 2',
  'Skonto',
  'Buchungstext',
  'Postensperre',
  'Diverse Adressnummer',
  'Geschäftspartnerbank',
  'Sachverhalt',
  'Zinssperre',
  'Beleglink',
  ...pairs('Beleginfo', 8),
  'KOST1 - Kostenstelle',
  'KOST2 - Kostenstelle',
  'Kost-Menge',
  'EU-Land u. UStID (Bestimmung)',
  'EU-Steuersatz (Bestimmung)',
  'Abw. Versteuerungsart',
  'Sachverhalt L+L',
  'Funktionsergänzung L+L',
  'BU 49 Hauptfunktionstyp',
  'BU 49 Hauptfunktionsnummer',
  'BU 49 Funktionsergänzung',
  ...pairs('Zusatzinformation', 20),
  'Stück',
  'Gewicht',
  'Zahlweise',
  'Forderungsart',
  'Veranlagungsjahr',
  'Zugeordnete Fälligkeit',
  'Skontotyp',
  'Auftragsnummer',
  'Buchungstyp',
  'USt-Schlüssel (Anzahlungen)',
  'EU-Land (Anzahlungen)',
  'Sachverhalt L+L (Anzahlungen)',
  'EU-Steuersatz (Anzahlungen)',
  'Erlöskonto (Anzahlungen)',
  'Herkunft-Kz',
  'Buchungs GUID',
  'KOST-Datum',
  'SEPA-Mandatsreferenz',
  'Skontosperre',
  'Gesellschaftername',
  'Beteiligtennummer',
  'Identifikationsnummer',
  'Zeichnernummer',
  'Postensperre bis',
  'Bezeichnung SoBil-Sachverhalt',
  'Kennzeichen SoBil-Buchung',
  'Festschreibung',
  'Leistungsdatum',
  'Datum Zuord. Steuerperiode',
  'Fälligkeit',
  'Generalumkehr',
  'Steuersatz',
  'Land',
  'Abrechnungsreferenz',
  'BVV-Position',
  'EU-Land u. UStID (Ursprung)',
  'EU-Steuersatz (Ursprung)',
  'Abw. Skontokonto',
];
function pairs(prefix: string, n: number): string[] {
  return Array.from({ length: n }, (_, i) => [
    prefix + ' - Art ' + (i + 1),
    prefix + ' - Inhalt ' + (i + 1),
  ]).flat();
}
function quoted(input: string): string {
  const safe = input
    .replace(/\p{Cc}/gu, ' ')
    .replace(/^\s*[=+@-]/, '_')
    .replaceAll('"', '""');
  requireThat(
    !/[^\x20-\xff]/.test(safe),
    'Nicht darstellbares Zeichen im DATEV-Text. Daten prüfen.'
  );
  return '"' + safe + '"';
}
/**
 * Create a monthly EXTF batch with a separate offsetting entry for each reversal.
 * @param docs - Current document snapshots.
 * @param config - Month and advisor-specific account settings.
 * @param now - Export creation time.
 * @returns The EXTF header, schema and rows encoded in the supported Windows-1252 subset.
 */
export function datev(docs: Doc[], config: TaxConfig, now = new Date()): Buffer {
  const { month, advisor, client } = config;
  const year = month.slice(0, 4);
  const until = new Date(Date.UTC(Number(year), Number(month.slice(5)), 0))
    .toISOString()
    .slice(0, 10);
  const stamp = now.toISOString().replace(/\D/g, '').slice(0, 17);
  const head = [
    '"EXTF"',
    700,
    21,
    '"Buchungsstapel"',
    13,
    stamp,
    '',
    '"RE"',
    '"VoiceInvoice"',
    '',
    advisor,
    client,
    year + '0101',
    4,
    month.replace('-', '') + '01',
    until.replaceAll('-', ''),
    '"VoiceInvoice"',
    '',
    1,
    0,
    0,
    '"EUR"',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
  ].join(';');
  const lines: string[] = [];
  const used = new Set<string>();
  for (const doc of docs) {
    if (doc.state !== 'approved' && doc.state !== 'reversed') continue;
    const f = doc.fields;
    for (const reverse of [false, true]) {
      const date = reverse ? doc.reversed : f.issue;
      if (!date.startsWith(month)) continue;
      const sale = doc.direction === 'out';
      requireThat(f.gross < 100000000 && f.gross > 0, 'Betrag außerhalb des DATEV-Formats.');
      const ref = f.number.replace(/[^A-Za-z0-9._/-]/g, '').slice(0, 36);
      const key = String(sale) + String(reverse) + ref;
      requireThat(
        ref && !used.has(key),
        'Mehrdeutige Belegnummer im DATEV-Stapel. Kontenzuordnung prüfen.'
      );
      used.add(key);
      for (const group of f.breakdown ?? [f]) {
        const row = headers.map(() => '');
        row[0] = group.gross.toFixed(2).replace('.', ',');
        row[1] = quoted((sale !== reverse) !== (doc.kind === 'credit') ? 'S' : 'H');
        row[2] = '"EUR"';
        row[6] = sale ? config.debtor : config.creditor;
        row[7] = sale && f.breakdown ? revenueAccount(group.rate) : f.account;
        row[8] = !sale && group.rate ? (group.rate === 19 ? '9' : '8') : '';
        row[9] = date.slice(8) + date.slice(5, 7);
        row[10] = quoted(ref);
        row[13] = quoted(
          (
            (reverse ? 'Storno ' : doc.kind === 'credit' ? 'Korrektur ' : '') +
            f.party +
            ' ' +
            f.description
          ).slice(0, 60)
        );
        lines.push(row.join(';'));
      }
    }
  }
  requireThat(lines.length, 'Keine freigegebenen Buchungen für diesen Monat.');
  return Buffer.from([head, headers.map(quoted).join(';'), ...lines, ''].join('\r\n'), 'latin1');
}
