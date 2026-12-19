/* eslint-env browser */
// The decryption secret is a URL fragment. Never send it to the server or persist it.
const [id, secret] = location.hash.slice(1).split('.');
history.replaceState(null, '', '/');
const statusText = document.querySelector('#status');
const view = document.querySelector('#document');
const currency = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
const text = new TextEncoder();
const decode = (encoded) => Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
function add(tag, content) {
  const node = document.createElement(tag);
  node.textContent = content;
  view.append(node);
  return node;
}
async function request(path, data) {
  const result = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    redirect: 'error',
    credentials: 'omit',
  });
  if (!result.ok) throw new Error('unavailable');
  return result.json();
}

function invoice(data) {
  const link = add('a', 'Rechnung herunterladen (' + data.format.toUpperCase() + ')');
  link.href = URL.createObjectURL(
    new Blob([decode(data.attachment)], { type: 'application/octet-stream' })
  );
  link.download = 'Rechnung.' + data.format;
  if (data.payment) {
    const p = data.payment;
    add('h2', 'SEPA-Überweisung · ' + currency.format(p.amount));
    add('p', p.payee + '\n' + p.iban + '\nVerwendungszweck ' + data.number);
    add(
      'p',
      'Den GiroCode mit der Banking-App scannen. Vor der Bestätigung Empfänger, IBAN und aktuell offenen Betrag prüfen. Der Stand kann sich seit der Freigabe geändert haben.'
    );
    const qr = add('img', '');
    qr.alt = 'GiroCode für die Überweisung';
    qr.src = p.qr;
  }
}
function offer(data, accepted) {
  add('p', data.note);
  add('p', 'Zahlungsziel in Tagen · ' + data.terms);
  add('button', 'Drucken').onclick = () => window.print();
  if (accepted) {
    add('p', 'Annahme bereits erfasst.');
    return;
  }
  const button = add('button', 'Angebot verbindlich annehmen');
  button.onclick = async () => {
    if (
      !window.confirm(
        'Angebot ' + data.number + ' über ' + currency.format(data.total) + ' verbindlich annehmen?'
      )
    )
      return;
    button.disabled = true;
    try {
      const algorithm = { name: 'ECDSA', namedCurve: 'P-256' };
      const key = await crypto.subtle.importKey('jwk', data.privateKey, algorithm, false, ['sign']);
      const signed = await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        key,
        text.encode('voiceinvoice/accept/' + id)
      );
      await request('/accept', {
        id,
        signature: btoa(String.fromCharCode(...new Uint8Array(signed))),
      });
      button.textContent = 'Annahme übermittelt';
      statusText.textContent = 'Die Annahme wurde im Portal erfasst.';
    } catch {
      statusText.textContent =
        'Übertragung unklar. Öffnen Sie den ursprünglichen Link erneut und prüfen Sie den Status.';
    }
  };
}

async function openDocument() {
  if (!/^[\w-]{43}$/.test(id) || !/^[\w-]{43}$/.test(secret)) throw new Error('invalid');
  const response = await request('/open', { id });
  const envelope = decode(response.envelope);
  const bytes = decode(secret.replaceAll('-', '+').replaceAll('_', '/'));
  const key = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['decrypt']);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: envelope.slice(0, 12), additionalData: text.encode(id) },
    key,
    envelope.slice(12)
  );
  const data = JSON.parse(new TextDecoder().decode(plain));
  if (Date.now() >= data.expires) throw new Error('expired');
  add('h1', (data.kind === 'offer' ? 'Angebot ' : 'Rechnung ') + data.number);
  add('p', data.issuer + ' · an ' + data.party);
  add('p', data.issue + ' · ' + (data.kind === 'offer' ? 'Gültig bis ' : 'Fällig am ') + data.due);
  for (const item of data.items) add('p', item);
  add('p', 'Netto ' + currency.format(data.net) + ' · USt. ' + currency.format(data.tax));
  add('h2', 'Gesamtbetrag ' + currency.format(data.total));
  if (data.kind === 'offer') offer(data, response.accepted);
  else invoice(data);
  view.hidden = false;
  statusText.textContent =
    'Stand bei Freigabe am ' +
    new Date(data.created).toLocaleString('de-DE') +
    '. Dieser persönliche Link gilt bis ' +
    new Date(data.expires).toLocaleString('de-DE') +
    '. Bitte vertraulich behandeln.';
}
openDocument().catch(() => {
  statusText.textContent =
    'Freigabe nicht verfügbar. Verwenden Sie den vollständigen Link oder fordern Sie eine neue Freigabe an.';
});
