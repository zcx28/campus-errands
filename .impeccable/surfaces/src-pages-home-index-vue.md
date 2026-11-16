---
version: 1
slug: "src-pages-home-index-vue"
primary_target: "src/pages/home/index.vue"
related_targets: ["src/pages/create/index.vue","src/pages/order/index.vue","src/pages/wallet/index.vue","src/pages/profile/index.vue","src/pages/mine/index.vue","src/pages/hall/index.vue","src/pages/account/index.vue"]
---

# 校园代拿页面

Visitor mode: Operate

首版覆盖同一账户的发单、分类接单、匹配、履约、钱包与个人资料，参考图为用户确认的手机截图。沿用既有视觉体系。

## Direction contract

THESIS: 同一校园账户可快速发单、按分类浏览他人任务并查看各自订单进度。图 1 的手机内画面给出布局、密度与导航。

OWN-WORLD: 灰底、白色圆角卡片、清楚的深灰标题和轻投影。#D12A48 用于主操作与选中导航，成功和进行中的状态用独立颜色及文字。

STORY: 首页「新建任务」承担发布；原热门任务区改为「可接任务」，三张横向卡片分别进入快递、外卖、预约代取的专门接单大厅，下方分类和全部分类也浏览他人任务，首页底部不重复大厅列表。同一账户无需切换身份；本人订单按实际发出或接到的关系展示进度与操作。由他人锁定后发布者付款，接单者履约，发布者手动确认；参考图 2–4 补取件资料。

FIRST VIEWPORT: 约 21 px 的主内容边距。头像与通知、两行标题、约 63 px 的发布卡、露出下一张的「可接任务」横向分类卡、带独立插图的分类及三栏底导航。

FORM: 图 1 的用户指定画面。以约 390 px 宽复现组件的位置关系，并补微信安全区和简体中文字段。

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
