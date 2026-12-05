import type { CustomError } from '@/core/error'
import type { IUploadGrant } from './Uploads'

type Language = 'es' | 'en'

const TEXTS = {
  en: {
    title: 'Upload a file',
    pick: 'Drop the file here or choose it',
    accepted: (types: string) => `Accepted: ${types}`,
    upTo: (size: string) => `Up to ${size}`,
    expires: (time: string) => `This link works until ${time}`,
    sending: 'Uploading…',
    done: (name: string) =>
      `Done: ${name} arrived. Go back to the chat and tell your agent it is uploaded.`,
    failed: 'The file could not be uploaded',
    errors: {
      UPLOAD_LINK_INVALID: 'This upload link is not valid.',
      UPLOAD_LINK_EXPIRED: 'This upload link expired. Ask your agent for a new one.',
      UPLOAD_LINK_USED: 'A file was already uploaded with this link. Ask your agent for a new one.',
      UPLOAD_TOO_LARGE: 'The file is too large for this link.',
      UPLOAD_TYPE_NOT_ACCEPTED: 'This type of file is not accepted here.',
      UPLOAD_EMPTY: 'The file is empty.',
      UPLOADS_NOT_READY: 'Uploads are not set up on this server.',
    } as Record<string, string>,
  },
  es: {
    title: 'Subir un archivo',
    pick: 'Suelta el archivo aquí o elígelo',
    accepted: (types: string) => `Se aceptan: ${types}`,
    upTo: (size: string) => `Hasta ${size}`,
    expires: (time: string) => `Este enlace sirve hasta las ${time}`,
    sending: 'Subiendo…',
    done: (name: string) =>
      `Listo: llegó ${name}. Vuelve al chat y dile a tu agente que ya lo subiste.`,
    failed: 'No se pudo subir el archivo',
    errors: {
      UPLOAD_LINK_INVALID: 'Este enlace de subida no es válido.',
      UPLOAD_LINK_EXPIRED: 'Este enlace de subida venció. Pídele uno nuevo a tu agente.',
      UPLOAD_LINK_USED: 'Ya se subió un archivo con este enlace. Pídele uno nuevo a tu agente.',
      UPLOAD_TOO_LARGE: 'El archivo es más grande de lo que permite este enlace.',
      UPLOAD_TYPE_NOT_ACCEPTED: 'Aquí no se acepta ese tipo de archivo.',
      UPLOAD_EMPTY: 'El archivo está vacío.',
      UPLOADS_NOT_READY: 'Este servidor no tiene configuradas las subidas.',
    } as Record<string, string>,
  },
} as const

/** Content-Security-Policy of the page: its own script and style, and requests only to itself. */
export const UPLOAD_PAGE_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; " +
  "form-action 'none'; base-uri 'none'; frame-ancestors 'none'"

/** The page a person sees when they open an upload link in the browser. */
export function uploadPage(input: {
  language: Language
  grant?: IUploadGrant
  error?: CustomError
}): string {
  const t = TEXTS[input.language]
  const grant = input.grant
  const body = grant
    ? `<label class="zone" id="zone">
        <input type="file" id="file"${grant.accept.length ? ` accept="${escape(grant.accept.join(','))}"` : ''}>
        <strong>${escape(t.pick)}</strong>
        <span>${escape(
          [
            grant.accept.length ? t.accepted(grant.accept.join(', ')) : '',
            t.upTo(size(grant.maxBytes)),
          ]
            .filter(Boolean)
            .join(' · '),
        )}</span>
      </label>
      <progress id="progress" max="1" value="0" hidden></progress>
      <p id="status" role="status"></p>
      <p class="note" id="expires" data-at="${grant.expiresAt}"></p>`
    : `<p class="error">${escape(t.errors[input.error?.code ?? ''] ?? t.failed)}</p>`

  const texts = {
    expires: t.expires('{time}'),
    sending: t.sending,
    done: t.done('{name}'),
    failed: t.failed,
    errors: t.errors,
  }

  return `<!DOCTYPE html>
<html lang="${input.language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escape(t.title)}</title>
<style>
  :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
  body { max-width: 32rem; margin: 3rem auto; padding: 0 1rem; line-height: 1.5; }
  h1 { font-size: 1.4rem; }
  .zone { display: flex; flex-direction: column; gap: .4rem; align-items: center; text-align: center;
    padding: 2.5rem 1rem; border: 2px dashed #8888; border-radius: .75rem; cursor: pointer; }
  .zone.over { border-color: #3b82f6; background: #3b82f611; }
  .zone input { display: none; }
  .zone span, .note { color: #888; font-size: .9rem; }
  progress { width: 100%; margin-top: 1rem; }
  .error { color: #dc2626; }
  .ok { color: #16a34a; }
</style>
</head>
<body>
<h1>${escape(t.title)}</h1>
${body}
${grant ? `<script>${script(texts)}</script>` : ''}
</body>
</html>`
}

function script(texts: unknown): string {
  // Inline script: the JSON is escaped so no `</script>` can close it early.
  const json = JSON.stringify(texts).replace(/</g, '\\u003c')
  return `
const T = ${json};
const zone = document.getElementById('zone');
const input = document.getElementById('file');
const progress = document.getElementById('progress');
const status = document.getElementById('status');
let busy = false;
const expires = document.getElementById('expires');
expires.textContent = T.expires.replace('{time}',
  new Date(Number(expires.dataset.at)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
function show(text, kind) { status.textContent = text; status.className = kind || ''; }
function send(file) {
  if (busy || !file) return;
  busy = true;
  progress.hidden = false; progress.value = 0;
  show(T.sending);
  const xhr = new XMLHttpRequest();
  xhr.open('PUT', location.href);
  xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
  if (file.type) xhr.setRequestHeader('Content-Type', file.type);
  xhr.upload.onprogress = (e) => { if (e.lengthComputable) progress.value = e.loaded / e.total; };
  xhr.onload = () => {
    let res = {};
    try { res = JSON.parse(xhr.responseText); } catch {}
    if (xhr.status === 200 && res.received) {
      progress.value = 1;
      zone.hidden = true;
      show(T.done.replace('{name}', res.name || file.name), 'ok');
    } else {
      busy = false; progress.hidden = true;
      show(T.errors[res.code] || T.failed, 'error');
    }
  };
  xhr.onerror = () => { busy = false; progress.hidden = true; show(T.failed, 'error'); };
  xhr.send(file);
}
input.addEventListener('change', () => send(input.files[0]));
zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
zone.addEventListener('dragleave', () => zone.classList.remove('over'));
zone.addEventListener('drop', (e) => {
  e.preventDefault(); zone.classList.remove('over');
  send(e.dataTransfer.files[0]);
});
`
}

function size(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${Math.round((bytes / 1024 / 1024) * 10) / 10} MB`
    : `${Math.ceil(bytes / 1024)} KB`
}

function escape(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
