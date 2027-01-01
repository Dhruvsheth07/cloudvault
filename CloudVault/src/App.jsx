import { useState, useEffect } from 'react'
import { Cloud, CloudUpload, ShieldCheck, LogOut, CheckCircle2, LockKeyhole } from 'lucide-react'
import { ready, restore, leave } from './auth'
import { types, validate, upload, completeUpload, UploadError, SessionError } from './upload'

import MyFiles from './MyFiles'
import AuthPanel from './AuthPanel'

export default function App() {
  const [state, set] = useState(ready ? 'loading' : 'guest')
  const [message, tell] = useState('')
  const [file, select] = useState(null)
  const [percent, update] = useState(0)
  const [drag, hover] = useState(false)
  const [revision, refreshFiles] = useState(0)
  const [pending, setPending] = useState(null)
  const busy = state === 'sending' || state === 'confirming'
  const guest = state === 'guest'

  useEffect(() => {
    if (ready) restore().then(token => {
      set(token ? 'private' : 'guest')
    })
  }, [])

  async function logout() {
    setPending(null)
    set('loading')
    tell('')
    select(null)
    try {
      await leave()
      set('guest')
    } catch {
      set('private')
      tell('Sign-out failed. Try again.')
    }
  }

  async function confirm(fileId) {
    setPending(fileId)
    set('confirming')
    tell('')
    try {
      await completeUpload(fileId)
      setPending(null)
      refreshFiles(value => value + 1)
      update(100)
      set('done')
    } catch (e) {
      if (e instanceof SessionError) {
        select(null)
        tell('Sign in again to retry confirmation.')
        set('guest')
      } else {
        tell(e instanceof UploadError ? e.message : 'Confirmation failed. Please retry.')
        set('unconfirmed')
      }
    }
  }

  async function send(files) {
    if (busy || !files.length) return
    const item = files[0]
    const error = files.length > 1 ? 'Choose one file at a time.' : validate(item)
    tell(error || '')
    if (error && pending) return
    select(error ? null : item)
    if (error) return set('private')
    setPending(null)
    update(0)
    set('sending')
    try {
      const fileId = await upload(item, update)
      select({name:item.name})
      await confirm(fileId)
    } catch (e) {
      if (e instanceof SessionError) {
        select(null)
        tell('Your session expired. Sign in again.')
        set('guest')
      } else {
        tell(e instanceof UploadError ? e.message : 'Upload failed. Try again.')
        set('retry')
      }
    }
  }

  return <div className="min-h-dvh flex flex-col">
    <header className="flex justify-between items-center px-[6%] py-6">
      <div className="flex gap-2 items-center font-bold text-xl tracking-tight"><Cloud className="logo"/>CloudVault</div>
      {!guest && state !== 'loading' && <button disabled={busy} onClick={logout}><LogOut size={17}/>Sign out</button>}
    </header>
    <main className="flex-1 grid place-items-center px-5 py-8">
      <section className="text-center w-full max-w-xl">
        {state === 'loading' ? <p role="status">Checking your session…</p> : guest ? <AuthPanel onSuccess={() => {
          tell('')
          if (pending) select({name:'Previous upload'})
          set(pending ? 'unconfirmed' : 'private')
        }} onChange={() => tell('')}/> : <><h1 className="text-4xl">Upload a file</h1>
          <p className="mt-3 mb-7">Add one file to your private vault.</p>
          <div className={'drop ' + (drag ? 'active' : '')}
            onDragOver={e => {e.preventDefault(); hover(!busy)}}
            onDragLeave={() => hover(false)}
            onDrop={e => {e.preventDefault(); hover(false); send(e.dataTransfer.files)}}>
            <CloudUpload size={44} className="mx-auto text-indigo-600"/>
            <h2 className="font-semibold text-xl my-4">Drop your file here</h2>
            <label className="primary relative mx-auto w-fit">Choose file
              <input type="file" disabled={busy} accept={types.join(',')} className="absolute inset-0 opacity-0 w-full cursor-pointer"
                onChange={e => {send(e.target.files); e.target.value = ''}}/>
            </label>
            <p className="text-sm mt-5">TXT, PDF, PNG or JPEG · Up to 5 MiB</p>
          </div>
          {file && <div role="status" className="bg-white rounded-2xl mt-4 p-5 text-left">
            <strong className="block break-all">{file.name}</strong>
            {state === 'sending' && <><progress className="w-full accent-indigo-600" value={percent} max="100"/><p>Uploading · {percent}%</p></>}
            {state === 'confirming' && <p>Confirming upload…</p>}
            {state === 'unconfirmed' && <button onClick={() => confirm(pending)}>Retry confirmation</button>}
            {state === 'done' && <div className="flex gap-2 text-emerald-700"><CheckCircle2/>Upload complete · 100%</div>}
            {state === 'retry' && <button onClick={() => send([file])}>Retry upload</button>}
          </div>}
        </>}
        {message && <div role="alert" className="mt-5 text-rose-700">{message}</div>}
        {!guest && state !== 'loading' && <MyFiles key={revision}/>}
      </section>
    </main>
    <footer className="flex justify-center items-center gap-2 text-sm py-7 text-slate-500">
      {guest ? <ShieldCheck size={17}/> : <LockKeyhole size={16}/>} Private storage · Amazon S3
    </footer>
  </div>
}




