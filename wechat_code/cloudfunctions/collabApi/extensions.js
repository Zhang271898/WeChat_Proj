// 团队接口注册表。B/C/D 的模块完工后，在这里合并各自的 action 定义。
// 每项声明 {fields: '允许的参数名，以空格分隔', write, member, admin, handle}。
// handle 接收 {state, userId, orgId, payload, now, id, services}。
// 涉及资源时必须读取服务端记录，核对所属圈和操作者，禁止直接信任页面传来的角色。
module.exports = {}
