import { access, api } from './auth'

export const types = ['text/plain','application/pdf','image/png','image/jpeg']
export function validate(file) {
  if (!types.includes(file.type)) return 'Choose a TXT, PDF, PNG or JPEG file.'
  if (!file.size || file.size > 5 * 1024 ** 2) return 'Choose a file between 1 byte and 5 MiB.'
}

export class UploadError extends Error {}
export class SessionError extends Error {}
const network = 'Connection failed. Check your network and CORS settings.'

async function request(file, refresh) {
  const token = await access(refresh)
  if (!token) throw new SessionError()
  try {
    return await fetch(api + '/upload-url', {
      method:'POST', redirect:'error', credentials:'omit', cache:'no-store',
      headers:{Authorization:'Bearer ' + token, 'Content-Type':'application/json'},
      body:JSON.stringify({fileName:file.name, contentType:file.type, size:file.size})
    })
  } catch { throw new UploadError(network) }
}

export async function upload(file, progress) {
  const problem = validate(file)
  if (problem) throw new UploadError(problem)
  let response = await request(file, false)
  if (response.status === 401) response = await request(file, true)
  if (response.status === 401) throw new SessionError()
  if (response.status === 403) throw new UploadError('Access denied. Check the upload scope in API Gateway and Lambda.')
  if (!response.ok) throw new UploadError('Could not prepare the upload. Try again.')
  const {uploadUrl, headers} = (await response.json().catch(() => null)) || {}
  const signed = new Headers(headers)
  if (!uploadUrl?.startsWith('https://') || signed.get('Content-Type') !== file.type ||
      signed.get('If-None-Match') !== '*') throw new UploadError('Invalid upload instructions.')
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', uploadUrl)
    for (const name of ['Content-Type','If-None-Match']) xhr.setRequestHeader(name, signed.get(name))
    xhr.upload.onprogress = e => progress(Math.min(99, Math.floor(e.loaded / file.size * 100)))
    xhr.timeout = 120000
    xhr.onerror = () => reject(new UploadError(network))
    xhr.onabort = xhr.ontimeout = () => reject(new UploadError('Upload interrupted. Try again.'))
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve()
      else reject(new UploadError(xhr.status === 403 ?
        'Link expired or access denied. Retry for a new link.' : 'Storage rejected the upload. Try again.'))
    }
    xhr.send(file)
  })
}


