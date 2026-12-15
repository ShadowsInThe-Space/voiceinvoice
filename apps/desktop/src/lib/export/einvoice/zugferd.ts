import fontkit from '@pdf-lib/fontkit';
import { AFRelationship, PDFDocument, PDFName, PDFString, PDFHexString, rgb } from 'pdf-lib';
import { price, units, type ElectronicInvoice } from './invoice';
import { cii } from './cii';

const filename = 'factur-x.xml';
const namespace = 'urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#';
function metadata(): string {
  const props = {
    DocumentFileName: filename,
    DocumentType: 'INVOICE',
    Version: '1.0',
    ConformanceLevel: 'EN 16931',
  };
  return `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
 <rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" pdfaid:part="3" pdfaid:conformance="B"/>
 <rdf:Description rdf:about="" xmlns:fx="${namespace}">
 ${Object.entries(props)
   .map(([k, v]) => `<fx:${k}>${v}</fx:${k}>`)
   .join('\n')}
 </rdf:Description>
 <rdf:Description rdf:about="" xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/" xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#" xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#">
 <pdfaExtension:schemas><rdf:Bag><rdf:li rdf:parseType="Resource">
 <pdfaSchema:schema>Factur-X PDF/A Extension Schema</pdfaSchema:schema>
 <pdfaSchema:namespaceURI>${namespace}</pdfaSchema:namespaceURI>
 <pdfaSchema:prefix>fx</pdfaSchema:prefix>
 <pdfaSchema:property><rdf:Seq>
 ${Object.keys(props)
   .map(
     (k) => `<rdf:li rdf:parseType="Resource">
 <pdfaProperty:name>${k}</pdfaProperty:name>
 <pdfaProperty:valueType>Text</pdfaProperty:valueType>
 <pdfaProperty:category>external</pdfaProperty:category>
 <pdfaProperty:description>Factur-X ${k}</pdfaProperty:description>
 </rdf:li>`
   )
   .join('\n')}
 </rdf:Seq></pdfaSchema:property>
 </rdf:li></rdf:Bag></pdfaExtension:schemas>
 </rdf:Description></rdf:RDF>
</x:xmpmeta><?xpacket end="w"?>`;
}

function archive(doc: PDFDocument, icc: Uint8Array): void {
  const { context, catalog } = doc;
  const id = PDFHexString.of(crypto.randomUUID().replaceAll('-', ''));
  context.trailerInfo.ID = context.obj([id, id]);
  const profile = context.register(context.flateStream(icc, { N: 3 }));
  const intent = context.register(
    context.obj({
      Type: 'OutputIntent',
      S: 'GTS_PDFA1',
      OutputConditionIdentifier: PDFString.of('sRGB'),
      DestOutputProfile: profile,
    })
  );
  catalog.set(PDFName.of('OutputIntents'), context.obj([intent]));
  catalog.set(
    PDFName.of('Metadata'),
    context.register(
      context.stream(new TextEncoder().encode(metadata()), { Type: 'Metadata', Subtype: 'XML' })
    )
  );
}

/**
 * Render one local PDF/A-3 document with its corresponding EN 16931 CII invoice.
 * @param data - Validated domestic invoice.
 * @param fontBytes - Bundled Noto Sans Latin font.
 * @param icc - Bundled sRGB profile.
 * @returns Hybrid invoice bytes, ready for download.
 */
export async function zugferd(
  data: ElectronicInvoice,
  fontBytes: Uint8Array,
  icc: Uint8Array
): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  archive(doc, icc);
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(fontBytes, { customName: 'NotoSans' });
  const chars = new Set(font.getCharacterSet());
  const accent = rgb(0.03, 0.31, 0.37);
  const money = (n: number): string => n.toFixed(2).replace('.', ',') + ' EUR';
  const date = (s: string): string => s.split('-').reverse().join('.');
  let page = doc.addPage();
  let y = 790;
  function row(value: string, size = 11, highlight = false): void {
    if ([...value].some((c) => !chars.has(c.codePointAt(0) as number)))
      throw new Error('Das PDF unterstützt ein Zeichen nicht. Bitte XRechnung verwenden.');
    let part = '';
    const draw = (): void => {
      if (y < 55) {
        page = doc.addPage();
        y = 790;
      }
      page.drawText(part, {
        x: 46,
        y,
        font,
        size,
        color: highlight ? accent : rgb(0.1, 0.13, 0.2),
      });
      y -= size + 7;
    };
    for (const char of value) {
      if (font.widthOfTextAtSize(part + char, size) > 500) {
        draw();
        part = '';
      }
      part += char;
    }
    draw();
  }
  const { seller, buyer } = data;
  row('Rechnung ' + data.number, 22, true);
  row('Ausgestellt am ' + date(data.issue) + '   ·   Leistung am ' + date(data.delivery));
  row('Käuferreferenz  ' + data.reference);
  y -= 10;
  row('Aussteller', 13, true);
  row(seller.name + '   ·   ' + seller.street + ', ' + seller.zip + ' ' + seller.city + ', DE');
  row(seller.contact + '   ·   ' + seller.phone + '   ·   ' + seller.email);
  row('USt-IdNr. ' + seller.vat);
  y -= 10;
  row('Empfänger', 13, true);
  row(buyer.name + '   ·   ' + buyer.street + ', ' + buyer.zip + ' ' + buyer.city + ', DE');
  row(buyer.email);
  y -= 14;
  row('Positionen   /   Nettopreise', 14, true);
  data.items.forEach((item, i) => {
    const { quantity, unitPrice } = price(item);
    if (y < 100) y = 0;
    row(
      i +
        1 +
        '.  ' +
        item.description +
        (data.lineRates ? ' · ' + data.lineRates[i] + ' % USt.' : '')
    );
    row(
      `     ${String(quantity).replace('.', ',')} ${units[item.unit]}  ×  ${unitPrice.replace('.', ',')} EUR     =     ${money(item.total)}`,
      10
    );
  });
  if (y < 190) y = 0;
  y -= 12;
  row('Netto     ' + money(data.subtotal));
  if (data.breakdown) {
    for (const g of data.breakdown)
      row('Umsatzsteuer ' + g.rate + ' % auf ' + money(g.net) + '     ' + money(g.tax));
  } else row('Umsatzsteuer ' + data.taxRate + ' %     ' + money(data.taxAmount));
  row('Gesamtbetrag     ' + money(data.total), 16, true);
  row('SEPA-Überweisung bis ' + date(data.due));
  row('IBAN   ' + seller.iban);
  await doc.attach(new TextEncoder().encode(cii(data, 'zugferd')), filename, {
    mimeType: 'text/xml',
    description: 'Factur-X',
    afRelationship: AFRelationship.Alternative,
    modificationDate: new Date(),
  });
  return doc.save({ useObjectStreams: false });
}
