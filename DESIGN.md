---
name: 校园代拿
description: 以参考手机界面的灰白层次和布局为基准，用红色标出校园代拿的主操作。
colors:
  canvas: "#F2F2F2"
  paper: "#FDFDFD"
  white: "#FFFFFF"
  ink: "#424242"
  text-secondary: "#5D5D5D"
  text-quiet: "#6B6B6B"
  line: "#E5E5E5"
  field-line: "#DCDCDC"
  button-neutral: "#E6E6E6"
  tag-neutral: "#EAEAEA"
  track: "#E7E7E7"
  brand: "#D12A48"
  brand-text: "#B8203C"
  brand-soft: "#FBE9ED"
  error-text: "#9D2440"
  blue: "#235B88"
  blue-soft: "#E7F0F9"
  amber: "#845113"
  amber-soft: "#FFF0D9"
  green: "#256A38"
  green-soft: "#E8F4EA"
typography:
  display:
    fontSize: "32px"
    fontWeight: 800
    lineHeight: 1.14
    letterSpacing: "-0.035em"
  headline:
    fontSize: "20px"
    fontWeight: 750
  title:
    fontSize: "15px"
    fontWeight: 700
    lineHeight: 1.35
  body:
    fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif'
    fontSize: "14px"
  label:
    fontSize: "13px"
    fontWeight: 700
  caption:
    fontSize: "12px"
    lineHeight: 1.45
  button:
    fontSize: "14px"
    fontWeight: 650
    lineHeight: 1.25
  status:
    fontSize: "11px"
    fontWeight: 700
    lineHeight: 1.25
  tab:
    fontSize: "13px"
  amount:
    fontSize: "32px"
    fontWeight: 800
    lineHeight: 1.2
rounded:
  field: "9px"
  button: "11px"
  card: "15px"
  pill: "999px"
spacing:
  gutter: "5.4%"
  actions: "8px"
  row: "10px"
  stack: "12px"
  card: "15px"
  section: "23px"
components:
  button-primary:
    backgroundColor: "{colors.brand}"
    textColor: "{colors.white}"
    typography: "{typography.button}"
    rounded: "{rounded.button}"
    padding: "8px 12px"
  button-dark:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.white}"
    typography: "{typography.button}"
    rounded: "{rounded.button}"
    padding: "8px 12px"
  button-neutral:
    backgroundColor: "{colors.button-neutral}"
    textColor: "{colors.ink}"
    typography: "{typography.button}"
    rounded: "{rounded.button}"
    padding: "8px 12px"
  button-soft:
    backgroundColor: "{colors.brand-soft}"
    textColor: "{colors.brand-text}"
    typography: "{typography.button}"
    rounded: "{rounded.button}"
    padding: "8px 12px"
  button-outline:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    typography: "{typography.button}"
    rounded: "{rounded.button}"
    padding: "8px 12px"
  field:
    backgroundColor: "{colors.white}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.field}"
    padding: "10px 11px"
  card-padded:
    backgroundColor: "{colors.paper}"
    rounded: "{rounded.card}"
    padding: "{spacing.card}"
  task-card:
    backgroundColor: "{colors.paper}"
    rounded: "{rounded.card}"
    padding: "14px"
  status-neutral:
    backgroundColor: "{colors.tag-neutral}"
    textColor: "{colors.ink}"
    typography: "{typography.status}"
    rounded: "{rounded.pill}"
    padding: "5px 10px"
  status-blue:
    backgroundColor: "{colors.blue-soft}"
    textColor: "{colors.blue}"
    typography: "{typography.status}"
    rounded: "{rounded.pill}"
    padding: "5px 10px"
  status-amber:
    backgroundColor: "{colors.amber-soft}"
    textColor: "{colors.amber}"
    typography: "{typography.status}"
    rounded: "{rounded.pill}"
    padding: "5px 10px"
  status-green:
    backgroundColor: "{colors.green-soft}"
    textColor: "{colors.green}"
    typography: "{typography.status}"
    rounded: "{rounded.pill}"
    padding: "5px 10px"
  tab-bar:
    backgroundColor: "{colors.white}"
    textColor: "{colors.ink}"
    typography: "{typography.tab}"
    rounded: "21px 21px 0 0"
  tab-active:
    textColor: "{colors.brand-text}"
    typography: "{typography.tab}"
  new-task-card:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    padding: "9px 13px 9px 15px"
  new-task-icon:
    backgroundColor: "{colors.brand}"
    textColor: "{colors.white}"
    rounded: "{rounded.button}"
    size: "38px"
---

# 校园代拿设计规范

## Overview

页面沿用参考手机界面的灰底、近白卡片和三栏底部导航。首页用两行深灰标题引出操作。发单和接单工作台共享卡片、表单和状态样式。

任务内容以简体中文呈现，金额使用人民币。分类使用独立生成的插图，导航和操作图标源自手绘 SVG。

## Colors

### Primary

品牌红用于主按钮、发布入口的图标底、发单步骤条和底栏选中线。深红用于较小的链接文字、选中图标与标签，以及键盘焦点描边。浅红承载选中的表单选项及行内错误，错误文字使用单独的深色。

### Secondary

蓝色标签表示正在匹配或配送中。琥珀色用于待付款、待接单、已接单、待确认及退款后重新匹配。绿色用于已完成和履约进度条。取消状态使用灰底深灰文字。每个状态标签均显示对应文字。

### Neutral

浅灰页面衬托近白卡片，输入框和底栏使用白色。标题和正文使用深灰，说明、时间和占位提示使用两档次要灰。表单轮廓与列表分隔线分别使用 `field-line` 和 `line`。

## Typography

界面继承 `body` 的中文系统字体栈。首页标题为两行 32px、字重 800。订单卡和模板卡的标题均为 20px、字重 750，行高分别为 1.3 和 1.18。分区标题用 15px、字重 700，普通正文 14px，字段标签 13px，辅助说明 12px，订单状态和时间可用 11px。

钱包汇总金额使用 32px、字重 800。账单汇总启用等宽数字，金额保留两位小数，例如 `¥3.90`。

## Layout

页面以手机单列为基准，主体最大宽度为 460px 并居中。内容左右各留 5.4%，390px 视口约 21px。常用卡片上下相隔 12px，同一行的内容间距为 10px，并排操作间距为 8px。

首页热门任务区横向滚动，露出下一张卡的一部分。模板卡在常规宽度下为 156px，在 370px 及以下为 134px。小程序顶部留白按状态栏及胶囊位置计算。底栏计入底部安全区，发单和订单详情的操作区固定在底栏上方。相应页面给滚动内容预留底部空间。

## Elevation & Depth

白卡用轻微下投影从灰底抬起。固定底栏以很浅的上投影划出边界。钱包汇总卡用两块斜向相接的灰面和略深的下投影区分汇总与账单。表单控件用细边线界定输入范围。

## Shapes

通用卡片为 15px 圆角，按钮为 11px，单行输入框为 9px。状态标签为胶囊形，头像为圆形。底栏的两个上角为 21px 圆角，下沿贴住屏幕底边。

## Components

### Buttons

通用按钮最小高度 43px，内容水平居中。发布、付款及确认收货使用红底白字。联系接单员等操作使用深灰底白字，反馈或返回上一步使用浅灰按钮。并排的表单选项以浅红底标记已选项，其他项用细边框。按下时交互控件降低透明度，禁用按钮降至 55%，H5 键盘焦点以 2px 深红描边显示。

### Fields

字段有独立标签。单行框最小高度 43px，多行框最小高度 83px，提示文字用次要灰。取送地址可在同一字段中并排显示图标、文字和箭头，错误用带文字的浅红提示区说明。

### Task cards

状态和时间位于同一行，下方是任务标题及当前状态说明。履约阶段可展示接单员、5px 高的绿色进度条和百分比。待确认时，送达凭证出现在「确认收到」按钮上方。小图按内容裁切，点击可打开查看。

### Navigation

底栏由三个等宽入口组成，依次为首页或接单大厅、钱包、我的。图标 20px，文字 13px，单项最小高度 63px。选中项的图标、文字及顶部 2px 指示线变为红色。列表页的分段按钮用红底白字标出当前分类。

### Task entry and steps

新建任务卡左侧显示动作名，右侧为 38px 红底图标。发布表单的步骤卡同时显示步骤标题、当前步与总步数、4px 红色进度条。

## Do's and Don'ts

- 用明确的中文动作名标注按钮，图标与文字一起说明操作。
- 在状态标签和进度旁保留可读文字，长标题与地址在卡片内换行。
- 沿用独立的分类插图和手绘图标源文件。小程序静态图标使用由同一 SVG 生成的 PNG。
