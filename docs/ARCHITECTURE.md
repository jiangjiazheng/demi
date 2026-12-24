# 技术架构与请求分流

## 1. 整体结构
```text
微信小程序（原生 + TDesign）
  ├─ 本地计算：购物车预估、单位换算
  ├─ services：保留 Mock 分支与统一数据契约
  │    ├─ PGDoc 直连：公开查询、本人允许操作的数据
  │    └─ 普通云函数：可信业务逻辑、权限控制
  └─ 云存储：商品图片
商家管理端（Vue 3 + Vite + Element Plus）
  └─ 云函数/经认证的管理接口
本地 Node.js database/ → 管理 API → PGDoc 集合、权限、索引、迁移
```

## 2. 逐项分流
| 模块 | 不用云函数 | 必须服务端处理（本项目采用云函数） |
|---|---|---|
| 首页 | 轮播、热卖、新品、公开配置查询 | 商家修改配置 |
| 商品 | 上架商品列表、详情、分类、规格、搜索、公开价格 | 管理员增删改、价格维护、客户专属价 |
| 购物车 | 本人 CRUD，前端预估金额 | 下单时重新校验商品、数量、价格 |
| 地址 | 本人 CRUD | 订单创建时校验地址归属并保存快照 |
| 用户 | 本人允许修改的昵称等基础资料 | 角色、客户等级、管理员权限、专属价格变更 |
| 订单 | 本人列表/详情只读（无内部敏感字段） | 创建、取消、确认、改价、配货、配送、交货、完成 |
| 库存 | 按需展示公开可售状态 | 锁定、释放、扣减、入库、盘点、调整 |
| 收款 | 本人允许查看的应收/已收/待收 | 商家确认线下收款、退款、支付回调、定金 |
| 营销 | 活动/促销/公开评价查询，本人优惠券查询 | 优惠券领取/核销、评价发布与审核、活动维护 |
| 售后 | 本人售后信息查询（权限可控时） | 申请、审批、退货退款 |
| 财务 | 无客户直连入口 | 成本、利润、应收、销售统计 |

直接访问失败或无法实现精确权限时，采用云函数，而不是放宽权限。直连订单只读规则要区别于购物车/地址本人读写规则。公开商品应限制只返回允许公开的上架商品和字段；如安全规则无法实现，拆分公开展示集合或使用服务端读取。

## 3. 云函数划分
订单列表、详情、状态计数、线下下单和隐藏订单通过 `wholesale_order`。取消、修改地址、确认收货和补开发票当前返回未开放错误。部署配置见 [云开发接入](../CLOUD-DEVELOPMENT.md)。

第一阶段建议三个云函数；现有项目若已有合理命名可沿用，不重复搭建。
| 云函数 | action 示例 | 职责 |
|---|---|---|
| wholesale_order | create, cancel, pricing.quote 等 | 订单状态机、本人 SKU 报价、客户授权码签发、最终价格、订单相关库存协调 |
| wholesale_payment | offlineReceive, depositPay（预留） | 线下收款确认、将来定金支付；未实现返回明确不可用 |
| wholesale_admin | goods.save, goods.remove, settings.update, inventory.adjust | 管理员认证及商品、配置、库存操作 |

后期按复杂度拆分 `wholesale_inventory`、`wholesale_marketing`、`wholesale_statistics`，不为每个接口创建单独云函数。订单内部库存操作应封装为内部 service，不暴露给普通客户直接调用。模块拆分不应破坏订单和库存的一致性。

```text
cloudfunctions/wholesale_order/
  index.js             # 白名单 action 分发、入口认证
  controller/          # 入参校验及返回契约
  service/             # 价格、订单状态、库存协调
  dao/                 # PGDoc 数据访问
  utils/               # 金额、错误、幂等辅助
  package.json         # 确认兼容的 SDK 版本
```

示例前端调用（目标接口，尚需实现）：
```js
const res = await wx.cloud.callFunction({
  name: 'wholesale_order',
  data: { action: 'create', requestId, items: [{ skuId, quantity: 5, unit: '件' }], addressId }
});
```
返回结果优先兼容现有 services 契约；新接口可约定 `{code, message, data}`，不要同时存在多套无意义封装。不得依赖客户端提交金额。白名单分发、身份认证、管理员授权、入参校验、状态校验应在服务端执行。

## 4. 成本控制
公开查询直连不是零成本，数据库调用、流量和云函数均按实际套餐规则计量。购物车每次刷新批量读取本人当时有效的价格档，在本地按勾选和数量预估。报价失败保留商品行，并阻止报价不可用的已选商品进入结算。结算重新取价，最终提交由服务端可信计价；分页默认建议 20 条，使用缓存及图片懒加载。不要为省资源点牺牲权限和交易一致性。避免无必要预置并发、轮询及定时任务。

订单云函数新增 `hide`，依据微信身份和模板状态（50 已完成、80 已取消）更新本人订单的 `hiddenByUser`。缺少该字段的历史订单按可见处理。

`wholesale_order` 新增 `create`、`list` 和 `detail`。前端直连读取商品付款方式作为预览，云函数从数据库重新读取商品配置、售价、库存和地址归属。相同用户和提交编号生成同一内部订单文档键，事务内再次检查重复提交。新订单的公开编号由北京时间日流水分配，命中重试时返回已保存的公开编号。订单详情、列表、个人中心角标及售后相关订单查询通过本人权限的云函数读取。

`create` 的 `PRICE_CHANGED` 是请求成功送达后的业务拒绝，沿用订单请求适配器透传的 `success: true` 响应，`data` 为空对象。只有 `code: 'Success'` 且带订单编号时才表示创建成功或命中已创建订单。价格校验在事务内的幂等检查之后、任何写入之前执行。

## 商家后台第一阶段

`backend/` 使用 CloudBase Web SDK 获取账号密码会话，调用 `wholesale_admin` 普通云函数。云函数通过 CloudBase Node SDK 获取可信调用身份并逐请求校验授权。当前开放 `session`、`orders.list`、`orders.detail`，返回 `{ code, message?, data? }`。订单列表不返回联系方式，请求详情时按字段白名单返回必要履约信息。小程序客户侧订单仍使用 `wholesale_order`。

管理云函数在管理员校验后处理以下功能：

| 模块 | 接口 | 行为 |
|---|---|---|
| 商品管理 | `goods.list`、`goods.detail`、`goods.create`、`goods.save`、`goods.remove`、`goods.removeBatch`、`goods.presignUpload` | 分页查询、一次创建含 1 至 5 个 SKU 的商品、编辑详情、下架并批量归档商品、签发火山云 TOS V4 预签名直传 URL |
| 订单管理 | `orders.list`、`orders.detail`、`orders.confirm`、`orders.remove` | 查询、确认接单、归档已完成或已取消订单 |
| 商品分类 | `categories.list`、`categories.create`、`categories.save`、`categories.delete` | 读取分类树，新增分类、编辑名称和图片地址、删除无子项且未被商品引用的分类 |
| 客户管理 | `pricing.roles.list`、`pricing.roles.save`、`customers.pricing.get`、`customers.pricing.save`、`customers.pricing.list`、`customers.directory.list` | 维护客户定价角色，汇总资料/地址/订单客户列表并按哈希客户键分配角色与备注（不暴露明文 `_openid`），兼容授权码与订单号兜底 |
| 店铺设置 | `settings.get`、`settings.save` | 按业务键维护首页（含栏目增删改与重排）、热门搜索、客服、售后原因、退货物流和支付草稿，保留记录的其他字段 |

编辑接口在事务中比对版本，检测到并发变更时提示重新读取。后台侧边栏的名称、顺序和显示状态为当前浏览器偏好；所有云接口仍独立校验管理员权限。

`goods.create` 接受商品名称 `title`、可选主图 `primaryImage` 和 1 至 5 条 `skus`（`name`、整数分 `price`、整数库存 `stock`）。规格名称去掉首尾空白后须为 1 至 80 个字符且互异。旧请求可省略 `skus`，继续在顶层传入 `price`、`stock` 创建无规格名称的单 SKU 商品。

管理会话返回 `data.features`。旧函数可能返回 `data: null`，此时网页仍可查询订单和商品，暂停尚未部署的详情编辑、商品分类和店铺设置入口，并显示更新提示。

商家后台登录后只加载当前模块。商品管理、商品分类和店铺设置首次打开时读取数据，同一登录会话内切回页面时保留结果和表单，退出登录后清除。管理员可用查询或重新加载获取最新数据。分类和店铺设置编辑前仍通过管理云函数读取版本，避免覆盖其他管理员的修改。

商家后台浏览分类时优先直读公开分类树。编辑请求携带读取时的分类树摘要，由云函数比对当前数据后写入；直读不可用时通过已有管理接口读取。店铺设置保存返回更新后的表单及版本，新版后台直接应用结果，旧版云函数仍兼容保存后重新读取。

后台的首页、热门搜索、客服和退货物流配置表单优先直读公开 `wholesale_settings`，兼容按 `_id` 或 `key` 匹配。读取结果缺失、冲突、权限不足或浏览器无法计算版本摘要时，走现有管理接口。保存仍由管理云函数验证配置版本及字段。订单隐私、完整商品管理读取仍需独立验证管理员数据权限后再切换。

确认接单与完成配货保持列表的状态筛选不变时，后台直接用写入响应更新当前订单行。旧接口未返回更新数据或操作改变列表归属时，仍按原筛选重新读取。

后台按会话的对应 feature 显示各批删入口，单删仍使用原有接口。批删通过 `wholesale_admin` 统一校验管理员身份。

| Feature / action | 参数和限制 | 结果 |
|---|---|---|
| `orders.removeBatch` | `orderNos`，每次最多 20 笔 | 逐笔沿用单删规则，仅归档已完成或已取消的订单。返回 `archived` 和逐笔 `failed`，客户仍可查询 |
| `goods.removeBatch` | `ids`，每次最多 50 件 | 事务内下架并归档商品，返回新增归档数 `removed` 和去重后的 `total`。已归档或不存在的商品不计入新增数，全部不存在时返回错误 |
| `categories.deleteBatch` | `paths` 和分类树 `revision`，每次最多 50 项 | 仅删除无子项且未被商品引用的分类。版本冲突或任一分类不符合条件时不写入，成功返回 `removed` |

新增商品规格、阶梯价、首页栏目、售后原因和退货物流公司的批量移除先修改表单草稿，提交时仍使用原有商品创建、商品保存或设置保存接口。

### 火山云对象存储（TOS）商品图片直传边界

`goods.presignUpload` 仅在管理员鉴权后受理（限定 JPG/PNG/WebP/GIF，单张上限 10 MB），使用云函数环境变量 `TOS_ACCESS_KEY_ID`、`TOS_SECRET_ACCESS_KEY`、`TOS_BUCKET`、`TOS_REGION`、`TOS_ENDPOINT`（及可选 `TOS_PUBLIC_BASE_URL`、`TOS_OBJECT_ACL`、`TOS_KEY_PREFIX`）生成 5 分钟有效的 `TOS4-HMAC-SHA256` 预签名 `PUT` URL，由商家后台浏览器直传火山云 TOS（如 `demi-photo` 桶的 `goods/YYYY/MM/` 前缀）。AK/SK 仅保存在云函数环境变量，不得写入仓库或前端代码。
