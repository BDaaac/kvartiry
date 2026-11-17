// Supabase Edge Function: календарь-подписка (.ics) для iPhone и синхронизация с Airbnb / Booking.com.
// Адрес: https://<project>.supabase.co/functions/v1/calendar?token=<секрет>
// В настройках функции ОТКЛЮЧИТЕ «Verify JWT» — iPhone не умеет передавать токен входа.
import { createClient } from 'npm:@supabase/supabase-js@2'

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

const fmt = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 })
const money = (n: number) => `${fmt.format(n || 0)} ₸`

const ymd = (s: string) => s.replaceAll('-', '')
function addDays(s: string, n: number) {
  const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10)
}
function addMonths(s: string, n: number) {
  const d = new Date(s + 'T00:00:00Z'); const day = d.getUTCDate()
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n)
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()
  d.setUTCDate(Math.min(day, last)); return d.toISOString().slice(0, 10)
}
const nights = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000)

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;')

// RFC 5545: строки не длиннее 75 байт
const enc = new TextEncoder()
function fold(line: string) {
  const out: string[] = []
  let cur = ''
  for (const ch of line) {
    if (enc.encode(cur + ch).length > (out.length ? 74 : 75)) { out.push(cur); cur = '' }
    cur += ch
  }
  out.push(cur)
  return out.join('\r\n ')
}

// Будильники для событий «на весь день»: время отсчитывается от полуночи дня события.
// -PT6H — накануне в 18:00, PT9H — в сам день в 9:00, -P2DT14H — за 3 дня в 10:00.
type Alarm = [trigger: string, text: string]
const DAY_BEFORE = '-PT6H', MORNING = 'PT9H', THREE_DAYS = '-P2DT14H'

function alarms(list: Alarm[]) {
  return list.flatMap(([trigger, text]) => [
    'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(text)}`, `TRIGGER:${trigger}`, 'END:VALARM',
  ])
}

function allDay(uid: string, start: string, end: string, title: string, desc: string, remind: Alarm[] = []) {
  return [
    'BEGIN:VEVENT',
    `UID:${uid}@kvartiry`,
    `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`,
    `DTSTART;VALUE=DATE:${ymd(start)}`,
    `DTEND;VALUE=DATE:${ymd(end)}`,
    `SUMMARY:${esc(title)}`,
    `DESCRIPTION:${esc(desc)}`,
    'TRANSP:TRANSPARENT',
    ...alarms(remind),
    'END:VEVENT',
  ]
}

// Почасовые брони — событие со временем. Казахстан круглый год живёт по UTC+5.
function utc(date: string, time: string) {
  return new Date(`${date}T${time.slice(0, 5)}:00+05:00`).toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z'
}

function timed(uid: string, date: string, start: string, endDate: string, end: string, title: string, desc: string, remind: Alarm[] = []) {
  return [
    'BEGIN:VEVENT',
    `UID:${uid}@kvartiry`,
    `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`,
    `DTSTART:${utc(date, start)}`,
    `DTEND:${utc(endDate, end)}`,
    `SUMMARY:${esc(title)}`,
    `DESCRIPTION:${esc(desc)}`,
    ...alarms(remind),
    'END:VEVENT',
  ]
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}

// GET ?token=…                       — календарь для iPhone
// GET ?token=…&property=…&for=airbnb — занятые даты квартиры для Airbnb / Booking.com
// POST (вход в приложение)            — забрать брони с Airbnb / Booking.com
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method === 'POST') return syncRequest(req)

  const q = new URL(req.url).searchParams
  const token = q.get('token')
  if (!token) return new Response('no token', { status: 400 })

  const { data: tok } = await db.from('calendar_tokens').select('user_id').eq('token', token).maybeSingle()
  if (!tok) return new Response('not found', { status: 404 })

  const property = q.get('property')
  if (property) return exportFeed(tok.user_id, property, q.get('for') ?? '')
  return iphoneFeed(tok.user_id)
})

const ics = (lines: string[], name: string) => new Response(lines.map(fold).join('\r\n') + '\r\n', {
  headers: {
    'Content-Type': 'text/calendar; charset=utf-8',
    'Content-Disposition': `inline; filename="${name}"`,
    'Cache-Control': 'no-cache',
  },
})

async function iphoneFeed(userId: string) {
  const since = addDays(new Date().toISOString().slice(0, 10), -120)
  const [{ data: props }, { data: bookings }] = await Promise.all([
    db.from('properties').select('id,name,address').eq('user_id', userId),
    db.from('bookings').select('*').eq('user_id', userId).neq('status', 'cancelled')
      .or(`check_out.gte.${since},check_out.is.null`),
  ])
  const pname = new Map((props ?? []).map((p) => [p.id, p.name]))
  const today = new Date().toISOString().slice(0, 10)

  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//kvartiry//RU', 'CALSCALE:GREGORIAN',
    'X-WR-CALNAME:rent.kz', 'X-WR-TIMEZONE:Asia/Almaty', 'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
  ]

  for (const b of bookings ?? []) {
    const p = pname.get(b.property_id) ?? 'Квартира'
    const guest = b.guest_name || 'Гость'
    const phone = b.guest_phone ? `\nТел: ${b.guest_phone}` : ''
    const pending = b.status === 'pending' ? ' (ждём предоплату)' : ''
    if (b.mode === 'hourly') {
      const st = String(b.start_time).slice(0, 5), en = String(b.end_time).slice(0, 5)
      lines.push(...timed(`${b.id}-hour`, b.check_in, st, b.check_out, en,
        `⏱ ${p}: ${guest}, ${st}–${en}${pending}`, `Сумма: ${money(b.price_total)}${phone}${b.notes ? '\n' + b.notes : ''}`,
        [['-PT2H', `Через 2 часа почасовая бронь: ${guest}, ${p}`]]))
    } else if (b.mode === 'daily') {
      const n = nights(b.check_in, b.check_out)
      lines.push(...allDay(`${b.id}-stay`, b.check_in, b.check_out,
        `🏠 ${p}: ${guest}, ${n} н.${pending}`, `Сумма: ${money(b.price_total)}${phone}${b.notes ? '\n' + b.notes : ''}`,
        [[DAY_BEFORE, `Завтра заезд: ${guest}, ${p}`], [MORNING, `Сегодня заезд: ${guest}, ${p}`]]))
      lines.push(...allDay(`${b.id}-out`, b.check_out, addDays(b.check_out, 1),
        `🧹 Выезд и уборка: ${p}`, `${guest}${phone}`, [[MORNING, `Сегодня выезд и уборка: ${p}`]]))
    } else {
      const end = b.check_out ?? addMonths(today, 12)
      lines.push(...allDay(`${b.id}-in`, b.check_in, addDays(b.check_in, 1),
        `🔑 Заезд: ${p}, ${guest} (помесячно)${pending}`, `${money(b.monthly_rate)} в месяц${phone}`,
        [[DAY_BEFORE, `Завтра заезд: ${guest}, ${p}`], [MORNING, `Сегодня заезд: ${guest}, ${p}`]]))
      for (let i = 1; i < 120; i++) {
        const d = addMonths(b.check_in, i)
        if (d >= end) break
        if (d < since) continue
        lines.push(...allDay(`${b.id}-pay-${i}`, d, addDays(d, 1),
          `💰 Оплата: ${p}, ${guest} — ${money(b.monthly_rate)}`, phone.trim(),
          [[THREE_DAYS, `Через 3 дня оплата аренды: ${guest}, ${money(b.monthly_rate)}`], [MORNING, `Сегодня день оплаты аренды: ${guest}, ${money(b.monthly_rate)}`]]))
      }
      if (b.check_out) {
        lines.push(...allDay(`${b.id}-out`, b.check_out, addDays(b.check_out, 1), `🧹 Выезд: ${p}, ${guest}`, phone.trim(),
          [[DAY_BEFORE, `Завтра выезд: ${guest}, ${p}`], [MORNING, `Сегодня выезд: ${guest}, ${p}`]]))
      }
    }
  }
  lines.push('END:VCALENDAR')
  return ics(lines, 'kvartiry.ics')
}

// ---------- Экспорт для площадок: только занятые даты, без имён и телефонов ----------
async function exportFeed(userId: string, propertyId: string, forSource: string) {
  const { data: prop } = await db.from('properties').select('id,name').eq('id', propertyId).eq('user_id', userId).maybeSingle()
  if (!prop) return new Response('not found', { status: 404 })
  const today = new Date().toISOString().slice(0, 10)
  const { data: bookings } = await db.from('bookings').select('id,mode,check_in,check_out,source')
    .eq('property_id', propertyId).neq('status', 'cancelled').neq('mode', 'hourly')
    .or(`check_out.gte.${addDays(today, -30)},check_out.is.null`)

  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//rent.kz//RU', 'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:${esc(prop.name)}`,
  ]
  for (const b of bookings ?? []) {
    // брони с этой же площадки она и так знает
    if (forSource && b.source === forSource) continue
    lines.push(...allDay(`${b.id}`, b.check_in, b.check_out ?? addMonths(today, 12), 'Занято', 'rent.kz'))
  }
  lines.push('END:VCALENDAR')
  return ics(lines, 'rent-kz.ics')
}

// ---------- Импорт с площадок ----------
type Ev = { uid: string, start: string, end: string, summary: string, description: string }

/** Разбор .ics: только события с датами начала и конца */
function parseIcs(text: string): Ev[] {
  const lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/)
  const out: Ev[] = []
  let cur: Record<string, string> | null = null
  const unesc = (v: string) => v.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1')
  const day = (v: string) => (v && /^\d{8}/.test(v) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : '')
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { cur = {}; continue }
    if (line === 'END:VEVENT') {
      if (cur) {
        const start = day(cur.DTSTART)
        const end = day(cur.DTEND) || (start && addDays(start, 1))
        if (start && end) {
          out.push({
            uid: cur.UID || `${start}-${end}`, start, end: end > start ? end : addDays(start, 1),
            summary: unesc(cur.SUMMARY || ''), description: unesc(cur.DESCRIPTION || ''),
          })
        }
      }
      cur = null
      continue
    }
    if (!cur) continue
    const i = line.indexOf(':')
    if (i < 0) continue
    const key = line.slice(0, i).split(';')[0].toUpperCase()
    cur[key] = line.slice(i + 1)
  }
  return out
}

const LABEL: Record<string, string> = { airbnb: 'Гость Airbnb', booking: 'Гость Booking', other: 'Гость с площадки' }
const shortDate = (s: string) => new Date(s + 'T00:00:00Z').toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', timeZone: 'UTC' })

async function syncFeed(feed: Record<string, string>) {
  const today = new Date().toISOString().slice(0, 10)
  const res = await fetch(feed.url, { headers: { 'User-Agent': 'rent.kz calendar sync' } })
  if (!res.ok) throw new Error(`площадка ответила ошибкой ${res.status}`)
  const text = await res.text()
  if (!text.includes('BEGIN:VCALENDAR')) throw new Error('по ссылке не календарь — проверьте, что скопирована вся ссылка')

  // «Not available» в Airbnb — даты, закрытые вручную или из другого календаря (например, Booking).
  // Наши же брони, вернувшиеся оттуда, отсекает проверка covered() ниже.
  const events = parseIcs(text).filter((e) => e.end >= addDays(today, -30))

  const { data: rows } = await db.from('bookings').select('*').eq('property_id', feed.property_id)
    .neq('status', 'cancelled').or(`check_out.gte.${addDays(today, -60)},check_out.is.null`)
  const all = rows ?? []
  const mine = new Map(all.filter((b) => b.feed_id === feed.id).map((b) => [b.external_uid, b]))
  // а также отменённые ранее — чтобы вернуть, если бронь снова появилась
  const { data: cancelled } = await db.from('bookings').select('*').eq('feed_id', feed.id).eq('status', 'cancelled')
  for (const b of cancelled ?? []) if (!mine.has(b.external_uid)) mine.set(b.external_uid, b)

  const r = { added: 0, updated: 0, cancelled: 0, conflicts: [] as string[] }
  const covered = (start: string, end: string) => {
    // каждая ночь уже занята другой бронью в rent.kz → это наша же бронь, вернувшаяся с площадки
    for (let d = start; d < end; d = addDays(d, 1)) {
      if (!all.some((b) => b.feed_id !== feed.id && b.mode !== 'hourly' && b.check_in <= d && (!b.check_out || b.check_out > d))) return false
    }
    return true
  }

  for (const e of events) {
    const found = mine.get(e.uid)
    if (found) {
      if (found.check_in !== e.start || found.check_out !== e.end || found.status === 'cancelled') {
        const { error } = await db.from('bookings').update({ check_in: e.start, check_out: e.end, status: found.status === 'cancelled' ? 'confirmed' : found.status }).eq('id', found.id)
        if (error) r.conflicts.push(`${shortDate(e.start)} — ${shortDate(e.end)}`)
        else r.updated++
      }
      continue
    }
    if (e.end < today) continue // старые брони не тянем

    // мама уже внесла эту бронь вручную — просто связываем
    const same = all.find((b) => !b.feed_id && b.source === feed.source && b.check_in === e.start && b.check_out === e.end)
    if (same) {
      await db.from('bookings').update({ feed_id: feed.id, external_uid: e.uid }).eq('id', same.id)
      continue
    }
    if (covered(e.start, e.end)) continue

    const closed = feed.source === 'airbnb' && /not available/i.test(e.summary)
    const phone = e.description.match(/Last 4 Digits\)?:\s*(\d{4})/i)?.[1]
    const link = e.description.match(/https?:\/\/\S+/)?.[0]
    const notes = closed ? 'Даты закрыты на Airbnb (вручную или из другого календаря)' : [`Пришла с ${feed.source === 'airbnb' ? 'Airbnb' : feed.source === 'booking' ? 'Booking.com' : 'площадки'} — впишите имя и сумму`,
      phone && `Телефон заканчивается на ${phone}`, link].filter(Boolean).join('\n')
    const { error } = await db.from('bookings').insert({
      user_id: feed.user_id, property_id: feed.property_id, mode: 'daily', check_in: e.start, check_out: e.end,
      guest_name: closed ? 'Закрыто на Airbnb' : LABEL[feed.source] ?? LABEL.other, source: feed.source, status: 'confirmed', price_total: 0,
      notes, feed_id: feed.id, external_uid: e.uid,
    })
    if (error) r.conflicts.push(`${shortDate(e.start)} — ${shortDate(e.end)}`)
    else r.added++
  }

  // брони, которые исчезли с площадки (гость отменил) — отменяем, прошедшие не трогаем
  const live = new Set(events.map((e) => e.uid))
  for (const b of mine.values()) {
    if (b.status !== 'cancelled' && !live.has(b.external_uid) && b.check_out >= today) {
      await db.from('bookings').update({ status: 'cancelled' }).eq('id', b.id)
      r.cancelled++
    }
  }
  return r
}

async function syncRequest(req: Request) {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  const { data: { user } } = await db.auth.getUser(jwt)
  if (!user) return json({ error: 'нужно войти' }, 401)

  const { data: feeds } = await db.from('ical_feeds').select('*').eq('user_id', user.id)
  const out = []
  for (const feed of feeds ?? []) {
    let res, error = null
    try {
      res = await syncFeed(feed)
      if (res.conflicts.length) error = `Даты заняты и в rent.kz, и на площадке: ${res.conflicts.join(', ')}`
    } catch (e) {
      error = (e as Error).message
    }
    await db.from('ical_feeds').update({ last_sync: new Date().toISOString(), last_error: error }).eq('id', feed.id)
    out.push({ id: feed.id, ...res, error })
  }
  return json({ feeds: out })
}
