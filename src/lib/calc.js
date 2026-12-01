// Расчёты по броням и аналитика.
import { addDays, addMonths, diffDays, overlapDays, today, monthStart, nextMonthStart, fmtDate } from './dates'

export const isActive = (b) => b.status !== 'cancelled'

export const isHourly = (b) => b.mode === 'hourly'

/** Время из базы ('14:00:00') → '14:00' */
export const hm = (t) => (t || '').slice(0, 5)

/** Конец проживания (дата); у бессрочной помесячной — «бесконечность», почасовая занимает свой день */
export const endOf = (b) => {
  if (isHourly(b)) return b.check_out > b.check_in ? b.check_out : addDays(b.check_in, 1)
  return b.check_out || '9999-12-31'
}

export const nightsOf = (b) => (b.check_out && !isHourly(b) ? diffDays(b.check_in, b.check_out) : null)

/** Начало и конец брони с точностью до минуты: посуточно — заезд 14:00, выезд 12:00 */
export function spanOf(b) {
  return [
    `${b.check_in}T${hm(b.start_time) || '14:00'}`,
    b.check_out ? `${b.check_out}T${hm(b.end_time) || '12:00'}` : '9999-12-31T00:00',
  ]
}

/**
 * Когда: «10 нояб., 14:00–17:00» для почасовой, «10 нояб. — 12 нояб.» для посуточной.
 * Время заезда/выезда посуточной показываем, если оно не обычное (14:00 / 12:00) или просят withTime.
 */
export function whenLabel(b, withTime = false) {
  if (isHourly(b)) return `${fmtDate(b.check_in)}, ${hm(b.start_time)}–${hm(b.end_time)}`
  const st = hm(b.start_time) || '14:00', en = hm(b.end_time) || '12:00'
  const show = b.mode === 'daily' && (withTime || st !== '14:00' || en !== '12:00')
  return `${fmtDate(b.check_in)}${show ? ` ${st}` : ''} — ${b.check_out ? fmtDate(b.check_out) + (show ? ` ${en}` : '') : 'бессрочно'}`
}

/** Сколько часов в почасовой брони */
export function hoursOf(b) {
  const [s, e] = spanOf(b)
  return Math.round((Date.parse(e + 'Z') - Date.parse(s + 'Z')) / 360000) / 10
}

/** Даты начала оплачиваемых месяцев помесячной аренды, начавшиеся до `upTo` включительно */
export function monthlyPeriods(b, upTo) {
  const out = []
  for (let i = 0; i < 600; i++) {
    const start = addMonths(b.check_in, i)
    if (start > upTo || (b.check_out && start >= b.check_out)) break
    out.push(start)
  }
  return out
}

/**
 * Сколько гость должен заплатить на дату `asOf`.
 * Посуточно — вся сумма брони. Помесячно — ставка × начавшиеся месяцы.
 */
export function dueAmount(b, asOf = today()) {
  if (!isActive(b)) return 0
  if (b.mode !== 'monthly') return +b.price_total || 0
  return monthlyPeriods(b, asOf).length * (+b.monthly_rate || 0)
}

/** Полная сумма договора (для помесячной с датой выезда) */
export function contractTotal(b) {
  if (b.mode !== 'monthly') return +b.price_total || 0
  if (!b.check_out) return null
  return monthlyPeriods(b, addDays(b.check_out, -1)).length * (+b.monthly_rate || 0)
}

/** Сумма оплат (без залога) */
export function paidAmount(bookingId, payments) {
  let s = 0
  for (const p of payments) {
    if (p.booking_id !== bookingId) continue
    if (p.kind === 'payment') s += +p.amount
    if (p.kind === 'refund') s -= +p.amount
  }
  return s
}

/** Залог, который сейчас на руках */
export function depositHeld(bookingId, payments) {
  let s = 0
  for (const p of payments) {
    if (p.booking_id !== bookingId) continue
    if (p.kind === 'deposit') s += +p.amount
    if (p.kind === 'deposit_return' || p.kind === 'deposit_keep') s -= +p.amount
  }
  return s
}

export function balance(b, payments, asOf = today()) {
  const due = dueAmount(b, asOf)
  const paid = paidAmount(b.id, payments)
  return { due, paid, left: Math.max(0, due - paid), over: Math.max(0, paid - due) }
}

/** Доход «по ночам» брони за один день (для начисления по периодам) */
function dailyValue(b) {
  if (b.mode === 'daily') {
    const n = nightsOf(b)
    return n ? (+b.price_total || 0) / n : 0
  }
  return ((+b.monthly_rate || 0) * 12) / 365
}

/**
 * Аналитика за период [from, to).
 * propertyIds — список квартир, по которым считаем.
 */
export function analyze({ properties, bookings, payments, expenses }, from, to, propertyIds) {
  const propSet = new Set(propertyIds)
  const bookingById = new Map(bookings.map((b) => [b.id, b]))
  const days = Math.max(0, diffDays(from, to))

  const byProp = new Map(
    properties.filter((p) => propSet.has(p.id)).map((p) => [p.id, {
      property: p, income: 0, expenses: 0, nights: 0, accrued: 0, dailyNights: 0, dailyAccrued: 0, bookings: 0,
    }]),
  )
  const bySource = new Map()

  for (const b of bookings) {
    if (!isActive(b) || !propSet.has(b.property_id)) continue
    const row = byProp.get(b.property_id)
    // почасовая: вся сумма — в день брони, ночи не считаем
    const n = isHourly(b) ? 0 : overlapDays(b.check_in, endOf(b), from, to)
    if (isHourly(b) ? b.check_in < from || b.check_in >= to : !n) continue
    const acc = isHourly(b) ? +b.price_total || 0 : n * dailyValue(b)
    row.nights += n
    row.accrued += acc
    row.bookings += 1
    if (b.mode === 'daily') { row.dailyNights += n; row.dailyAccrued += acc }
    const src = bySource.get(b.source) || { source: b.source, bookings: 0, nights: 0, accrued: 0 }
    src.bookings += 1; src.nights += n; src.accrued += acc
    bySource.set(b.source, src)
  }

  for (const p of payments) {
    if (p.paid_at < from || p.paid_at >= to) continue
    const b = bookingById.get(p.booking_id)
    if (!b || !propSet.has(b.property_id)) continue
    const row = byProp.get(b.property_id)
    if (p.kind === 'payment') row.income += +p.amount
    if (p.kind === 'refund') row.income -= +p.amount
    if (p.kind === 'deposit_keep') row.income += +p.amount // удержанный депозит — это доход
  }

  let commonExpenses = 0
  const byCategory = new Map()
  for (const e of expenses) {
    if (e.spent_at < from || e.spent_at >= to) continue
    if (e.property_id && !propSet.has(e.property_id)) continue
    if (e.property_id && byProp.has(e.property_id)) byProp.get(e.property_id).expenses += +e.amount
    else commonExpenses += +e.amount
    byCategory.set(e.category, (byCategory.get(e.category) || 0) + +e.amount)
  }

  const rows = [...byProp.values()].map((r) => ({
    ...r,
    profit: r.income - r.expenses,
    occupancy: days ? r.nights / days : 0,
    adr: r.dailyNights ? r.dailyAccrued / r.dailyNights : 0,
  }))
  const sum = (k) => rows.reduce((s, r) => s + r[k], 0)
  const income = sum('income')
  const exp = sum('expenses') + commonExpenses
  const nights = sum('nights')
  const dailyNights = sum('dailyNights')

  return {
    from, to, days,
    income,
    expenses: exp,
    commonExpenses,
    profit: income - exp,
    nights,
    accrued: sum('accrued'),
    occupancy: days && rows.length ? nights / (days * rows.length) : 0,
    adr: dailyNights ? sum('dailyAccrued') / dailyNights : 0,
    rows,
    sources: [...bySource.values()].sort((a, b) => b.accrued - a.accrued),
    categories: [...byCategory.entries()].map(([category, amount]) => ({ category, amount })).sort((a, b) => b.amount - a.amount),
  }
}

/** Помесячная разбивка за последние `count` месяцев, заканчивая месяцем `endMonth` */
export function monthlySeries(data, endMonth, count, propertyIds) {
  const out = []
  let m = addMonths(monthStart(endMonth), -(count - 1))
  for (let i = 0; i < count; i++) {
    const a = analyze(data, m, nextMonthStart(m), propertyIds)
    out.push({ month: m, income: a.income, expenses: a.expenses, profit: a.profit, occupancy: a.occupancy, nights: a.nights })
    m = nextMonthStart(m)
  }
  return out
}

/** Брони, по которым гость ещё должен */
export function debts(bookings, payments, propertyIds, asOf = today()) {
  const propSet = new Set(propertyIds)
  return bookings
    .filter((b) => isActive(b) && propSet.has(b.property_id))
    .map((b) => ({ booking: b, ...balance(b, payments, asOf), overdue: b.check_in <= asOf }))
    .filter((d) => d.left > 0)
    .sort((a, b) => (a.booking.check_in < b.booking.check_in ? -1 : 1))
}

/** Пересекается ли бронь с другими в той же квартире (по времени, как в базе) */
export function findOverlap(bookings, draft) {
  const [ds, de] = spanOf(draft)
  return bookings.find((b) => {
    if (b.id === draft.id || !isActive(b) || b.property_id !== draft.property_id) return false
    const [bs, be] = spanOf(b)
    return bs < de && ds < be
  })
}

/** Брони, которые сейчас идут / начинаются / заканчиваются сегодня */
export function todayEvents(bookings, day = today()) {
  const act = bookings.filter(isActive)
  return {
    checkIns: act.filter((b) => b.check_in === day),
    checkOuts: act.filter((b) => b.check_out === day),
    staying: act.filter((b) => b.check_in < day && endOf(b) > day),
    upcoming: act.filter((b) => b.check_in > day && b.check_in <= addDays(day, 7)).sort((a, b) => (a.check_in < b.check_in ? -1 : 1)),
  }
}



/**
 * Депозит по брони: сколько ждём, получили, вернули, удержали и сколько на руках.
 * status: none | waiting (гость ещё не внёс) | holding (держим) | to_return (гость выехал — пора вернуть) | closed
 */
export function depositInfo(b, payments, asOf = today()) {
  const r = { expected: +b.deposit || 0, received: 0, returned: 0, kept: 0 }
  for (const p of payments) {
    if (p.booking_id !== b.id) continue
    if (p.kind === 'deposit') r.received += +p.amount
    if (p.kind === 'deposit_return') r.returned += +p.amount
    if (p.kind === 'deposit_keep') r.kept += +p.amount
  }
  r.held = r.received - r.returned - r.kept
  if (r.held > 0) r.status = b.check_out && b.check_out <= asOf ? 'to_return' : 'holding'
  else if (r.received > 0) r.status = 'closed'
  else if (r.expected > 0 && isActive(b)) r.status = 'waiting'
  else r.status = 'none'
  return r
}

/**
 * Отчёт по дням за период [from, to): что поступило, что потрачено, начислено за проживание,
 * кто жил. Нужен для подробного отчёта «каждый день месяца».
 */
export function dailyReport({ properties, bookings, payments, expenses }, from, to, propertyIds) {
  const propSet = new Set(propertyIds)
  const bookingById = new Map(bookings.map((b) => [b.id, b]))
  const days = new Map()
  for (let d = from; d < to; d = addDays(d, 1)) {
    days.set(d, { date: d, income: 0, expenses: 0, accrued: 0, stays: [], payments: [], expenseItems: [] })
  }
  for (const b of bookings) {
    if (!isActive(b) || !propSet.has(b.property_id)) continue
    if (isHourly(b)) {
      const day = days.get(b.check_in)
      if (day) { day.accrued += +b.price_total || 0; day.stays.push({ booking: b, hourly: true }) }
      continue
    }
    const end = b.check_out || to
    const v = dailyValue(b)
    for (let d = b.check_in > from ? b.check_in : from; d < end && d < to; d = addDays(d, 1)) {
      const day = days.get(d)
      day.accrued += v
      day.stays.push({ booking: b, arrive: d === b.check_in, leaveNext: addDays(d, 1) === b.check_out })
    }
  }
  for (const p of payments) {
    const day = days.get(p.paid_at)
    const b = bookingById.get(p.booking_id)
    if (!day || !b || !propSet.has(b.property_id)) continue
    const sign = p.kind === 'payment' || p.kind === 'deposit_keep' ? 1 : p.kind === 'refund' ? -1 : 0
    day.income += sign * +p.amount
    day.payments.push({ ...p, booking: b, counted: sign !== 0 })
  }
  for (const e of expenses) {
    const day = days.get(e.spent_at)
    if (!day || (e.property_id && !propSet.has(e.property_id))) continue
    day.expenses += +e.amount
    day.expenseItems.push(e)
  }
  let running = 0
  return [...days.values()].map((d) => {
    running += d.income - d.expenses
    return { ...d, profit: d.income - d.expenses, running }
  })
}

/** Таблица «квартира × месяц» за год: поступило, потрачено, прибыль, рентабельность, загрузка */
export function propertyMonthMatrix(data, year, propertyIds) {
  const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}-01`)
  return months.map((m) => {
    const a = analyze(data, m, nextMonthStart(m), propertyIds)
    return { month: m, total: a, rows: a.rows }
  })
}

/** Рентабельность: какая доля поступлений осталась прибылью */
export const margin = (income, expenses) => (income > 0 ? (income - expenses) / income : expenses > 0 ? -1 : 0)
