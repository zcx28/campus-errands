# 校园代拿 · 0.1

微信小程序与 H5 使用同一套 uni-app / Vue 页面。首版包含粤海校区的代取快递、帮取外卖、发单和接单两个工作台。Node.js 服务保存订单、消息、反馈、凭证及支付记录；默认使用本机 SQLite。

## 本机预览

需要 Node.js 24 或更高版本。

```sh
npm ci
npm run dev
```

打开 [H5 开发预览](http://127.0.0.1:5178/)。也可以用 `npm run build:h5` 和 `npm run dev:api` 启动 [H5 构建预览](http://127.0.0.1:4178/)。默认预览模式，每个浏览器会话的订单独立，页面上标有「演示模式」，支付不扣款。

1. 从首页选「代取快递」或「帮取外卖」，点「填入演示资料」，核对并发布。
2. 在「我的」切到接单员，从大厅锁定该单。切回发单人，打开该单并点「演示微信付款」。
3. 切到接单员正式接单，标记已取到，上传送达照片。切回发单人，从首页核对照片并手动确认收到。
4. 另发一单，在付款后、正式接单前取消，在钱包的退款记录查看结果。正式接单后可从订单提交问题反馈。

`npm run build:mp-weixin` 生成 `dist/build/mp-weixin`。在微信开发者工具导入该目录。部分已登录的开发者工具会拒绝游客 AppID，此时可在本地预览副本使用当前开发账号有权限的 AppID，并允许模拟器请求本机 API；预览副本不用于上传或真机支付。正式构建使用获准的 `CAMPUS_WECHAT_APP_ID` 和 HTTPS `VITE_CAMPUS_API_ORIGIN`。

```sh
npm test
node tests/browser-smoke.mjs
```

浏览器测试需要本机 Google Chrome，默认针对 `http://127.0.0.1:4178/`。可用 `CAMPUS_PREVIEW_URL` 指向其他本机预览端口，`CAMPUS_PROOF_FIXTURE` 指向自备的送达测试照片。截图输出到 `.runtime/check/`。

## 正式收款联调

当前本机版本未启用真实收款。正式适配器按[微信服务商小程序下单](https://pay.wechatpay.cn/doc/v3/partner/4012759974)实现候选的子商户直收路径：先锁定接单员，再付款，最后由接单员正式接单。收款关系在锁单时记录；支付、查单和[原单退款](https://pay.wechatpay.cn/doc/v3/partner/4012760121)按同一关系校验。预览模式无法调用真实渠道。

- 首次联调要确认适用的微信支付产品、实际 AppID、服务商及获准的接单员子商户和公网 HTTPS 通知域名。旧项目的公司普通商户收款权限不能作为接单员直收权限使用。
- 根据 [`.env.example`](.env.example) 在服务端配置 `CAMPUS_MODE=live`、微信登录与 API v3 密钥文件。`CAMPUS_RUNNERS_JSON` 按服务商 AppID 下的 OpenID 配置资格（`approved`、`payEnabled` 必须是布尔值，`subMchId` 是字符串）；`CAMPUS_POINTS_JSON` 定义两类取货点及各区域送达点。正式环境请使用单个后端进程和专用、持久化的数据库文件。
- 支付与退款通知分别接收于 `/api/wechat/pay-notify` 和 `/api/wechat/refund-notify`。真机需核对一笔接单员直收和一笔接单前原路退款，再核对小程序是否要求接入发货管理及对应资金结算规则。
- 问题反馈由有权限的后端主机操作者处理：`node --env-file=.env scripts/feedback.mjs list` 查看待处理记录，`node --env-file=.env scripts/feedback.mjs set <订单号> <反馈号> 已处理` 更新订单里的状态。真实退款异常依微信商户平台核实。

收藏、常用地址和周期模板当前保存在本机。周期模板用于再次预填发单。界面设计及对应样式见 [DESIGN.md](DESIGN.md)。
