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

## 验证与发布状态（2026-12-24 更新）

- **`wholesale_admin` 云函数**：已更新至生产环境 `content-caterpillar-d0bmec1b4989`（`Active`，`index.main`），包含 TOS 预签名上传、商品专场排序（`promotions.list/save`）、运费配置与地区范围校验（`settings` `key: 'shipping'`）、SKU 积分与部分退货能力。
- **`wholesale_order` 云函数**：已更新至生产环境 `content-caterpillar-d0bmec1b4989`（`Active`，`index.main`），已同步 `TOS_*` 环境变量（保留原 `CLOUDBASE_APIKEY`），包含头像经火山云 TOS 中转上传（`avatar.upload`）、运费/免运/地区范围服务端核算与拦截（`shipping.js`）。
- **商家后台网页**：本地 `backend/dist` 已通过 `vite build`（含商品专场排序与运费/地区范围配置页）；按当次用户指令，本次最新运费配置界面**暂未重新部署**到静态托管，已部署版含专场排序及之前功能（`https://demi-admin-content-caterpillar-d0bmec1b4989.webapps.tcloudbase.com` / `https://content-caterpillar-d0bmec1b4989-1570369732.tcloudbaseapp.com/`）。
- **小程序端**：本地代码已通过 `npm test` **94/94**。已通过微信开发者工具 CLI 上传 **`1.0.2`**（AppID `wx01e613a9d0739fbf`，总包 `1.5 MB`），待管理员在 `mp.weixin.qq.com` 选为体验版；最新改动（含运费展示、活动免运文案、全部商品头图比例修复、去重复加载文字、帮助中心、个人资料头像/手机）已推送 `auto-preview`。

2026-12-24 增量记录：生产环境 `wholesale_order` 已更新为非连续公开订单号（`DM` 加 24 位十六进制字符）；云端 `GetFunction` 显示 `Active`，`Nodejs24.11`、`index.main`，修改时间 `2026-12-24 05:24:16`。本地 94 项测试通过，微信开发者工具对 AppID `wx01e613a9d0739fbf` 执行 `auto-preview` 成功。尚未在真机实际创建订单，未执行小程序正式上传或发布。

2026-12-24 后续增量：按用户要求，新订单公开编号改为不连续的 18 位纯数字字符串。生产环境 `wholesale_order` 再次更新，`GetFunction` 显示 `Active`，修改时间 `2026-12-24 05:31:11`；手机 `auto-preview` 成功，本地 94 项测试通过。先前已生成的 `DM` 编号继续保留可查；本次尚未真机新建订单验证，也未正式上传或发布小程序。
- **云端数据**：已彻底删除 32 条无关模板/测试商品、21 条旧活动、15 条旧评价、测试店铺及购物车失效商品项；当前云端共 **9 款行业商品**（洗涤用品 3 款标「工厂直供」、一次性餐具 3 款、纸巾 3 款）、**3 组分类树（9 个二级分类）**、**3 个行业专场**及统一清爽矢量风格主图/轮播图（托管于火山云 TOS `demi-photo`）。
- **未验证项**：真机端头像上传（经 `wholesale_order` → TOS）、下单页与订单详情运费/活动免运文案、以及后台运费/专场排序保存尚未完成全链路真机实测；尚未建立新测试环境。

## 变更约束

云端部署、后台网页发布、小程序上传与 Git 提交均按当次用户授权执行。环境切换前先核对目标环境和资源，不凭历史说明自动操作。
