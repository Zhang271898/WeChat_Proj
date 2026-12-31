// 圈子样例和默认规则。云端管理员由环境变量指定，演示用户仅在本机创建。
const circles = [
  ['org01', '青禾校园', 'school', '东区', 'east'],
  ['org02', '湖畔社区', 'community', '邻里中心', 'lakeside'],
  ['org03', '南山村', 'village', '村民广场', 'south'],
]
function createState(adminId, now) {
  const s = {
    orgs: [],
    members: [],
    rules: [],
    messages: [],
    preferences: [],
    previews: [],
    grants: [],
    files: [],
    requests: [],
    outbox: [],
    attempts: [],
    hidden: [],
    profiles: [],
  }
  for (const [orgId, name, type, area, areaId] of circles) {
    s.orgs.push({
      orgId,
      name,
      type,
      methods: ['invite', 'review'],
      areas: [{ areaId, name: area }],
      categories: ['volunteer', 'study', 'life'],
      discoverable: true,
    })
    if (adminId)
      s.members.push({
        memberId: 'admin-' + orgId,
        orgId,
        userId: adminId,
        role: 'admin',
        status: 'active',
        version: 1,
        createdAt: now,
      })
    s.rules.push({
      orgId,
      ruleVersion: 1,
      effectiveAt: now,
      name: '日常协作规则',
      checkinMode: 'host',
      confirmRelease: true,
      inviteMinutes: 15,
      reviewerIds: adminId ? [adminId] : [],
      allowMerge: false,
    })
  }
  return s
}
module.exports = { createState }
