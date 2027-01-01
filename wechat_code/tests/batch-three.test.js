// 通过真实本地队列测试，模拟微信存储和时间，不访问开发者工具里的用户数据。
const assert = require('node:assert/strict')
const { test, beforeEach, afterEach } = require('node:test')
const { demo, request } = require('../miniprogram/services/api')
const app = { globalData: { orgId: 'org01' } }
const storage = new Map()
global.getApp = () => app
global.wx = {
  getStorageSync: (k) => structuredClone(storage.get(k)),
  setStorageSync: (k, v) => storage.set(k, structuredClone(v)),
  stopPullDownRefresh() {}, hideKeyboard() {}, hideShareMenu() {}, showToast() {},
  showModal(o) { if (o.success) o.success({ confirm: true }); else assert.fail(o.content) },
}
const s = () => storage.get('circle.identity.demo.v1')
const event = (id) => s().notices.find((n) => n.id === id)
const clock = Date.now
const t = (minutes) => +new Date(2031, 2, 12, 8) + minutes * 60000
let now
const as = (i, action, payload = {}, options) => {
  demo.switchUser(i)
  return request(action, payload, options)
}
beforeEach(async () => {
  storage.clear()
  app.globalData.orgId = 'org01'
  now = t(0)
  Date.now = () => now
  const { rule, activeVersion: version } = await as(1, 'rule.get')
  const { previewId } = await as(1, 'rule.preview', { draft: { ...rule, allowMerge: true }, version })
  await as(1, 'rule.activate', { previewId, version })
})
afterEach(() => { Date.now = clock })
const draft = {
  kind: 'event', category: '体育运动', title: '晨间篮球训练', description: '周末篮球训练',
  place: '北门 B317', area: '东区', venue: '球馆', capacity: 4, minimum: 1, roles: [],
  images: [], reward: '', start: t(180), end: t(270), deadline: t(120),
  merge: true, waitlist: true, minMinutes: 30, venueLimit: 8,
}
const create = async (i, changes) => (await as(i, 'notice.create', { draft: { ...draft, ...changes } })).id
const act = (i,id,op,params={}) => as(i,op,{ id, version: event(id).version, ...params })
const save = async (i, noticeId, changes = {}) => {
  const { version, noticeVersion } = await as(i, 'flex.get', { noticeId })
  return as(i, 'flex.save', {
    noticeId, version, noticeVersion, enabled: true, support: false,
    windows: [{ start: t(330), end: t(415) }],
    venues: [{ area: '西区', venue: '西区文体馆', distance: 1.5 }], ...changes,
  })
}
const options = async (i, noticeId) => (await as(i, 'flex.options', { noticeId })).options
const propose = (i, noticeId, { peerId, optionId }, opts) =>
  as(i, 'flex.propose', { noticeId, peerId, optionId }, opts)

test('C3 明确拒绝后手动入口不能重问，加入第三场也不能绕过', async () => {
  const a = await create(2), b = await create(3)
  const { id } = s().merges[0]
  await as(3, 'merge.reply', { id, decision: 'reject' })
  const c = await create(1)
  const { candidates } = await as(2, 'merge.candidates', { noticeId: a })
  assert.ok(!candidates.some((x) => x.noticeId === b))
  await assert.rejects(as(2, 'merge.suggest', { noticeId:a, noticeIds:[b] }))
  await assert.rejects(as(1, 'merge.suggest', { noticeId:c, noticeIds:[a,b] }))
  assert.equal(s().merges.filter((m) => m.sources.length === 3).length, 0)
})

test('C3 私密拒绝原因按圈和本人调整权重，无效原因不应关闭建议', async () => {
  await create(2)
  await create(3)
  const { id } = s().merges[0]
  await assert.rejects(as(3, 'merge.reply', { id, decision: 'reject', reason: '异常字段' }))
  assert.equal(s().merges[0].state, 'pending')
  await as(3, 'merge.reply', { id, decision: 'reject', reason: 'place' })
  const { weights } = require('../miniprogram/services/domain/feedback')
  assert.ok(weights(s(), 'org01', 'u04').place > 1)
  assert.equal(weights(s(), 'org01', 'u02').place, 1)
  assert.equal(weights(s(), 'org02', 'u04').place, 1)
  const other = await as(2, 'merge.detail', { id })
  assert.equal(other.myReason, '')
  assert.equal((await as(3, 'merge.detail', { id })).myReason, 'place')
  assert.doesNotMatch(JSON.stringify(other), /"u04"|B317/)
})

test('C2/C3 共用入口仅在本地注册并校验身份', async () => {
  for (const name of ['forecast','flex','support'])
    assert.ok(require('../miniprogram/app.json').pages.includes('pages/' + name + '/index'))
  for (const name of ['forecast.summary','forecast.detail','flex.save','flex.propose','support.reply'])
    assert.equal(demo.extensions[name].member, true)
  const id = await create(2)
  await assert.rejects(as(3, 'forecast.detail', { id }))
  await assert.rejects(as(3, 'flex.get', { noticeId: id }))
  await assert.rejects(as(3, 'forecast.summary'))
  assert.ok((await as(2, 'forecast.detail', { id })).live)
  assert.ok(await as(1, 'forecast.summary'))
})

test('C3 双方自选时段与场地后可以提议，重试只写一次，旧偏好作废', async () => {
  const a = await create(2), b = await create(3, { place: '南门 F128', start: t(270), end: t(320) })
  await save(2, a)
  assert.equal((await options(2, a)).length, 0)
  await save(3, b)
  const [option] = await options(2, a)
  assert.ok(option)
  const req = { requestId:'flex-submit-twice-01' }
  const x = await propose(2, a, option, req)
  assert.deepEqual(await propose(2, a, option, req), x)
  assert.equal(x.kind, 'merge')
  assert.equal(s().merges.length, 1)
  const view = await as(3, 'merge.detail', { id:x.id })
  assert.ok(view.flex)
  assert.equal(view.place, '西区文体馆')
  assert.doesNotMatch(JSON.stringify(view), /B317|F128|distance/)
  await save(2, a, { enabled:false })
  assert.equal((await as(3, 'merge.detail', { id:x.id })).state, 'invalid')
  await assert.rejects(propose(2, a, option))
})

async function flexible() {
  const a = await create(2), b = await create(3, { place: '南门 F128', start: t(270), end: t(320) })
  await save(2,a)
  await save(3,b)
  const [opt] = await options(2,a)
  assert.equal(opt.kind,'merge')
  return { a, b, opt }
}
const finalPlan = (id) => ({
  id, title: '周末篮球训练', start: t(340), end: t(390),
  place: '东侧入口 M903', capacity: 4, minimum:1, venueLimit:8, hostId:'u02',
})
const respond = (i,id,decision='agree',reason='') => as(i, 'merge.reply', {id,decision,reason})

test('C3 灵活同类合办从初步意向到正式转场，新旧集合点分权，确认后新场进入预测', async () => {
  const { a,b,opt } = await flexible()
  await act(5,b,'notice.join')
  const { id } = await propose(2,a,opt)
  await respond(2,id)
  await respond(3,id)
  const plan = finalPlan(id)
  await assert.rejects(as(2,'merge.confirm',{ ...plan,place:'' }))
  await assert.rejects(as(2,'merge.confirm',{ ...plan,start:t(300) }))
  await assert.rejects(as(2,'merge.confirm',{ ...plan,title:'训练在东侧入口 M903' }))
  const { planId } = await as(2,'merge.confirm',plan)
  const view = await as(3,'merge.detail',{id})
  assert.equal(view.config.place,'西区文体馆')
  assert.doesNotMatch(JSON.stringify(view),/M903|B317|F128/)
  await as(3,'merge.review',{id,decision:'agree',planId})
  const member = await as(5,'merge.detail',{id})
  assert.doesNotMatch(JSON.stringify(member),/M903|B317|F128/)
  await as(5,'merge.transfer',{id,planId,ticket:member.my.ticket,decision:true})
  const { id:newId } = await as(2,'merge.activate',{id,planId})
  assert.equal((await as(5,'notice.detail',{id:newId})).place, '')
  await act(5,newId,'event.confirm')
  const next = await as(5,'notice.detail',{id:newId})
  assert.equal(next.place,plan.place)
  assert.equal(next.area,'西区')
  assert.equal(next.venue,'西区文体馆')
  assert.equal((await as(3,'notice.detail',{id:newId})).place, '')
  assert.equal((await as(2,'merge.detail',{id})).state,'activated')
  assert.equal(event(a).place,draft.place)
  assert.equal(event(b).entries.length,0)
  assert.doesNotMatch(JSON.stringify(s().messages),/B317|F128|M903/)
  now=t(316)
  const forecast = await as(2,'forecast.detail',{id:newId})
  assert.equal(forecast.snapshot.confirmed,1)
})

test('C3 最终方案拒绝后，改偏好、换方向、旧候选均不能再邀请同一对', async () => {
  const { a,b,opt } = await flexible()
  const { id } = await propose(2,a,opt)
  await respond(2,id)
  await respond(3,id)
  const {planId}=await as(2,'merge.confirm',finalPlan(id))
  await as(3,'merge.review',{id,decision:'reject',planId,reason:'time'})
  await save(3,b,{windows:[{start:t(320),end:t(450)}]})
  assert.equal((await options(3,b)).length,0)
  assert.equal((await options(2,a)).length,0)
  await assert.rejects(propose(2,a,opt))
  assert.equal((await as(3,'merge.detail',{id})).myReason,'time')
  assert.equal((await as(2,'merge.detail',{id})).myReason,'')
})

test('C3 新方案只替换同一对无人回复的精确推荐，原邀请不能继续表态', async () => {
  const a = await create(2), b = await create(3)
  const old = s().merges[0].id
  await save(2,a)
  await save(3,b)
  const [opt] = await options(2,a)
  const {id} = await propose(2,a,opt)
  assert.equal((await as(2,'merge.detail',{id:old})).state,'invalid')
  await assert.rejects(respond(3,old))
  await respond(3,id,'reject','resource')
  assert.equal((await options(2,a)).length,0)
})

async function resourcePair() {
  const a = await create(2, {requires:'摄影'})
  const b = await create(3, {
    category:'社区服务', title:'摄影志愿者', provides:'摄影', place:'南门 F128',
  })
  await save(2,a,{ support:true })
  await save(3,b,{ support:true })
  const [choice] = await options(2,a)
  assert.equal(choice.kind, 'support')
  const {id} = await propose(2,a,choice)
  return {a,b,id}
}

test('C2/C3 摄影协作不转移两场名单、预测和岗位，拒绝后不会被第三场绕过', async () => {
  const {a,b,id} = await resourcePair()
  await act(5,a,'notice.join')
  await act(5,a,'event.confirm')
  const entries = structuredClone(event(a).entries)
  await as(3,'support.reply',{id,version:1,decision:'reject',reason:'place'})
  assert.equal((await options(2,a)).length,0)
  assert.equal((await options(3,b)).length,0)
  const c=await create(1,{category:'社区服务',title:'摄影支援',provides:'摄影'})
  await save(1,c,{support:true})
  const rest=await options(2,a)
  assert.deepEqual(rest.map((o)=>o.peerId),[c])
  const invite=await propose(2,a,rest[0])
  await as(1,'support.reply',{id:invite.id,version:1,decision:'agree'})
  assert.deepEqual(event(a).entries,entries)
  assert.equal(event(b).entries.length,0)
  assert.equal(event(c).entries.length,0)
  now=t(155)
  assert.equal((await as(2,'forecast.detail',{id:a})).snapshot.confirmed,1)
  assert.equal((await as(1,'forecast.detail',{id:c})).snapshot.confirmed,0)
  assert.equal((await as(1,'notice.detail',{id:a})).place,'')
})

if (process.env.WECHAT_WCC) test('第三批微信模板渲染、身份入口、邀请消息、合办拒绝原因与新集合点', async () => {
  const paths = ['identity/index', 'identity/detail', 'notice/detail', 'merge/index', 'merge/detail']
  const defs = {}
  for (const path of paths) {
    global.Page = (p) => { defs[path] = p }
    require('../miniprogram/pages/' + path)
  }
  const compiled = require('node:child_process').execFileSync(process.env.WECHAT_WCC,
    paths.map((p) => 'pages/' + p + '.wxml'), {
      cwd: require('node:path').resolve(__dirname,'../miniprogram'),
      encoding: 'utf8', maxBuffer: 12 * 1024 * 1024,
    })
  const ctx = { window:{}, console }
  require('node:vm').runInNewContext(compiled,ctx,{timeout:3000})
  async function render(i,path,query={},mode=0) {
    demo.switchUser(i)
    const def = defs[path]
    const p = { ...def, data:structuredClone(def.data), setData(o) { Object.assign(this.data,o) } }
    if (p.onLoad) await p.onLoad(query)
    if (p.onShow) await p.onShow()
    p.data.mode=mode
    const links=[]
    function scan(n) {
      if (typeof n === 'string') return n
      const attr=n.attr || {}
      if (attr['data-url']) links.push(attr['data-url'])
      for (const k of ['catchtap','bindtap','bindinput','bindchange'])
        if (attr[k]) assert.equal(typeof p[attr[k]], 'function',path + ' ' + attr[k])
      return (n.children || []).map(scan).join('')
    }
    const text=scan(ctx.$gwx('pages/'+path+'.wxml')(p.data))
    if (p.onUnload) p.onUnload()
    return {p,text,links:links.join(' ')}
  }
  const {a,id}=await resourcePair()
  assert.match((await render(1,'identity/index',{},2)).links,/forecast\/index\?orgId=org01/)
  assert.match((await render(1,'identity/detail')).links,/forecast\/index\?orgId=org01/)
  assert.doesNotMatch((await render(3,'identity/detail')).links,/forecast\/index/)
  const inbox=await render(3,'identity/index',{},1)
  assert.ok(inbox.links.includes('support/index?orgId=org01&id='+id))
  const owner=await render(2,'notice/detail',{id:a})
  assert.ok(owner.links.includes('flex/index?orgId=org01&id='+a))
  assert.ok(owner.links.includes('forecast/index?orgId=org01&id='+a))
  assert.doesNotMatch((await render(3,'notice/detail',{id:a})).links,/forecast\/index|flex\/index/)
  assert.match((await render(2,'merge/index',{noticeId:a})).links,/flex\/index/)
  const pair=await flexible()
  const proposal=await propose(2,pair.a,pair.opt)
  await respond(2,proposal.id)
  await respond(3,proposal.id)
  const editor=await render(2,'merge/detail',{id:proposal.id})
  assert.match(editor.text,/新场集合点/)
  editor.p.setData({place:'东侧入口 M903'})
  await editor.p.confirm()
  assert.equal(editor.p.data.m.state,'review')
  const other = await render(3,'merge/detail',{id:proposal.id})
  assert.doesNotMatch(JSON.stringify(other.p.data),/M903/)
  assert.match(other.text,/拒绝原因/)
  other.p.pickReason({detail:{value:'1'}})
  await other.p.review({currentTarget:{dataset:{decision:'reject'}}})
  assert.equal(other.p.data.m.myReason,'time')
})

test('C3 灵活意向阶段不向报名者展示建议，双方同意前不互发原活动标题和姓名', async () => {
  const a = await create(2,{title:'青禾一队篮球训练'})
  const b = await create(3,{title:'东湖二队篮球训练',place:'北门 D747'})
  await act(5,a,'notice.join')
  await save(2,a)
  await save(3,b)
  const { id } = await propose(2,a,(await options(2,a))[0])
  const incoming = await as(3,'merge.detail',{id})
  const message = s().messages.find((m) => m.targetId === 'merge:' + id && m.recipientId === 'u04')
  assert.ok(message)
  assert.doesNotMatch(message.title,/青禾一队|B317/)
  // 随机生成的活动编号可能恰好包含 u02，核对完整账号值和其他身份信息。
  assert.doesNotMatch(JSON.stringify(incoming), /青禾一队|林小满|"u02"/)
  await assert.rejects(as(5,'merge.detail',{id}),{code:'DENIED'})
  await respond(2,id)
  await respond(3,id)
  const agreed = await as(3,'merge.detail',{id})
  assert.match(JSON.stringify(agreed),/青禾一队/)
  assert.doesNotMatch(JSON.stringify(agreed),/B317|D747/)
  assert.ok(agreed.canWithdraw)
})

test('C1/C3 手动选用灵活方案不算系统自动重组，拒绝后不能在旧推荐回复', async () => {
  const a = await create(2), b = await create(3)
  const old = s().merges[0].id
  await save(2,a)
  await save(3,b)
  const { id } = await propose(2,a,(await options(2,a))[0])
  await respond(3,id,'reject','topic')
  const stats = await as(1,'statistics.summary')
  assert.equal(stats.suggestions,2)
  assert.equal(stats.failures.regrouped,0)
  assert.equal(stats.failures.invalid,1)
  assert.equal(stats.failures.rejected,1)
  await assert.rejects(respond(3,old))
})

test('C2/C3 合办共同窗口有冲突时不高估人手，冲突解除后才能同意转场', async () => {
  const {a,b,opt} = await flexible()
  await act(5,a,'notice.join')
  await act(5,a,'event.confirm')
  const conflict=await create(1,{merge:false,start:t(335),end:t(398)})
  await act(5,conflict,'notice.join')
  const {id}=await propose(2,a,opt)
  await respond(2,id)
  await respond(3,id)
  const detail=await as(2,'merge.detail',{id})
  assert.equal(detail.benefit.count,0)
  const { planId }=await as(2,'merge.confirm',finalPlan(id))
  await as(3,'merge.review',{id,decision:'agree',planId})
  await assert.rejects(as(5,'merge.transfer',{id,planId,decision:true}),/冲突/)
  await act(5,conflict,'event.leave')
  assert.equal((await as(2,'merge.detail',{id})).benefit.count,1)
  await as(5,'merge.transfer',{id,planId,decision:true})
  const saved = structuredClone(event(a).entries)
  const {id:newId}=await as(2,'merge.activate',{id,planId})
  now=t(125)
  await as(1,'forecast.summary')
  assert.equal(event(newId).state,'cancelled')
  assert.deepEqual(event(a).entries,saved)
  assert.equal(event(b).entries.length,0)
})

test('C3 拒绝原因只重排本人的待回复推荐，保留匹配分、资格和对方顺序', async () => {
  await create(2)
  await create(3)
  const rejected = s().merges[0].id
  const setup = { place:'另一个入口 K617', start:t(400),end:t(490) }
  await create(3,setup)
  await create(2,setup)
  const better = s().merges[0].id
  await create(2,{ ...setup, start:t(430), end:t(520) })
  const newer = s().merges[0].id
  assert.notEqual(better,newer)
  const pending = async (i) => (await as(i,'merge.list')).rows
    .filter((x) => [better,newer].includes(x.id)).map((x) => [x.id,x.recommendation.score])
  const before = await pending(3)
  assert.equal(before[0][0],newer)
  await respond(3,rejected,'reject','time')
  assert.deepEqual(await pending(3), before.slice().reverse())
  assert.deepEqual(await pending(2), before)
  assert.equal((await as(2,'merge.list')).orderHint,'')
  assert.match((await as(3,'merge.list')).orderHint,/时间/)
})

test('C2/C3 缺少新字段的旧存档可继续使用，不虚构预测、协作或反馈', async () => {
  const a = await create(2), b = await create(3,{ place:'南门 F128' })
  await act(5,a,'notice.join')
  await act(5,a,'event.confirm')
  for (const key of ['forecasts','supports','merges']) delete s()[key]
  for (const n of s().notices) delete n.flex
  assert.deepEqual(await as(2,'support.list'),{items:[]})
  assert.equal((await as(2,'flex.get',{noticeId:a})).enabled,false)
  const w = (await as(2,'flex.options',{noticeId:a})).weights
  assert.deepEqual(w,{time:1,topic:1,place:1,resource:1})
  await save(2,a)
  await save(3,b)
  const {id} = await propose(2,a,(await options(2,a))[0])
  assert.ok(id)
  assert.ok(event(a).entries[0].confirmedAt)
  delete s().forecasts
  now=t(165)
  const d = await as(2,'forecast.detail',{id:a})
  assert.equal(d.phase,'missed')
  assert.equal(d.snapshot,null)
  assert.ok(event(a).entries[0].confirmedAt)
})
