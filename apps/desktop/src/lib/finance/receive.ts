import type { Rate } from './model';
import { SaxesParser } from 'saxes';
import { inflateSync } from 'node:zlib';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFString,
} from 'pdf-lib';
import {
  category,
  consistentTax,
  cents,
  fields,
  FinanceError,
  requireThat,
  type Fields,
} from './model';

export type Extraction = {
  lineRates?: Rate[];
  buyer?: string;
  fields: Fields;
  items: string[];
  notes: string[];
};
const UBL = 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2';
const CII = 'urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100';
const unsafe = 'XML nicht unterstützt oder beschädigt.';
function decimal(value: string): number {
  requireThat(/^-?\d{1,8}(?:\.\d{1,2})?$/.test(value), 'Ungültiger Geldbetrag.');
  return Number(value);
}
function iso(v: string): string {
  return v.replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3');
}

/**
 * Stream a bounded subset of EN 16931. Never resolve DTDs or fetch linked resources.
 * @param data - Source data for the operation.
 * @returns Extracted fields, invoice rows and review warnings.
 */
export function readXml(data: Buffer): Extraction {
  requireThat(data.length <= 2000000, 'XML zu groß.');
  const parser = new SaxesParser({ xmlns: true });
  let ubl = false,
    nodes = 0;
  const stack: string[] = [],
    values = new Map<string, string[]>();
  let text = '';
  parser.on('doctype', () => {
    throw new FinanceError(unsafe);
  });
  parser.on('error', () => {
    throw new FinanceError(unsafe);
  });
  parser.on('opentag', (tag) => {
    requireThat(++nodes <= 25000 && stack.length < 45, unsafe);
    if (!stack.length) {
      ubl = tag.local === 'Invoice' && tag.uri === UBL;
      requireThat(ubl || (tag.local === 'CrossIndustryInvoice' && tag.uri === CII), unsafe);
    }
    const namespace = ubl
      ? /^urn:oasis:names:specification:ubl:schema:xsd:(?:CommonBasicComponents|CommonAggregateComponents|Invoice)-2$/
      : /^urn:un:unece:uncefact:data:standard:(?:CrossIndustryInvoice|ReusableAggregateBusinessInformationEntity|UnqualifiedDataType|QualifiedDataType):100$/;
    requireThat(namespace.test(tag.uri), unsafe);
    stack.push(tag.local);
    text = '';
  });
  parser.on('text', (part) => {
    text += part;
  });
  parser.on('cdata', (part) => {
    text += part;
  });
  parser.on('closetag', () => {
    const path = stack.slice(1).join('/');
    if (text.trim()) {
      const list = values.get(path) ?? [];
      list.push(text.trim());
      values.set(path, list);
    }
    stack.pop();
    text = '';
  });
  parser.write(new TextDecoder('utf-8', { fatal: true }).decode(data)).close();
  const trade = 'SupplyChainTradeTransaction/';
  const settlement = trade + 'ApplicableHeaderTradeSettlement/';
  const sum = settlement + 'SpecifiedTradeSettlementHeaderMonetarySummation/';
  const all = (a: string, b: string): string[] => values.get(ubl ? a : b) ?? [];
  const get = (a: string, b: string): string => {
    const list = all(a, b);
    requireThat(list.length <= 1, 'Mehrdeutige Rechnungsangabe. Bitte manuell prüfen.');
    return list[0] ?? '';
  };
  requireThat(
    get('InvoiceTypeCode', 'ExchangedDocument/TypeCode') === '380',
    'Nur reguläre Rechnungen (380) werden unterstützt.'
  );
  requireThat(
    get('DocumentCurrencyCode', settlement + 'InvoiceCurrencyCode') === 'EUR',
    'Nur EUR wird unterstützt.'
  );
  const number = get('ID', 'ExchangedDocument/ID');
  const issue = iso(get('IssueDate', 'ExchangedDocument/IssueDateTime/DateTimeString'));
  const party =
    get(
      'AccountingSupplierParty/Party/PartyLegalEntity/RegistrationName',
      trade + 'ApplicableHeaderTradeAgreement/SellerTradeParty/Name'
    ) || get('AccountingSupplierParty/Party/PartyName/Name', '-');
  const agreement = trade + 'ApplicableHeaderTradeAgreement/';
  const seller = agreement + 'SellerTradeParty/';
  const customer = agreement + 'BuyerTradeParty/';
  const buyer =
    get('AccountingCustomerParty/Party/PartyLegalEntity/RegistrationName', customer + 'Name') ||
    get('AccountingCustomerParty/Party/PartyName/Name', '-');
  const iban = get(
    'PaymentMeans/PayeeFinancialAccount/ID',
    settlement + 'SpecifiedTradeSettlementPaymentMeans/PayeePartyCreditorFinancialAccount/IBANID'
  );
  const items = all(
    'InvoiceLine/Item/Name',
    trade + 'IncludedSupplyChainTradeLineItem/SpecifiedTradeProduct/Name'
  );
  const amounts = all(
    'InvoiceLine/LineExtensionAmount',
    trade +
      'IncludedSupplyChainTradeLineItem/SpecifiedLineTradeSettlement/SpecifiedTradeSettlementLineMonetarySummation/LineTotalAmount'
  );
  const net = decimal(get('LegalMonetaryTotal/TaxExclusiveAmount', sum + 'TaxBasisTotalAmount'));
  const gross = decimal(get('LegalMonetaryTotal/TaxInclusiveAmount', sum + 'GrandTotalAmount'));
  const tax = decimal(get('TaxTotal/TaxAmount', sum + 'TaxTotalAmount'));
  const payable = get('LegalMonetaryTotal/PayableAmount', sum + 'DuePayableAmount');
  requireThat(
    !payable || decimal(payable) === gross,
    'Anzahlungen und abweichende Zahlbeträge getrennt prüfen.'
  );
  const rates = all(
    'TaxTotal/TaxSubtotal/TaxCategory/Percent',
    settlement + 'ApplicableTradeTax/RateApplicablePercent'
  );
  requireThat(
    rates.length > 0 && rates.length <= 3 && rates.every((r) => /^(?:0|7|19)(?:\.0+)?$/.test(r)),
    'Ungültige Umsatzsteuersätze.'
  );
  const bases = all(
    'TaxTotal/TaxSubtotal/TaxableAmount',
    settlement + 'ApplicableTradeTax/BasisAmount'
  );
  const taxes = all(
    'TaxTotal/TaxSubtotal/TaxAmount',
    settlement + 'ApplicableTradeTax/CalculatedAmount'
  );
  if (rates.length > 1)
    requireThat(
      bases.length === rates.length && taxes.length === rates.length,
      'Steuergruppen fehlen oder sind unvollständig.'
    );
  const breakdown =
    rates.length > 1
      ? rates.map((rate, i) => {
          const net = decimal(bases[i]);
          const tax = decimal(taxes[i]);
          return { rate: Number(rate), net, tax, gross: (cents(net) + cents(tax)) / 100 };
        })
      : undefined;
  requireThat(
    items.length > 0 && items.length === amounts.length && items.length <= 500,
    'Positionen fehlen oder sind unvollständig.'
  );
  const percentages = all(
    'InvoiceLine/Item/ClassifiedTaxCategory/Percent',
    trade +
      'IncludedSupplyChainTradeLineItem/SpecifiedLineTradeSettlement/ApplicableTradeTax/RateApplicablePercent'
  );
  if (percentages.length)
    requireThat(
      percentages.length === items.length &&
        percentages.every(
          (value) =>
            /^(?:0|7|19)(?:\.0+)?$/.test(value) &&
            rates.some((rate) => Number(rate) === Number(value))
        ),
      'Steuersätze der Positionen stimmen nicht mit den Steuergruppen überein.'
    );
  const notes: string[] = [];
  if (breakdown && !percentages.length) notes.push('Steuersatz je Position am Original prüfen.');
  if (!buyer) notes.push('Name des Rechnungsempfängers fehlt.');
  if (
    !all(
      'AccountingSupplierParty/Party/PartyTaxScheme/CompanyID',
      seller + 'SpecifiedTaxRegistration/ID'
    ).length
  )
    notes.push('Steuernummer oder USt-IdNr. des Lieferanten prüfen.');
  if (
    !all(
      'AccountingSupplierParty/Party/PostalAddress/CityName',
      seller + 'PostalTradeAddress/CityName'
    ).length ||
    !all(
      'AccountingCustomerParty/Party/PostalAddress/CityName',
      customer + 'PostalTradeAddress/CityName'
    ).length
  )
    notes.push('Anschrift des Lieferanten und Empfängers prüfen.');
  if (
    !all(
      'Delivery/ActualDeliveryDate',
      trade +
        'ApplicableHeaderTradeDelivery/ActualDeliverySupplyChainEvent/OccurrenceDateTime/DateTimeString'
    ).length &&
    !all(
      'InvoicePeriod/StartDate',
      settlement + 'BillingSpecifiedPeriod/StartDateTime/DateTimeString'
    ).length
  )
    notes.push('Leistungsdatum oder Leistungszeitraum prüfen.');
  if (amounts.reduce((sum, n) => sum + cents(decimal(n)), 0) !== cents(net))
    notes.push('Positionssumme weicht ab. Zu- oder Abschläge prüfen.');
  const due = iso(
    get('DueDate', settlement + 'SpecifiedTradePaymentTerms/DueDateDateTime/DateTimeString')
  );
  if (!due) notes.push('Fälligkeit fehlt. Datum prüfen.');
  const description = items[0].slice(0, 250);
  const dataFields = fields.safeParse({
    number,
    party,
    iban,
    issue,
    due: due || issue,
    net,
    tax,
    gross,
    rate: Number(rates[0]),
    ...(breakdown ? { breakdown } : {}),
    description,
    account: category(description),
  });
  requireThat(dataFields.success, 'Felder oder Steuersatz nicht unterstützt.');
  if (breakdown)
    requireThat(
      consistentTax(dataFields.data),
      'Steuergruppen stimmen nicht mit den Summen überein.'
    );
  return {
    buyer,
    ...(percentages.length ? { lineRates: percentages.map((r) => Number(r) as Rate) } : {}),
    fields: dataFields.data,
    items: items.map((s, i) => s + ' · ' + decimal(amounts[i]).toFixed(2) + ' EUR'),
    notes,
  };
}

/**
 * Read the invoice file specification, never execute PDF actions or open links.
 * @param bytes - Original PDF bytes.
 * @returns Uncompressed invoice XML, if present.
 */
export async function attachment(bytes: Buffer): Promise<Buffer | undefined> {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const key = PDFName.of;
  const specs = new Set<PDFDict>();
  function walk(list: PDFArray | undefined, step: number): void {
    if (!list) return;
    requireThat(list.size() <= 100, 'Zu viele PDF-Anhänge.');
    for (let i = step - 1; i < list.size(); i += step) specs.add(list.lookup(i, PDFDict));
  }
  walk(pdf.catalog.lookupMaybe(key('AF'), PDFArray), 1);
  const tree = pdf.catalog
    .lookupMaybe(key('Names'), PDFDict)
    ?.lookupMaybe(key('EmbeddedFiles'), PDFDict);
  if (tree?.has(key('Kids')))
    throw new FinanceError('Verschachtelter PDF-Anhang. XML separat importieren.');
  walk(tree?.lookupMaybe(key('Names'), PDFArray), 2);
  const candidates = new Set<PDFRawStream>();
  for (const spec of specs) {
    const name = spec.lookup(key('UF')) ?? spec.lookup(key('F'));
    if (
      !(name instanceof PDFString || name instanceof PDFHexString) ||
      !name.decodeText().toLowerCase().endsWith('.xml')
    )
      continue;
    const ef = spec.lookup(key('EF'), PDFDict);
    const file = ef.lookup(key('F')) ?? ef.lookup(key('UF'));
    requireThat(file instanceof PDFRawStream, 'XML-Anhang nicht lesbar.');
    candidates.add(file);
  }
  requireThat(candidates.size <= 1, 'Mehrere XML-Anhänge. Rechnung einzeln importieren.');
  const [file] = candidates;
  if (!file) return;
  const filter = file.dict.lookup(key('Filter'))?.toString();
  requireThat(
    !filter || filter === '/FlateDecode' || filter === '[ /FlateDecode ]',
    'Unbekannte PDF-Kompression.'
  );
  return filter
    ? inflateSync(file.contents, { maxOutputLength: 2000000 })
    : Buffer.from(file.contents);
}
/**
 * Validate the size and signature of an uploaded file before parsing it.
 * @param base64 - Canonical base64 payload.
 * @param format - Declared invoice or image format.
 * @returns Validated file contents.
 */
export function binary(base64: string, format: string): Buffer {
  const data = Buffer.from(base64, 'base64');
  requireThat(
    data.length > 0 && data.length <= 8388608 && data.toString('base64') === base64,
    'Datei ungültig oder größer als 8 MiB.'
  );
  const valid =
    format === 'pdf'
      ? data.subarray(0, 5).toString() === '%PDF-'
      : format === 'jpg'
        ? data[0] === 255 && data[1] === 216 && data[2] === 255
        : format === 'png'
          ? data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
          : format === 'xml';
  requireThat(valid, 'Dateityp stimmt nicht mit Inhalt überein.');
  return data;
}
