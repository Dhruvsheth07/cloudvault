import { useEffect, useRef, useState } from 'react'
import { Download, FileText, FileImage, FolderOpen } from 'lucide-react'
import DeleteButton from './DeleteButton'
import { access, api } from './auth'

async function getJson(path, signal, refresh = false) {
  const token = await access(refresh)
  if (!token || signal.aborted) throw new Error()
  const response = await fetch(api + path, {
    method:'GET', headers:{Authorization:'Bearer ' + token},
    credentials:'omit', cache:'no-store', redirect:'error',
    signal:AbortSignal.any([signal, AbortSignal.timeout(30000)])
  })
  if (response.status === 401 && !refresh) return getJson(path, signal, true)
  if (!response.ok) throw new Error()
  return response.json()
}

async function getPage(cursor, signal) {
  const path = '/files' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : '')
  const page = await getJson(path, signal)
  if (!Array.isArray(page.files) || !(page.nextCursor === null || typeof page.nextCursor === 'string')) {
    throw new Error()
  }
  return page
}

function DownloadButton({file}) {
  const [state, setState] = useState('idle')
  const active = useRef(null)
  useEffect(() => () => active.current?.abort(), [])

  async function download() {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setState('loading')
    try {
      const path = '/files/' + encodeURIComponent(file.fileId) + '/download'
      const {downloadUrl} = await getJson(path, controller.signal)
      if (controller.signal.aborted) return
      const url = new URL(downloadUrl)
      if (url.origin !== 'https://cloudvault-media-v1.s3.ap-south-1.amazonaws.com' ||
          url.username || url.password) throw new Error()
      // S3's signed Content-Disposition drives the cross-origin download.
      const link = document.createElement('a')
      link.href = downloadUrl
      link.download = ''
      link.referrerPolicy = 'no-referrer'
      link.click()
      setState('idle')
    } catch {
      if (!controller.signal.aborted) setState('error')
    } finally {
      active.current = null
    }
  }

  const label = state === 'loading' ? 'Preparing…' : state === 'error' ? 'Retry download' : 'Download'
  return <div className="text-sm">
    <button type="button" disabled={state === 'loading'} onClick={download}
      aria-label={label + ' ' + file.fileName}>
      <Download size={16} aria-hidden="true"/>{label}
    </button>
    {state === 'error' && <p role="alert" className="text-rose-700">Link unavailable.</p>}
  </div>
}

function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B'
  return bytes < 1024 ** 2 ? (bytes / 1024).toFixed(1) + ' KiB' : (bytes / 1024 ** 2).toFixed(1) + ' MiB'
}

export default function MyFiles() {
  const [files, setFiles] = useState([])
  const [cursor, setCursor] = useState(null)
  const [state, setState] = useState('loading')
  const active = useRef(null)

  function refreshAfterDelete(fileId) {
    setFiles(previous => previous.filter(file => file.fileId !== fileId))
    setCursor(null)
    load(null)
  }

  async function load(after) {
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    setState('loading')
    try {
      const page = await getPage(after, controller.signal)
      if (controller.signal.aborted) return
      setFiles(previous => after ? [...previous, ...page.files] : page.files)
      setCursor(page.nextCursor)
      setState('loaded')
    } catch {
      if (!controller.signal.aborted) setState('error')
    }
  }

  useEffect(() => {
    load(null)
    return () => active.current?.abort()
  }, [])

  return <section className="mt-8 rounded-3xl bg-white/90 p-5 text-left shadow-sm" aria-labelledby="files-title">
    <h2 id="files-title" className="flex items-center gap-2 text-xl font-bold">
      <FolderOpen className="text-indigo-600"/>My Files
    </h2>
    <ul className="mt-3 divide-y divide-slate-100">
      {files.map(file => {
        const Icon = file.contentType.startsWith('image/') ? FileImage : FileText
        return <li key={file.fileId} className="flex flex-wrap items-center gap-3 py-3">
          <Icon className="shrink-0 text-indigo-500" aria-hidden="true"/>
          <div className="min-w-0 flex-auto basis-40">
            <strong className="block break-all font-semibold"><bdi>{file.fileName}</bdi></strong>
            <p className="text-sm">{file.contentType} · {formatSize(file.size)}</p>
            <time className="text-sm text-slate-500" dateTime={file.completedAt}>
              {new Date(file.completedAt).toLocaleDateString(undefined,{dateStyle:'medium'})}
            </time>
          </div>
          <DownloadButton file={file}/>
          <DeleteButton file={file} onDeleted={refreshAfterDelete}/>
        </li>
      })}
    </ul>
    {state === 'loading' && <p role="status">Loading files…</p>}
    {state === 'error' && <div role="alert">
      <p>Couldn’t load files. Retry or sign in again.</p>
      <button className="mt-2" onClick={() => load(cursor)}>Retry loading files</button>
    </div>}
    {state === 'loaded' && !files.length && <p>{cursor ? 'No completed files on this page.' : 'No files yet. Completed uploads will appear here.'}</p>}
    {state === 'loaded' && cursor && <button className="mt-3" onClick={() => load(cursor)}>Load more</button>}
  </section>
}

