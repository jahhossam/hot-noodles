import { useCallback, useEffect, useRef } from 'react'
import { supabase } from '../lib/supabase'

const RETRY_DELAY_MS = 10 * 60 * 1000
const MAX_RETRY_DELAY_MS = 6 * 60 * 60 * 1000

function queueKey(userId) {
  return `hn:media-cleanup-retries:${userId}`
}

function readQueue(key) {
  try {
    const value = JSON.parse(window.localStorage.getItem(key) || '[]')
    return Array.isArray(value)
      ? value.filter(item => item && typeof item.media_id === 'string' && Number.isFinite(item.next_attempt_at))
      : []
  } catch {
    return []
  }
}

function writeQueue(key, queue) {
  try {
    window.localStorage.setItem(key, JSON.stringify(queue))
    return true
  } catch {
    return false
  }
}

function isTerminalResult(data) {
  return data?.deleted === true ||
    data?.reason === 'still_referenced' ||
    data?.reason === 'unsupported_provider' ||
    data?.reason === 'not_found'
}

export function useMediaCleanupQueue(userId) {
  const runnerRef = useRef(null)
  const timerRef = useRef(null)
  

  useEffect(() => {
    if (!userId) return undefined

    const key = queueKey(userId)
    let disposed = false
    let running = false

    const scheduleNext = () => {
      if (timerRef.current) window.clearTimeout(timerRef.current)
      const queue = readQueue(key)
      if (!queue.length || disposed) return
      const nextAt = Math.min(...queue.map(item => item.next_attempt_at))
      // If retry state could not be persisted, avoid a tight one-second loop
      // on an already-due item while the browser is online.
      timerRef.current = window.setTimeout(() => {
        void runnerRef.current?.()
      }, Math.max(RETRY_DELAY_MS, nextAt - Date.now()))
    }

    const run = async () => {
      if (disposed || running) {
        scheduleNext()
        return
      }
      if (!navigator.onLine) return

      running = true
      try {
        let queue = readQueue(key)
        const now = Date.now()
        const due = queue.filter(item => item.next_attempt_at <= now)

        for (const item of due) {
          if (disposed) break
          let data = null
          let error = null
          try {
            const result = await supabase.functions.invoke('media-cleanup', {
              body: { media_id: item.media_id },
            })
            data = result.data
            error = result.error
          } catch (invokeError) {
            // A rejected fetch must become a normal retry, not abort the whole queue.
            error = invokeError
          }

          queue = readQueue(key)
          const current = queue.find(entry => entry.media_id === item.media_id)
          if (!current) continue

          if (!error && isTerminalResult(data)) {
            queue = queue.filter(entry => entry.media_id !== item.media_id)
          } else {
            const attempts = (Number(current.attempts) || 0) + 1
            const backoff = Math.min(RETRY_DELAY_MS * (2 ** Math.min(attempts - 1, 5)), MAX_RETRY_DELAY_MS)
            queue = queue.map(entry => entry.media_id === item.media_id
              ? { ...entry, attempts, next_attempt_at: Date.now() + Math.max(RETRY_DELAY_MS, backoff) }
              : entry)
          }
          writeQueue(key, queue)
        }
      } finally {
        running = false
        scheduleNext()
      }
    }

    runnerRef.current = run
    const handleWake = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) void run()
    }
    window.addEventListener('online', handleWake)
    window.addEventListener('focus', handleWake)
    document.addEventListener('visibilitychange', handleWake)
    void run()

    return () => {
      disposed = true
      if (timerRef.current) window.clearTimeout(timerRef.current)
      window.removeEventListener('online', handleWake)
      window.removeEventListener('focus', handleWake)
      document.removeEventListener('visibilitychange', handleWake)
      runnerRef.current = null
    }
  }, [userId])

  const enqueueMediaCleanup = useCallback((mediaId) => {
    if (!userId || !mediaId) return
    const key = queueKey(userId)
    const queue = readQueue(key)
    const next = [
      ...queue.filter(item => item.media_id !== mediaId),
      { media_id: mediaId, attempts: 0, next_attempt_at: Date.now() },
    ]
    if (!writeQueue(key, next)) return false
    void runnerRef.current?.()
    return true
  }, [userId])

  return { enqueueMediaCleanup }
}
