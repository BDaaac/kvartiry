import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useData } from '../store'
import { addDays, addMonths, diffDays, fmtDate, today, nightsLabel, plural } from '../lib/dates'
import { balance, findOverlap, monthlyPeriods, contractTotal, nightsOf, isActive, hm, whenLabel } from '../lib/calc'
import { normPhone, buildGuests } from '../lib/guests'
import { money, whatsappLink, SOURCES, METHODS, PAYMENT_KINDS, STATUSES, kindLabel, methodLabel } from '../lib/format'
import { Field, MoneyInput, Segmented, Chips, PropertySelect } from '../components/ui'
import { fillMessage } from '../lib/welcome'
import Icon from '../components/Icon'
import DepositBox from '../components/DepositBox'
import { insertRow } from '../lib/db'
import { wantedAuto, isAuto, AUTO_NOTE } from '../lib/autopay'

const MODES = [{ id: 'daily', label: 'Посуточно' }, { id: 'hourly', label: 'Почасово' }, { id: 'monthly', label: 'Помесячно' }]

// Почасово: часы между «с» и «до» (если «до» меньше — значит после полуночи)
const toMin = (t) => { const [h, m] = (t || '0:0').split(':'); return +h * 60 + +m }
function hoursBetween(a, b) {
  if (!a || !b) return 0
  let d = toMin(b) - toMin(a)
  if (d <= 0) d += 24 * 60
  return d / 60
}
function addHours(t, n) {
  const m = ((toMin(t) + Math.round(n * 60)) % 1440 + 1440) % 1440
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}
const hoursLabel = (n) => `${String(n).replace('.', ',')} ${Number.isInteger(n) ? plural(n, 'час', 'часа', 'часов') : 'часа'}`
/** Дата конца почасовой брони: на следующий день, если перешли через полночь */
// Посуточно: обычное время заезда и выезда (можно поменять в брони)
const DAILY_IN = '14:00', DAILY_OUT = '12:00'
const hourlyEnd = (f) => (toMin(f.end_time) <= toMin(f.start_time) ? addDays(f.check_in, 1) : f.check_in)

// key по id: при переходе «новая → сохранённая» форма создаётся заново
export default function BookingRoute() {
  const { id } = useParams()
  const [params] = useSearchParams()
  useEffect(() => { window.scrollTo(0, 0) }, [id])
  return <BookingPage key={id + params.toString()} />
}

function BookingPage() {
  const { id } = useParams()
  const [params] = useSearchParams()
  const { data, activeProperties, propertyById, save, remove, notify, reload } = useData()
  const navigate = useNavigate()
  const isNew = id === 'new'
  const existing = isNew ? null : data.bookings.find((b) => b.id === id)

  const initial = useMemo(() => {
    if (existing) {
      const daily = existing.mode === 'daily'
      return { ...existing, start_time: hm(existing.start_time) || (daily ? DAILY_IN : ''), end_time: hm(existing.end_time) || (daily ? DAILY_OUT : '') }
    }
    const ci = params.get('date') || today()
    // «Повторить бронь»: копируем гостя, квартиру и цену с прошлой брони, даты — новые
    const prev = params.get('from') && data.bookings.find((b) => b.id === params.get('from'))
    if (prev) {
      const n = nightsOf(prev)
      const pid = activeProperties.some((p) => p.id === prev.property_id) ? prev.property_id : activeProperties[0]?.id
      return {
        property_id: pid, mode: prev.mode, check_in: ci,
        check_out: prev.mode === 'daily' ? addDays(ci, n || 1) : prev.mode === 'hourly' ? ci : addMonths(ci, 1),
        start_time: hm(prev.start_time) || (prev.mode === 'daily' ? DAILY_IN : ''), end_time: hm(prev.end_time) || (prev.mode === 'daily' ? DAILY_OUT : ''),
        guest_name: prev.guest_name || '', guest_phone: prev.guest_phone || '', guests_count: prev.guests_count ?? '',
        price_total: prev.price_total ?? '', monthly_rate: prev.monthly_rate ?? '', deposit: prev.deposit || 0,
        source: 'repeat', status: 'confirmed', notes: '',
      }
    }
    const pid = params.get('property') || activeProperties[0]?.id
    const p = propertyById.get(pid)
    return {
      property_id: pid, mode: 'daily', check_in: ci, check_out: addDays(ci, 1), start_time: DAILY_IN, end_time: DAILY_OUT,
      guest_name: '', guest_phone: '', guests_count: '', price_total: p?.rate_daily || '',
      monthly_rate: p?.rate_monthly || '', deposit: 0, source: 'krisha', status: 'confirmed', notes: '',
    }
  }, [existing, params, activeProperties, propertyById, data.bookings])

  const [f, setF] = useState(initial)
  const [prepay, setPrepay] = useState({ amount: '', method: 'kaspi' })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const [focus, setFocus] = useState(params.get('welcome') === '1' ? 'booked' : null)
  const [nameOpen, setNameOpen] = useState(false)
  const guests = useMemo(() => buildGuests(data.bookings, data.payments), [data.bookings, data.payments])

  if (!isNew && !existing) {
    return <div className="page"><p>Бронь не найдена.</p><button className="btn" onClick={() => navigate(-1)}>Назад</button></div>
  }

  const set = (patch) => setF((x) => ({ ...x, ...patch }))

  // прошлые брони этого же номера — подсказка «постоянный гость» и автоподстановка имени
  const phoneKey = normPhone(f.guest_phone)
  const regular = phoneKey.length >= 11
    ? data.bookings.filter((b) => b.id !== f.id && isActive(b) && normPhone(b.guest_phone) === phoneKey).sort((a, b) => (a.check_in < b.check_in ? 1 : -1))
    : []
  // подсказки бывших гостей при вводе имени (или телефона в поле имени)
  const nameQ = (f.guest_name || '').trim().toLowerCase()
  const nameDigits = nameQ.replace(/\D/g, '')
  const suggestions = nameOpen && nameQ
    ? guests.filter((g) => (g.name.toLowerCase().includes(nameQ) || (nameDigits.length >= 3 && normPhone(g.phone).includes(nameDigits))) &&
        !(g.name.toLowerCase() === nameQ && normPhone(g.phone) === normPhone(f.guest_phone)))
      .sort((a, b) => b.name.toLowerCase().startsWith(nameQ) - a.name.toLowerCase().startsWith(nameQ))
      .slice(0, 5)
    : []
  const pickGuest = (g) => {
    const last = g.bookings[0]
    set({ guest_name: g.name, guest_phone: g.phone, guests_count: last?.guests_count ?? f.guests_count, ...(isNew ? { source: 'repeat' } : {}) })
    setNameOpen(false)
  }

  const setPhone = (phone) => {
    const k = normPhone(phone)
    const prev = !f.guest_name && k.length >= 11 && data.bookings.find((b) => normPhone(b.guest_phone) === k && b.guest_name)
    set({ guest_phone: phone, ...(prev ? { guest_name: prev.guest_name } : {}) })
  }
  const nights = f.check_out ? diffDays(f.check_in, f.check_out) : 0
  const property = propertyById.get(f.property_id)
  const hours = f.mode === 'hourly' ? hoursBetween(f.start_time, f.end_time) : 0
  const rateH = hours > 0 && f.price_total !== '' ? Math.round(f.price_total / hours) : ''
  const setTimes = (patch) => {
    const next = { ...f, ...patch }
    const h = hoursBetween(next.start_time, next.end_time)
    const r = rateH || property?.rate_hourly || 0
    set({ ...patch, ...(r && h ? { price_total: Math.round(r * h) } : {}) })
  }
  const setHours = (n) => n > 0 && setTimes({ end_time: addHours(f.start_time, n) })

  // Цена за ночь ↔ итого: меняем одно — пересчитываем другое
  const rate = nights > 0 && f.price_total !== '' ? Math.round(f.price_total / nights) : ''
  const setNights = (n) => {
    const out = addDays(f.check_in, Math.max(1, n))
    const r = rate || property?.rate_daily || 0
    set({ check_out: out, price_total: r ? r * Math.max(1, n) : f.price_total })
  }
  const setCheckIn = (ci) => {
    const n = f.mode === 'daily' && nights > 0 ? nights : null
    set({ check_in: ci, ...(n ? { check_out: addDays(ci, n) } : {}) })
  }
  const setCheckOut = (co) => {
    const n = co ? diffDays(f.check_in, co) : 0
    set({ check_out: co || null, ...(f.mode === 'daily' && rate && n > 0 ? { price_total: rate * n } : {}) })
  }
  const setMode = (mode) => {
    if (mode === f.mode) return
    if (mode === 'monthly') set({ mode, check_out: addMonths(f.check_in, 1), monthly_rate: f.monthly_rate || property?.rate_monthly || '' })
    else if (mode === 'hourly') {
      const st = '12:00', en = '15:00'
      set({ mode, start_time: st, end_time: en, price_total: property?.rate_hourly ? property.rate_hourly * hoursBetween(st, en) : '' })
    } else {
      set({
        mode, start_time: DAILY_IN, end_time: DAILY_OUT,
        check_out: f.check_out > f.check_in ? f.check_out : addDays(f.check_in, 1),
        price_total: property?.rate_daily || f.price_total || '',
      })
    }
  }
  const setProperty = (pid) => {
    const p = propertyById.get(pid)
    set({
      property_id: pid,
      ...(isNew && f.mode === 'daily' && p?.rate_daily ? { price_total: p.rate_daily * Math.max(1, nights) } : {}),
      ...(isNew && f.mode === 'monthly' && p?.rate_monthly ? { monthly_rate: p.rate_monthly } : {}),
      ...(isNew && f.mode === 'hourly' && p?.rate_hourly ? { price_total: p.rate_hourly * hours } : {}),
    })
  }

  async function submit(e) {
    e.preventDefault()
    setErr(null)
    if (!f.property_id) return setErr('Выберите квартиру')
    if (f.mode === 'daily' && !(nights > 0)) return setErr('Дата выезда должна быть позже заезда')
    if (f.mode === 'monthly' && f.check_out && f.check_out <= f.check_in) return setErr('Дата выезда должна быть позже заезда')
    if (f.mode === 'hourly' && !(f.start_time && f.end_time)) return setErr('Укажите время: с какого и до какого часа')
    const hourly = f.mode === 'hourly'
    const timed = f.mode !== 'monthly'
    const draft = {
      ...f, check_out: hourly ? hourlyEnd(f) : f.check_out,
      start_time: timed ? f.start_time || DAILY_IN : null, end_time: timed ? f.end_time || DAILY_OUT : null,
    }
    const clash = f.status !== 'cancelled' && findOverlap(data.bookings, draft)
    if (clash) {
      const when = whenLabel(clash, true)
      return setErr(`Время пересекается с бронью: ${clash.guest_name || 'гость'}, ${when}`)
    }

    const row = {
      id: f.id, property_id: f.property_id, mode: f.mode, check_in: f.check_in,
      check_out: draft.check_out || null,
      // поля времени есть в базе после миграции 005 — для обычных броней без неё их не шлём
      start_time: draft.start_time, end_time: draft.end_time,
      guest_name: f.guest_name?.trim() || null, guest_phone: f.guest_phone?.trim() || null,
      guests_count: f.guests_count === '' ? null : +f.guests_count,
      price_total: f.mode !== 'monthly' ? +f.price_total || 0 : null,
      monthly_rate: f.mode === 'monthly' ? +f.monthly_rate || 0 : null,
      deposit: +f.deposit || 0, source: f.source, status: f.status, notes: f.notes || null,
      access_code: f.access_code || null,
    }
    setBusy(true)
    try {
      let saved
      if (isNew) {
        // новая бронь: сразу засчитываем оплату за проживание выбранным способом
        const { id: _drop, ...newRow } = row
        saved = await insertRow('bookings', newRow)
        for (const w of wantedAuto(saved, [])) {
          await insertRow('payments', { booking_id: saved.id, kind: 'payment', method: prepay.method, note: AUTO_NOTE, ...w })
        }
        await reload()
      } else {
        saved = await save('bookings', row)
      }
      notify(isNew ? 'Бронь создана' : 'Сохранено')
      if (isNew) navigate(`/booking/${saved.id}${row.guest_phone ? '?welcome=1' : ''}`, { replace: true })
    } catch (e2) {
      setErr(e2.message)
    } finally {
      setBusy(false)
    }
  }

  // код доступа сохраняется сразу, без кнопки «Сохранить» у формы
  async function saveCode(code) {
    set({ access_code: code })
    try { await save('bookings', { id: existing.id, access_code: code || null }) } catch (e2) { notify(e2.message, 'err') }
  }

  async function del() {
    if (!confirm('Удалить бронь вместе с её платежами? Это нельзя отменить.')) return
    await remove('bookings', existing.id)
    notify('Бронь удалена')
    navigate(-1)
  }

  return (
    <div className="page">
      <div className="page-head">
        <button className="btn ghost" onClick={() => navigate(-1)}>‹ Назад</button>
        <h1>{isNew ? 'Новая бронь' : f.guest_name || 'Бронь'}</h1>
      </div>

      {existing && <Messages booking={existing} property={property} focus={focus} code={f.access_code} onCode={saveCode} />}

      {existing?.feed_id && (
        <p className="sync-note"><Icon name="repeat" size={16} /> Бронь пришла с {existing.source === 'booking' ? 'Booking.com' : existing.source === 'airbnb' ? 'Airbnb' : 'площадки'}: даты и отмена обновляются сами. Имя, телефон и сумму впишите здесь.</p>
      )}

      <form className="card form" onSubmit={submit}>
        <Segmented value={f.mode} onChange={setMode} options={MODES} />

        <Field label="Квартира">
          <PropertySelect properties={activeProperties.concat(property && property.archived ? [property] : [])} value={f.property_id} onChange={setProperty} />
        </Field>

        {f.mode === 'hourly' ? (
          <>
            <Field label="Дата"><input type="date" value={f.check_in} onChange={(e) => e.target.value && set({ check_in: e.target.value })} required /></Field>
            <div className="grid2">
              <Field label="С"><input type="time" step="900" value={f.start_time || ''} onChange={(e) => e.target.value && setTimes({ start_time: e.target.value })} required /></Field>
              <Field label="До"><input type="time" step="900" value={f.end_time || ''} onChange={(e) => e.target.value && setTimes({ end_time: e.target.value })} required /></Field>
            </div>
          </>
        ) : (
          <div className="grid2">
            <Field label="Заезд"><input type="date" value={f.check_in} onChange={(e) => e.target.value && setCheckIn(e.target.value)} required /></Field>
            <Field label={f.mode === 'monthly' ? 'Выезд (можно пусто)' : 'Выезд'}>
              <input type="date" value={f.check_out || ''} min={addDays(f.check_in, 1)} onChange={(e) => setCheckOut(e.target.value)} required={f.mode === 'daily'} />
            </Field>
            {f.mode === 'daily' && (
              <>
                <Field label="Заезд в"><input type="time" step="900" value={f.start_time || DAILY_IN} onChange={(e) => e.target.value && set({ start_time: e.target.value })} /></Field>
                <Field label="Выезд до"><input type="time" step="900" value={f.end_time || DAILY_OUT} onChange={(e) => e.target.value && set({ end_time: e.target.value })} /></Field>
              </>
            )}
          </div>
        )}

        {f.mode === 'hourly' ? (
          <>
            <div className="nights">
              <button type="button" className="icon-btn" onClick={() => setHours(hours - 1)} disabled={hours <= 1}>−</button>
              <b>{hours > 0 ? hoursLabel(hours) : '—'}{f.start_time && toMin(f.end_time) <= toMin(f.start_time) ? ' · до утра' : ''}</b>
              <button type="button" className="icon-btn" onClick={() => setHours(hours + 1)} disabled={hours >= 23}>+</button>
            </div>
            <div className="grid2">
              <Field label="Цена за час">
                <MoneyInput value={rateH} onChange={(v) => set({ price_total: v === '' ? '' : Math.round(v * Math.max(1, hours)) })} />
              </Field>
              <Field label="Итого">
                <MoneyInput value={f.price_total} onChange={(v) => set({ price_total: v })} />
              </Field>
            </div>
          </>
        ) : f.mode === 'daily' ? (
          <>
            <div className="nights">
              <button type="button" className="icon-btn" onClick={() => setNights(nights - 1)} disabled={nights <= 1}>−</button>
              <b>{nights > 0 ? nightsLabel(nights) : '—'}</b>
              <button type="button" className="icon-btn" onClick={() => setNights(nights + 1)}>+</button>
            </div>
            <div className="grid2">
              <Field label="Цена за ночь">
                <MoneyInput value={rate} onChange={(v) => set({ price_total: v === '' ? '' : v * Math.max(1, nights) })} />
              </Field>
              <Field label="Итого за проживание">
                <MoneyInput value={f.price_total} onChange={(v) => set({ price_total: v })} />
              </Field>
            </div>
          </>
        ) : (
          <Field label="Сумма в месяц" hint="Оплата считается по месяцам от даты заезда">
            <MoneyInput value={f.monthly_rate} onChange={(v) => set({ monthly_rate: v })} />
          </Field>
        )}

        <div className="grid2">
          <Field label="Имя гостя">
            <input value={f.guest_name || ''} onChange={(e) => { set({ guest_name: e.target.value }); setNameOpen(true) }}
              onFocus={() => setNameOpen(true)} onBlur={() => setNameOpen(false)} placeholder="Начните вводить имя" autoComplete="off" />
          </Field>
          <Field label="Телефон"><input type="tel" inputMode="tel" value={f.guest_phone || ''} onChange={(e) => setPhone(e.target.value)} placeholder="8 707 123 45 67" /></Field>
        </div>
        {suggestions.length > 0 && (
          <ul className="suggest" role="listbox" aria-label="Бывшие гости">
            {suggestions.map((g) => (
              <li key={g.key} role="option" onMouseDown={(e) => { e.preventDefault(); pickGuest(g) }}>
                <span className="grow">
                  <b>{g.name || 'Без имени'}</b>
                  <small>{g.phone || 'без телефона'} · {g.stays} {plural(g.stays, 'визит', 'визита', 'визитов')}, последний {fmtDate(g.last, true)}</small>
                </span>
                <span className="badge live">выбрать</span>
              </li>
            ))}
          </ul>
        )}
        {regular.length > 0 && (
          <p className="regular-hint">🔁 Постоянный гость: уже {regular.length} {plural(regular.length, 'раз', 'раза', 'раз')}, последний — {fmtDate(regular[0].check_in, true)}</p>
        )}
        <div className="grid2">
          <Field label="Сколько человек"><input inputMode="numeric" value={f.guests_count ?? ''} onChange={(e) => set({ guests_count: e.target.value.replace(/\D/g, '') })} /></Field>
          <Field label="Депозит (вернуть после выезда)"><MoneyInput value={f.deposit} onChange={(v) => set({ deposit: v })} /></Field>
        </div>

        <Field label="Откуда гость"><Chips value={f.source} onChange={(v) => set({ source: v })} options={SOURCES} /></Field>
        <Field label="Статус"><Chips value={f.status} onChange={(v) => set({ status: v })} options={STATUSES} /></Field>

        {isNew && (
          <div className="autopay-note">
            <span className="grow">
              <b>Оплата засчитается сама</b>
              <small>{f.status === 'pending' ? 'Засчитается, когда поставите «Подтверждена»' : f.mode === 'monthly' ? 'Ставка — в день начала каждого месяца' : `${money(+f.price_total || 0)} — сразу в доход, ничего нажимать не нужно`}</small>
            </span>
          </div>
        )}

        <Field label="Заметки"><textarea rows={2} value={f.notes || ''} onChange={(e) => set({ notes: e.target.value })} /></Field>

        {err && <p className="error-text">{err}</p>}
        <button className="btn primary wide" disabled={busy}>{busy ? 'Сохранение…' : isNew ? 'Создать бронь' : 'Сохранить'}</button>
      </form>

      {existing && <Payments booking={existing} property={property} onPaid={() => { setFocus('paid'); window.scrollTo(0, 0) }} />}

      {existing && (
        <>
          <button className="btn wide" onClick={() => navigate(`/booking/new?from=${existing.id}`)}><Icon name="repeat" size={18} /> Повторить бронь для этого гостя</button>
          <button className="btn danger wide" onClick={del}>Удалить бронь</button>
        </>
      )}
    </div>
  )
}

// Сообщения гостю: WhatsApp открывается с готовым текстом, остаётся нажать «Отправить».
// 1 — после бронирования (адрес, правила), 2 — после оплаты (код доступа).
function Messages({ booking, property, focus, code, onCode }) {
  const navigate = useNavigate()
  if (!booking.guest_phone) {
    return <p className="muted small-note">Укажите телефон гостя, чтобы отправлять сообщения в WhatsApp.</p>
  }
  if (!property?.welcome_message && !property?.paid_message) {
    return (
      <section className={'card welcome' + (focus ? ' highlight' : '')}>
        <h2 className="h-icon"><Icon name="message" /> Сообщения гостю</h2>
        <p className="muted">Для «{property?.name}» ещё нет текстов сообщений. Добавьте их в карточке квартиры — и здесь появятся кнопки отправки.</p>
        <button className="btn" onClick={() => navigate('/properties')}>Открыть квартиры</button>
      </section>
    )
  }
  return (
    <>
      {property.welcome_message && (
        <MessageCard booking={booking} template={property.welcome_message} highlight={focus === 'booked'}
          title={focus === 'booked' ? 'Бронь создана — отправьте гостю информацию' : '1. Сообщение о бронировании'} />
      )}
      {property.paid_message && (
        <MessageCard booking={booking} template={property.paid_message} highlight={focus === 'paid'} withCode code={code} onCode={onCode}
          title={focus === 'paid' ? 'Оплата получена — отправьте код доступа' : '2. После оплаты: код доступа'} />
      )}
    </>
  )
}

function MessageCard({ booking, template, title, highlight, withCode, code, onCode }) {
  const { data } = useData()
  const [show, setShow] = useState(false)
  const [draft, setDraft] = useState(code || '')
  const needsCode = withCode && template.includes('{код}')
  const left = balance(booking, data.payments).left
  const text = fillMessage(template, { ...booking, access_code: withCode ? draft.trim() : booking.access_code }, left)
  const wa = whatsappLink(booking.guest_phone, text)
  const blocked = needsCode && !draft.trim()

  return (
    <section className={'card welcome' + (highlight ? ' highlight' : '')}>
      <h2 className="h-icon"><Icon name="message" /> {title}</h2>
      {withCode && (
        <Field label="Код доступа в квартиру" hint="Свой для каждого гостя — подставится в сообщение">
          <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Например, 1234567#" autoComplete="off" />
        </Field>
      )}
      {blocked ? (
        <button className="btn wide big" disabled>Сначала впишите код доступа</button>
      ) : (
        <a className="btn whatsapp wide big" href={wa} target="_blank" rel="noreferrer"
          onClick={() => { if (withCode && draft.trim() !== (code || '')) onCode(draft.trim()) }}>
          Отправить в WhatsApp
        </a>
      )}
      <button type="button" className="btn ghost" onClick={() => setShow(!show)}>{show ? 'Скрыть текст' : 'Посмотреть текст'}</button>
      {show && <pre className="welcome-text">{text}</pre>}
    </section>
  )
}

function Payments({ booking, property, onPaid }) {
  const { data, save, remove, notify } = useData()
  const t = today()
  const bal = balance(booking, data.payments, t)
  const list = data.payments.filter((p) => p.booking_id === booking.id).sort((a, b) => (a.paid_at < b.paid_at ? 1 : -1))
  const [p, setP] = useState({ amount: '', paid_at: t, method: 'kaspi', kind: 'payment', note: '' })
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  const periods = booking.mode === 'monthly' ? monthlyPeriods(booking, t) : []
  const nextDue = booking.mode === 'monthly'
    ? [addMonths(booking.check_in, periods.length)].find((d) => !booking.check_out || d < booking.check_out)
    : null
  const total = contractTotal(booking)

  async function add(e) {
    e.preventDefault()
    if (!(+p.amount > 0)) return
    setBusy(true)
    try {
      await save('payments', { booking_id: booking.id, ...p, amount: +p.amount, note: p.note || null })
      notify('Платёж добавлен')
      if (p.kind === 'payment' && bal.left > 0 && bal.left - +p.amount <= 0) onPaid()
      setP({ amount: '', paid_at: t, method: 'kaspi', kind: 'payment', note: '' })
      setOpen(false)
    } finally { setBusy(false) }
  }

  const when = booking.mode === 'hourly'
    ? `${fmtDate(booking.check_in)} с ${hm(booking.start_time)} до ${hm(booking.end_time)}`
    : `Заезд ${fmtDate(booking.check_in)} с ${hm(booking.start_time) || '14:00'}${booking.check_out ? `, выезд ${fmtDate(booking.check_out)} до ${hm(booking.end_time) || '12:00'}` : ''}`
  const msg = `Здравствуйте${booking.guest_name ? ', ' + booking.guest_name : ''}! Ваша бронь: ${property?.name || ''}${property?.address ? ', ' + property.address : ''}. ${when}.${bal.left > 0 ? ` К оплате: ${money(bal.left)}.` : ''}`
  const wa = whatsappLink(booking.guest_phone, msg)

  return (
    <section className="card">
      <h2>Оплата</h2>
      <div className="stats">
        {booking.mode !== 'monthly' ? (
          <div><small>Итого</small><b>{money(bal.due)}</b></div>
        ) : (
          <>
            <div><small>Начислено ({periods.length} мес.)</small><b>{money(bal.due)}</b></div>
            {total != null && <div><small>Весь договор</small><b>{money(total)}</b></div>}
          </>
        )}
        <div><small>Оплачено</small><b className="pos">{money(bal.paid)}</b></div>
        <div><small>Осталось</small><b className={bal.left ? 'neg' : ''}>{money(bal.left)}</b></div>
        {nextDue && <div><small>Следующая оплата</small><b>{fmtDate(nextDue)}</b></div>}
      </div>

      <DepositBox booking={booking} />

      <div className="btn-row">
        {!open && bal.left > 0 && (
          <button className="btn primary" onClick={() => { setP({ ...p, amount: bal.left || '' }); setOpen(true) }}>+ Платёж</button>
        )}
        {wa && <a className="btn whatsapp" href={wa} target="_blank" rel="noreferrer">WhatsApp</a>}
        {booking.guest_phone && <a className="btn" href={`tel:${booking.guest_phone.replace(/[^\d+]/g, '')}`}>Позвонить</a>}
      </div>

      {open && (
        <form className="form inset" onSubmit={add}>
          <div className="grid2">
            <Field label="Сумма"><MoneyInput value={p.amount} onChange={(v) => setP({ ...p, amount: v })} autoFocus /></Field>
            <Field label="Дата"><input type="date" value={p.paid_at} onChange={(e) => setP({ ...p, paid_at: e.target.value })} /></Field>
          </div>
          <Field label="Что это"><Chips value={p.kind} onChange={(v) => setP({ ...p, kind: v })} options={PAYMENT_KINDS} /></Field>
          <Field label="Способ"><Chips value={p.method} onChange={(v) => setP({ ...p, method: v })} options={METHODS} /></Field>
          <div className="btn-row">
            <button className="btn primary" disabled={busy}>Добавить</button>
            <button type="button" className="btn ghost" onClick={() => setOpen(false)}>Отмена</button>
          </div>
        </form>
      )}

      {!open && bal.left <= 0 && (
        <button type="button" className="btn ghost small-link" onClick={() => { setP({ ...p, amount: '', kind: 'refund' }); setOpen(true) }}>Возврат гостю или другой платёж</button>
      )}

      {list.length > 0 && (
        <ul className="list">
          {list.map((x) => (
            <li key={x.id}>
              <span className="grow">
                <b className={x.kind === 'refund' || x.kind === 'deposit_return' ? 'neg' : ''}>{x.kind === 'refund' || x.kind === 'deposit_return' ? '−' : ''}{money(x.amount)}</b>
                <small>{fmtDate(x.paid_at)} · {kindLabel(x.kind)} · {methodLabel(x.method)}{x.note ? ` · ${x.note}` : ''}</small>
              </span>
              {isAuto(x) ? (
                <select className="method-mini" value={x.method} aria-label="Способ оплаты"
                  onChange={async (e) => { await save('payments', { id: x.id, method: e.target.value }); notify('Сохранено') }}>
                  {METHODS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
              ) : (
                <button className="icon-btn" aria-label="Удалить платёж"
                  onClick={async () => { if (confirm('Удалить этот платёж?')) { await remove('payments', x.id); notify('Платёж удалён') } }}>🗑</button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
