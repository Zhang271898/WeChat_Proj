// 接口编号对应《聚力同圈》A01 至 A15。write 为写入，需要 requestId。
const spec = {
  'session.open': { global: true },
  'org.list': { global: true, fields: 'keyword type cursor limit' },
  'org.detail': {},
  'org.apply': { write: true, fields: 'method inviteCode statement fileIds' },
  'org.members': { admin: true, fields: 'status keyword cursor limit' },
  'org.decide': { admin: true, write: true, fields: 'memberId version decision reason' },
  'inbox.list': { fields: 'kind unreadOnly cursor limit' },
  'inbox.read': { write: true, fields: 'messageId' },
  'inbox.preference': { write: true, fields: 'kind enabled' },
  'rule.get': { member: true, fields: 'ruleVersion' },
  'rule.preview': { admin: true, write: true, fields: 'draft version' },
  'rule.activate': { admin: true, write: true, fields: 'version previewId restoreVersion' },
  'grant.list': { member: true, fields: 'cursor limit' },
  'grant.change': { member: true, write: true, fields: 'agentId decision expiresAt grantId' },
  'file.prepare': { write: true, fields: 'purpose mime bytes' },
  'file.complete': { write: true, fields: 'fileId storageId' },
  'file.view': { fields: 'fileId' },
}
module.exports = { spec }
