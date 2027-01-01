// 北京时间没有夏令时。所有日历运算都在偏移后的 UTC 上完成，不依赖运行设备的时区。
const MINUTE = 60000, DAY = 1440 * MINUTE, OFFSET = 480 * MINUTE
const dayOf = stamp => Math.floor((stamp + OFFSET) / DAY) * DAY - OFFSET
const minutesOf = stamp => (stamp - dayOf(stamp)) / MINUTE
const digits = '零一二三四五六七八九'
function numeric(token) {
  const str = token.replace(/两/g, '二').replace(/〇/g, '零')
  if (!/[十百千]/.test(str)) return Number(str.split('').map(i => digits.indexOf(i)).join(''))
  let value = 0, digit = 0
  for (const ch of str) {
    const unit = { 十: 10, 百: 100, 千: 1000 }[ch]
    if (unit) {
      value += (digit || 1) * unit
      digit = 0
    } else digit = digits.indexOf(ch)
  }
  return value + digit
}
// 只转换数词，不改用户的标题、说明、岗位名或“周六”里的六。
function numbers(text) {
  return text.replace(/[０-９]/g, n => String(n.charCodeAt(0) - 65296))
    .replace(/((?:星期|礼拜|周)[一二三四五六日天末])|[零〇一二两三四五六七八九十百千]+/g,
      (s, week) => week || String(numeric(s)))
}

function calendar(raw, now) {
  const today = dayOf(now)
  const base = new Date(today + OFFSET)
  const year = base.getUTCFullYear()
  const weekday = (base.getUTCDay() + 6) % 7
  let dates = [], reason = '', seen = false
  const add = date => {
    if (seen && !dates.includes(date)) reason = '涉及多个日期或跨天，请确认要使用哪一天。'
    else dates = [date]
    seen = true
    return ' '
  }
  const explicit = (y, m, d) => {
    const date = Date.UTC(y, m - 1, d)
    if (new Date(date).getUTCMonth() !== m - 1 || !d || y < 1000) reason = '这个日期不存在，请核对年月日。'
    return add(date - OFFSET)
  }
  const rest = raw
    .replace(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/g, (_, y, m, d) => explicit(+y, +m, +d))
    .replace(/(?:(\d{4})年|(明年|今年|去年))?(\d{1,2})月(\d{1,2})[号日]?/g, (_, y, ref, m, d) => {
      const next = ref === '明年' || (!ref && !y && base.getUTCMonth() === 11 && +m === 1)
      return explicit(+y || year + (next ? 1 : ref === '去年' ? -1 : 0), +m, +d)
    })
    .replace(/前天|昨天|今天|明天|大后天|后天|次日|翌日/g, s =>
      add(today + DAY * ({ 前天: -2, 昨天: -1, 今天: 0, 明天: 1, 后天: 2, 大后天: 3, 次日: 1, 翌日: 1 })[s]))
    .replace(/(下下|下|这|本|上|每)?(?:个)?(?:周|星期|礼拜)([一二三四五六日天末1-7])/g, (_, ref, w) => {
      const week = ref === '下下' ? 2 : ref === '下' ? 1 : ref === '上' ? -1 : 0
      const monday = today + (week * 7 - weekday) * DAY
      if (w === '末') {
        if (!week && weekday >= 5 && ref !== '每') reason = '今天已是周末，请明确指本周六、周日还是下周末。'
        add(monday + 5 * DAY)
        dates.push(monday + 6 * DAY)
        return ' '
      }
      const index = w === '天' ? 6 : /\d/.test(w) ? Number(w) - 1 : '一二三四五六日'.indexOf(w)
      const upcoming = (!ref || ref === '每') && index < weekday ? 7 : 0
      return add(monday + DAY * (index + upcoming))
    })
    .replace(/(下下|下|这|本)(?:个)?(?:周|星期|礼拜)/g, (_, ref) => {
      const week = ref === '下下' ? 2 : ref === '下' ? 1 : 0
      const first = week ? today + (7 * week - weekday) * DAY : today
      add(first)
      dates = Array.from({ length: week ? 7 : 7 - weekday }, (v, i) => first + i * DAY)
      return ' '
    })
  if (reason) dates = []
  return { dates, reason, rest, seen }
}

const ranges = {
  凌晨: [0, 360], 早上: [360, 540], 上午: [360, 720], 中午: [660, 840],
  下午: [720, 1080], 傍晚: [1020, 1140], 晚上: [1080, 1440],
}
function times(raw) {
  const text = raw.replace(/早晨|清晨|早(?=\d)/g, '早上').replace(/晚间|夜里|晚(?=\d)/g, '晚上')
    .replace(/午后/g, '下午').replace(/(\d+)(?:至|到|[-~～])(\d+)(?=[时点])/g, '$1点到$2')
  const period = text.match(/凌晨|早上|上午|中午|下午|傍晚|晚上/)
  const values = []
  let last = '', reason = ''
  const clock = /(凌晨|早上|上午|中午|下午|傍晚|晚上)?(\d{1,2})(?::(\d{1,2})|[点时](半|1刻|3刻|\d{1,2}分?)?)/g
  let hit
  while ((hit = clock.exec(text))) {
    let hour = +hit[2]
    const part = hit[1] || last
    const suffix = hit[3] || hit[4]
    const minute = suffix ? ({ 半: 30, '1刻': 15, '3刻': 45 })[suffix] || parseInt(suffix, 10) : 0
    if (hour > 23 || minute > 59) reason = '时间格式无效，请使用 24 小时制，例如 14:30。'
    if (hour < 12 && (/下午|傍晚|晚上/.test(part) || (part === '中午' && hour <= 5))) hour += 12
    if (hour === 12 && part === '凌晨') hour = 0
    if (hour === 12 && part === '晚上') reason = '晚上十二点涉及跨天，请明确日期和时刻。'
    values.push(hour * 60 + minute)
    last = hit[1] || last
  }
  if (values.length > 2) reason = '有多组时间，请分别注明开始、结束和报名截止。'
  return { values, reason, range: period ? ranges[period[0]].slice() : [] }
}

function splitDeadline(text) {
  let cutoff = ''
  const main = text.split(/[，,。；;！？\n]/).map(segment => {
    const mark = segment.match(/(?:报名)?(?:截止|截至)(?:时间)?(?:改成|改到|改为|设置为|为|于|到|在|:)?/)
    if (!mark) return segment
    const after = segment.slice(mark.index + mark[0].length)
    const before = segment.slice(0, mark.index)
    if (after && !/^(?:报名|了)$/.test(after)) {
      cutoff = after
      return before
    }
    cutoff = before
    return ''
  }).join('，')
  return { main, cutoff }
}

function readTime(text, out, now) {
  const { fields, sources, questions, intent } = out
  const clock = out.clock
  const old = fields.start
  const today = dayOf(now)
  const event = intent === 'publish'
  const set = (key, value) => {
    if (value == null) {
      delete fields[key]
      delete sources[key]
    } else {
      fields[key] = value
      sources[key] = '用户给出'
    }
  }
  if (/纽约时间|东京时间|伦敦时间|美东时间|美国时间|太平洋时间|UTC(?!\+0?8)/i.test(text)) {
    questions.push('演示仅支持北京时间，请确认时区并按北京时间重新给出日期和时刻。')
    return
  }
  const clean = numbers(text).replace(/\s+/g, '').replace(/：/g, ':')
    .replace(/([今明昨])晚/g, '$1天晚上').replace(/([今明昨])早/g, '$1天早上')
  const { main, cutoff } = splitDeadline(clean)
  const date = calendar(main, now)
  const { values, range, reason } = times(date.rest)
  if (date.seen) {
    out.dates = date.dates
    clock.dateQuestion = date.reason
  } else if (old) out.dates = [dayOf(old)]
  if (clock.dateQuestion) questions.push(clock.dateQuestion)
  // 表单允许分别选择开始日和结束日。只改人数、地点等内容时，直接保留用户给出的完整时间戳。
  const unchanged = event && (old || fields.end) && !date.seen && !values.length && !range.length && !reason
  if (old) clock.start = minutesOf(old)
  if (fields.end) clock.end = minutesOf(fields.end)
  if (reason) {
    delete clock.start
    delete clock.end
    out.timeRange = []
    questions.push(reason)
  } else if (values.length) {
    if (values.length === 2) [clock.start, clock.end] = values
    else if (/结束|散场|收场/.test(main) && !/开始|开场/.test(main)) clock.end = values[0]
    else clock.start = values[0]
    out.timeRange = []
  } else if (range.length) {
    out.timeRange = range
    delete clock.start
    delete clock.end
  }
  const day = out.dates[0]
  const exact = day != null && out.dates.length === 1
  if (day != null && day < today) questions.push('选择的日期已过去，请提供新的日期。')
  if (!unchanged && clock.start != null) {
    if (clock.end != null && clock.end <= clock.start) {
      questions.push('结束时刻早于或等于开始时刻，是否跨天？请核对起止日期和时间。')
    } else if (!event || clock.end != null) {
      out.timeRange = [clock.start, clock.end == null ? clock.start + 1 : clock.end]
    }
  }
  const endOfRange = out.timeRange[1]
  if (!event && day === today && endOfRange && day + endOfRange * MINUTE <= now)
    questions.push('这个时段已过去，请核对要查询的时间。')
  if (!event) return
  if (out.dates.length > 1) questions.push('请确认活动具体安排在哪一天。')
  if (!unchanged) {
    set('start', exact && clock.start != null ? day + clock.start * MINUTE : null)
    set('end', exact && clock.end != null ? day + clock.end * MINUTE : null)
  }
  if (fields.start && fields.start <= now) questions.push('开始时间应晚于现在，请重新给出开始时间。')
  if (cutoff) {
    const relative = cutoff.match(/(?:提前|(?:开场|开始|活动)前)(\d+|半)(?:个)?(小时|分钟|分|天)/)
    delete clock.offset
    delete clock.cutoff
    set('deadline', null)
    if (relative) {
      const amount = relative[1] === '半' ? 0.5 : +relative[1]
      clock.offset = amount * ({ 小时: 60, 分钟: 1, 分: 1, 天: 1440 })[relative[2]]
    } else {
      const d = calendar(cutoff, now)
      const t = times(d.rest)
      if (d.reason || d.dates.length > 1 || t.reason || t.values.length !== 1)
        questions.push('请明确报名截止的日期和具体时刻。')
      else clock.cutoff = { day: d.dates[0] || 0, minutes: t.values[0] }
    }
  }
  if ((!unchanged || cutoff) && clock.offset != null)
    set('deadline', fields.start ? fields.start - clock.offset * MINUTE : null)
  if ((!unchanged || cutoff) && clock.cutoff) {
    const base = clock.cutoff.day || (exact && day)
    set('deadline', base ? base + clock.cutoff.minutes * MINUTE : null)
  }
  if (fields.deadline && (fields.deadline <= now || fields.deadline > fields.start))
    questions.push('请调整报名截止时间，必须晚于现在且不晚于活动开始。')
}

module.exports = { readTime, numbers }
