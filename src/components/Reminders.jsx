import { useState, useSyncExternalStore } from 'react'
import { Link } from 'react-router-dom'
import { useData } from '../store'
import { getReminders } from '../lib/reminders'
import { addDays, today } from '../lib/dates'
import Icon from './Icon'

// «Выполнено»: отмеченные напоминания хранятся на телефоне (ключ — бронь + текст,
// поэтому «Завтра заезд» и «Сегодня заезд» отмечаются отдельно).
const DONE_KEY = 'rentkz-reminders-done'
const listeners = new Set()
let done = (() => {
  try { return JSON.parse(localStorage.getItem(DONE_KEY)) || {} } catch { return {} }
})()

function setDone(key, on) {
  const next = { ...done }
  if (on) next[key] = today()
  else delete next[key]
  // старые отметки больше не нужны
  const old = addDays(today(), -60)
  for (const k of Object.keys(next)) if (next[k] < old) delete next[k]
  done = next
  try { localStorage.setItem(DONE_KEY, JSON.stringify(done)) } catch { /* ignore */ }
  listeners.forEach((f) => f())
}
const subscribe = (f) => { listeners.add(f); return () => listeners.delete(f) }
const useDone = () => useSyncExternalStore(subscribe, () => done)
const doneKey = (r) => `${r.id}|${r.title}`

function useReminders() {
  const { data, propertyById } = useData()
  const doneMap = useDone()
  const list = getReminders(data, propertyById, today())
  return {
    open: list.filter((r) => !doneMap[doneKey(r)]),
    closed: list.filter((r) => doneMap[doneKey(r)]),
  }
}

/** Блок «Напоминания» — что сделать сегодня и в ближайшие дни */
export default function Reminders() {
  const { notify } = useData()
  const { open, closed } = useReminders()
  const [all, setAll] = useState(false)
  const [showDone, setShowDone] = useState(false)
  if (!open.length && !closed.length) return null
  const shown = all ? open : open.slice(0, 4)

  const finish = (r) => {
    setDone(doneKey(r), true)
    notify('Отмечено как выполнено')
  }

  return (
    <section className="card reminders">
      <div className="group-head">
        <h2 className="h-icon"><Icon name="bell" /> Напоминания</h2>
        {open.length > 0 && <span className="badge danger">{open.length}</span>}
      </div>
      {!open.length && <p className="muted">Всё выполнено 👍</p>}
      {shown.map((r) => (
        <div key={doneKey(r)} className={`reminder ${r.level}`}>
          <Link to={`/booking/${r.booking.id}`} className="reminder-main">
            <span className="reminder-icon"><Icon name={r.icon} size={18} /></span>
            <span className="grow"><b>{r.title}</b><small>{r.text}</small></span>
          </Link>
          <button type="button" className="reminder-done" onClick={() => finish(r)} aria-label="Выполнено" title="Выполнено">
            <Icon name="check" size={18} />
          </button>
        </div>
      ))}
      {open.length > 4 && (
        <button type="button" className="btn ghost" onClick={() => setAll(!all)}>{all ? 'Свернуть' : `Ещё ${open.length - 4}`}</button>
      )}
      {closed.length > 0 && (
        <button type="button" className="btn ghost small-link" onClick={() => setShowDone(!showDone)}>
          {showDone ? 'Скрыть выполненные' : `Выполненные (${closed.length})`}
        </button>
      )}
      {showDone && closed.map((r) => (
        <div key={doneKey(r)} className="reminder is-done">
          <Link to={`/booking/${r.booking.id}`} className="reminder-main">
            <span className="reminder-icon"><Icon name="check" size={18} /></span>
            <span className="grow"><b>{r.title}</b><small>{r.text}</small></span>
          </Link>
          <button type="button" className="btn small ghost" onClick={() => setDone(doneKey(r), false)}>Вернуть</button>
        </div>
      ))}
    </section>
  )
}

/** Сколько срочных невыполненных напоминаний — для значка на вкладке */
export function useUrgentCount() {
  return useReminders().open.filter((r) => r.level === 'urgent').length
}
