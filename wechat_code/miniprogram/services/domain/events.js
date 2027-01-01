// 本地活动直接沿用定时需求和报名名单。通知下架只影响新报名，场次仍可管理。
const { fail, internal } = require('./identity')
const { canAccessGroup } = require('./groups')
const positions = require('./positions')
const { hasPending } = require('./verification')
const { locationFor, publicText, readVenue, rememberPlace } = require('./location')
const check = (ok, hint) => {
  if (!ok) fail('INVALID', null, { hint })
}
const cancelled = (n) => n.state === 'cancelled' || !!n.cancelledAt
const live = (n) => n.kind === 'event' && !cancelled(n) && !n.closedAt
// 转场确认期间原场、新场都暂停招募。广场和活动详情使用同一状态。
const mergePhase = (n) => n.mergeLock ? (n.provisional ? '转场待确认' : '名额预留中') : ''
// 调用方负责核验操作者、转场锁和签到状态。已下架的场次取消后也不能重新公开。
function cancel(n, now) {
  n.cancelledAt = now
  for (const e of n.entries) {
    delete e.inviteUntil
    delete e.vacancyId
  }
  if (n.state !== 'hidden') n.state = 'cancelled'
}
const reserved = (e) => !e.waiting || !!e.inviteUntil
// 空缺关联只用于本地计数，不向候补本人或场次负责人返回。
function publicEntry({ vacancyId, checkedBy, entry: removedSnapshot, removalId, removedVersion, ...entry }) {
  return entry
}
// 群内复办不进群外广场。退群不代替退出活动，已有报名者保留场次操作。
function visible(ctx, n) {
  return !n.groupId || n.ownerId === ctx.userId ||
    n.entries.some((e) => e.userId === ctx.userId) ||
    canAccessGroup(ctx.state, ctx.orgId, ctx.userId, n.groupId)
}
const ruleFor = (s, n) =>
  s.rules.find((r) => r.orgId === n.orgId && r.ruleVersion === n.ruleVersion)
const active = (s, n, userId) =>
  s.members.some((m) => m.orgId === n.orgId && m.userId === userId && m.status === 'active')
const username = (s, n, userId) => {
  const p = s.profiles.find((u) => u.userId === userId)
  return p && !s.hidden.some((h) => h.userId === userId && h.orgId === n.orgId)
    ? p.name
    : '同圈成员'
}
// 仅合办事务可以排除即将释放的名额。普通报名、候补及确认一律检查所有圈子。
function conflict(s, n, userId, released = []) {
  for (const m of s.merges || []) {
    if (m.state !== 'confirming' || m.newId === n.id) continue
    if (
      m.holds.some(
        (h) =>
          h.entry.userId === userId &&
          m.sources.some((x) => x.noticeId === h.noticeId && x.start < n.end && n.start < x.end)
      )
    )
      return true
  }
  return s.notices.some(
    (x) =>
      x.id !== n.id &&
      live(x) &&
      !released.includes(x.id) &&
      n.start < x.end &&
      x.start < n.end &&
      (x.ownerId === userId ||
        x.entries.some((e) => e.userId === userId && !e.waiting && !e.reconfirm))
  )
}
// 主办人查看日程时，关联的原场与新场只算一次。普通成员始终按实际名额判断。
function displayConflict(s, n, uid, host) {
  const related = host
    ? s.notices
        .filter(
          (x) =>
            x.ownerId === uid &&
            x.orgId === n.orgId &&
            ((n.mergedFrom || []).includes(x.id) || (x.mergedFrom || []).includes(n.id))
        )
        .map((x) => x.id)
    : []
  return conflict(s, n, uid, related)
}
function checkSlot(s, n, uid) {
  check(!conflict(s, n, uid), '这段时间已有其他活动，请先调整日程或退出冲突的活动')
}
// 只记正式名额释放，不把未招满的名额、候补顺延和临时转场当作新空缺。
function openVacancy(s, n, now) {
  if (!live(n) || n.provisional || now >= n.start) return
  if (!s.vacancies) s.vacancies = []
  s.vacancies.push({
    id: n.id + ':' + s.vacancies.length,
    orgId: n.orgId, noticeId: n.id, category: n.category, openedAt: now, filledAt: 0,
  })
}
function availableVacancy(s, n) {
  const held = new Set(n.entries.filter((e) => e.inviteUntil).map((e) => e.vacancyId))
  return (s.vacancies || []).find(
    (v) => v.orgId === n.orgId && v.noticeId === n.id && !v.filledAt && !held.has(v.id)
  )
}
function fillVacancy(s, n, now, invite) {
  // 旧存档中的候补邀请没有对应的空缺，不能据此补造成功记录。
  const v = invite
    ? (s.vacancies || []).find((x) => x.orgId === n.orgId && x.noticeId === n.id && x.id === invite.vacancyId)
    : availableVacancy(s, n)
  if (v && !v.filledAt) v.filledAt = now
  if (invite) delete invite.vacancyId
}
function exit(s, n, entry, now, reason, removalId) {
  if (!entry.waiting) openVacancy(s, n, now)
  if (!s.eventHistory) s.eventHistory = []
  s.eventHistory.push({
    id: n.id,
    orgId: n.orgId,
    userId: entry.userId,
    role: entry.role,
    at: now,
    reason,
    ...(removalId ? {
      removed: true, removalId, entry: { ...entry }, removedStart: n.start, removedEnd: n.end,
      removedVersion: n.version,
    } : {}),
  })
  n.entries = n.entries.filter((e) => e !== entry)
}
function notify(services, n, recipientId, text, inviteUntil) {
  const msg = {
    recipientId,
    targetId: 'event:' + n.id,
    title: '《' + n.title + '》' + text,
    kind: 'event',
  }
  if (inviteUntil) Object.assign(msg, { kind: 'invite', expiresAt: inviteUntil })
  services.notify(msg)
}
function gaps(n, rows) {
  return n.roles.map((r) => ({
    ...r,
    gap: Math.max(0, r.minimum - rows.filter((e) => e.role === r.name).length),
  }))
}
// 除了总名额，还需给其他必要岗位留够人数。本人换岗、接受邀请时先扣除原占位。
function roleFits(n, role, exclude) {
  const taken = n.entries.filter((e) => e !== exclude && reserved(e))
  if (taken.length >= n.capacity) return false
  const needed = gaps(n, taken).reduce((sum, r) =>
    sum + (r.name === role ? Math.max(0, r.gap - 1) : r.gap), 0)
  return needed <= n.capacity - taken.length - 1
}
// 在本机读写前后处理到期任务，使用同一队列，邀请期间占住名额，避免重复转正。
function advance(s, ctx) {
  if (!s.notices) return false
  let changed = false
  const { now } = ctx
  for (const n of s.notices.filter(live)) {
    if (n.provisional) continue
    const services = internal(s, ctx, n.orgId)
    const rule = ruleFor(s, n)
    let dirty = false
    for (const e of n.entries.slice()) {
      if (e.attendance) continue
      let reason = ''
      if (!active(s, n, e.userId) && now < n.start) reason = '成员权限已暂停'
      else if (e.waiting && e.inviteUntil && now >= e.inviteUntil) reason = '候补邀请已过期'
      else if (e.waiting && now >= n.start) reason = '未获正式名额'
      else if (
        !e.waiting &&
        !e.confirmedAt &&
        (now >= n.start || (rule.confirmRelease && now >= n.deadline))
      )
        reason = '未按时确认，名额已释放'
      if (!reason) continue
      exit(s, n, e, now, reason)
      notify(services, n, e.userId, reason)
      dirty = true
    }
    if (now < n.start && n.waitlist && !n.mergeLock) {
      const taken = n.entries.filter(reserved)
      const queue = n.entries.filter((e) => !reserved(e) && !conflict(s, n, e.userId) &&
        positions.eligible(s, n, e.userId, e.role))
      while (taken.length < n.capacity && queue.length) {
        // 优先补缺少的岗位，同等条件按报名先后邀请。
        const needed = gaps(n, taken)
          .filter((r) => r.gap)
          .map((r) => r.name)
        const i = queue.findIndex((e) => needed.includes(e.role))
        if (i < 0 && !roleFits(n, queue[0].role)) break
        const [e] = queue.splice(i < 0 ? 0 : i, 1)
        const vacancy = availableVacancy(s, n)
        if (vacancy) e.vacancyId = vacancy.id
        e.inviteUntil = Math.min(n.start, now + rule.inviteMinutes * 60000)
        notify(services, n, e.userId, '有空缺，请在有效期内接受候补邀请', e.inviteUntil)
        taken.push(e)
        dirty = true
      }
    }
    if (dirty) {
      n.version++
      changed = true
    }
  }
  return changed
}
function summary(ctx, n, full, location = locationFor(ctx, n)) {
  const { userId, now, state: s } = ctx
  const host = n.ownerId === userId
  const show = (text) => (host ? text : publicText(n, text))
  const me = n.entries.find((e) => e.userId === userId)
  const queue = n.entries.filter((e) => !reserved(e))
  const history = (s.eventHistory || []).filter((h) => h.orgId === n.orgId && h.id === n.id)
  const previous = history.filter((h) => h.userId === userId).pop()
  if (n.state === 'hidden' && !host && !me) {
    // 从历史入口返回的退出回执不能重新暴露已隐藏的通知正文或岗位。
    if (!full || !previous) return null
    return { id: n.id, hidden: true, withdrawn: true, entry: null, prior: show(previous.reason) }
  }
  const rule = ruleFor(s, n)
  const formal = n.entries.filter((e) => !e.waiting)
  const confirmed = formal.filter((e) => e.confirmedAt)
  const roles = gaps(n, confirmed)
  const ready = confirmed.length >= n.minimum && roles.every((r) => !r.gap)
  const before = live(n) && now < n.start
  const phase = cancelled(n)
    ? '已取消'
    : n.closedAt
      ? '已结案'
      : now >= n.end
        ? '待结案'
        : now >= n.start
          ? '进行中'
          : ready
            ? '可开展'
            : now >= n.deadline
              ? '未达标'
              : '招募中'
  const occupied = n.entries.filter(reserved).length
  const canJoin =
    before &&
    !n.mergeLock &&
    !host &&
    !me &&
    n.state === 'open' &&
    now < n.deadline &&
    (n.waitlist || occupied < n.capacity)
  const action =
    before && me
      ? me.inviteUntil
        ? 'accept'
        : !me.waiting && !me.confirmedAt
          ? 'confirm'
          : ''
      : ''
  const mine = host || !!me
  const invites = n.entries.filter((e) => e.inviteUntil).map((e) => e.inviteUntil)
  const confirmBy = n.provisional || rule.confirmRelease ? n.deadline : n.start
  const merge = n.mergeLock && (s.merges || []).find((m) => m.id === n.mergeLock && m.orgId === n.orgId)
  // 仅回传本人在这场的预留状态。原报名暂存期间不把它和新场互报为冲突。
  const transferReserved = !!(merge && merge.state === 'confirming' && !n.provisional &&
    (merge.holds || []).some((h) => h.noticeId === n.id && h.entry.userId === userId))
  const item = {
    id: n.id,
    orgId: n.orgId,
    hidden: n.state === 'hidden',
    title: show(n.title),
    version: n.version,
    ...location,
    area: n.area,
    category: n.category,
    start: n.start,
    end: n.end,
    deadline: n.deadline,
    minimum: n.minimum,
    capacity: n.capacity,
    host,
    mine,
    phase: mergePhase(n) || phase,
    ready,
    before,
    canJoin,
    action,
    confirmBy,
    archived: !!n.closedAt || cancelled(n),
    waitlist: n.waitlist,
    waitPosition: queue.indexOf(me) + 1,
    rolePosition: me ? queue.filter((e) => e.role === me.role).indexOf(me) + 1 : 0,
    full: occupied >= n.capacity,
    entry: me ? { ...publicEntry(me), role: show(me.role) } : null,
    owner: username(s, n, n.ownerId),
    prior: !me && !transferReserved && previous ? show(previous.reason) : '',
    conflict: before && !transferReserved && displayConflict(s, n, userId, host),
    transferReserved,
    mergeDeadline: merge ? merge.expiresAt : 0,
    provisional: !!n.provisional,
    mergeLock: n.mergeLock || '',
    count: formal.length,
    confirmed: confirmed.length,
    waiting: n.entries.length - formal.length,
    nextInvite: invites.length ? Math.min(...invites) : 0,
    needsAttention: !!action || (host && (phase === '待结案' || phase === '未达标')),
    canLeave: before && !!me,
    canViewNotice: n.state !== 'hidden' || mine,
  }
  if (!full) return item
  const pending = hasPending(s, n)
  const identify = (e) => ({ ...publicEntry(e), name: username(s, n, e.userId) })
  return {
    ...item,
    roles: roles.map((r) => ({
      ...r, name: show(r.name), skill: show(r.skill),
      waitingOnly: !roleFits(n, r.name, me),
      qualified: positions.qualified(n, userId, r.name),
    })),
    available: positions.available(s, n, userId),
    description: show(n.description),
    lastChange:
      n.lastChange && location.canSeePlace && (host || (me && me.reconfirm)) ? n.lastChange : null,
    ruleVersion: n.ruleVersion,
    inviteMinutes: rule.inviteMinutes,
    confirmRelease: rule.confirmRelease,
    pendingMakeup: host && pending,
    verifier: (rule.verifierIds || []).includes(userId),
    canDispute: history.some((h) => h.userId === userId && h.removed),
    canCheck: host && live(n) && now >= n.start,
    canFinish: host && !pending && live(n) && now >= n.end,
    canCancel:
      host && !pending && (!n.mergeLock || !!n.provisional) && live(n) && !confirmed.some((e) => e.attendance),
    canRemind: host && before && formal.length > confirmed.length,
    canChange:
      host && !pending && !n.mergeLock && live(n) && !confirmed.some((e) => e.attendance) && now < n.end,
    canRemove: host && before && !n.mergeLock,
    roster: host ? n.entries.map((e) => ({
      ...identify(e), pendingMakeup: hasPending(s, n, e.userId),
    })) : [],
    history: host ? history.map(identify).reverse() : [],
    verified: confirmed.filter((e) => e.attendance).length,
    present: confirmed.filter((e) => e.attendance === 'present').length,
    outcome: show(n.outcome || ''),
    closedAt: n.closedAt || 0,
  }
}
function handle(action, ctx) {
  const { state: s, payload: p, userId, orgId, now, services } = ctx
  const events = s.notices.filter((n) => n.orgId === orgId && n.kind === 'event' && visible(ctx, n))
  if (action === 'list') {
    return {
      orgName: s.orgs.find((o) => o.orgId === orgId).name,
      items: events.map((n) => summary(ctx, n, false)).filter(Boolean),
    }
  }
  const n = events.find((x) => x.id === p.id)
  if (!n) fail('NOT_FOUND')
  // 先从本圈存档查到真实发起人和报名人，再校验具体资源权限。
  const me = n.entries.find((e) => e.userId === userId)
  if (['confirm', 'accept', 'leave'].includes(action)) {
    if (
      !me &&
      action === 'accept' &&
      (s.eventHistory || []).some((h) => h.id === n.id && h.userId === userId)
    )
      fail('STALE', null, { hint: '候补邀请已失效，请查看最新名单' })
    services.access(
      action === 'accept' ? 'invite.reply' : 'event.' + action,
      me && { orgId, userId: me.userId }
    )
  } else if (action !== 'detail') {
    services.access(action === 'check' ? 'event.checkin' : 'event.' + action, {
      orgId,
      hostId: n.ownerId,
    })
  }
  const info = summary(ctx, n, true)
  if (!info) fail('NOT_FOUND')
  if (action === 'detail') return info
  if (p.version !== n.version) fail('STALE')
  if (n.mergeLock)
    check(
      ['leave', 'confirm', 'accept', 'remind'].includes(action) ||
        (n.provisional && action === 'cancel'),
      '正在确认转场，暂不可更改活动'
    )
  check(live(n), '活动已结束或取消')
  if (['change', 'cancel', 'finish'].includes(action))
    check(!hasPending(s, n), '请等待补签复核完成')
  const tell = (uid, text) => notify(services, n, uid, text)
  const tellAll = (text) => n.entries.forEach((e) => tell(e.userId, text))
  if (action === 'confirm' || action === 'accept') {
    check(info.action === action, '名额或邀请已失效，请刷新')
    positions.assertEligible(s, n, userId, me.role)
    if (action === 'accept') check(roleFits(n, me.role, me), '当前空缺需留给其他必要岗位')
    checkSlot(s, n, userId)
    if (action === 'accept') fillVacancy(s, n, now, me)
    me.waiting = false
    me.confirmedAt = now
    delete me.inviteUntil
    delete me.reconfirm
    tell(n.ownerId, username(s, n, userId) + (action === 'accept' ? ' 已接受补位' : ' 已确认参加'))
  } else if (action === 'leave') {
    check(info.canLeave, '当前无法退出')
    exit(
      s,
      n,
      me,
      now,
      me.inviteUntil ? '拒绝补位' : me.reconfirm ? '不同意变更，自愿退出' : '主动退出'
    )
    tell(n.ownerId, username(s, n, userId) + ' 已退出')
  } else {
    if (!info.host) fail('DENIED')
    const target = n.entries.find((e) => e.userId === p.userId)
    switch (action) {
      case 'remind':
        check(info.canRemind, '无人需要确认')
        check(!n.remindedAt || now - n.remindedAt >= 60000, '刚刚已提醒，请稍后再试')
        n.entries
          .filter((e) => !e.waiting && !e.confirmedAt)
          .forEach((e) => tell(e.userId, '请及时确认是否参加'))
        n.remindedAt = now
        break
      case 'remove':
        check(info.canRemove && target, '当前不能移除此成员')
        check(
          typeof p.reason === 'string' && p.reason.trim() && p.reason.length <= 100,
          '请填写移除原因，最多 100 字'
        )
        exit(s, n, target, now, '发起人移除 · ' + p.reason.trim(), ctx.id())
        tell(target.userId, '报名已移除 · ' + p.reason.trim())
        break
      case 'change': {
        check(info.canChange, '已核验或已结束的活动无法调整')
        const { start, end, deadline, place } = p
        check(
          [start, end, deadline].every(Number.isSafeInteger) &&
            deadline > now &&
            deadline <= start &&
            start < end &&
            end <= 8640000000000000,
          '请检查报名截止、开始和结束时间'
        )
        check(
          typeof place === 'string' && place.trim() && place.length <= 60,
          '请填写地点，最多 60 字'
        )
        const venue = readVenue(p.venue, place.trim(), n)
        const changed =
          start !== n.start ||
          end !== n.end ||
          place.trim() !== n.place ||
          venue !== (n.venue || '')
        check(changed || deadline !== n.deadline, '安排没有变化')
        if (n.minMinutes) check(end - start >= n.minMinutes * 60000, '新时段短于合办要求的最短时长')
        if (start !== n.start || end !== n.end) checkSlot(s, { ...n, start, end }, userId)
        else check(!displayConflict(s, n, userId, true), '主办人有其他时间冲突，请先调整日程')
        if (changed) {
          rememberPlace(n, place.trim())
          n.lastChange = { start: n.start, end: n.end, place: n.place, at: now }
          for (const e of n.entries) {
            if (!e.waiting) {
              delete e.confirmedAt
              e.reconfirm = true
            }
            delete e.inviteUntil
            delete e.vacancyId
          }
        }
        Object.assign(n, { start, end, deadline, venue, place: place.trim() })
        delete n.remindedAt
        tellAll(changed ? '时间或地点有变，正式成员请重新确认' : '报名截止时间已调整')
        break
      }
      case 'cancel':
        check(info.canCancel, '已有核验记录，不能取消活动')
        cancel(n, now)
        tellAll('活动已取消，无需到场')
        break
      case 'check':
        check(!hasPending(s, n, p.userId) && !(target && target.makeupApproved), '该成员的补签正在复核或已通过')
        check(
          info.canCheck && target && target.confirmedAt && !target.waiting,
          '只能在开始后核验已确认的成员'
        )
        check(['present', 'absent'].includes(p.attendance), '请选择到场情况')
        target.attendance = p.attendance
        target.checkedAt = now
        target.checkedBy = userId
        tell(
          target.userId,
          p.attendance === 'present' ? '已核验到场' : '已记录未到场，如有误请联系发起人'
        )
        break
      case 'finish': {
        check(info.canFinish, '活动结束后才能结案')
        check(
          info.confirmed > 0 && info.verified === info.confirmed,
          '请先逐一核验到场情况；无人确认时请取消活动'
        )
        check(
          typeof p.outcome === 'string' && p.outcome.trim() && p.outcome.length <= 120,
          '请填写活动结果，最多 120 字'
        )
        n.closedAt = now
        n.outcome = p.outcome.trim()
        if (!s.fulfillments) s.fulfillments = []
        const record = { orgId, eventId: n.id, category: n.category, title: n.title, closedAt: now }
        s.fulfillments.push({ ...record, userId, role: 'host', result: 'closed' })
        for (const e of n.entries.filter((e) => e.confirmedAt)) {
          s.fulfillments.push({ ...record, userId: e.userId, role: 'member', result: e.attendance })
        }
        tellAll('已结案，请查看活动结果')
        break
      }
    }
  }
  n.version++
  return { id: n.id }
}

const extensions = {}
for (const [action, fields] of Object.entries({
  list: '',
  detail: 'id',
  confirm: 'id version',
  accept: 'id version',
  leave: 'id version',
  remind: 'id version',
  remove: 'id version userId reason',
  change: 'id version start end deadline place venue',
  check: 'id version userId attendance',
  finish: 'id version outcome',
  cancel: 'id version',
})) {
  extensions['event.' + action] = {
    fields,
    member: ['list', 'detail'].includes(action),
    write: !['list', 'detail'].includes(action),
    handle: (ctx) => handle(action, ctx),
  }
}
module.exports = {
  extensions, advance, reserved, checkSlot, exit, live, mergePhase, summary, conflict, cancel,
  openVacancy, fillVacancy, visible, publicEntry, roleFits,
}
