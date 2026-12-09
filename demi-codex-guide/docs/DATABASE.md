# PGDoc 数据库规范

## 1. 已约定的集合
以下是现有 12 个集合的约定名称，真实结构与数据以项目和云环境为准，不凭本文覆盖。
| 集合 | 用途 | 客户端访问策略 |
|---|---|---|
| wholesale_goods | 商品、SKU、公开价格 | 公开安全字段/上架商品只读 |
| wholesale_settings | 轮播、客服、公开配置 | 仅公开配置只读 |
| wholesale_categories | 商品分类 | 公开只读 |
| wholesale_activities | 营销活动 | 公开可展示数据只读 |
| wholesale_promotions | 促销商品 | 公开可展示数据只读 |
| wholesale_comments | 商品评价 | 已公开评价只读，写入服务端 |
| wholesale_cart | 购物车 | 本人允许字段读写 |
| wholesale_addresses | 收货地址 | 本人允许字段读写 |
| wholesale_profiles | 用户信息 | 本人基础信息读/有限写，角色等字段禁止 |
| wholesale_orders | 订单及商品快照 | 本人安全字段只读，服务端写 |
| wholesale_coupons | 优惠券 | 本人只读，服务端写 |
| wholesale_rights | 售后 | 本人安全字段只读，服务端写 |

拟新增（按业务进度，不一次性创建）：
| 集合 | 用途 |
|---|---|
| wholesale_goods_cost | 进货成本/受保护成本快照 |
| wholesale_inventory | 库存及锁定库存 |
| wholesale_inventory_log | 库存流水 |
| wholesale_payment_records | 收款流水 |
| wholesale_customer_prices | 客户专属价格 |
| wholesale_order_logs | 操作及改价日志 |
| wholesale_admins | 管理员授权 |
| wholesale_suppliers | 供应商 |
| wholesale_purchase_orders | 采购记录 |
| wholesale_schema_migrations | 数据库迁移执行记录（脚本设计建议） |

## 2. 权限安全
公开商品及配置应可读、普通用户不可写，否则批量导入且没有 _openid 的公开记录可能查询为空。私人数据要求真实服务端身份归属；不能信任客户端传入的 _openid，不能允许修改归属、角色、订单金额等受保护字段。对不支持字段级限制的场景使用云函数或分离公开/私有集合。成本、管理员信息、库存流水、内部备注默认禁止客户端直接访问。服务端 SDK 可能绕过客户端安全规则，所以云函数自身必须鉴权。

## 3. 本地 Node.js 数据库管理（目标实现）
```text
项目根目录/
  package.json
  database/
    init.js
    migrate.js
    collections.json
    permissions.json
    indexes.json
    migrations/
    data/                 # 初始化 JSON Lines
    README.md
  .env.example            # 仅变量名称，无密钥
  .gitignore
```
建议在根 package.json 合并 npm scripts，保留现有依赖、构建配置及模块类型：
```json
{"scripts":{"db:init":"node database/init.js","db:create":"node database/init.js --create","db:seed":"node database/init.js --seed","db:check":"node database/init.js --check","db:migrate":"node database/migrate.js"}}
```
这些命令是待实现约定，不是官方自带命令。先确认新版 PGDoc 官方建集合、数据导入、权限、索引 API 和认证方式；如某能力缺失，记录明确的控制台步骤，不能声称自动完成。避免照搬旧 Mongo/旧数据模型接口。

### 执行约定
- 默认预览（dry-run），实际变更通过显式 `--apply`；执行前打印目标环境与操作范围。正式环境需要额外明确授权。
- `db:init` 创建缺失集合、必要基础配置；开发 seed 单独显式启用。`db:create` 只建集合；`db:seed` 只导入允许的种子；`db:check` 只读核查；`db:migrate` 执行未应用的增量迁移。
- 已存在集合跳过，已存在 ID 默认跳过，不覆盖实际业务记录。权限差异先报告，不自动放宽；索引变更需核对支持情况。
- 迁移使用固定版本号、执行记录及校验摘要；失败停止并报告，重试应安全；危险迁移先备份、人工确认。
- JSON Lines 每行一个对象、UTF-8、无外层数组；校验 JSON、主键重复、关联和字段类型。保留原始 Mock 快照，动态生成按默认/实际调用范围，不因 pop() 忽略数据。冲突样例另存，不混入主导入。
- 测试数据不得冒充真实订单或客户；Mock 用户标识不可用于生产。生产环境不得导入模拟销量、评价、订单或优惠券。
- 密钥和本地环境文件不进 Git，不打印秘密。优先使用最小权限凭据；注意数据库管理脚本不能打包进小程序发布包。

## 4. 使用方式（脚本实现之后）
```bash
cd /你的项目路径
npm install
npm run db:check
npm run db:create
npm run db:create -- --apply
npm run db:migrate
```
实际执行 `--apply` 前核对预览结果。开发环境和正式环境分开配置；不要在当前正式云环境做破坏性验证。
