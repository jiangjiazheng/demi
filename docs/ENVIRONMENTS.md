# 德米小程序环境说明

此文件记录当前部署事实。修改环境 ID、AppID 或发布状态后，应同步更新本文件与项目配置；不要从旧聊天记录推断当前环境。

| 项目 | 当前值 |
| --- | --- |
| 生产 CloudBase 环境 ID | `content-caterpillar-d0bmec1b4989` |
| 生产小程序 AppID | `wx01e613a9d0739fbf` |
| 小程序环境配置 | `config/data-source.js` 的 `cloudEnv` |
| 微信项目 AppID 配置 | `project.config.json` 的 `appid` |
| 后台本地环境配置 | `backend/.env.local` 中的 `VITE_CLOUDBASE_ENV` 和 `VITE_PUBLISHABLE_KEY`；此文件不入库，密钥不得写进文档 |
| 后台生产网址 | https://demi-admin-content-caterpillar-d0bmec1b4989.webapps.tcloudbase.com |

## 旧环境与备份

- `quixotic-lemming-d9e3ynpf934570b` 是迁移前的旧环境，已停用；文档里出现该 ID 的历史记录不表示当前仍可连接，也不表示已有测试环境。
- 迁移备份保存在 `/Users/jiangjiazheng/Documents/demi-cloudbase-backup-20261221.tar.gz`。保留它供以后恢复测试环境；新建测试环境后先核对目标 ID、AppID、密钥和微信身份，不得直接把旧 `_openid` 当成新用户身份。
- 生产环境已恢复业务集合和三个云函数 `api`、`wholesale_order`、`wholesale_admin`。服务端凭据只在云函数环境变量中，不能写入仓库。火山云 TOS 图片直传已在生产环境做过签名上传与读取测试。

## 验证与发布状态（2026-12-25 更新）

- **`wholesale_admin` 云函数**：生产环境 `content-caterpillar-d0bmec1b4989` 已上线含专场排序、运费/地区校验、已售数量开关（`showSoldNum`）、按规格独立阶梯价（`per_sku`）版本；本地新增「编辑 SKU 库存（`skuStocks`）」与「补录新规格（`newSkus`）」**待部署**。
- **`wholesale_order` 云函数**：生产环境 `content-caterpillar-d0bmec1b4989` 已上线含头像 TOS 中转、18 位纯数字订单号、运费核算与 `per_sku` 结算防串档版本；本地新增「到店自提免运费下单（`deliveryType: 'pickup'`）」与「新订单邮件提醒（`order-mail.js`）」**待部署**。
- **商家后台网页（`demi-admin`）**：已通过 `tcb app deploy demi-admin` 部署至 **`demi-admin-002`**（`https://demi-admin-content-caterpillar-d0bmec1b4989.webapps.tcloudbase.com/`），根目录静态托管（`tcloudbaseapp.com`）已同步；本地新增「编辑可售库存」与「+ 新增规格」**待重新构建部署**。
- **小程序端**：已通过微信开发者工具 CLI 上传 **`1.0.6`**（AppID `wx01e613a9d0739fbf`，总包 `1.6 MB`）；本地新增订单页原生 `open-type="contact"` 客服按钮、「再次购买」一键加购、下单页「商家配送 / 到店自提」切换及清理旧模板/旧环境残留，**待推送预览或上传新版本**。
- **云端数据**：共 **12 款在售商品**（含洗涤用品 6 款：亮树 20kg、洗衣液 20kg、重油污 5L、白色瓶漂白水 2.5L、白色瓶洗手液 500ml、劳工牌 1.1kg `per_sku` 双规格，一次性餐具 3 款、纸巾 3 款），全部商品 `searchAliases` 已规范为每行一个词。
- **Git 状态**：最新代码已同步至 `jiangjiazheng/demi`（`main` 分支 `2326989`）；`cloudfunctions/wholesale_support_mail/` 含本地未提交改动。
- **未验证项**：新功能（后台改库存/加规格、到店自提下单、新订单邮件提醒、订单页原生客服与再次购买）尚未在云端和真机联调。

2026-12-25 增量：生产已更新 `wholesale_order`、`wholesale_admin` 和 `demi-admin` 后台网页，包含交货前退货、退货申请审核、线下退款记账，以及当前版本的自提和 SKU 编辑代码。两个云函数启动检查通过，线上后台首页与本地构建产物一致。小程序客户端未上传，客服邮件云函数未变更，未用生产订单实测退货或退款。

2026-12-26 增量：生产更新 `wholesale_order`、`wholesale_admin` 和商家后台 `demi-admin-005`，上线退货审核数量限制、待审核与待退款筛选、归档订单重新进入售后等改动。两个函数的启动和无身份拦截检查通过，生产后台首页与 JavaScript 产物均已核对。小程序客户端未上传，未用生产订单实测退货或退款。

2026-12-27 增量：
- **云函数**：生产已更新 `wholesale_admin`、`wholesale_order`（已通过合并模式写入环境变量 `AMAP_KEY`，保留原有 `CLOUDBASE_APIKEY` 与 `TOS_*`），含两步线下履约流（待确认 → 送货中 → 订单完成）、自助退货申请与退货退款加固、SKU 运费折算件数（`freightUnits`）、组合关键词与排除地区规则、高德精准镇街识别（`amapMode: 'region'`，含行政区严格校验）与预留驾车时长/距离计费（`amapMode: 'drive'`）。
- **商家后台网页**：已部署 **`demi-admin-011`**（`https://demi-admin-content-caterpillar-d0bmec1b4989.webapps.tcloudbase.com/`）及静态托管根路径（产物 `index-DGMAgfnE.js`），已修复 Element Plus `ElSwitch`、`ElDivider`、`ElRadio` 注册与 `value` 属性。
- **线上运费配置（`wholesale_settings/shipping`）**：`mode: 'rule'`、`baseFee: 1500`（¥15）、`freeAmountThreshold: 30000`（¥300）、`freeQtyThreshold: 5`、`distanceEnabled: true`、`amapMode: 'region'`、`originAddress: '广州市花都区雅瑶综合市场 A10栋13档'`、`deliveryRegions` 为 12 个近郊镇街（`花都区 雅瑶/新雅/新华/花城/秀全/花山/花东`、`白云区 人和/江高/均禾/龙归/嘉禾`）。
- **小程序端**：已推送 `auto-preview`（AppID `wx01e613a9d0739fbf`），含订单文案统一（待确认/送货中）、隐藏「待评价」、首页转发分享、收货人姓名校验放宽、帮助中心退货说明更新及打包忽略 `docs`/`scripts`；按用户要求**已保留** `wx.chooseAddress` 与 `wx.chooseLocation` 声明及地图选点入口。
- **自动化验证**：`npm test` **`114/114` 通过**，`cd backend && npm run build` 通过；高德真实地址解析已实测（`时代天境(花都)` → `花都区新华街道`，`白云区鹤亭村` → `白云区人和镇`，`梯面镇金梯大道` → `花都区梯面镇`，`天河区花城大道` → `天河区冼村街道`）。
- **待办（上线前）**：微信公众平台开通 `wx.chooseAddress` / `wx.chooseLocation` 接口权限并确认隐私保护指引已审过；配置 `downloadFile` 合法域名（`https://demi-photo.tos-cn-guangzhou.volces.com`）；火山引擎 TOS 配置 Referer 防盗链与月账单预警；上传小程序体验版并提交微信审核；实测 PGDoc `'returnRequest.status'` 嵌套字段筛选与真机完整下单/退货流程。

## 变更约束

云端部署、后台网页发布、小程序上传与 Git 提交均按当次用户授权执行。环境切换前先核对目标环境和资源，不凭历史说明自动操作。

生产邮件提醒已更新 wholesale_order 和 wholesale_mail_worker。wholesale_mail_outbox 已核对 ADMINONLY。新订单和退货申请提交后由工作线程调用邮件函数，失败最多再试三次。手动订单试发及线程触发的退货试发均记录为 sent（各一次）。部署后已验证订单函数无身份拦截与邮件函数空队列读取。真实微信用户下单、退货及收件箱到达情况未验证。详见 [邮件任务](DATABASE.md#订单与退货邮件提醒)。

小程序开发版 1.0.7 已通过 GitHub Actions 上传，运行 52130342816 成功，源码为 main 的 e715ea9。此次未包含本地未提交的运费配置改动。体验版设置状态未确认。

商家后台静态页面已发布为 demi-admin-012，产物 index-9B7SkSrG.js。线上首页及 JavaScript 与本地构建逐字节一致，包含免运费展示文案设置标签。发布地址沿用本文的后台生产网址。未进行登录后人工操作验收。

2026-12-28 部署记录（源码 `main` 的 `8db8426`，生产环境 `content-caterpillar-d0bmec1b4989`）：
- **`wholesale_admin` 云函数**：沿用 `Nodejs24.11`、`10s` 超时、`1024 MB` 内存与 `InstallDependency: TRUE`（不含 `node_modules` 上传）更新代码，原有 7 个环境变量键名完整保留，`Status: Active`（`CodeSize: 59537`）。已下载线上 `settings.js` 核对与本地一致且含 `pickupAddress`；无管理员权限的 CLI 调用烟测返回 `FORBIDDEN`（`当前账号没有商家后台权限`）。
- **`wholesale_mail_worker` 云函数**：沿用 `Nodejs24.11`、`90s` 超时、`1024 MB` 内存与 `InstallDependency: FALSE`（单文件 `esbuild` 打包）更新代码，原有 4 个环境变量键名完整保留，`Status: Active`（`CodeSize: 458885`）。已下载线上 `index.js` 与本地构建产物逐字节核对一致（SHA-256 `811c54578ce192f658e78fe1a1a6e1f9dc7c0390a20a2c3ba4d78525d82599bb`）；空队列烟测返回 `{"configured":true,"processed":0}`。
- **商家后台网页（`demi-admin`）**：已发布为 **`demi-admin-013`**，产物 `assets/index-DPIaWpHb.js`（已核验包含「到店自提地址」「退货后应收」「实际已收」「已抹零」「净实收」且移除旧文案「订单实收款」）。线上 `demi-admin` 首页及 JS 产物与本地构建 SHA-256 逐字节一致，根目录静态托管已同步（未用 `--prune`，`__auth/` 与 `cloud-admin/` 完整保留，MD5 eTag 核对一致）。
- **未验证项**：未进行登录后人工浏览器实测（运费保存是否保留自提地址、订单详情金额展示），未做真实 QQ 邮箱网络闪断重试实测，未做真实微信小程序下单/退货联调。

