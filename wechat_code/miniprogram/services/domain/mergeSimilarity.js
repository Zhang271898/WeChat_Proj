// 同圈、类别、地点、资源等硬性条件由 mergeMatch.match 先检查。
// 本地规则分用于比较合办机会，不表示成行概率。只存分项与固定主题，不存分词或成员信息。
const { formal } = require('./mergeMatch')
const THRESHOLD = 75

// 同一组别里主题明确不同，不能仅凭相同场地和相似的招募模板推送。
const sports = [
  '篮球',
  '足球',
  '羽毛球',
  '乒乓球',
  '排球',
  '网球',
  '跑步',
  '骑行',
  '游泳',
  '徒步',
  '瑜伽',
  '跳绳',
  '飞盘',
  '台球',
  '棒球',
  '舞蹈',
  '轮滑',
]
const groups = [
  sports,
  ['英语', '日语', '法语', '德语', '西班牙语', '数学', '物理', '化学', '编程'],
  ['口语', '四六级', '考研', '雅思', '托福', '考公'],
  [
    '旧书整理',
    '图书捐赠',
    '读书会',
    '垃圾清理',
    '植树',
    '助老',
    '支教',
    '义诊',
    '义卖',
    '采摘',
    '灌溉',
    '育苗',
    '巡逻',
    '摄影',
    '绘画',
    '合唱',
  ],
]
function sportAliases(text) {
  return text.replace(/羽球|badminton/g, '羽毛球').replace(/basketball/g, '篮球')
}
function normalize(value, n) {
  // 标题和集合地点先统一简称，再去掉场馆名，避免把“羽球馆旁”当成羽毛球活动。
  let text = sportAliases((value || '').toLowerCase())
  for (const place of [n.place, n.area]) {
    const name = sportAliases((place || '').toLowerCase())
    if (name.length >= 2 && !groups.some((g) => g.includes(name)))
      text = text.split(name).join(' ')
  }
  return text
    .replace(
      /(?:篮球|足球|羽毛球|网球|排球|乒乓球|棒球|游泳|轮滑|体育)(?:场|馆|池)(?:旁边|附近|旁|内|外)?/g,
      ' '
    )
    .replace(/英语角/g, '英语口语')
    .replace(/英语(?:四级|六级)/g, '英语四六级')
    .replace(/请准时到场|准时参加|记得带好|请自备|请携带|注意安全|按时到达|有意者联系/g, ' ')
    .replace(/乒乓(?!球)/g, '乒乓球')
    .replace(/慢跑|晨跑|夜跑|约跑|跑团/g, '跑步')
    .replace(/英文|english/g, '英语')
    .replace(/代码学习|程序设计/g, '编程')
    .replace(/(?:整理|归整)(?:旧书|图书|书籍)|(?:图书|书籍)整理/g, '旧书整理')
    .replace(/捐书|捐赠图书|旧书捐赠/g, '图书捐赠')
    .replace(/捡垃圾|清理垃圾|环境清洁|卫生清扫|环境清扫/g, '垃圾清理')
    .replace(/敬老|关爱老人|关爱长者/g, '助老')
}
function grams(text) {
  const clean = text.replace(
    /(?:星期|周|礼拜)[一二三四五六日天末]|今天|明天|后天|上午|下午|晚上|中午|早上|本周|校园|社区|同学|欢迎|参加|加入|活动|通知|招募|志愿者|信息|发布|报名|组队|约球|一起|寻找|搭子|小伙伴|组织|招人|临时|集合|需要|诚邀|地点|时间|新手|不限|还差|人数/g,
    ' '
  )
  const result = new Set()
  for (const word of clean.match(/[a-z]{2,}|[\u3400-\u9fff]{2,}/g) || []) {
    if (/^[a-z]/.test(word)) result.add(word)
    else for (let i = 1; i < word.length; i++) result.add(word.slice(i - 1, i + 1))
  }
  return result
}
function overlap(a, b) {
  const shared = [...a].filter((w) => b.has(w)).length
  return { shared, ratio: shared ? (2 * shared) / (a.size + b.size) : 0 }
}
// 目的和打法只用来排除明确冲突，不给“比赛”“培训”等通用词额外加分。
function sportsPurpose(text) {
  const s = text
    .replace(/\s+/g, '')
    .replace(/训练馆|训练场|(?:无需|不用|不含|非|不需要)(?:裁判员?)?(?:培训|训练|比赛)/g, ' ')
  // “篮球比赛裁判培训”是培训，“篮球比赛招募裁判”仍是比赛。
  const refereeCourse =
    /裁判员?(?:资格|等级|规则|技能|业务|岗前|赛前)?(?:培训|学习|研修|考证|考核|考试|教学|训练|班)/
  if (refereeCourse.test(s)) return '裁判培训'
  // “训练赛”属于实战，“赛前训练”属于训练。普通约球可与友谊赛协商。
  if (/训练赛|练习赛|教学赛/.test(s)) return '约球或比赛'
  if (/培训|训练|集训|练习|教学|特训|入门课|基础课/.test(s)) return '训练'
  if (/约球|打球|比赛|赛事|球赛|友谊赛|交流赛|联赛|锦标赛|对抗|邀请赛|挑战赛|决赛|杯赛|选拔赛/.test(s))
    return '约球或比赛'
  return ''
}
function racketFormat(title, description) {
  for (const text of [title, description]) {
    const single = /单打|男单|女单|单[、和或/]*双打/.test(text)
    const doubles = /双打|男双|女双|混双/.test(text)
    if (single && doubles) return ''
    if (single || doubles) return single ? '单打' : '双打'
  }
  return ''
}
const conflict = (left, right) => left && right && left !== right
function content(a, b) {
  const ta = normalize(a.title, a),
    tb = normalize(b.title, b)
  const da = normalize(a.description, a),
    db = normalize(b.description, b)
  let topic = ''
  for (const group of groups) {
    // 标题优先，避免说明中提及其他运动或学科时将两个不同的活动合并。
    const topics = (title, desc) => {
      const main = group.filter((t) => title.includes(t))
      return main.length ? main : group.filter((t) => desc.includes(t))
    }
    const left = topics(ta, da),
      right = topics(tb, db)
    const common = left.find((t) => right.includes(t))
    if (left.length && right.length && !common) return null
    if (common && !topic) topic = common
  }
  if (a.category === '体育运动' || sports.includes(topic)) {
    // 分别从标题取目的和打法，仅在缺少线索时用说明补充。普通“约球”不限定打法。
    if (conflict(sportsPurpose(ta) || sportsPurpose(da), sportsPurpose(tb) || sportsPurpose(db)))
      return null
    if (conflict(racketFormat(ta, da), racketFormat(tb, db))) return null
  }
  const leftTitle = grams(ta),
    rightTitle = grams(tb)
  const title = overlap(leftTitle, rightTitle)
  const desc = overlap(grams(da), grams(db))
  // 未知主题也可通过有辨识度的连续字词匹配。相同的短说明不能单独触发通知。
  const byTitle = title.ratio >= 0.5 || (title.shared >= 2 && title.ratio >= 0.3)
  const byDesc =
    desc.shared >= 5 &&
    desc.ratio >= 0.65 &&
    (title.shared > 0 || !leftTitle.size || !rightTitle.size)
  if (!topic && !byTitle && !byDesc) return null
  const similarity = Math.max(
    topic ? 0.85 : 0,
    byTitle ? title.ratio : 0,
    byDesc ? desc.ratio * 0.85 : 0
  )
  return { topic, points: Math.round(30 * similarity) }
}
function complements(a, b) {
  const needs = (a.requires || '').split('、').filter(Boolean)
  const own = (a.provides || '').split('、'),
    other = (b.provides || '').split('、')
  return (
    needs.some((t) => !own.includes(t) && other.includes(t)) ||
    (formal(a).length < a.minimum && formal(b).length > b.minimum)
  )
}
function evaluate(a, b, plan) {
  const topic = content(a, b)
  if (!topic) return null
  const fraction = (plan.end - plan.start) / Math.min(a.end - a.start, b.end - b.start)
  const parts = {
    content: topic.points,
    time: Math.round(25 * fraction),
    place: 20,
    category: 15,
    complement: complements(a, b) || complements(b, a) ? 10 : 0,
  }
  const score = Object.values(parts).reduce((sum, x) => sum + x, 0)
  if (score < THRESHOLD) return null
  return {
    score,
    parts,
    topic: topic.topic,
    start: plan.start,
    end: plan.end,
    minutes: Math.floor((plan.end - plan.start) / 60000),
  }
}
module.exports = { evaluate, THRESHOLD }
