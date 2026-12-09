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

## 商品付款配置

在现有 `wholesale_goods` 文档上使用可选字段 `paymentMethod`。`offline` 表示交货后线下付款，`wechat` 表示微信支付。历史商品缺少该字段时按 `offline` 处理，无需批量回填。商家后台通过管理云函数维护该字段，客户可读取商品付款方式。真实微信支付接通前，只允许把下架商品保存为 `wechat`。

订单创建由 `wholesale_order` 写入现有 `wholesale_orders`。订单保存付款方式、付款状态、已付和待付金额，以及商品与地址快照。商品 SKU 的现有库存字段表示可售量，`lockedStockQuantity` 记录已被订单锁定的数量。下单时在同一事务中减少可售量、增加锁定量并写入订单。订单集合客户端权限为 ADMINONLY，客户通过云函数查询本人订单。

从购物车发起的订单，在建单事务中按本次实际购买的 SPU、SKU 和数量扣减本人购物车。直接购买不处理购物车。订单提交失败会回滚购物车变更，重复提交返回原订单，不重复扣减。

## 全站设置与商家后台

`wholesale_settings` 用于公开的全站设置。每个配置项独立一条记录。新记录使用稳定的 `key` 标识业务用途，配置内容放在 `value`。例如首页配置可以用这个结构。

```json
{
  "key": "home",
  "value": {
    "swiper": [],
    "tabList": [{ "key": 1, "text": "夏日防晒", "includeUnassigned": true }],
    "activityImg": ""
  }
}
```

现有读取逻辑可按 `_id` 或 `key` 找到记录，旧记录缺少 `value` 时也会读取顶层字段。后台首次保存前须查找这两种标识，原地更新已有记录。发现同一个逻辑键对应多条记录时，明确提示冲突并停止写入。旧记录转成 `value` 时，应保留原有配置及后台无法识别的字段。新配置项首次写入应避免重复创建，可先确认可用的唯一约束或使用确定的文档 ID。

| 配置键 | `value` 的数据结构 | 后台页面及对接状态 |
| --- | --- | --- |
| `home` | `swiper` 图片地址数组、`tabList` 栏目数组，兼容保留 `activityImg` | 首页设置。真实模式小程序读取轮播、活动图和栏目，保存时保留未编辑字段 |
| `searchPopular` | 关键词字符串数组，兼容旧结构 `{ popularWords: [...] }` | 热门搜索。后台可维护关键词和展示顺序 |
| `customerService` | `servicePhone`、`serviceTimeDuration` 字符串 | 客服设置。个人中心和订单详情的真实模式读取该记录的号码，Mock 模式沿用本地客服配置。旧服务仍兼容 `telphone` 和 `businessTime` |
| `rightsReasons` | 按售后场景分组的字典，值为原因列表，可用 `default` 作为默认列表 | 售后原因。组 1 为已收货，组 2 为未收货，支持通用组 `default`。原因采用 `{id, desc}` |
| `deliveryCompanies` | `{ code, name }` 对象数组 | 退货物流公司。公司代码用于关联，应保持稳定 |
| `payment_config` | 支付总开关及定金规则，字段见 [支付与收款](BUSINESS.md#3-支付与收款) | 后台可保存定金比例和金额草稿。服务端固定线下付款开启、微信付款与定金关闭。单个商品的付款方式维护在商品管理 |

`businessTime`、`refundReasons`、`returnReasons` 是历史读取来源。优先读取 `customerService` 和 `rightsReasons`，缺少相应配置时分别读取旧客服配置及旧原因列表。后台保存统一写当前业务键，保留历史记录。新增的 `rightsReasons`、`deliveryCompanies` 或 `payment_config` 在管理员首次保存时才创建，`_id` 固定为业务键。并发首次保存由文档 ID 防重；编辑现有记录时比对原始版本。

### 后台开发规则

- 按配置项做编辑表单，例如「首页设置」「热门搜索」「客服设置」。表单只提交当前页面允许修改的字段，每个配置项采用固定字段、类型和验证规则。
- 小程序读取公开配置沿用 PGDoc。后台通过已认证且校验管理员角色的云函数保存。服务端校验配置键白名单、字段结构和取值，并保存时合并同一记录里的未编辑字段。检测到并发修改时提示刷新重试，避免把其他页面刚保存的设置覆盖。
- 公开集合只存可公开展示的信息，普通用户只能读取。商户密钥、访问令牌、客户隐私、内部备注和管理员授权放在各自受保护的存储。后台功能上线前，验证普通用户无法通过直连或管理云函数写入。
- 首页栏目与商品分类分别管理。现阶段首页栏目保存在 `home.value.tabList`，商品归属在 `wholesale_goods.homeTabKey`，长期商品分类树在 `wholesale_categories`。避免把商品、订单或分类树整份塞进设置记录。
- 栏目的 `key` 是商品关联标识，应唯一且稳定。改名或排序只改显示内容，保留原有键及类型。删除或替换栏目之前，应先检查引用该键的商品并处理归属。若以后需要独立维护栏目状态、排序或多栏目关系，再按任务授权设计 `wholesale_home_tabs` 等集合，迁移时保留已有键并同步读取逻辑。

### 后台交付验收

验证后台保存后相应小程序页面读到新值，修改单个配置不会覆盖同一记录的其他字段，旧结构仍可读取，重复提交不会创建第二条配置，并发修改会被提示。应分别用普通用户和管理员验证权限。客服号码能否随后台更新及支付总开关是否真正生效，要各自按对应前后端入口验证。

## 首页商品栏目

`wholesale_settings` 中 `home` 记录的 `value.tabList` 定义首页栏目名称与键，例如 `{"text":"夏日防晒","key":1}`。`wholesale_goods.homeTabKey` 为可选字段，对应栏目 `key`。历史商品的字段缺失、为空或为 null 时，归入「夏日防晒」。因此当前商品可直接展示在该栏目，无需批量回填。需要调整时，可给商品写入目标栏目键，或在栏目配置中使用 `includeUnassigned` 指定是否显示未分组商品。若配置了 `allProducts: true`，该栏目展示所有可售商品。商品分类页仍使用原来的分类字段。

## 商品分类

`wholesale_categories` 支持现有的 `key: "tree"` 文档，其 `items` 为嵌套分类树，也支持每个一级分类一条文档。各节点建议设置全局唯一、稳定的 `categoryId`，商品的 `wholesale_goods.categoryId` 填对应节点 ID。历史上唯一的 `groupId` 仍可用于关联。旧树的重复编号以节点位置生成临时导航键，正式分配商品前应给相应节点配置独立且稳定的 ID。

缺少分类值、分类值为 null 或空字符串的在售商品可从「未分类商品」进入浏览。该入口通过现有商品集合查询生成。

2026-12-08 已在当前环境执行现有商品归类。通过 `npm run db:classify-existing` 预览，确认后加 `-- --apply` 写入，运行时提供 `WHOLESALE_DATABASE_ENV_ID` 和服务端凭证。脚本使用与订单云函数相同版本的 Node SDK，按现有商品完整标题匹配，并只补写空分类。此批已回读 27 件记录，包括短袖 4 件、餐具 6 件、连衣裙 3 件、卫衣 3 件、午休毯 5 件、电视盒子 3 件、耳机 3 件。

同款商品可通过 `wholesale_goods.categoryIds` 补充可展示的分类 ID。2026-12-08 使用 `npm run db:merge-apparel` 完成服饰归并。原有女装、男装栏目各展示短袖和卫衣，女装还展示连衣裙。男女两边的短袖、卫衣引用相同商品记录及库存。

## 商家后台登录授权

后台使用 CloudBase Web 用户名密码登录。管理云函数通过 SDK 当前调用上下文获得身份，每次请求检查受保护的 `wholesale_admins`。授权记录契约为 `uid`（CloudBase 用户 UID）、`role: "admin"`、`enabled: true`。同一 UID 必须只有一条授权记录，缺失、停用或重复均拒绝。部署前核对现存字段及集合权限，管理员凭据由 CloudBase 身份认证维护。运营端仅通过鉴权云函数读取订单和必要履约字段。

商家商品管理复用 `wholesale_goods`。商品编号兼容 `_id` 和 `spuId`。上下架读取沿用小程序约定，`0`、`"0"` 和 `false` 为下架，保存写数字 `0` 或 `1`。主分类保存到 `categoryId`，保留 `categoryIds` 的已有补充关系；首页栏目保留键的原始类型。修改已有 SKU 售价时，优先更新 `priceInfo` 里 `priceType=1` 的价格，否则使用 `price`。同一事务重新计算商品最低和最高售价，保留库存、规格、成本及其他字段。金额仍为整数分。

后台维护 `wholesale_categories` 的 `tree.items`，支持新增一级和子分类、编辑名称和 `thumbnail` 图片地址，以及删除无子分类且未被商品引用的分类。新增节点使用稳定的 `categoryId`。后台展示时折叠模板遗留的同名分组，原有分类层级和商品关联无需迁移。店铺设置支持更新 `home`、`searchPopular`、`customerService` 的现有记录，沿用 `_id` 或 `key` 查找，拒绝重复项。首页栏目编辑支持改名和排序，保留栏目键、其他字段和商品关联。此批无需新集合或迁移。

## 商品和订单归档

商品新增为单 SKU、线下付款、默认下架。商品删除将 `isPutOnSale` 设为 0 并标记 `archivedByMerchant: true`。已完成或已取消的订单可以通过同一标记移出商家列表。两种归档都保留原始记录，历史文档缺少标记时照常显示，无需回填。

商家确认接单时记录 `merchantConfirmedAt`，兼容现有状态码 10，并将显示名称从「待商家确认」更新为「待发货」。确认与归档通过管理云函数事务写入，不改动货款和库存。

### 线下收款登记

计划使用受保护的 `wholesale_payment_records` 集合。客户端不直接读写，管理员通过 `orders.receiveOffline` 登记。上线前先核对集合与权限，再在管理云函数设置 `WHOLESALE_OFFLINE_RECEIPTS=true`。未启用时接口拒绝登记。流水记录订单号、幂等请求编号、金额（整数分）、方式、备注、操作者及时间。仅允许给已交货的线下订单登记，可部分付款。流水与订单已付、待付及付款状态在同一事务更新，收齐后订单进入交易完成。零金额订单在交货时完成，不生成收款流水。上线前须验证同一请求重复提交、并发提交、事务回滚及普通账号访问限制。

发货物流公司新写入 `logisticsVO.logisticsCompanyName`。小程序和后台兼容读取历史 `logisticsCompany`。


### 客户取消与商家自送

沿用 `wholesale_orders`。未确认、未收款的新版线下订单可由客户本人直接取消，订单事务内释放库存。已确认但未出配送的订单写入 `cancelRequest`，含 `status`、`reason`、`requestedAt`，审核后追加 `reviewedAt` 及可选 `reviewReason`。待审核时禁止配货和开始送货；批准取消同事务释放库存。审核比对申请时间，避免旧申请页面审批新申请。商家完成配货后可点击「开始送货」，写状态码 40 及「送货中」，不需要物流公司或运单号。历史物流字段继续可读。

首页配置 `home.value.defaultTabKey` 指定小程序冷启动时选中的栏目，类型与 `tabList[].key` 一致。仅接受已有栏目键；可清空为 `null` 恢复旧规则（优先夏日防晒，否则第一个栏目）。改名与排序保持键和默认归属。下拉刷新时优先保留用户已选栏目。无需新增集合或回填旧文档。

### 商品搜索别名

`wholesale_goods.searchAliases` 是可选的公开搜索字段，存为按换行分隔的文本。商家通过商品详情编辑，每行一个别名，最多 20 个，每个最多 40 字。服务端去掉首尾空格和重复项。小程序直读数据库搜索，每个查询词可匹配商品名或任一搜索别名，多词仍需同时匹配。旧商品无需回填；未配置别名时继续按商品名搜索。此字段不放内部备注或隐私数据，无需新增集合。
