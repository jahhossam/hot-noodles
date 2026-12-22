import { useEffect, useRef, useState } from 'react'

export default function PostManagementDialog({ mode, initialValue = '', onClose, onConfirm }) {
  const [value, setValue] = useState(String(initialValue))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const dialogRef = useRef(null)
  const fieldRef = useRef(null)
  const onCloseRef = useRef(onClose)
  const busyRef = useRef(busy)
  onCloseRef.current = onClose
  busyRef.current = busy

  useEffect(() => {
    const previousFocus = document.activeElement
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    fieldRef.current?.focus()
    if (fieldRef.current && mode === 'caption') fieldRef.current.setSelectionRange(value.length, value.length)

    function handleKeyDown(event) {
      if (event.key === 'Escape' && !busyRef.current) {
        event.preventDefault()
        onCloseRef.current()
      }
      if (event.key !== 'Tab') return
      const focusable = dialogRef.current?.querySelectorAll('button:not(:disabled), input:not(:disabled), textarea:not(:disabled)')
      if (!focusable?.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.body.style.overflow = previousOverflow
      previousFocus?.focus?.()
    }
  }, [mode])

  const isDelete = mode === 'delete'
  const isTarget = mode === 'target'
  const title = isDelete ? 'Delete this moment?' : isTarget ? 'Change unlock target' : 'Edit caption'
  const description = isDelete
    ? 'This permanently deletes the post and its comments, likes, saves and post boost records. Your lifetime boost total remains unchanged. This cannot be undone.'
    : isTarget
      ? 'Choose how many boosts are needed before everyone can view this moment.'
      : 'Update the caption shown with this moment.'

  async function submit(event) {
    event.preventDefault()
    setError('')
    const next = isDelete ? null : value.trim()
    if (mode === 'caption' && next.length > 1200) {
      setError('Captions can contain up to 1,200 characters.')
      return
    }
    if (isTarget && (!/^\\d+$/.test(value.trim()) || !Number.isSafeInteger(Number(value)) || Number(value) < 1 || Number(value) > 1000000)) {
      setError('Enter a whole number between 1 and 1,000,000.')
      return
    }
    setBusy(true)
    try {
      await onConfirm(isTarget ? Number(value) : next)
      onClose()
    } catch (submitError) {
      setError(submitError.message || 'The change could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  return <div className="hn-management-overlay" onMouseDown={event => { if (event.target === event.currentTarget && !busy) onClose() }}>
    <section className="hn-management-dialog" role="dialog" aria-modal="true" aria-labelledby="hn-management-title" aria-describedby="hn-management-description" ref={dialogRef}>
      <header className="hn-management-heading">
        <span className={isDelete ? 'hn-management-icon is-danger' : 'hn-management-icon'} aria-hidden="true">
          {isDelete ? '!' : isTarget ? '↗' : '✎'}
        </span>
        <div><h2 id="hn-management-title">{title}</h2><p id="hn-management-description">{description}</p></div>
      </header>
      <form onSubmit={submit}>
        {!isDelete && <label className="hn-management-field">
          <span>{isTarget ? 'BOOSTS TO UNLOCK' : 'CAPTION'}</span>
          {isTarget
            ? <input ref={fieldRef} type="number" min="1" max="1000000" step="1" value={value} onChange={event => setValue(event.target.value)} required />
            : <textarea ref={fieldRef} rows={4} maxLength={1200} value={value} onChange={event => setValue(event.target.value)} />}
          <small>{isTarget ? 'Between 1 and 1,000,000 boosts.' : `${value.length} / 1,200 characters`}</small>
        </label>}
        {isDelete && <button ref={fieldRef} type="button" className="hn-management-cancel-focus" onClick={onClose}>Keep moment</button>}
        {error && <p className="hn-management-error" role="alert">{error}</p>}
        <footer className="hn-management-actions">
          <button type="button" className="hn-management-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className={isDelete ? 'hn-management-primary is-danger' : 'hn-management-primary'} disabled={busy || (!isDelete && !value.trim())}>
            {busy ? 'Saving…' : isDelete ? 'Delete moment' : isTarget ? 'Save target' : 'Save caption'}
          </button>
        </footer>
      </form>
    </section>
  </div>
}
