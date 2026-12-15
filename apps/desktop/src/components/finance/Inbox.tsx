import React, { useState } from 'react';
import {
  inspect,
  eur,
  cents,
  vatGroups,
  type Rate,
  type Doc,
  type Fields,
  type Command,
} from '@/lib/finance/model';
import { btn, encode, grid, Input, panel, primary, Rates, small, type Props } from './common';
import { TaxLines } from './Adjustments';
import { FileUp } from 'lucide-react';

async function images(file: File): Promise<string[]> {
  const pdf = await import('pdfjs-dist');
  pdf.GlobalWorkerOptions.workerSrc = new URL(
    '../../../node_modules/pdfjs-dist/build/pdf.worker.min.mjs',
    import.meta.url
  ).toString();
  const task = pdf.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    useSystemFonts: true,
    disableFontFace: true,
    maxImageSize: 16000000,
  });
  try {
    const doc = await task.promise;
    if (
      Object.keys((await doc.getAttachments()) ?? {}).some((key) =>
        key.toLowerCase().endsWith('.xml')
      )
    )
      return [];
    if (doc.numPages > 5) throw new Error('Maximal fünf Seiten für die Bilderkennung.');
    const result: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const size = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: 1600 / Math.max(size.width, size.height) });
      const canvas = document.createElement('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await page.render({ canvas, viewport }).promise;
      result.push(canvas.toDataURL('image/jpeg', 0.8).split(',')[1]);
    }
    return result;
  } finally {
    await task.destroy();
  }
}
function Review({ s, run, doc }: { doc: Doc } & Props): React.ReactElement {
  const [f, set] = useState(doc.fields);
  const [accept, setAccept] = useState(false);
  const [manual, setManual] = useState(false);
  const [bases, setBases] = useState<Record<Rate, number>>({ 19: 0, 7: 0, 0: 0 });
  const rates = ([19, 7, 0] as const).filter((rate) => bases[rate] > 0);

  const { errors, warnings } = inspect(f, s.docs, doc.id);
  if (manual && rates.length < 2) errors.push('Mindestens zwei Nettoanteile angeben.');
  const tips = [...doc.notes, ...warnings];
  const change = (value: Partial<Fields>): void => {
    set({ ...f, ...value });
    setAccept(false);
  };
  function split(rate: Rate, value: number): void {
    const next = { ...bases, [rate]: value };
    setBases(next);
    const selected = ([19, 7, 0] as const).filter((r) => next[r] > 0);
    const breakdown = vatGroups(
      selected.map((r) => ({ total: next[r] })),
      selected
    );
    const net = breakdown.reduce((n, g) => n + cents(g.net), 0);
    const tax = breakdown.reduce((n, g) => n + cents(g.tax), 0);
    change({
      breakdown,
      rate: selected[0] ?? 19,
      net: net / 100,
      tax: tax / 100,
      gross: (net + tax) / 100,
    });
  }
  return (
    <form
      className={panel}
      onSubmit={(e) => {
        e.preventDefault();
        void run({ type: 'approve', id: doc.id, fields: f, acceptWarnings: accept });
      }}
    >
      <div className="flex flex-wrap justify-between gap-2">
        <h2 className="text-xl font-semibold">Buchung prüfen</h2>
        <a className="underline" download href={'/api/finance?id=' + doc.id}>
          Original laden
        </a>
      </div>
      {doc.buyer && <p>Rechnung an {doc.buyer}</p>}
      {doc.items.length > 0 && (
        <ol className="max-h-44 overflow-auto bg-muted p-3 rounded-xl">
          {doc.items.map((row, i) => (
            <li key={i}>{row}</li>
          ))}
        </ol>
      )}
      <div className={grid}>
        {(
          [
            ['party', 'Lieferant'],
            ['number', 'Belegnummer'],
            ['description', 'Leistung'],
            ['issue', 'Belegdatum'],
            ['due', 'Fällig am'],
            ['iban', 'IBAN'],
            ['account', 'Aufwandskonto (SKR03)'],
          ] as const
        ).map(([key, label]) => (
          <Input
            key={key}
            label={label}
            required={key !== 'iban'}
            value={f[key]}
            type={['issue', 'due'].includes(key) ? 'date' : 'text'}
            onChange={(e) => change({ [key]: e.target.value })}
          />
        ))}
        {(
          [
            ['net', 'Netto in €'],
            ['tax', 'Steuer in €'],
            ['gross', 'Brutto in €'],
          ] as const
        ).map(([key, label]) => (
          <Input
            key={key}
            label={label}
            type="number"
            readOnly={manual || !!f.breakdown}
            step="0.01"
            min="0"
            required
            value={f[key]}
            onChange={(e) => change({ [key]: Number(e.target.value) })}
          />
        ))}
        {manual || f.breakdown ? (
          <TaxLines groups={f.breakdown ?? []} />
        ) : (
          <Rates rate={f.rate} set={(rate) => change({ rate })} />
        )}
      </div>
      {!doc.fields.breakdown && (
        <label className="block">
          <input
            type="checkbox"
            checked={manual}
            onChange={(e) => {
              setManual(e.target.checked);
              if (e.target.checked) split(19, bases[19]);
              else
                change({
                  breakdown: undefined,
                  net: doc.fields.net,
                  tax: doc.fields.tax,
                  gross: doc.fields.gross,
                  rate: doc.fields.rate,
                });
            }}
          />{' '}
          Mehrere Steuersätze erfassen
        </label>
      )}
      {manual && (
        <div className={grid}>
          {([19, 7, 0] as const).map((rate) => (
            <Input
              key={rate}
              label={'Nettoanteil ' + rate + ' %'}
              type="number"
              min={0}
              step="0.01"
              value={bases[rate] || ''}
              onChange={(e) => split(rate, Number(e.target.value))}
            />
          ))}
        </div>
      )}
      {errors.map((x) => (
        <p key={x} className="text-destructive font-medium">
          {x}
        </p>
      ))}
      {tips.length > 0 && (
        <section className="bg-amber-100 text-amber-950 rounded-lg p-4 space-y-2">
          {tips.map((x) => (
            <p key={x}>{x}</p>
          ))}
          <label>
            <input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} />{' '}
            Hinweise geprüft und Original abgeglichen
          </label>
        </section>
      )}
      <div className="flex flex-wrap gap-2">
        <button className={primary} disabled={!!errors.length || (!accept && !!tips.length)}>
          Eingang freigeben
        </button>
        <button
          type="button"
          className={btn}
          onClick={() => void run({ type: 'review', id: doc.id })}
        >
          Mit Neobox gegenprüfen
        </button>
        <button
          type="button"
          className={btn}
          onClick={() => {
            const reason = window.prompt('Grund für das Verwerfen (mindestens drei Zeichen)');
            if (reason) void run({ type: 'reject', id: doc.id, reason });
          }}
        >
          Verwerfen
        </button>
      </div>
      <p className={small}>
        Die KI-Prüfung erhält Beträge, Kontovorschlag und Daten zur Fälligkeit. Die Freigabe erfasst
        eine Buchung und löst keine Zahlung aus.
      </p>
    </form>
  );
}
/**
 * Import electronic invoices and optionally submit images for local recognition.
 * @param root0 - View properties.
 * @param root0.s - Current desktop snapshot.
 * @param root0.run - Submit an explicit desktop action.
 * @param root0.selected - Currently selected document.
 * @param root0.select - Apply the selected customer.
 * @returns File selection and pending receipt review.
 */
export function Inbox({
  s,
  run,
  selected,
  select,
}: Props & { selected: string; select: (id: string) => void }): React.ReactElement {
  const [file, setFile] = useState<File>();
  const [vision, setVision] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const pending = s.docs.filter((d) => d.state === 'pending');
  const doc = pending.find((d) => d.id === selected) ?? pending[0];
  async function submit(): Promise<void> {
    if (!file || loading) return;
    setLoading(true);
    setError('');
    try {
      const extension = file.name.split('.').pop()?.toLowerCase();
      const format = extension === 'jpeg' ? 'jpg' : extension;
      if (!format || !['pdf', 'xml', 'jpg', 'png'].includes(format) || file.size > 8388608)
        throw new Error('Bitte XML, PDF, JPEG oder PNG bis 8 MiB wählen.');
      const cmd = {
        type: 'import',
        file: await encode(file),
        format,
        vision,
        ...(vision && format === 'pdf' ? { pages: await images(file) } : {}),
      } as Command;
      const result = await run(cmd);
      if (result?.selected) {
        select(result.selected);
        setFile(undefined);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Datei konnte nicht gelesen werden.');
    } finally {
      setLoading(false);
    }
  }
  return (
    <div className="space-y-5">
      <section className={panel}>
        <label
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            setFile(e.dataTransfer.files[0]);
          }}
          className="flex flex-wrap items-center justify-center gap-4 border-2 border-dashed border-border rounded-xl p-7 cursor-pointer hover:bg-muted focus-within:ring-2"
        >
          <FileUp className="text-primary" size={30} />
          <span>
            <b className="block">{file?.name ?? 'Beleg hier ablegen oder auswählen'}</b>
            <span className={small}>XRechnung, ZUGFeRD, PDF oder Foto · bis 8 MiB</span>
          </span>
          <input
            className="sr-only"
            type="file"
            accept=".xml,.pdf,.jpg,.jpeg,.png"
            onChange={(e) => {
              setFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </label>
        <div className="flex justify-between gap-3 flex-wrap items-center">
          <label>
            <input type="checkbox" checked={vision} onChange={(e) => setVision(e.target.checked)} />{' '}
            Fotos und PDF-Seiten ohne XML zur Erkennung an die eigene Neobox senden
          </label>
          <button disabled={!file || loading} onClick={() => void submit()} className={primary}>
            {loading ? 'Lese Beleg …' : 'Beleg einlesen'}
          </button>
        </div>
        <p className={small}>
          XML wird lokal verarbeitet. Ohne Bilderkennung können Sie Scans manuell erfassen.
          Unterstützt werden EUR-Rechnungen mit einem Steuersatz.
        </p>
        {error && <p role="alert">{error}</p>}
      </section>
      {doc ? (
        <div className="grid gap-4 xl:grid-cols-[16rem_1fr]">
          <div className="space-y-2">
            {pending.map((d) => (
              <button
                key={d.id}
                aria-pressed={d.id === doc.id}
                className={btn + ' w-full text-left break-words aria-pressed:border-primary'}
                onClick={() => select(d.id)}
              >
                {d.fields.party || 'Neuer Beleg'}
                <span className={small + ' block'}>
                  {d.fields.number} · {eur(d.fields.gross)}
                </span>
              </button>
            ))}
          </div>
          <Review key={doc.id} doc={doc} s={s} run={run} />
        </div>
      ) : (
        <p className={small}>Keine Belege zur Prüfung.</p>
      )}
    </div>
  );
}
