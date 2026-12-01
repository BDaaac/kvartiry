// Автоматическая оплата за проживание.
// Хозяйка вносит бронь с ценой — сумма сразу считается полученной (в день заезда),
// без отдельного нажатия «+ Платёж». Помесячно — ставка в день начала каждого начавшегося месяца.
// Если что-то уже внесено вручную, автоматически добавляется только остаток.
import { isActive, monthlyPeriods } from './calc'
import { today } from './dates'

export const AUTO_NOTE = 'Оплата за проживание (авто)'
export const isAuto = (p) => p.kind === 'payment' && p.note === AUTO_NOTE

/** Какие автоматические оплаты должны быть у брони: [{ paid_at, amount }] */
export function wantedAuto(b, payments, asOf = today()) {
  // «Ждём предоплату» — деньги ещё не пришли; отменённая — оплаты нет
  if (!isActive(b) || b.status === 'pending') return []
  const manual = payments
    .filter((p) => p.booking_id === b.id && p.kind === 'payment' && !isAuto(p))
    .reduce((s, p) => s + +p.amount, 0)
  if (b.mode !== 'monthly') {
    const left = (+b.price_total || 0) - manual
    return left > 0 ? [{ paid_at: b.check_in, amount: left }] : []
  }
  const rate = +b.monthly_rate || 0
  let cover = manual // ручные оплаты закрывают самые ранние месяцы
  const out = []
  for (const start of monthlyPeriods(b, asOf)) {
    const use = Math.min(cover, rate)
    cover -= use
    if (rate - use > 0) out.push({ paid_at: start, amount: rate - use })
  }
  return out
}

/** Что поменять в базе, чтобы автоматические оплаты совпали с бронями */
export function autoPayPlan({ bookings, payments }, asOf = today()) {
  const inserts = [], updates = [], deletes = []
  const autoByBooking = new Map()
  for (const p of payments) {
    if (!isAuto(p)) continue
    if (!autoByBooking.has(p.booking_id)) autoByBooking.set(p.booking_id, [])
    autoByBooking.get(p.booking_id).push(p)
  }
  for (const b of bookings) {
    const have = autoByBooking.get(b.id) || []
    autoByBooking.delete(b.id)
    const free = [...have]
    for (const w of wantedAuto(b, payments, asOf)) {
      const i = free.findIndex((p) => p.paid_at === w.paid_at)
      if (i >= 0) {
        const p = free.splice(i, 1)[0]
        if (+p.amount !== w.amount) updates.push({ id: p.id, amount: w.amount })
      } else {
        inserts.push({ booking_id: b.id, kind: 'payment', method: have[0]?.method || 'kaspi', note: AUTO_NOTE, ...w })
      }
    }
    deletes.push(...free.map((p) => p.id))
  }
  return { inserts, updates, deletes }
}
