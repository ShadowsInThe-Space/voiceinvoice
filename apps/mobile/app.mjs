import { seal } from './transfer.mjs';

const element = (id) => document.getElementById(id);
let media, previewURL, transferURL, file;
let recorder, timer;
function show(screen) {
  for (const section of document.querySelectorAll('main section'))
    section.hidden = section.id !== screen;
  element('error').hidden = true;
  window.scrollTo(0, 0);
}
function warn(text) {
  element('error').textContent = text;
  element('error').hidden = false;
}
function releaseMedia() {
  element('audio').pause();
  element('audio').removeAttribute('src');
  element('audio').load();
  element('image').removeAttribute('src');
  if (previewURL) URL.revokeObjectURL(previewURL);
  media = previewURL = undefined;
}
function reset() {
  releaseMedia();
  if (transferURL) URL.revokeObjectURL(transferURL);
  file = transferURL = undefined;
  element('save').removeAttribute('href');
  element('code').textContent = '';
  show('capture');
}
function review(blob) {
  if (
    !blob.size ||
    blob.size > 8388608 ||
    !['image/jpeg', 'image/png', 'audio/webm', 'audio/mp4'].includes(blob.type)
  ) {
    show('capture');
    warn('Bitte ein JPEG, PNG oder eine Aufnahme bis 8 MiB verwenden.');
    return;
  }
  media = blob;
  const audio = blob.type.startsWith('audio/');
  element('audio').hidden = !audio;
  element('image').hidden = audio;
  previewURL = URL.createObjectURL(blob);
  element(audio ? 'audio' : 'image').src = previewURL;
  element('info').textContent = audio
    ? 'Vor der Übertragung das Diktat abhören.'
    : 'Das Originalfoto bleibt unverändert. Es kann Standortdaten enthalten.';
  show('review');
}
function releaseMic(stream) {
  clearInterval(timer);
  for (const track of stream.getTracks()) track.stop();
  recorder = undefined;
}
function stop(discard) {
  const current = recorder;
  if (!current) return;
  if (discard) current.onstop = null;
  if (current.state !== 'inactive') current.stop();
  releaseMic(current.stream);
  if (discard) show('capture');
}
async function record() {
  const controls = document.querySelectorAll('#capture button');
  for (const control of controls) control.disabled = true;
  let stream;
  try {
    const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'].find((t) =>
      MediaRecorder.isTypeSupported(t)
    );
    if (!mimeType) throw new Error();
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (document.hidden) throw new Error();
    const current = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64000 });
    recorder = current;
    const chunks = [];
    let size = 0;
    current.ondataavailable = (event) => {
      size += event.data.size;
      if (size > 8388608) stop(false);
      else chunks.push(event.data);
    };
    current.onerror = () => {
      stop(true);
      warn('Aufnahme unterbrochen. Bitte neu starten.');
    };
    current.onstop = () => {
      releaseMic(current.stream);
      if (size > 8388608) {
        show('capture');
        warn('Aufnahme zu groß. Bitte kürzer diktieren.');
        return;
      }
      review(new Blob(chunks, { type: mimeType.split(';')[0] }));
    };
    current.start(1000);
    const start = Date.now();
    element('elapsed').textContent = '0:00 / 2:00';
    show('recording');
    timer = setInterval(() => {
      const seconds = Math.floor((Date.now() - start) / 1000);
      element('elapsed').textContent =
        Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') + ' / 2:00';
      if (seconds >= 120) stop(false);
    }, 250);
  } catch {
    if (stream) releaseMic(stream);
    show('capture');
    warn('Aufnahme nicht möglich. Mikrofonfreigabe und Browser prüfen.');
  } finally {
    for (const control of controls) control.disabled = false;
  }
}
async function encrypt() {
  element('seal').disabled = element('discard').disabled = true;
  try {
    const source = media;
    const sealed = await seal(source);
    if (media !== source) return;
    releaseMedia();
    file = sealed.file;
    transferURL = URL.createObjectURL(file);
    element('save').href = transferURL;
    element('save').download = file.name;
    element('code').textContent = sealed.key;
    element('share').hidden = true;
    if (navigator.canShare?.({ files: [file] })) element('share').hidden = false;
    show('transfer');
  } catch {
    warn('Verschlüsselung fehlgeschlagen. Bitte erneut versuchen.');
  } finally {
    element('seal').disabled = element('discard').disabled = false;
  }
}
element('share').onclick = async () => {
  try {
    await navigator.share({ files: [file] });
  } catch (error) {
    if (error.name !== 'AbortError') warn('Bitte die Datei direkt speichern.');
  }
};
element('camera').onclick = () => element('photo').click();
element('browse').onclick = () => element('library').click();
for (const id of ['photo', 'library'])
  element(id).onchange = (event) => {
    const selected = event.target.files?.[0];
    event.target.value = '';
    if (selected) review(selected);
  };
element('record').onclick = record;
element('stop').onclick = () => stop(false);
element('cancel').onclick = () => stop(true);
element('discard').onclick = reset;
element('seal').onclick = encrypt;
element('clear').onclick = () => {
  if (confirm('Datei und Code separat gesichert? Der Code kann nicht wiederhergestellt werden.'))
    reset();
};
document.addEventListener('visibilitychange', () => {
  if (document.hidden && recorder) stop(false);
});
window.addEventListener('pagehide', () => {
  stop(true);
  reset();
});
if (!window.isSecureContext || !crypto.subtle) {
  for (const button of document.querySelectorAll('#capture button')) button.disabled = true;
  warn('Für die Verschlüsselung ist HTTPS oder localhost erforderlich.');
} else if ('serviceWorker' in navigator) {
  navigator.serviceWorker
    .register('./sw.mjs')
    .then(() => navigator.serviceWorker.ready)
    .then(() => {
      element('offline').textContent = 'Offline bereit';
    })
    .catch(() => {
      element('offline').textContent = 'Nur online';
    });
}
