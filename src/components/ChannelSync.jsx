import { useState } from 'react'
import { useData } from '../store'
import { exportFeedUrl } from '../lib/db'
import { Field, Chips } from './ui'
import Icon from './Icon'

const CHANNELS = [{ id: 'airbnb', label: 'Airbnb' }, { id: 'booking', label: 'Booking.com' }, { id: 'other', label: 'Другая' }]
const channelName = (id) => CHANNELS.find((c) => c.id === id)?.label || id

const ago = (iso) => {
  if (!iso) return 'ещё не обновлялось'
  const min = Math.round((Date.now() - Date.parse(iso)) / 60000)
  if (min < 1) return 'обновлено только что'
  if (min < 60) return `обновлено ${min} мин назад`
  const d = new Date(iso)
  return `обновлено ${d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })} в ${d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`
}

async function copy(text, notify) {
  try { await navigator.clipboard.writeText(text); notify('Ссылка скопирована') } catch { notify('Не получилось скопировать', 'err') }
}

/** В карточке квартиры: ссылки на календари Airbnb / Booking.com и наши ссылки для них */
export default function ChannelSync({ property }) {
  const { data, save, remove, notify, syncNow, syncing } = useData()
  const feeds = data.ical_feeds.filter((x) => x.property_id === property.id)
  const [adding, setAdding] = useState(false)
  const [nf, setNf] = useState({ source: 'airbnb', url: '' })
  const [err, setErr] = useState(null)

  async function add() {
    setErr(null)
    const link = nf.url.trim()
    if (!/^https?:\/\/\S+$/.test(link)) return setErr('Вставьте ссылку целиком, она начинается с https://')
    if (nf.source === 'booking' && !/[?&]t=/.test(link)) return setErr('Ссылка Booking.com обрезана — в конце должен быть …?t=… Скопируйте её целиком')
    const base = (u) => u.replace(/[?&]locale=[^&]*/, '').replace(/\/+$/, '')
    if (data.ical_feeds.some((x) => base(x.url) === base(link))) return setErr('Эта ссылка уже добавлена — второй раз не нужно')
    if (nf.source !== 'other' && feeds.some((x) => x.source === nf.source)) return setErr(`${channelName(nf.source)} у этой квартиры уже подключён. Если ссылка поменялась — сначала нажмите «Отключить» у старой`)
    try {
      await save('ical_feeds', { property_id: property.id, source: nf.source, url: link })
      setNf({ source: 'airbnb', url: '' })
      setAdding(false)
      const res = await syncNow()
      const r = res?.feeds?.find((x) => x.error)
      notify(r ? 'Ссылка добавлена, но есть проблема — смотрите ниже' : 'Календарь подключён', r ? 'err' : 'ok')
    } catch (e) {
      setErr(/ical_feeds/.test(e.message) ? 'Сначала запустите в Supabase миграцию 006_ical_sync.sql' : e.message)
    }
  }

  async function del(feed) {
    if (!confirm(`Отключить ${channelName(feed.source)}? Уже пришедшие брони останутся.`)) return
    await remove('ical_feeds', feed.id)
    notify('Отключено')
  }

  async function copyExport(source) {
    try { copy(await exportFeedUrl(property.id, source), notify) } catch (e) { notify(e.message, 'err') }
  }

  return (
    <div className="channels">
      <h3>Airbnb и Booking.com</h3>
      <p className="muted small-note">
        <b>1. Брони с площадок → сюда.</b> Вставьте ссылку на календарь из Airbnb или Booking.com — новые брони, переносы и отмены будут появляться сами.
      </p>

      {feeds.map((feed) => (
        <div key={feed.id} className={`channel ${feed.last_error ? 'channel-err' : 'channel-ok'}`}>
          <div className="channel-head">
            <b>{channelName(feed.source)}</b>
            {feed.last_error
              ? <span className="badge danger">⚠ Пересечение</span>
              : <span className="badge ok">✓ Работает</span>}
          </div>
          <small>{ago(feed.last_sync)}{feed.last_error ? '' : ' · двойных броней нет'}</small>
          {feed.last_error && <ConflictText error={feed.last_error} />}
          <button type="button" className="btn ghost small-link channel-off" onClick={() => del(feed)}>Отключить</button>
        </div>
      ))}
      {['airbnb', 'booking'].filter((s) => !feeds.some((f) => f.source === s)).map((s) => (
        <div key={s} className="channel">
          <div className="channel-head"><b>{channelName(s)}</b><span className="badge">Не подключено</span></div>
          <small>Брони с {channelName(s)} сюда не приходят — возможны двойные брони</small>
        </div>
      ))}

      {adding ? (
        <div className="channel">
          <Chips value={nf.source} onChange={(v) => setNf({ ...nf, source: v })} options={CHANNELS} />
          <Field label="Ссылка на календарь (iCal)">
            <input value={nf.url} onChange={(e) => setNf({ ...nf, url: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add() } }} placeholder="https://www.airbnb.com/calendar/ical/…" inputMode="url" autoComplete="off" />
          </Field>
          {err && <p className="error-text">{err}</p>}
          <div className="btn-row">
            <button type="button" className="btn primary" onClick={add} disabled={syncing}>{syncing ? 'Подключаю…' : 'Подключить'}</button>
            <button type="button" className="btn ghost" onClick={() => setAdding(false)}>Отмена</button>
          </div>
        </div>
      ) : (
        <button type="button" className="btn" onClick={() => setAdding(true)}><Icon name="plus" size={18} /> Добавить ссылку</button>
      )}

      <p className="muted small-note">
        <b>2. Брони отсюда → на площадки.</b> Чтобы Airbnb и Booking.com закрывали даты, занятые гостями с Krisha и других мест, скопируйте ссылку и вставьте её на площадке в «Импорт календаря».
      </p>
      <div className="btn-row">
        <button type="button" className="btn" onClick={() => copyExport('airbnb')}>Ссылка для Airbnb</button>
        <button type="button" className="btn" onClick={() => copyExport('booking')}>Ссылка для Booking</button>
      </div>
    </div>
  )
}

/** Пересечение понятными словами + что делать */
function ConflictText({ error }) {
  const m = error.match(/^Даты заняты и в rent\.kz, и на площадке:\s*(.+)$/i)
  if (!m) return <p className="error-text">{error}</p>
  return (
    <p className="error-text">
      Двойная бронь на <b>{m[1].replace(/\.$/, '')}</b>: бронь с площадки не добавлена, потому что в rent.kz на эти даты уже кто-то стоит.
      <br />Откройте календарь на эти даты. Если это тот же гость, внесённый вручную, — удалите ручную бронь и нажмите «Обновить».
    </p>
  )
}

/** Над напоминаниями: есть ли двойные брони, когда обновлялись площадки, кнопка «Обновить» */
export function SyncStatus() {
  const { data, propertyById, syncNow, syncing, notify } = useData()
  const feeds = data.ical_feeds
  if (!feeds.length) return null
  const bad = feeds.filter((x) => x.last_error)
  const last = feeds.map((x) => x.last_sync).filter(Boolean).sort().pop()
  const props = data.properties.filter((p) => !p.archived)

  async function run() {
    try { await syncNow(); notify('Календари площадок обновлены') } catch (e) { notify(e.message, 'err') }
  }

  return (
    <section className={`card sync-status ${bad.length ? 'bad' : 'good'}`}>
      <div className="sync-status-head">
        <span className="sync-icon">{bad.length ? '⚠' : '✓'}</span>
        <span className="grow">
          <b>{bad.length ? 'Есть двойная бронь — проверьте' : 'Двойных броней нет'}</b>
          <small>Airbnb и Booking {syncing ? 'обновляю…' : ago(last)}</small>
        </span>
        <button type="button" className="btn small ghost" onClick={run} disabled={syncing}><Icon name="repeat" size={16} /> Обновить</button>
      </div>
      {bad.map((x) => (
        <div key={x.id} className="sync-conflict">
          <b>{propertyById.get(x.property_id)?.name} · {channelName(x.source)}</b>
          <ConflictText error={x.last_error} />
        </div>
      ))}
      {props.length > 0 && (
        <ul className="sync-props">
          {props.map((p) => (
            <li key={p.id}>
              <span className="grow">{p.name}</span>
              {['airbnb', 'booking'].map((s) => {
                const f = feeds.find((x) => x.property_id === p.id && x.source === s)
                const cls = !f ? 'off' : f.last_error ? 'err' : 'ok'
                return <span key={s} className={`chan-pill ${cls}`}>{!f ? '—' : f.last_error ? '⚠' : '✓'} {channelName(s)}</span>
              })}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
