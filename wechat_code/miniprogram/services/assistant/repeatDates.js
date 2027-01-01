// 北京时间日历。周一为 1、周日为 7。相隔多轮时直接计算最近一轮，不逐轮补执行。
const { when } = require('./draft')
const { numbers, readTime } = require('./time')
const DAY = 86400000, OFFSET = 28800000, MINUTE = 60000
const day = ms => Math.floor((ms + OFFSET) / DAY) * DAY - OFFSET
const ymd = ms => new Date(ms + OFFSET).toISOString().slice(0, 10)
const weekday = ms => new Date(ms + OFFSET).getUTCDay() || 7
const pad = value => ('0' + value).slice(-2)
const hm = m => pad(Math.floor(m / 60)) + ':' + pad(m % 60)
const dow = v => '周' + '一二三四五六日'[v - 1]
function date(text) {
  if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return NaN
  const stamp = Date.parse(text + 'T00:00:00+08:00')
  return Number.isFinite(stamp) && ymd(stamp) === text ? stamp : NaN
}
function minutes(text) {
  if (typeof text !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(text)) return NaN
  return Number(text.slice(0, 2)) * 60 + Number(text.slice(3))
}
const period = c => c.frequency === 'daily' ? DAY : 7 * DAY
function after(c, now) {
  const lag = c.frequency === 'daily' ? 0 : (c.checkDay - weekday(now) + 7) % 7
  const at = day(now) + lag * DAY + minutes(c.checkTime) * MINUTE
  return at <= now ? at + period(c) : at
}
function targetDate(c, at) {
  const lag = c.frequency === 'daily' ? 0 : (c.targetDay - c.checkDay + 7) % 7
  return day(at) + lag * DAY
}
function round(c, at) {
  const target = targetDate(c, at)
  return { at, target, start: target + minutes(c.from) * MINUTE, end: target + minutes(c.to) * MINUTE }
}
const describe = (c, at) => ({
  next: when(at), target: when(round(c, at).target, true) + ' ' + c.from + '–' + c.to,
})
const week = /(?:每个?)?(?:周|星期|礼拜)([一二三四五六日天1-7])/g
const weekNumber = s => Number(s) || '一二三四五六日'.indexOf(s.replace('天', '日')) + 1
const silent = p => !!p && (p.restrictions || []).some(r => /不提醒|不发送邀请或通知/.test(r))

// 先剥离明确的检查时点，只把剩下的活动安排交给通用时间解析器。
// 例如“周五18点检查周六上午9点到10点”中的 18 点不应参与计算目标时段。
function readRepeatTime(raw, out, prev, now) {
  let text = numbers(raw.replace(/[《“「"][^》”」"]+[》”」"]/g, ''))
    .replace(/\s/g, '').replace(/：/g, ':')
  const previous = prev.schedule || {}
  const frequency = /每天|每日/.test(text) ? 'daily' :
    /每(?:个)?(?:周|星期|礼拜)/.test(text) ? 'weekly' : previous.frequency || 'weekly'
  const changed = previous.frequency !== frequency
  const days = []
  text = text.replace(week, (token, digit, index) => {
    days.push({ day: weekNumber(digit), index })
    return ' '.repeat(token.length)
  })
  const stamp = /(?:凌晨|早上|上午|中午|下午|傍晚|晚上|早|晚)?\d{1,2}(?::\d{1,2}|[点时](?:半|1刻|3刻|\d{1,2}分?)?)/g
  let check, hit
  while ((hit = stamp.exec(text))) {
    const before = text.slice(0, hit.index).trim()
    const following = text.slice(stamp.lastIndex).trim()
    if (/(?:到|至|[-~～])$/.test(before) || /^(?:到|至|[-~～])/.test(following)) continue
    if (/^(?:帮我|为我)?(?:检查|监测|查找|查询|搜索|查看|提醒我|扫描)/.test(following) ||
        (/^(?:帮我|为我)?(?:留意|看|找|搜|筛选|[，,]目标)/.test(following) &&
          /凌晨|早上|上午|中午|下午|傍晚|晚上|\d(?:点|时|:)/.test(following)) ||
        /(?:检查|监测|查询)(?:时间|时点)?(?:为|在|是|改为|改成|改到|设为|:)$/.test(before) ||
        (days.length === 2 && days[0].index < hit.index && hit.index < days[1].index)) {
      check = hit
      break
    }
  }
  let checkTime = !changed && previous.checkTime || (frequency === 'daily' ? '08:00' : '18:00')
  if (check) {
    const slot = { fields: {}, clock: {}, questions: [], dates: [], timeRange: [] }
    readTime(check[0], slot, now)
    if (slot.questions.length || !slot.timeRange.length) out.questions.push('请核对检查时间，使用北京时间。')
    else checkTime = hm(slot.timeRange[0])
    text = text.slice(0, check.index) + ' ' + text.slice(check.index + check[0].length)
  } else {
    text = text.replace(/(?:凌晨|早上|上午|中午|下午|傍晚|晚上)(?=检查|监测|查询|搜索)/, () => {
      out.questions.push('请补充具体检查时刻。')
      return ' '
    })
  }
  if (days.length > 2) out.questions.push('请分别指定一个检查日和一个目标活动日。')
  const checkLast = days.length === 2 && check && check.index > days[1].index
  const targetDay = days.length ? days[checkLast ? 0 : days.length - 1].day : !changed && previous.targetDay || 6
  const checkDay = days.length >= 2 ? days[checkLast ? 1 : 0].day :
    days.length && check && check.index > days[0].index ? targetDay :
    !days.length && !changed && previous.checkDay || (targetDay === 1 ? 7 : targetDay - 1)
  out.schedule = { frequency, checkDay, checkTime, targetDay }
  out.dates = []
  readTime(text, out, now)
  if (!out.dates.length) out.dates = [targetDate(out.schedule, after(out.schedule, now))]
}
function defaults(box, now) {
  const p = box.topic && box.topic.plan && box.topic.plan.intent === 'repeat' ? box.topic.plan : null
  // 旧会话没有独立检查时点，按原文重新解析，不改写历史对话。
  let plan = p
  if (p && !p.schedule && p.text) {
    plan = { fields: {}, dates: [], questions: [], clock: {}, timeRange: [] }
    readRepeatTime(p.text.split(/说明|描述|标题|内容/)[0], plan, {}, now)
  }
  const times = plan && plan.timeRange || []
  const schedule = plan && plan.schedule || { frequency: 'weekly', checkDay: 5, checkTime: '18:00', targetDay: 6 }
  const search = p && p.search || {}
  const allDay = search.anyTime || (search.omit || []).some(o => o.type === 'time')
  const f = { ...schedule,
    from: times.length === 2 ? hm(times[0]) : allDay ? '00:00' : '14:00',
    to: times.length === 2 ? hm(Math.min(times[1],1439)) : allDay ? '23:59' : '18:00',
    keyword: p ? p.keyword || '' : '', category: p ? p.fields.category || '' : '', area: p ? p.fields.area || '' : '',
    min: search.capacity ? search.capacity.min : 0, max: search.capacity ? search.capacity.max : 0,
    role: search.role || '', expected: search.expected || 'formal',
    conflict: 'exclude', notify: silent(p) ? 'silent' : 'task', op: 'watch', allowMerge: false, bind: [], until: '',
    writeFrom: '', writeTo: '', limit: 1, quietStart: '22:00', quietEnd: '08:00' }
  const first = round(f, after(f, now))
  f.writeFrom = ymd(first.target)
  f.writeTo = ymd(first.target + 6 * DAY)
  return f
}
module.exports = { DAY, day, date, ymd, dow, minutes, period, after, round, describe, defaults, silent, readRepeatTime }
