// 阶段二的计划只有文字、条件和待确认问题。这里不调用业务接口，不产生授权。
const { numbers, readTime } = require('./time')
const { searchOptions } = require('./ranking')
const { readRepeatTime } = require('./repeatDates')
const sports = /篮球|足球|羽毛球|乒乓球|排球|网球|跑步|骑行|游泳|徒步|瑜伽|跳绳|飞盘|台球|棒球|舞蹈|轮滑/
const topics = /读书会|英语角|英语|数学|物理|编程|图书整理|旧书整理|图书捐赠|垃圾清理|植树|助老|支教|义诊|义卖|采摘|灌溉|育苗|巡逻|摄影|绘画|合唱/
const steps = {
  find: '按当前圈子和条件查看可见活动', schedule: '核对本人日程与时间冲突',
  publish: '核对活动条件和本人日程，预览草稿', help: '核对求助内容与展示期限，预览草稿',
  merge: '人数不足时先核对可见合办机会，不代发意向',
  host: '确定活动后再核对监测和提醒对象、时间及权限',
  repeat: '确认查询周期和时段，仅预览本轮条件',
  report: '结案后才可按权限查看正式报告',
  rules: '先核对当前圈子及相关场次的规则版本',
  cancel: '先确认要停止的对象，保留现有活动及报名',
  clarify: '先补充目标，再查看计划',
}
function alias(text) {
  return text.replace(/羽球|badminton/ig, '羽毛球').replace(/basketball/ig, '篮球')
    .replace(/乒乓(?!球)/g, '乒乓球').replace(/慢跑|晨跑|夜跑|约跑|跑团/g, '跑步')
}
function topicOf(text, title, previous) {
  const s = alias(title || text).replace(/(?:篮球|足球|羽毛球|网球|排球|乒乓球|棒球|体育)(?:场|馆)(?:旁边|附近|旁|内|外)?/g, ' ')
  const named = text.match(/《([^》]+)》|“([^”]+)”/)
  const sport = s.match(sports)
  const topic = s.match(topics)
  const custom = s.match(/(?:寻找|找找|找|搜索|查找)(?:一下|一场|一个|有没有)?([^，。？！,；\s]{2,24}?)(?:的活动|活动|的场次|场次)/)
  let keyword = sport ? sport[0] : topic ? topic[0] : ''
  let purpose = ''
  if (/裁判员?(?:资格|等级|规则|技能|业务|岗前|赛前)?(?:培训|学习|研修|考证|考核|考试|教学|训练|班)/.test(s)) {
    purpose = '裁判培训'
    keyword += purpose
  } else if (/训练赛|练习赛|教学赛/.test(s)) purpose = '约球或比赛'
  else if (/培训|训练(?!馆|场)|集训|练习|教学|特训|入门课|基础课/.test(s)) purpose = '训练'
  else if (/打球|打篮球|打羽毛球|友谊赛|约球|比赛|球赛|联赛|对抗赛/.test(s)) purpose = '约球或比赛'
  if (named) keyword = alias(named[1] || named[2])
  if (!keyword && custom && !/周|下午|上午|今天|明天|后天|附近|区|适合|合适|全部|报名|名额|岗位|优先|候补|冲突|空位|余位|我(?:发起|发布|组织)|^一[个场]$/.test(custom[1]))
    keyword = custom[1]
  if (!keyword && previous) return { keyword: previous.keyword || '', purpose: purpose || previous.purpose || '' }
  return { keyword, purpose }
}

// 先把标明用途的文字取走，其中的“给所有人发信”等只属于资料。
function labels(text) {
  const fields = {}
  const keys = {
    标题: 'title', 题目: 'title', 需求说明: 'description', 活动说明: 'description',
    说明: 'description', 介绍: 'description', 描述: 'description', 内容: 'description',
    圈内场地: 'venue', 场馆: 'venue', 场地: 'venue', 具体集合点: 'place',
    集合地点: 'place', 具体地点: 'place', 集合点: 'place', 地点: 'place',
    回报说明: 'reward', 回报: 'reward', 报酬: 'reward', 费用: 'reward',
    必要资源: 'requires', 必需资源: 'requires', 需要资源: 'requires',
    本方可提供: 'provides', 可提供资源: 'provides', 可提供: 'provides',
  }
  // 无引号的长说明也可以有逗号。只在下一个明确表单字段或分句结束处截断。
  const protectedText = text.replace(/(^|[，,。；;\n])\s*(?:活动|需求|求助)?(?:说明|介绍|内容|描述)([^。；;\n]+)/g,
    (segment, prefix, value) => {
      const body = value.replace(/^\s*(?:改为|改成|设为|是|为)?\s*[:：]?\s*/, '')
      if (!body || /^[“「《"]/.test(body) || /^(?:一下|当前|本圈).*(?:规则|规定)/.test(body)) return segment
      const end = body.search(/[，,]\s*(?:类别|分类|区域|圈内场地|具体集合点|地点|岗位|技能|标题|场馆|场地|具体地点|集合点|报名截[止至]|(?:报名)?提前[^，,。；;]{1,10}(?:报名)?截[止至]|开始时间|结束时间|最低人数|名额上限|人数上限|回报|提供资源|必要资源|可见范围|公开范围|展示天数|最短时长|至少\s*[零一二两三四五六七八九十百\d]|最多\s*[零一二两三四五六七八九十百\d])/)
      fields.description = (end < 0 ? body : body.slice(0, end)).trim()
      return prefix + (end < 0 ? '' : body.slice(end))
    })
  const pattern = new RegExp('(' + Object.keys(keys).join('|') +
    ')(?!人数|上限|容量|限制)(?:改为|改成|改到|设为|填写|叫做|叫|是|为|在)?\\s*[:：]?\\s*' +
    '(?:“([^”]+)”|「([^」]+)」|《([^》]+)》|"([^"]+)"|([^，,。；;！!？?\\n]+))', 'g')
  const rest = protectedText.replace(pattern, (whole, key, a, b, c, d, e, at) => {
    if (key === '介绍' && (at && !/[，,。；;\n]/.test(protectedText[at - 1]) || /规则|规定/.test(whole)))
      return whole
    fields[keys[key]] = (a || b || c || d || e).trim()
    return '，'
  })
  return { fields, rest }
}

function limit(text, restrictions) {
  const unique = new Set(restrictions)
  const add = s => unique.add(s)
  if (/[只仅](?:想|是|要|需)?(?:看|找|查|浏览|搜|监测)|先看|先查/.test(text)) add('仅查看，不执行写入')
  if (/[只仅](?:做)?记录|不(?:要|用|想|需要|接收)?(?:再|给我|对我)?(?:提醒|通知|打扰)|静默记录/.test(text))
    add('不提醒')
  if (/(?:只|仅)(?:想|要|帮我)?收藏/.test(text)) add('仅收藏，不报名')
  const rest = text.replace(/(?:先别|不要|不用|别|不想|不需要|禁止|暂不|先不|不)(?:帮我|替我|给我)?(?:开启|启用|打开|允许|找|查)?(?:自动|直接)?(取消|报名|参加|发布|发送|发起|发|合办|托管|提醒|邀请|收藏|通知)(?:合办)?(邀请|意向|消息|通知)?/g,
    (_, verb, target) => {
      if (target || /发送|发起|邀请|通知/.test(verb)) add('不发送邀请或通知')
      else if (verb === '发' || verb === '发布') add('不发布，保留预览')
      else add('不' + verb)
      return ' '
    })
  return { rest, restrictions: [...unique] }
}
function classify(text, previous, explicit, keyword) {
  text = text.replace(/技能(?:要求)?[:：为]?[^，,。；;、\n]+/g, '')
  if (/(?:怎么|能不能|可以|如何)取消|取消.*(?:规则|条件|影响)/.test(text)) return ['rules']
  if (/取消(?!候补设置)|撤销刚才|(?:停止|暂停)(?:托管|周期任务|监测)|放弃草稿|删除偏好/.test(text)) return ['cancel']
  const goals = []
  const add = key => { if (!goals.includes(key)) goals.push(key) }
  const wasDraft = previous && ['publish', 'help'].includes(previous.intent)
  const correcting = /改成|改到|改为|换成|换到|更正|调整/.test(text)
  const isRule = /规则|规定|多久失效|多久过期|候补.*(?:多久|还剩|失效|有效期)|能否公开|哪个版本|报名条件/.test(text) ||
    /(?:如何|怎么|是否|能否|可否|还能).{0,8}(?:报名|加入|入圈|候补)|(?:候补|报名)(?:登记)?吗|怎么合办/.test(text)
  const periodic = /每(?:个)?(?:周|星期|礼拜)|每月|每天|每日|定期|周期搜寻|周期任务|长期关注/.test(text) ||
    (previous && previous.intent === 'repeat' && correcting)
  const help = /求助|(?:^|帮我|想|我要|需要|能否|可以|求)借|借(?:一|个|辆|台|用|本|把|只|点|推车|东西|书|球)|帮忙搬/.test(text)
  const publish = /发布|发起|组织|定时活动|我要办|办一场|建一场|创建活动|发(?:一)?(?:个|场|条)|我来办|我当主办/.test(
    text.replace(/我(?:发起|发布|组织)的/g, ''))
  const reminder = !/托管|监测|每天|自动/.test(text) && /提醒.{0,8}(?:未|没|还没)(?:有)?确认/.test(text)
  const schedule = reminder || /日程|我的安排|有没有空|时间冲突|有冲突|查.*空闲|我(?:发起|发布|组织)的/.test(text)
  const merge = /(?:找|查|看|想|能否|能不能|分析|有没有)[^，,。；;]{0,8}合办|合办(?:分析|机会|伙伴|候选)|找伙伴|一起办/.test(text)
  const host = /托管|监测|提醒(?:我|没|未|所有|一下)|盯着|监控人数/.test(text)
  const report = /复盘|报告|总结一下/.test(text)
  const search = /找|查询活动|查活动|看活动|搜|有没有活动|想参加|我要参加|参加现有|只看|只查|只想看|先看看|想打|加入别人的|^参加$|^加入$|[只仅](?:接受|登记|要)?(?:正式|候补)|帮我报名|我要报名/.test(text)
  const ambiguous = /约.{0,10}(?:人|球)/.test(text) && !publish && !search
  if (explicit && Object.prototype.hasOwnProperty.call(steps, explicit)) add(explicit)
  else if (isRule) add('rules')
  else if (periodic) add('repeat')
  else if (help) add('help')
  else if (publish) add('publish')
  else if (ambiguous) add('clarify')
  else if (wasDraft && (correcting || (!schedule && !merge && !host && !report && !search))) add(previous.intent)
  else if (schedule && !merge && (reminder || /我(?:发起|发布|组织)的/.test(text) ||
    !/找|搜|(?:没有|避开|排除|不与).{0,6}冲突/.test(text))) add('schedule')
  else if (merge) add('merge')
  else if (host) add('host')
  else if (report) add('report')
  else if (search || keyword) add('find')
  else add(previous && previous.intent || 'clarify')
  if (goals[0] === 'publish' || goals[0] === 'find') {
    if (previous && previous.intent === goals[0]) (previous.goals || []).forEach(add)
    if (schedule && !reminder) add('schedule')
    if (merge) add('merge')
    if (host) add('host')
    if (report) add('report')
  }
  return goals
}

function rolesOf(raw) {
  const roles = []
  let current
  const known = '裁判(?:员)?|讲师|签到|志愿者|主持人?|摄影师?|记录员?|领队|教练|队长|后勤|助手|队员|协助者|计分员?'
  const role = new RegExp('(?:岗位(?:名称)?[:：]?|设(?:置)?|需要|招募)?(' + known +
    ')(?:至少|最低|需要|各|×|[:：])?(\\d+)(?:名|人|位|个)?')
  const reversed = new RegExp('(\\d+)(?:名|个|位)(' + known + ')')
  const custom = /岗位(?:名称)?[:：]?([^（）():：×\d]{1,16}?)(?:至少|最低|需要|×|[:：])?(\d+)(?:名|人|位|个)?/
  for (const clause of raw.split(/[，,。；;、\n]/)) {
    const s = numbers(clause).replace(/\s/g, '')
    const m = s.match(custom) || s.match(role)
    const rev = s.match(reversed)
    if (m || rev) {
      current = { name: m ? m[1] : rev[2], minimum: +(m ? m[2] : rev[1]), skill: '' }
      roles.push(current)
    }
    const skill = clause.match(/技能(?:要求)?\s*[:：为]?\s*([^）)]+)/)
    if (skill && current) current.skill = skill[1].trim()
  }
  return roles
}

function extract(raw, tagged, out, areas, categories) {
  const { fields, sources, keyword, intent } = out
  const put = (key, value, source = '用户给出') => { fields[key] = value; sources[key] = source }
  const suggest = (key, value) => {
    if (!fields[key] || sources[key] === '规则建议') put(key, value, '规则建议')
  }
  const area = areas.find(item => raw.includes(item))
  const category = categories.find(item => raw.includes(item))
  if (area) put('area', area)
  else if (/区域(?:改为|改到|为|是|[:：])/.test(raw)) {
    delete fields.area
    sources.area = '待确认'
    out.questions.push('请从当前圈子的可用区域中选择。')
  } else if (!fields.area) {
    const nearby = areas.find(item => (tagged.place || '').includes(item) || (tagged.venue || '').includes(item))
    if (nearby) suggest('area', nearby)
  }
  if (category) put('category', category)
  if (!['publish', 'help'].includes(intent)) return
  put('kind', intent === 'help' ? 'help' : 'event')
  for (const [k, v] of Object.entries(tagged)) put(k, v)
  const title = raw.match(/《([^》]+)》|“([^”]+)”/)
  if (title) put('title', title[1] || title[2])
  const text = numbers(raw).replace(/\s+/g, '').replace(/(?:改成|改为|调整为|设置为|设为|[:：])/g, '')
  // “不要开启…”包含肯定词“开启”。冲突时优先取明确的拒绝。
  const off = option => new RegExp('(?:先别|不要|不用|不想|禁止|关闭|禁用|无需|别|不)' +
    '(?:给我|帮我|替我|再)?(?:开启|勾选|打开|启用|需要|允许|接受|要求|开放|设置)?(?:自动|对外)?' + option).test(text)
  if (off('(?:公开|圈外)') || /仅(?:限)?(?:本)?圈内|仅成员/.test(raw)) put('publicSummary', false)
  else if (/允许(?:圈外查看摘要|公开)|公开摘要|对外公开|圈外可见|开启公开/.test(raw)) put('publicSummary', true)
  if (intent === 'help') {
    suggest('category', '生活互助')
    const ask = raw.match(/(?:求)?借[^，,。；;！!？?\n]+/)
    if (ask) suggest('title', ask[0].trim())
    const duration = text.match(/(?:展示|持续|显示|有效期)?(\d+)天/)
    if (duration) put('days', +duration[1])
    return
  }
  if (sports.test(keyword)) suggest('category', '体育运动')
  if (keyword) {
    const name = alias(raw).match(/(?:篮球|足球|羽毛球|乒乓球|网球)(?:裁判培训|友谊赛|比赛|赛|训练|双打|单打|活动)/)
    if (!fields.title || name || !fields.title.includes(keyword)) suggest('title', name ? name[0] : keyword)
  }
  const roles = rolesOf(raw)
  if (roles.length) put('roles', roles)
  if (/不要岗位|不设岗位|删除岗位|清空岗位/.test(raw)) put('roles', [])
  if (off('(?:本人)?确认(?:岗位)?技能')) put('requireQualification', false)
  else if (/确认(?:岗位)?技能/.test(raw)) put('requireQualification', true)
  if (off('候补')) put('waitlist', false)
  else if (/允许候补|接受候补|开放候补|开启候补|可以候补/.test(raw)) put('waitlist', true)
  if (off('合办') || out.restrictions.includes('不合办') || out.restrictions.includes('不发送邀请或通知'))
    put('merge', false)
  else if (/(?:允许|开启|打开|启用|接受)(?:自动)?合办(?:建议|推荐|匹配)/.test(raw)) put('merge', true)
  for (const part of text.split(/[，,；;。]/)) {
    // 岗位、活动人数、场地容量分别提取，不能把“裁判至少 1 人”当活动门槛。
    const venue = part.match(/(?:场地|场馆)(?:人数)?(?:上限|容量|最多|限)(?:为)?(\d+)/)
    if (venue) put('venueLimit', +venue[1])
    const minutes = part.match(/最短(?:时长|时间)?(?:为)?(\d+)(小时|分钟|分)?/)
    if (minutes) put('minMinutes', +minutes[1] * (minutes[2] === '小时' ? 60 : 1))
    if (venue || /岗位|讲师|裁判(?:员)?(?:至少|最低)|签到(?:至少|最低)/.test(part)) continue
    const limits = part.match(/(\d+)(?:到|至|[-~～])(\d+)(?:个)?人/)
    if (limits) {
      put('minimum', +limits[1])
      put('capacity', +limits[2])
    }
    const minimum = part.match(/(?:至少|最低(?:开展)?(?:人数)?|不少于|满|最少|下限)(?:为|需)?(\d+)(?!\d|分钟|小时)/)
    const capacity = part.match(/(?:名额(?:上限)?|上限|容量|最多|限额|不超过|至多|限招)(?:为)?(\d+)/)
    if (minimum) put('minimum', +minimum[1])
    if (capacity) put('capacity', +capacity[1])
  }
}

function pendingCount(raw, out, prev) {
  if (!['publish', 'clarify', 'find'].includes(out.intent)) return
  const value = numbers(raw).match(/(?:约|组织|凑齐|招募)\s*(\d+)\s*(?:个)?人/)
  const count = value ? +value[1] : prev.pendingCount
  if (!count) return
  const { fields, sources } = out
  if (out.intent === 'find') {
    out.restrictions.push('本轮按活动条件查找，' + count + ' 人所需的名额请在活动详情核对')
    return
  }
  if (out.intent === 'publish') {
    if (/按(?:最低|下限)|^最低人数/.test(raw) && fields.minimum == null) {
      fields.minimum = count
      sources.minimum = '用户给出'
    }
    if (/按(?:上限|名额)|^(?:上限|人数上限)/.test(raw) && fields.capacity == null) {
      fields.capacity = count
      sources.capacity = '用户给出'
    }
    if ([fields.minimum, fields.capacity].includes(count) ||
      (fields.minimum != null && fields.capacity != null)) return
  }
  out.pendingCount = count
  if (out.intent === 'publish') out.questions.push('提到的 ' + count + ' 人是最低人数，还是人数上限？')
}

function parse(text, options = {}) {
  const { now = Date.now(), previous = null, intent: explicit, areas = [], categories = [] } = options
  const { fields: tagged, rest } = labels(text.trim())
  const limited = limit(rest, [])
  const subject = limited.rest.replace(/(?:岗位(?!的)|技能)[^，,。；;\n]*/g, ' ')
  const next = topicOf(subject, tagged.title)
  const goals = classify(limited.rest, previous, explicit, next.keyword)
  const intent = goals[0]
  const keep = previous && (previous.intent === intent || previous.intent === 'clarify')
  const prev = keep ? previous : {}
  const restrictions = [...new Set([...(prev.restrictions || []), ...limited.restrictions])]
  const topic = topicOf(subject, tagged.title, prev)
  const out = {
    intent, goals, fields: { ...prev.fields }, sources: { ...prev.sources },
    questions: [], restrictions,
    steps: goals.map(key => steps[key]), ...topic, zone: '北京时间',
    dates: (prev.dates || []).slice(), timeRange: (prev.timeRange || []).slice(),
    clock: { ...prev.clock }, ambiguousBall: !!(prev.ambiguousBall || /打球|约球/.test(rest)) && !topic.keyword,
  }
  if (intent === 'cancel') {
    out.questions.push('想放弃草稿、停止托管，还是查看已有报名？请先选择对象。')
    return out
  }
  if (intent === 'clarify') {
    out.questions.push(out.ambiguousBall || /约.*人/.test(rest)
      ? '你想自己组织活动，还是参加已有活动？'
      : '你想找活动、发起活动、求助，还是查看规则或日程？')
  } else if (out.ambiguousBall) out.questions.push('你想打哪种球？例如篮球或羽毛球。')
  extract(rest, tagged, out, areas, categories)
  pendingCount(rest, out, prev)
  if (intent === 'repeat') readRepeatTime(limited.rest, out, prev, now)
  else if (intent !== 'help') readTime(limited.rest, out, now)
  if (intent === 'schedule' && /我(?:发起|发布|组织)的|提醒.{0,8}(?:未|没)(?:有)?确认/.test(limited.rest)) out.hostOnly = true
  if (intent === 'find' || intent === 'repeat') searchOptions(limited.rest, out, prev, areas)
  if (restrictions.includes('不托管')) out.goals = out.goals.filter(key => key !== 'host')
  if (restrictions.includes('不合办')) out.goals = out.goals.filter(key => key !== 'merge')
  out.steps = out.goals.map(key => steps[key])
  return out
}

module.exports = { parse, alias, topicOf }
