# 微信云开发接入

## 微信小程序真机预览和开发版上传

在微信公众平台的「开发管理 → 开发设置」生成小程序代码上传密钥。将密钥文件的内容保存在运行环境的密钥设置中，绑定为 `WECHAT_CI_PRIVATE_KEY`。也可以把文件保存在仓库之外，通过 `WECHAT_CI_PRIVATE_KEY_PATH` 指定其绝对路径。如果启用了代码上传 IP 白名单，将执行命令的环境出口 IP 加入名单。

从仓库根目录运行 `npm install` 安装开发依赖，再运行 `npm run preview:wechat`。命令从 `project.config.json` 读取 AppID，用微信官方 CI 编译当前工作区。成功后用有预览权限的微信账号扫描 `dist/wechat-preview.png`。每次改动后重新运行命令即可生成新码。

要上传开发版，从仓库根目录运行 `npm run upload:wechat -- 0.2.1`，将示例版本号换成本次版本号。上传成功后在微信公众平台的「版本管理 → 开发版本」核对版本。如需体验版，在该页面选择对应版本并设为体验版。

运行环境需要能访问微信的服务 `servicewechat.com`。如果 Cloud 环境的网络策略不允许访问，可以在能访问该服务的 CI 环境运行同一命令。

### 通过 GitHub Actions 上传开发版

1. 准备一台能访问 GitHub 和 `servicewechat.com` 的云端 Linux 主机，确认它有固定公网出口 IP，并在微信公众平台的代码上传 IP 白名单中添加该 IP。
2. 在 GitHub 仓库的「Settings → Actions → Runners → New self-hosted runner」注册该主机，添加标签 `wechat-fixed-egress`，确认运行器显示在线。
3. 在「Settings → Secrets and variables → Actions」添加名为 `WECHAT_CI_PRIVATE_KEY` 的仓库密钥。密钥须对应将要上传分支的 `project.config.json` 中的 AppID。
4. 工作流进入默认分支后，在「Actions → Upload WeChat development build → Run workflow」选择要上传的分支并填写版本号。

## 启用 PGDoc 直连和订单云函数

1. 用微信开发者工具导入项目，核对当前生产 AppID `wx01e613a9d0739fbf` 和云环境 `content-caterpillar-d0bmec1b4989`，并在腾讯云云开发控制台确认 Document 插件及集合状态。环境迁移与发布状态见 [环境说明](docs/ENVIRONMENTS.md)。
2. 核对集合权限。PG 环境的 PGDoc 使用集合级基础权限，项目查询中的 `_openid` 筛选只用于定位数据。上线前用两个账号验证数据库实际拒绝跨账号读写。无法同时限制归属、写入或敏感字段的集合，需要通过云函数访问或拆出安全展示集合。
3. `config/index.js` 的 `useMock: false` 与 `config/data-source.js` 的 `mode: 'cloud'` 启用混合请求。商品、分类等仍走数据库直连，结算页返回展示用预估。订单列表、详情、状态数量和线下下单通过 `wholesale_order`，返回模板兼容格式。
4. 云函数源码位于 `cloudfunctions/wholesale_order`。PG 环境通过腾讯云云开发控制台管理云函数。先在控制台确认环境 ID 和地域，再进入该环境的「云函数」部署普通函数 `wholesale_order`，入口为 `index.main`，安装 `package.json` 声明的依赖，然后核对小程序调用的 OPA 权限。若开发者工具上传时报 `ResourceNotFound.Namespace`，检查报错里的地域和环境 ID，并改从腾讯云侧管理该环境。线下提交订单、待商家确认状态的直接取消和待发货状态的取消申请已实现；其他订单操作以现有源码及云端版本为准。
5. `useMock: true` 仍使用原始 Mock 分支。真实请求失败会报错。

| 集合 | 客户端验收要求 |
| --- | --- |
| `goods`、`categories`、`activities`、`promotions`、`comments`、`settings` | 只存可公开展示的数据，普通用户不能写。上架筛选和字段投影不能替代数据库权限 |
| `cart`、`addresses`、`profiles` | 只允许本人访问和修改许可字段 |
| `orders` | ADMINONLY，客户通过云函数按本人身份查询 |
| `coupons`、`rights` | 直连读取仅在环境能保证本人安全字段只读时启用上线。后续逐项将权限无法保证的读取移到经认证的云函数 |

集合名统一带 `wholesale_` 前缀。从附件导出的 `shop_*` 数据属于旧模型，不能直接导入这里的集合。

`wholesale_addresses` 必须保持 `PRIVATE`（仅创建者和管理员可读写）。地址列表、详情和结算回读都由此集合权限限制归属，支持按文档 `_id` 或旧 `addressId` 查询。其他环境也需在启用地址功能前核对该权限。

云函数 V2 的 `wholesale_order` 用 `wx-server-sdk` 获取微信用户身份，用 `@cloudbase/node-sdk` 4.x 访问 PGDoc。在函数配置的「环境变量」中启用 API Key 设置，让平台提供 `CLOUDBASE_APIKEY`。凭证保存在云端函数配置中。部署后应验证一次数据库读取及只读事务。仅调用一个会在微信鉴权处提前返回的请求，无法验证数据库连接。

## 集合字段

截图提供的是集合名。下表是本项目使用的文档约定，原集合没有被修改或导入示例数据。金额统一用分，库存与评分用数字。业务 ID 建议使用字符串，尤其是订单号。

| 集合 | 文档结构 |
| --- | --- |
| `wholesale_goods` | 每个 SPU 一条。需有 `spuId`（缺省时使用 `_id`）、`title`、`primaryImage`、`minSalePrice`、`skuList`。分类筛选用 `categoryId`，上下架用 `isPutOnSale`。可沿用 `model/good.js` 的规格字段。 |
| `wholesale_categories` | 每个一级分类一条，含 `groupId`、`name`、`thumbnail`，用 `children` 表示二、三级分类。商品的 `categoryId` 对应末级分类的 `groupId`。 |
| `wholesale_activities` | 每个活动一条，含 `promotionId`、`promotionSubCode`、`activityLadder` 等项目原活动字段。 |
| `wholesale_promotions` | 每个促销一条，含 `promotionId`、`list`（原商品卡片结构）、`banner`、`time`、`showBannerDesc`、`statusTag`。 |
| `wholesale_comments` | 每条评价一条，含 `spuId`、数字 `commentScore`、数字毫秒时间戳 `commentTime`、`commentContent`、布尔值 `hasImage` 和 `commentResources`。直连模式读取公开评价。发布评价需走后端。 |
| `wholesale_coupons` | 每张用户券一条，含 `_openid`、`id` 或 `couponId`、`status`（`default`、`useless`、`disabled`）及原优惠券展示字段。 |
| `wholesale_addresses` | 每个地址一条，含 `_openid`、`addressId`（缺省时用 `_id`）、`name`、`phone`、省市区名称、`detailAddress`、`addressTag` 和数字 `isDefault`。 |
| `wholesale_cart` | 每个账号一条，首次加购时由小程序创建，含 `_openid` 与 `items` 数组。上一版同结构的文档可继续读取。按 SKU 分文档的旧数据需要先合并。购物车写入在单个小程序实例内串行处理，多设备同时编辑可能覆盖彼此的修改。 |
| `wholesale_orders` | 每个订单一条，含 `_openid`、`orderNo`、`orderStatus`、数字毫秒 `createTime`、`orderItemVOs`、`logisticsVO`、`paymentVO` 等项目原订单详情字段。 |
| `wholesale_rights` | 每个售后单一条，含 `_openid`、`createTime`、`rights.rightsNo`、`rights.rightsStatus`、`rightsItem`、`rightsRefund` 与 `logisticsVO`。 |
| `wholesale_profiles` | 每位用户一条，含 `_openid`、`userInfo`（昵称、头像地址、性别、手机号等）及 `historyWords`。 |
| `wholesale_settings` | 用 `_id` 或 `key` 标识设置，内容放在 `value`。支持 `home`（`swiper`、`tabList`、`activityImg`）、`searchPopular`（字符串数组）、`customerService`（客服电话及营业时间）、`rightsReasons`（按收货状态字典）、`deliveryCompanies`（`{ code, name }` 数组）。 |

商品文档可参考以下结构。已有 SKU 若使用 `priceInfo` 和 `stockInfo`，客户端也可读取。

```json
{
  "spuId": "1001",
  "categoryId": "20",
  "storeId": "1",
  "storeName": "示例商城",
  "title": "示例商品",
  "isPutOnSale": 1,
  "primaryImage": "https://example.com/goods.jpg",
  "images": ["https://example.com/goods.jpg"],
  "minSalePrice": 1590,
  "specList": [
    { "specId": "size", "title": "规格", "specValueList": [{ "specValueId": "standard", "specValue": "标准" }] }
  ],
  "skuList": [
    { "skuId": "1001-1", "price": 1590, "stockQuantity": 30, "specInfo": [{ "specId": "size", "specValueId": "standard" }] }
  ]
}
```

个人文档的 `_openid` 应填写真实归属用户的 OPENID。若控制台提示缺少索引，按实际查询建立索引，例如订单 `_openid + orderStatus + createTime`、售后 `_openid + rights.rightsStatus + createTime`、评价 `spuId + commentTime`。商品价格区间查询建议将 `minSalePrice` 存成数字。

## 后端 API 开关

将 `useMock` 设为 `false`，把 `config/data-source.js` 中的 `mode` 改为 `backend`，填写 `backendUrl`，并按后端要求在 `backendHeaders` 中读取现有登录凭据。将域名加入微信小程序的 request 合法域名。

客户端向该 HTTPS 地址发送 POST，请求体如 `{"operation":"fetchGood","args":["1001"]}`。成功响应为 `{"ok":true,"value":{...}}`，失败响应为 `{"ok":false,"message":"错误说明"}`。操作名和参数可在 `services/` 和`services/_utils/cloud-database.js` 的 `routes` 中对照。原压缩包的 `real api` 是字符串占位，因此后端需实现这个入口，或在 `services/_utils/request.js` 将操作名映射到你的现有接口。

直连模式包含购物车和结算价格预览。旧 HTTP 后端模式可兼容既有接口。PG 云模式的交易写入按项目规范逐步接入云函数。提交真实支付需要独立的商户服务完成下单、库存扣减、签名及支付回调。已有后端可通过该开关返回微信支付参数，由小程序调用 `wx.requestPayment`。结算预览目前按 SKU 单价和数量计算，优惠券核销和运费规则需对接实际业务。

`hide` 依据微信身份和模板状态（50 已完成、80 已取消）更新本人订单的 `hiddenByUser`。缺少该字段的历史订单按可见处理。
