import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useData } from '../store'
import { addMonths, fmtDate, fmtMonth, fmtMonthShort, monthStart, nextMonthStart, today, weekday, WEEKDAYS } from '../lib/dates'
import { analyze, dailyReport, propertyMonthMatrix, margin, hm } from '../lib/calc'
import { money, pct, kindLabel } from '../lib/format'
import { exportExcel } from '../lib/export'
import { Dot, PropertySelect } from '../components/ui'
import Icon from '../components/Icon'

const signed = (n) => (n > 0 ? `+${money(n)}` : n < 0 ? `−${money(-n)}` : '—')
const tone = (n) => (n < 0 ? 'neg' : n > 0 ? 'pos' : 'muted')

/** Подробный финансовый отчёт: по квартирам, по месяцам и по каждому дню месяца */
export default function ReportPage() {
  const { data, propertyById } = useData()
  const [month, setMonth] = useState(monthStart(today()))
  const [pid, setPid] = useState(null)
  const [onlyMoves, setOnlyMoves] = useState(false)
  const [open, setOpen] = useState(null)

  const from = month, to = nextMonthStart(month)
  const year = month.slice(0, 4)
  const ids = useMemo(() => (pid ? [pid] : data.properties.map((p) => p.id)), [pid, data.properties])
  const a = useMemo(() => analyze(data, from, to, ids), [data, from, to, ids])
  const days = useMemo(() => dailyReport(data, from, to, ids), [data, from, to, ids])
  const matrix = useMemo(() => propertyMonthMatrix(data, year, ids), [data, year, ids])
  const yearTotal = matrix.reduce((s, m) => ({ income: s.income + m.total.income, expenses: s.expenses + m.total.expenses, nights: s.nights + m.total.nights }), { income: 0, expenses: 0, nights: 0 })

  const shownDays = onlyMoves ? days.filter((d) => d.income || d.expenses || d.payments.length) : days
  const accrued = days.reduce((s, d) => s + d.accrued, 0)
  const title = `${fmtMonth(month)}${pid ? ` · ${propertyById.get(pid)?.name}` : ''}`

  return (
    <div className="page report">
      <div className="page-head">
        <h1>Отчёт</h1>
        <button className="btn" onClick={() => exportExcel(data, from, to, ids, title, { daily: true, year })}><Icon name="download" size={18} /> Excel</button>
      </div>

      <div className="toolbar month-switch">
        <button className="btn small ghost" onClick={() => setMonth(addMonths(month, -1))} aria-label="Предыдущий месяц"><Icon name="left" size={18} /></button>
        <input type="month" value={month.slice(0, 7)} onChange={(e) => e.target.value && setMonth(`${e.target.value}-01`)} aria-label="Месяц" />
        <button className="btn small ghost" onClick={() => setMonth(addMonths(month, 1))} aria-label="Следующий месяц"><Icon name="right" size={18} /></button>
        {data.properties.length > 1 && <PropertySelect properties={data.properties} value={pid} onChange={setPid} allowAll />}
      </div>

      <p className="period-title">{title}</p>

      <section className="hero">
        <small>Прибыль за месяц</small>
        <b>{money(a.profit)}</b>
        <div className="hero-row">
          <span><i className="sw inc" />Поступило {money(a.income)}</span>
          <span><i className="sw exp" />Потрачено {money(a.expenses)}</span>
        </div>
      </section>

      <div className="kpis">
        <Kpi label="Рентабельность" value={pct(margin(a.income, a.expenses))} sub="сколько из поступлений осталось" tone={a.profit < 0 ? 'neg' : ''} />
        <Kpi label="Загрузка" value={pct(a.occupancy)} sub={`${a.nights} ноч.`} />
        <Kpi label="Заработано за проживание" value={money(accrued)} sub="по ночам этого месяца" />
        <Kpi label="Средняя цена за ночь" value={a.adr ? money(a.adr) : '—'} sub="посуточные брони" />
      </div>

      {!pid && a.rows.length > 0 && (
        <section className="card">
          <h2>По квартирам · {fmtMonth(month)}</h2>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Квартира</th><th>Поступило</th><th>Потрачено</th><th>Прибыль</th><th>Рентаб.</th><th>Загрузка</th><th>Ночей</th></tr></thead>
              <tbody>
                {a.rows.map((r) => (
                  <tr key={r.property.id} className="clickable" onClick={() => setPid(r.property.id)}>
                    <td><Dot color={r.property.color} />{r.property.name}</td>
                    <td>{money(r.income)}</td>
                    <td>{money(r.expenses)}</td>
                    <td className={r.profit < 0 ? 'neg' : ''}>{money(r.profit)}</td>
                    <td className={r.profit < 0 ? 'neg' : ''}>{pct(margin(r.income, r.expenses))}</td>
                    <td>{pct(r.occupancy)}</td>
                    <td>{r.nights}</td>
                  </tr>
                ))}
                {a.commonExpenses > 0 && (
                  <tr className="muted"><td>Общие расходы</td><td>—</td><td>{money(a.commonExpenses)}</td><td className="neg">−{money(a.commonExpenses)}</td><td /><td /><td /></tr>
                )}
                <tr className="total"><td>Итого</td><td>{money(a.income)}</td><td>{money(a.expenses)}</td><td className={a.profit < 0 ? 'neg' : ''}>{money(a.profit)}</td><td>{pct(margin(a.income, a.expenses))}</td><td>{pct(a.occupancy)}</td><td>{a.nights}</td></tr>
              </tbody>
            </table>
          </div>
          <p className="muted small-note">Нажмите на квартиру, чтобы увидеть её отчёт по дням. «Общие расходы» — без привязки к квартире.</p>
        </section>
      )}

      <section className="card">
        <div className="group-head">
          <h2>По дням · {fmtMonth(month)}</h2>
          <label className="check-inline"><input type="checkbox" checked={onlyMoves} onChange={(e) => setOnlyMoves(e.target.checked)} /> только дни с деньгами</label>
        </div>
        <div className="day-rows">
          <div className="day-row head"><span>День</span><span>Кто жил</span><span>Поступило</span><span>Потрачено</span><span>Итог дня</span></div>
          {shownDays.map((d) => {
            const isOpen = open === d.date
            const hasDetails = d.payments.length || d.expenseItems.length || d.stays.length
            const wd = weekday(d.date)
            return (
              <div key={d.date} className={`day-item${d.date === today() ? ' today' : ''}`}>
                <button type="button" className="day-row" onClick={() => setOpen(isOpen ? null : d.date)} disabled={!hasDetails}>
                  <span className={wd === 0 || wd === 6 ? 'weekend' : ''}><b>{+d.date.slice(8)}</b> <small>{WEEKDAYS[wd]}</small></span>
                  <span className="stays">
                    {d.stays.length ? d.stays.map(({ booking: b }) => <Dot key={b.id} color={propertyById.get(b.property_id)?.color} />) : <small className="muted">свободно</small>}
                  </span>
                  <span className={d.income ? 'pos' : 'muted'}>{d.income ? money(d.income) : '—'}</span>
                  <span className={d.expenses ? 'neg' : 'muted'}>{d.expenses ? money(d.expenses) : '—'}</span>
                  <span className={tone(d.profit)}>{signed(d.profit)}</span>
                </button>
                {isOpen && (
                  <div className="day-details">
                    {d.stays.map(({ booking: b, hourly, arrive, leaveNext }) => (
                      <Link key={b.id} to={`/booking/${b.id}`} className="detail">
                        <Dot color={propertyById.get(b.property_id)?.color} />
                        <span className="grow">{b.guest_name || 'Гость'} · {propertyById.get(b.property_id)?.name}
                          <small>{hourly ? `почасово ${hm(b.start_time)}–${hm(b.end_time)}` : arrive ? 'заезд' : leaveNext ? 'завтра выезд' : 'проживает'}</small>
                        </span>
                      </Link>
                    ))}
                    {d.payments.map((p) => (
                      <Link key={p.id} to={`/booking/${p.booking.id}`} className="detail">
                        <span className="grow">{kindLabel(p.kind)} · {p.booking.guest_name || 'Гость'}<small>{propertyById.get(p.booking.property_id)?.name}{p.counted ? '' : ' · залог, не доход'}</small></span>
                        <b className={!p.counted ? 'muted' : p.kind === 'refund' ? 'neg' : 'pos'}>{p.kind === 'refund' ? '−' : '+'}{money(p.amount)}</b>
                      </Link>
                    ))}
                    {d.expenseItems.map((e) => (
                      <div key={e.id} className="detail">
                        <span className="grow">{e.category}<small>{e.property_id ? propertyById.get(e.property_id)?.name : 'Общий'}{e.note ? ` · ${e.note}` : ''}</small></span>
                        <b className="neg">−{money(e.amount)}</b>
                      </div>
                    ))}
                    <small className="muted">С начала месяца: {signed(d.running)}</small>
                  </div>
                )}
              </div>
            )
          })}
          <div className="day-row total"><span>Итого</span><span /><span className="pos">{money(a.income)}</span><span className="neg">{money(a.expenses)}</span><span className={tone(a.profit)}>{signed(a.profit)}</span></div>
        </div>
        <p className="muted small-note">Нажмите на день — покажу, кто жил, какие были оплаты и расходы. Точки — занятые квартиры.</p>
      </section>

      <section className="card">
        <h2>По месяцам · {year}</h2>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Месяц</th><th>Поступило</th><th>Потрачено</th><th>Прибыль</th><th>Рентаб.</th><th>Загрузка</th></tr></thead>
            <tbody>
              {matrix.map(({ month: m, total: t }) => (
                <tr key={m} className={`clickable${m === month ? ' selected' : ''}`} onClick={() => setMonth(m)}>
                  <td>{fmtMonthShort(m)}</td>
                  <td>{t.income ? money(t.income) : '—'}</td>
                  <td>{t.expenses ? money(t.expenses) : '—'}</td>
                  <td className={t.profit < 0 ? 'neg' : ''}>{t.income || t.expenses ? money(t.profit) : '—'}</td>
                  <td className={t.profit < 0 ? 'neg' : ''}>{t.income || t.expenses ? pct(margin(t.income, t.expenses)) : '—'}</td>
                  <td>{t.nights ? pct(t.occupancy) : '—'}</td>
                </tr>
              ))}
              <tr className="total">
                <td>{year}</td>
                <td>{money(yearTotal.income)}</td>
                <td>{money(yearTotal.expenses)}</td>
                <td className={yearTotal.income - yearTotal.expenses < 0 ? 'neg' : ''}>{money(yearTotal.income - yearTotal.expenses)}</td>
                <td>{pct(margin(yearTotal.income, yearTotal.expenses))}</td>
                <td>{yearTotal.nights} ноч.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {!pid && data.properties.length > 1 && (
        <section className="card">
          <h2>Прибыль квартир по месяцам · {year}</h2>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Месяц</th>{a.rows.map((r) => <th key={r.property.id}><Dot color={r.property.color} />{r.property.name}</th>)}</tr></thead>
              <tbody>
                {matrix.map(({ month: m, rows }) => (
                  <tr key={m} className={`clickable${m === month ? ' selected' : ''}`} onClick={() => setMonth(m)}>
                    <td>{fmtMonthShort(m)}</td>
                    {rows.map((r) => (
                      <td key={r.property.id} className={r.profit < 0 ? 'neg' : r.profit ? '' : 'muted'}>
                        {r.income || r.expenses ? money(r.profit) : '—'}
                        {r.income > 0 && <small className="cell-sub">{pct(margin(r.income, r.expenses))}</small>}
                      </td>
                    ))}
                  </tr>
                ))}
                <tr className="total">
                  <td>{year}</td>
                  {a.rows.map((r) => {
                    const inc = matrix.reduce((s, m) => s + (m.rows.find((x) => x.property.id === r.property.id)?.income || 0), 0)
                    const exp = matrix.reduce((s, m) => s + (m.rows.find((x) => x.property.id === r.property.id)?.expenses || 0), 0)
                    return <td key={r.property.id} className={inc - exp < 0 ? 'neg' : ''}>{money(inc - exp)}<small className="cell-sub">{pct(margin(inc, exp))}</small></td>
                  })}
                </tr>
              </tbody>
            </table>
          </div>
          <p className="muted small-note">Под суммой — рентабельность. Общие расходы сюда не входят.</p>
        </section>
      )}

      <p className="muted small-note">
        «Поступило» — деньги, пришедшие в этот день (оплаты гостей и удержанные залоги, минус возвраты; сами залоги — не доход).
        «Заработано за проживание» — стоимость ночей, прожитых в этом месяце, даже если оплата была раньше или будет позже.
        Рентабельность = прибыль ÷ поступления.
      </p>
    </div>
  )
}

function Kpi({ label, value, sub, tone = '' }) {
  return (
    <div className="kpi">
      <small>{label}</small>
      <b className={tone}>{value}</b>
      {sub && <span className="muted">{sub}</span>}
    </div>
  )
}
