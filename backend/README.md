# 德米批发商家后台

前端使用 Vue 3、Vite 和 Element Plus，使用 CloudBase 用户名密码登录，管理入口包括订单查询、商品详情编辑、分类改名以及首页、热门搜索和客服设置。侧边栏可以在当前浏览器改名、排序及隐藏。订单查询支持订单号、状态和北京时间日期范围。现有小程序订单云函数继续处理客户侧请求。

## 本地开发

在这个目录执行 `npm ci`，复制 `.env.example` 为 `.env.local`，填写生产环境 `content-caterpillar-d0bmec1b4989` 对应的 `VITE_CLOUDBASE_ENV` 和 **Publishable Key**。执行 `npm run dev` 启动开发服务，执行 `npm run build` 将站点构建至 `dist/`。浏览器配置只使用 Publishable Key，云端服务凭证留在云函数环境里。当前环境及发布状态见 [环境说明](../docs/ENVIRONMENTS.md)。

## CloudBase 接入

1. 在身份认证中创建商家账号，并获取该用户的 CloudBase UID。目标环境已只读确认启用用户名密码登录、关闭匿名登录。
2. 确认复用的 `wholesale_admins` 集合仅管理服务可读写。按该集合实际记录结构核对后，由获授权的运维人员录入一条 `{ "uid": "CloudBase 用户 UID", "role": "admin", "enabled": true }`。可保留已有字段，同一个 UID 应只关联一条授权记录。撤销权限时将 `enabled` 设为 `false`。
3. 将 `cloudfunctions/wholesale_admin` 部署为同环境的普通事件云函数，入口 `index.main`。运行时及配置沿用 `wholesale_order` 已验证的 Node.js 环境。启用云函数 API Key 配置以提供 `CLOUDBASE_APIKEY`，并核实 `TCB_ENV` 是目标环境。确认订单集合仍禁止客户直连，并配置管理站点域名（本地联调时同时核对本地域名设置）。
4. 联调时分别测试管理员、普通账号、匿名或未登录请求、撤销授权后的请求。确认管理员只能通过受控接口读取订单，普通账号既无法使用管理接口，也无法直连读取订单或写入授权。最后将 `dist/` 发布到 CloudBase 静态站点。

管理云函数包括 `session`、订单只读查询以及 `goods.*`、`categories.*`、`settings.*` 的编辑接口。详情见项目架构文档。订单 50 为已完成，80 为已取消，沿用当前模板状态。旧订单日期兼容毫秒时间戳的数字和字符串格式。若同一环境混用两种存储类型，列表排序沿用 PGDoc 的字段排序规则。
