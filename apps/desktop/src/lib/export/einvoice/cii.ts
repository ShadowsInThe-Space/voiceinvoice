import { price, type ElectronicInvoice } from './invoice';

function xml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
function date(value: string): string {
  return `<udt:DateTimeString format="102">${value.replaceAll('-', '')}</udt:DateTimeString>`;
}
function party(p: ElectronicInvoice['buyer'], seller?: ElectronicInvoice['seller']): string {
  return `<ram:Name>${xml(p.name)}</ram:Name>
 ${
   seller
     ? `<ram:DefinedTradeContact>
 <ram:PersonName>${xml(seller.contact)}</ram:PersonName>
 <ram:TelephoneUniversalCommunication><ram:CompleteNumber>${xml(seller.phone)}</ram:CompleteNumber></ram:TelephoneUniversalCommunication>
 <ram:EmailURIUniversalCommunication><ram:URIID>${xml(p.email)}</ram:URIID></ram:EmailURIUniversalCommunication>
 </ram:DefinedTradeContact>`
     : ''
 }
 <ram:PostalTradeAddress><ram:PostcodeCode>${p.zip}</ram:PostcodeCode><ram:LineOne>${xml(p.street)}</ram:LineOne><ram:CityName>${xml(p.city)}</ram:CityName><ram:CountryID>DE</ram:CountryID></ram:PostalTradeAddress>
 <ram:URIUniversalCommunication><ram:URIID schemeID="EM">${xml(p.email)}</ram:URIID></ram:URIUniversalCommunication>
 ${seller ? `<ram:SpecifiedTaxRegistration><ram:ID schemeID="VA">${seller.vat}</ram:ID></ram:SpecifiedTaxRegistration>` : ''}`;
}
function line(item: ElectronicInvoice['items'][number], index: number, rate: number): string {
  const { unitPrice, quantity } = price(item);
  return `<ram:IncludedSupplyChainTradeLineItem>
 <ram:AssociatedDocumentLineDocument><ram:LineID>${index + 1}</ram:LineID></ram:AssociatedDocumentLineDocument>
 <ram:SpecifiedTradeProduct><ram:Name>${xml(item.description)}</ram:Name></ram:SpecifiedTradeProduct>
 <ram:SpecifiedLineTradeAgreement><ram:NetPriceProductTradePrice><ram:ChargeAmount>${unitPrice}</ram:ChargeAmount></ram:NetPriceProductTradePrice></ram:SpecifiedLineTradeAgreement>
 <ram:SpecifiedLineTradeDelivery><ram:BilledQuantity unitCode="${item.unit}">${quantity}</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery>
 <ram:SpecifiedLineTradeSettlement>
 <ram:ApplicableTradeTax><ram:TypeCode>VAT</ram:TypeCode><ram:CategoryCode>S</ram:CategoryCode><ram:RateApplicablePercent>${rate}</ram:RateApplicablePercent></ram:ApplicableTradeTax>
 <ram:SpecifiedTradeSettlementLineMonetarySummation><ram:LineTotalAmount>${item.total.toFixed(2)}</ram:LineTotalAmount></ram:SpecifiedTradeSettlementLineMonetarySummation>
 </ram:SpecifiedLineTradeSettlement>
 </ram:IncludedSupplyChainTradeLineItem>`;
}

/**
 * Serialize the common domestic CII subset, with a profile-specific guideline identifier.
 * @param invoice - Verified and completed invoice.
 * @param profile - Standalone XRechnung or Factur-X EN 16931 attachment.
 * @returns UTF-8 XML source.
 */
export function cii(invoice: ElectronicInvoice, profile: 'xrechnung' | 'zugferd'): string {
  const { seller, buyer, subtotal, taxAmount, total, taxRate } = invoice;
  const guideline =
    'urn:cen.eu:en16931:2017' +
    (profile === 'xrechnung' ? '#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0' : '');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"
 xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100"
 xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">
 <rsm:ExchangedDocumentContext>
 <ram:BusinessProcessSpecifiedDocumentContextParameter><ram:ID>urn:fdc:peppol.eu:2017:poacc:billing:01:1.0</ram:ID></ram:BusinessProcessSpecifiedDocumentContextParameter>
 <ram:GuidelineSpecifiedDocumentContextParameter><ram:ID>${guideline}</ram:ID></ram:GuidelineSpecifiedDocumentContextParameter>
 </rsm:ExchangedDocumentContext>
 <rsm:ExchangedDocument>
 <ram:ID>${xml(invoice.number)}</ram:ID><ram:TypeCode>380</ram:TypeCode>
 <ram:IssueDateTime>${date(invoice.issue)}</ram:IssueDateTime>
 </rsm:ExchangedDocument>
 <rsm:SupplyChainTradeTransaction>
 ${invoice.items.map((row, i) => line(row, i, invoice.lineRates?.[i] ?? taxRate)).join('\n')}
 <ram:ApplicableHeaderTradeAgreement>
 <ram:BuyerReference>${xml(invoice.reference)}</ram:BuyerReference>
 <ram:SellerTradeParty>${party(seller, seller)}</ram:SellerTradeParty>
 <ram:BuyerTradeParty>${party(buyer)}</ram:BuyerTradeParty>
 </ram:ApplicableHeaderTradeAgreement>
 <ram:ApplicableHeaderTradeDelivery><ram:ActualDeliverySupplyChainEvent><ram:OccurrenceDateTime>${date(invoice.delivery)}</ram:OccurrenceDateTime></ram:ActualDeliverySupplyChainEvent></ram:ApplicableHeaderTradeDelivery>
 <ram:ApplicableHeaderTradeSettlement>
 <ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>
 <ram:SpecifiedTradeSettlementPaymentMeans><ram:TypeCode>58</ram:TypeCode>
 <ram:PayeePartyCreditorFinancialAccount><ram:IBANID>${seller.iban}</ram:IBANID></ram:PayeePartyCreditorFinancialAccount>
 </ram:SpecifiedTradeSettlementPaymentMeans>
 ${(invoice.breakdown ?? [{ tax: taxAmount, rate: taxRate, net: subtotal }])
   .map(
     (group) => `<ram:ApplicableTradeTax>
 <ram:CalculatedAmount>${group.tax.toFixed(2)}</ram:CalculatedAmount><ram:TypeCode>VAT</ram:TypeCode>
 <ram:BasisAmount>${group.net.toFixed(2)}</ram:BasisAmount><ram:CategoryCode>S</ram:CategoryCode><ram:RateApplicablePercent>${group.rate}</ram:RateApplicablePercent>
 </ram:ApplicableTradeTax>`
   )
   .join('\n')}
 <ram:SpecifiedTradePaymentTerms><ram:DueDateDateTime>${date(invoice.due)}</ram:DueDateDateTime></ram:SpecifiedTradePaymentTerms>
 <ram:SpecifiedTradeSettlementHeaderMonetarySummation>
 <ram:LineTotalAmount>${subtotal.toFixed(2)}</ram:LineTotalAmount>
 <ram:TaxBasisTotalAmount>${subtotal.toFixed(2)}</ram:TaxBasisTotalAmount>
 <ram:TaxTotalAmount currencyID="EUR">${taxAmount.toFixed(2)}</ram:TaxTotalAmount>
 <ram:GrandTotalAmount>${total.toFixed(2)}</ram:GrandTotalAmount>
 <ram:DuePayableAmount>${total.toFixed(2)}</ram:DuePayableAmount>
 </ram:SpecifiedTradeSettlementHeaderMonetarySummation>
 </ram:ApplicableHeaderTradeSettlement>
 </rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>`;
}
