import { useEffect, useId, useRef, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { access, api } from './auth'

async function removeFile(fileId, signal, refresh = false) {
  const token = await access(refresh)
  if (signal.aborted) return
  if (!token) return 'Sign in again to delete this file.'
  const response = await fetch(api + '/files/' + encodeURIComponent(fileId), {
    method:'DELETE', headers:{Authorization:'Bearer ' + token},
    credentials:'omit', cache:'no-store', redirect:'error',
    signal:AbortSignal.any([signal, AbortSignal.timeout(30000)])
  })
  if (response.status === 401 && !refresh) return removeFile(fileId, signal, true)
  const result = await response.json().catch(() => null)
  if (response.ok && result?.deleted === true && result.fileId === fileId) return
  if (response.status === 409 && Number.isSafeInteger(result?.retryAfterSeconds)) {
    return 'Upload link may still be active. Retry in ' + result.retryAfterSeconds + ' seconds.'
  }
  if (response.status === 503 && result?.code === 'CLEANUP_PENDING') {
    return 'Storage deletion succeeded. Retry to remove the file record.'
  }
  if (response.status === 404) return 'File unavailable. Refresh the page to check My Files.'
  if (response.status === 401) return 'Sign in again to delete this file.'
  return 'Could not delete this file. Please retry.'
}

export default function DeleteButton({file, onDeleted}) {
  const dialog = useRef(null)
  const title = useId()
  const active = useRef(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => () => active.current?.abort(), [])

  async function confirm() {
    if (active.current || !dialog.current?.open) return
    dialog.current.close()
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setError('')
    try {
      const message = await removeFile(file.fileId, controller.signal)
      if (controller.signal.aborted) return
      if (message) setError(message)
      else onDeleted(file.fileId)
    } catch {
      if (!controller.signal.aborted) setError('Could not confirm deletion. Check your connection and retry.')
    } finally {
      active.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  const label = busy ? 'Deleting…' : error ? 'Retry delete' : 'Delete'
  return <div className="text-sm">
    <button type="button" className="text-rose-700" disabled={busy}
      aria-label={label + ' ' + file.fileName} onClick={() => dialog.current.showModal()}>
      <Trash2 size={16} aria-hidden="true"/>{label}
    </button>
    {error && <p role="alert" className="mt-2 text-rose-700">{error}</p>}
    <dialog ref={dialog} aria-labelledby={title}
      className="m-auto w-[90vw] max-w-sm rounded-2xl p-6 text-left shadow-xl backdrop:bg-slate-950/40">
      <h3 id={title} className="text-lg font-bold">Delete this file?</h3>
      <p className="my-4 break-all"><bdi className="font-semibold">“{file.fileName}”</bdi> will be removed from your vault. You can’t undo this in CloudVault.</p>
      <div className="flex justify-end gap-5">
        <button type="button" onClick={() => dialog.current.close()}>Cancel</button>
        <button type="button" className="rounded-xl bg-rose-700 px-4 py-2 text-white" onClick={confirm}>Delete file</button>
      </div>
    </dialog>
  </div>
}

