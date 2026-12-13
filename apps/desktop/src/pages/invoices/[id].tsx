/**
 * Invoice Detail Page
 *
 * Displays a single invoice with all details and actions.
 *
 * @module pages/invoices/[id]
 */

import { TaxLines } from '../../components/finance/Adjustments';
import { EInvoiceExport } from '../../components/EInvoiceExport';
import { lineAmount } from '@voiceinvoice/financial-engine';
import React, { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import {
  ChevronLeft,
  Download,
  Edit,
  Trash2,
  CheckCircle2,
  AlertCircle,
  Volume2,
} from 'lucide-react';
// Invoice type is used as 'any' for flexibility
import { useSpeechSynthesis } from '../../hooks/useSpeechSynthesis';
import { PDFExporter } from '../../lib/export/pdf-exporter';
import { LOGO_STORAGE_KEY } from '../../components/LogoUpload';

/**
 * Status configuration for display.
 */
const STATUS_CONFIG: Record<string, { label: string; className: string }> = {
  ENTWURF: { label: 'Entwurf', className: 'bg-gray-100 text-gray-600' },
  SENT: { label: 'Versandt', className: 'bg-yellow-100 text-yellow-700' },
  DRAFT: {
    label: 'Entwurf',
    className: 'bg-gray-100 text-gray-600 border-gray-200',
  },
  PENDING: {
    label: 'Offen',
    className: 'bg-yellow-100 text-yellow-700 border-yellow-200',
  },
  PAID: {
    label: 'Bezahlt',
    className: 'bg-green-100 text-green-700 border-green-200',
  },
  CANCELLED: {
    label: 'Storniert',
    className: 'bg-red-100 text-red-600 border-red-200',
  },
  OVERDUE: {
    label: 'Überfällig',
    className: 'bg-red-500 text-white border-transparent',
  },
};

/**
 * Format currency for German locale.
 * @param amount
 */
function formatCurrency(amount: number): string {
  return new Intl.NumberFormat('de-DE', {
    style: 'currency',
    currency: 'EUR',
  }).format(amount);
}

/**
 * Format date for German locale.
 * @param date
 */
function formatDate(date: Date): string {
  return new Date(date).toLocaleDateString('de-DE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

/**
 * Invoice Detail Page component.
 */
export default function InvoiceDetailPage(): React.ReactElement {
  const router = useRouter();
  const { id } = router.query;

  const [invoice, setInvoice] = useState<any>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportSuccess, setExportSuccess] = useState(false);

  const { speak, speaking, stop } = useSpeechSynthesis({ localOnly: true });

  // Load invoice data
  useEffect(() => {
    if (!id || typeof id !== 'string') return;

    const fetchInvoice = async () => {
      setIsLoading(true);
      setError(null);

      try {
        const response = await fetch(`/api/invoices/${id}`);
        const data = await response.json();

        if (!response.ok) {
          throw new Error(data.error || 'Failed to fetch invoice');
        }

        if (data.success && data.invoice) {
          // Transform API response to match component type
          const transformedInvoice = {
            id: data.invoice.id,
            invoiceNumber: data.invoice.invoiceNumber,
            date: new Date(data.invoice.date),
            hasDueDate: Boolean(data.invoice.dueDate),
            dueDate: data.invoice.dueDate
              ? new Date(data.invoice.dueDate)
              : new Date(data.invoice.date),
            netAmount: data.invoice.netAmount,
            taxRate: data.invoice.taxRate,
            breakdown: data.invoice.breakdown,
            lineRates: data.invoice.lineRates,
            outstanding: data.invoice.outstanding,
            awaitingAdvance: data.invoice.awaitingAdvance,
            taxAmount: data.invoice.taxAmount,
            grossAmount: data.invoice.grossAmount,
            currency: data.invoice.currency,
            status: data.invoice.status as any,
            description: data.invoice.description,
            customerId: data.invoice.customerId,
            customer: {
              name: data.invoice.customer.name,
              email: data.invoice.customer.email,
              address: data.invoice.customer.address,
              city: data.invoice.customer.city,
              zipCode: data.invoice.customer.zipCode,
              country: data.invoice.customer.country,
            },
            items: data.invoice.items || [],
            createdAt: new Date(data.invoice.createdAt),
            updatedAt: new Date(data.invoice.updatedAt),
          };
          setInvoice(transformedInvoice);
        } else {
          setError('Rechnung nicht gefunden');
        }
      } catch (err) {
        console.error('Failed to fetch invoice:', err);
        setError(err instanceof Error ? err.message : 'Rechnung nicht gefunden');
      } finally {
        setIsLoading(false);
      }
    };

    fetchInvoice();
  }, [id]);

  /**
   * Handle back navigation.
   */
  const handleBack = useCallback(() => {
    router.back();
  }, [router]);

  /**
   * Handle PDF export.
   */
  const handleExportPDF = useCallback(async () => {
    if (!invoice || invoice.taxRate < 0 || invoice.awaitingAdvance) return;
    setIsExporting(true);
    setExportSuccess(false);

    try {
      const exporter = new PDFExporter();

      // Map invoice to PDFExporter format
      const pdfInvoice = {
        id: invoice.id,
        number: invoice.invoiceNumber,
        customerId: invoice.customerId,
        subtotal: invoice.netAmount,
        taxRate: invoice.taxRate,
        taxAmount: invoice.taxAmount,
        total: invoice.grossAmount,
        currency: invoice.currency,
        status: invoice.status,
        issuedAt: invoice.date,
        dueAt: invoice.dueDate ?? null,
        paidAt: null,
        voiceRecordingId: null,
        transcription: null,
        notes: invoice.description || null,
        paymentTerms: 'Zahlbar innerhalb von 14 Tagen',
        createdAt: invoice.createdAt,
        updatedAt: invoice.updatedAt,
        deletedAt: null,
        syncVersion: 1,
        items:
          invoice.items && invoice.items.length > 0
            ? invoice.items.map((item: any) => ({
                id: item.id,
                invoiceId: invoice.id,
                description: item.description,
                quantity: item.quantity,
                unitPrice: item.unitPrice,
                total: item.total ?? lineAmount(item.quantity, item.unitPrice),
                category: item.category || null,
                createdAt: invoice.createdAt,
                updatedAt: invoice.updatedAt,
                syncVersion: 1,
              }))
            : [
                {
                  id: `item-${invoice.id}`,
                  invoiceId: invoice.id,
                  description: invoice.description || 'Leistung',
                  quantity: 1,
                  unitPrice: invoice.netAmount,
                  total: invoice.netAmount,
                  category: null,
                  createdAt: invoice.createdAt,
                  updatedAt: invoice.updatedAt,
                  syncVersion: 1,
                },
              ],
      };

      const pdfCustomer = {
        id: invoice.customerId,
        name: invoice.customer?.name || 'Kunde',
        email: null,
        phone: null,
        address: null,
        city: null,
        zipCode: null,
        country: 'DE',
        taxId: null,
        notes: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        deletedAt: null,
        syncVersion: 1,
      };

      // Get company logo from localStorage
      const logoBase64 =
        typeof window !== 'undefined'
          ? localStorage.getItem(LOGO_STORAGE_KEY) || undefined
          : undefined;

      // Get company info from localStorage or use defaults
      const companyInfo: any = {
        name: localStorage.getItem('voiceinvoice_company_name') || 'Meine Firma',
        address:
          localStorage.getItem('voiceinvoice_company_address') ||
          'Musterstraße 1\n12345 Musterstadt',
      };
      if (logoBase64) {
        companyInfo.logoBase64 = logoBase64;
      }

      const blob = await exporter.generateInvoicePDF({
        invoice: pdfInvoice,
        customer: pdfCustomer,
        companyInfo,
        language: 'de',
      });

      await exporter.saveToFile(blob, `${invoice.invoiceNumber}.pdf`);

      setExportSuccess(true);
      setTimeout(() => setExportSuccess(false), 3000);

      // Open mailto link with invoice info
      if (invoice.customer?.email) {
        const subject = `Rechnung ${invoice.invoiceNumber}`;
        const body = `Sehr geehrte Damen und Herren,

anbei erhalten Sie die Rechnung ${invoice.invoiceNumber} über ${formatCurrency(invoice.grossAmount)}.

Fälligkeitsdatum: ${invoice.dueDate ? formatDate(invoice.dueDate) : 'Auf Anfrage'}

Mit freundlichen Grüßen`;

        const mailtoLink = `mailto:${invoice.customer.email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
        window.open(mailtoLink, '_blank');
      }
    } catch (err) {
      console.error('[PDF Export] Error:', err);
      setError('PDF-Export fehlgeschlagen');
    } finally {
      setIsExporting(false);
    }
  }, [invoice]);

  /**
   * Handle invoice deletion.
   */
  const handleDelete = useCallback(async () => {
    if (!invoice) return;

    const result = await fetch('/api/invoices/' + invoice.id, { method: 'DELETE' });
    if (!result.ok) {
      setShowDeleteConfirm(false);
      setError('Nur offene Entwürfe können gelöscht werden.');
      return;
    }
    router.push('/invoices');
  }, [invoice, router]);

  /**
   * Handle edit navigation.
   */
  const handleEdit = useCallback(() => {
    // In production, this would navigate to an edit page
    router.push(`/invoices/new?edit=${id}`);
  }, [router, id]);

  /**
   * Handle invoice reading (TTS).
   */
  const handleRead = useCallback(() => {
    if (speaking) {
      stop();
      return;
    }

    if (!invoice) return;

    // Build items text
    let itemsText = '';
    if (invoice.items && invoice.items.length > 0) {
      itemsText = `Positionen: ${invoice.items
        .map(
          (item: any, idx: number) =>
            `Position ${idx + 1}: ${item.description}, ${item.quantity} mal ${formatCurrency(item.unitPrice)}, ergibt ${formatCurrency(item.total ?? lineAmount(item.quantity, item.unitPrice))}`
        )
        .join('. ')}.`;
    }

    const text = `Rechnung ${invoice.invoiceNumber} für ${invoice.customer?.name || 'Unbekannt'} vom ${formatDate(invoice.date)}.
                  ${itemsText}
                  Gesamtbetrag: ${formatCurrency(invoice.grossAmount)} inklusive ${invoice.taxRate < 0 ? 'anteiliger' : invoice.taxRate + ' Prozent'} Mehrwertsteuer.
                  Status: ${STATUS_CONFIG[invoice.status]?.label || invoice.status}.`;

    speak(text);
  }, [invoice, speaking, speak, stop]);

  // Loading state
  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-screen bg-background">
        <div className="text-center">
          <div className="animate-spin rounded-full h-16 w-16 border-t-4 border-primary border-r-transparent mx-auto" />
          <p className="mt-6 text-lg font-medium text-muted-foreground">Rechnung wird geladen...</p>
        </div>
      </div>
    );
  }

  // Error state
  if (error || !invoice) {
    return (
      <div className="flex items-center justify-center h-screen bg-background">
        <div className="max-w-md text-center p-8 bg-card rounded-2xl border border-destructive/20 shadow-xl">
          <div className="w-16 h-16 bg-destructive/10 text-destructive rounded-full flex items-center justify-center mx-auto mb-6">
            <AlertCircle size={32} />
          </div>
          <h2 className="text-xl font-bold text-foreground mb-2">
            {error || 'Rechnung nicht gefunden'}
          </h2>
          <p className="text-muted-foreground mb-8">
            Die angeforderte Rechnung konnte nicht gefunden werden.
          </p>
          <button
            type="button"
            onClick={handleBack}
            className="w-full py-3 bg-primary text-primary-foreground rounded-xl font-bold hover:bg-primary/90 transition-all"
          >
            Zurück zur Übersicht
          </button>
        </div>
      </div>
    );
  }

  const editable = ['DRAFT', 'ENTWURF'].includes(invoice.status);
  const statusConfig = STATUS_CONFIG[invoice.status] || STATUS_CONFIG.DRAFT;

  return (
    <div className="p-8 max-w-5xl mx-auto space-y-8 bg-background min-h-screen">
      {/* Success Toast */}
      {exportSuccess && (
        <div className="fixed bottom-8 right-8 z-50 p-4 bg-green-500 text-white rounded-2xl shadow-2xl flex items-center gap-3 animate-in slide-in-from-right duration-300">
          <CheckCircle2 className="shrink-0" />
          <span className="font-bold">PDF-Export erfolgreich!</span>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {showDeleteConfirm && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-card rounded-2xl p-8 max-w-md w-full mx-4 shadow-2xl">
            <h3 className="text-xl font-bold text-foreground mb-4">Rechnung löschen?</h3>
            <p className="text-muted-foreground mb-8">
              Möchten Sie die Rechnung {invoice.invoiceNumber} wirklich löschen? Diese Aktion kann
              nicht rückgängig gemacht werden.
            </p>
            <div className="flex gap-4">
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(false)}
                className="flex-1 py-3 bg-muted text-foreground rounded-xl font-bold hover:bg-muted/80 transition-all"
              >
                Abbrechen
              </button>
              <button
                type="button"
                onClick={handleDelete}
                className="flex-1 py-3 bg-destructive text-white rounded-xl font-bold hover:bg-destructive/90 transition-all"
              >
                Löschen
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Page Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-6">
          <button
            type="button"
            onClick={handleBack}
            className="p-3 rounded-xl bg-card border border-border shadow-sm text-muted-foreground hover:text-primary hover:border-primary/30 transition-all group"
            aria-label="Zurück"
          >
            <ChevronLeft className="w-6 h-6 group-hover:-translate-x-1 transition-transform" />
          </button>
          <div>
            <h1 className="text-3xl font-black text-foreground tracking-tight">
              {invoice.invoiceNumber}
            </h1>
            <p className="text-muted-foreground font-medium">
              Erstellt am {formatDate(invoice.createdAt)}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={handleExportPDF}
            disabled={isExporting || invoice.taxRate < 0 || invoice.awaitingAdvance}
            className="px-6 py-3 rounded-xl bg-card border border-border text-foreground font-bold hover:bg-muted transition-all flex items-center gap-2"
          >
            {isExporting ? (
              <div className="w-4 h-4 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            ) : (
              <Download size={18} />
            )}
            PDF
          </button>
          {editable && (
            <button
              type="button"
              onClick={handleEdit}
              className="px-6 py-3 rounded-xl bg-card border border-border text-foreground font-bold hover:bg-muted transition-all flex items-center gap-2"
            >
              <Edit size={18} />
              Bearbeiten
            </button>
          )}
          <button
            type="button"
            onClick={handleRead}
            className={`px-6 py-3 rounded-xl bg-card border border-border text-foreground font-bold hover:bg-muted transition-all flex items-center gap-2 ${speaking ? 'animate-pulse text-primary border-primary' : ''}`}
          >
            <Volume2 size={18} />
            {speaking ? 'Stop' : 'Vorlesen'}
          </button>
          {editable && (
            <button
              type="button"
              onClick={() => setShowDeleteConfirm(true)}
              className="px-6 py-3 rounded-xl bg-destructive/10 border border-destructive/20 text-destructive font-bold hover:bg-destructive/20 transition-all flex items-center gap-2"
            >
              <Trash2 size={18} />
              Löschen
            </button>
          )}
        </div>
      </div>

      <button
        className="rounded-xl bg-primary text-primary-foreground px-4 py-3 font-semibold"
        onClick={() => void router.push('/finance?invoice=' + invoice.id)}
      >
        {editable ? 'Zur Freigabe' : 'Buchung und Verlauf'}
      </button>
      {invoice.taxRate < 0 && (
        <p>Bei gemischten Steuersätzen das strukturierte ZUGFeRD-PDF für 7 und 19 % verwenden.</p>
      )}
      {invoice.awaitingAdvance && (
        <p>Die Schlussrechnung ist erst nach vollständiger Zahlung des Abschlags verfügbar.</p>
      )}
      {invoice.items && !invoice.awaitingAdvance && (
        <EInvoiceExport key={invoice.id} invoice={invoice} />
      )}
      {/* Invoice Card */}
      <div className="bg-white dark:bg-gray-900 rounded-3xl border border-border/50 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="bg-muted/30 px-10 py-8 border-b border-border/50 flex items-center justify-between">
          <div>
            <p className="text-[10px] font-black text-muted-foreground uppercase tracking-widest mb-2">
              Empfänger
            </p>
            <p className="text-2xl font-bold text-foreground">{invoice.customer.name}</p>
          </div>
          <span
            className={`inline-flex items-center px-4 py-2 text-sm font-bold uppercase tracking-widest rounded-full border ${statusConfig.className}`}
          >
            {statusConfig.label}
          </span>
        </div>

        {/* Content */}
        <div className="p-10 space-y-10">
          {/* Meta Info */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-8">
            <div>
              <p className="text-[10px] font-black text-muted-foreground uppercase tracking-widest mb-2">
                Rechnungsdatum
              </p>
              <p className="text-lg font-bold text-foreground">{formatDate(invoice.date)}</p>
            </div>
            <div>
              <p className="text-[10px] font-black text-muted-foreground uppercase tracking-widest mb-2">
                Fälligkeitsdatum
              </p>
              <p className="text-lg font-bold text-foreground">
                {invoice.dueDate ? formatDate(invoice.dueDate) : '-'}
              </p>
            </div>
            <div>
              <p className="text-[10px] font-black text-muted-foreground uppercase tracking-widest mb-2">
                Währung
              </p>
              <p className="text-lg font-bold text-foreground">{invoice.currency}</p>
            </div>
            <div>
              <p className="text-[10px] font-black text-muted-foreground uppercase tracking-widest mb-2">
                Steuersatz
              </p>
              <p className="text-lg font-bold text-foreground">
                {invoice.taxRate < 0 ? 'Gemischt' : invoice.taxRate + '%'}
              </p>
            </div>
          </div>

          {/* Items Table */}
          {invoice.items && invoice.items.length > 0 && (
            <div>
              <p className="text-[10px] font-black text-muted-foreground uppercase tracking-widest mb-4">
                Positionen
              </p>
              <table className="w-full">
                <thead>
                  <tr className="border-b-2 border-border">
                    <th className="text-left py-3 text-[10px] font-black text-muted-foreground uppercase tracking-widest">
                      Beschreibung
                    </th>
                    <th className="text-right py-3 text-[10px] font-black text-muted-foreground uppercase tracking-widest">
                      Menge
                    </th>
                    <th className="text-right py-3 text-[10px] font-black text-muted-foreground uppercase tracking-widest">
                      Einzelpreis
                    </th>
                    <th className="text-right py-3 text-[10px] font-black text-muted-foreground uppercase tracking-widest">
                      Gesamt
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {invoice.items.map((item: any, idx: number) => (
                    <tr key={item.id || idx} className="border-b border-border/50">
                      <td className="py-4 font-medium text-foreground">
                        {item.description}{' '}
                        {invoice.breakdown && ' · ' + invoice.lineRates[idx] + ' %'}
                      </td>
                      <td className="py-4 text-right text-muted-foreground">{item.quantity}</td>
                      <td className="py-4 text-right font-mono text-muted-foreground">
                        {formatCurrency(item.unitPrice)}
                      </td>
                      <td className="py-4 text-right font-mono font-bold text-foreground">
                        {formatCurrency(item.total ?? lineAmount(item.quantity, item.unitPrice))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {invoice.breakdown && <TaxLines groups={invoice.breakdown} />}
          {invoice.outstanding !== undefined && invoice.outstanding < invoice.grossAmount && (
            <p className="font-semibold">Restbetrag {formatCurrency(invoice.outstanding)}</p>
          )}
          {/* Amounts */}
          <div className="border-t-4 border-double border-border pt-8 space-y-4">
            <div className="flex justify-between items-center text-lg">
              <span className="text-muted-foreground">Netto Betrag</span>
              <span className="font-mono font-bold text-foreground">
                {formatCurrency(invoice.netAmount)}
              </span>
            </div>
            <div className="flex justify-between items-center text-lg">
              <span className="text-muted-foreground">
                Mehrwertsteuer ({invoice.taxRate < 0 ? 'Gemischt' : invoice.taxRate + '%'})
              </span>
              <span className="font-mono font-bold text-foreground">
                {formatCurrency(invoice.taxAmount)}
              </span>
            </div>
            <div className="flex justify-between items-center pt-4 border-t border-border/50">
              <span className="text-2xl font-black uppercase tracking-widest text-primary">
                Gesamtbrutto
              </span>
              <span className="text-4xl font-black tracking-tighter text-foreground">
                {formatCurrency(invoice.grossAmount)}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
