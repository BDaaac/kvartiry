import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { loadAll, insertRow, updateRow, deleteRow, syncCalendars } from './lib/db'
import { autoPayPlan } from './lib/autopay'

// Оплата за проживание засчитывается сама: досоздаём / правим / убираем автоматические платежи
async function applyAutoPay(d) {
  const { inserts, updates, deletes } = autoPayPlan(d)
  if (!inserts.length && !updates.length && !deletes.length) return false
  for (const r of inserts) await insertRow('payments', r)
  for (const u of updates) await updateRow('payments', u.id, { amount: u.amount })
  for (const id of deletes) await deleteRow('payments', id)
  return true
}

const Ctx = createContext(null)
const EMPTY = { properties: [], bookings: [], payments: [], expenses: [], ical_feeds: [] }
const SYNC_KEY = 'rentkz-last-sync'
const SYNC_EVERY = 10 * 60 * 1000 // при открытии приложения — не чаще раза в 10 минут

export function DataProvider({ children }) {
  const [data, setData] = useState(EMPTY)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [toast, setToast] = useState(null)
  const [syncing, setSyncing] = useState(false)

  const reload = useCallback(async () => {
    try {
      let d = await loadAll()
      try {
        if (await applyAutoPay(d)) d = await loadAll()
      } catch (e) { console.warn('autopay', e) }
      setData(d)
      setError(null)
    } catch (e) {
      setError(e.message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { reload() }, [reload])

  // Забираем брони с Airbnb / Booking.com и перечитываем данные
  const syncNow = useCallback(async () => {
    setSyncing(true)
    try {
      const res = await syncCalendars()
      try { localStorage.setItem(SYNC_KEY, String(Date.now())) } catch { /* ignore */ }
      await reload()
      return res
    } finally {
      setSyncing(false)
    }
  }, [reload])

  const hasFeeds = data.ical_feeds.length > 0
  useEffect(() => {
    if (!hasFeeds) return
    let last = 0
    try { last = +localStorage.getItem(SYNC_KEY) || 0 } catch { /* ignore */ }
    if (Date.now() - last > SYNC_EVERY) syncNow().catch(() => {})
  }, [hasFeeds, syncNow])

  const notify = useCallback((text, kind = 'ok') => {
    setToast({ text, kind, at: Date.now() })
    setTimeout(() => setToast((t) => (t && Date.now() - t.at >= 2400 ? null : t)), 2500)
  }, [])

  const save = useCallback(async (table, row) => {
    const { id, ...rest } = row
    const saved = id ? await updateRow(table, id, rest) : await insertRow(table, rest)
    await reload()
    return saved
  }, [reload])

  const remove = useCallback(async (table, id) => {
    await deleteRow(table, id)
    await reload()
  }, [reload])

  const value = useMemo(() => {
    const activeProperties = data.properties.filter((p) => !p.archived)
    const propertyById = new Map(data.properties.map((p) => [p.id, p]))
    return { data, loading, error, reload, save, remove, notify, toast, activeProperties, propertyById, syncNow, syncing }
  }, [data, loading, error, reload, save, remove, notify, toast, syncNow, syncing])

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export const useData = () => useContext(Ctx)
