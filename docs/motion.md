# 动效规范（2026-11-30）

面向本项目的动画与交互反馈约定。新增动效先读本文，不要临时写字面量时长。

## 1. 动效语法

- 只使用三种手法：淡入/淡出、2–6px 位移、≤1.07 缩放。
- 不使用弹跳、回弹、视差、无限装饰循环、音效或震动。
- 位移用 `--ease-out`；颜色/背景/边框用 `--ease-standard`；进度条用 `--ease-linear`。
- 动效必须表达状态或因果：进场、完成、保存、生成中、位置变化。没有含义的动画不加。

## 2. 时长阶梯

全部定义在 `src/styles/01-tokens.css`。

| 令牌 | 值 | 用途 |
|---|---|---|
| `--motion-quick` | 140ms | hover、press、颜色变化、小件退场 |
| `--motion-base` | 180ms | 状态切换、气泡进场、弹层、单次反馈 |
| `--motion-slow` | 260ms | 面板/抽屉/侧栏、页面内容进场、列表整体进场 |
| `--motion-page` | 180ms | View Transition 的页面交叉淡化 |
| `--motion-theme` | 320ms | 深浅色圆形揭示 |
| `--motion-check` | 160ms | 勾选描边 |
| `--motion-completion` | 480ms | 首页任务完成总窗口 |
| `--motion-progress` | 360ms | 进度环/数字滚动（另有 100ms 延迟） |
| `--motion-proposal` | 176ms | AI 计划内容进场（行间 32ms stagger） |

新动效只能从 `quick / base / slow` 三档里选，超过 320ms 必须是已有语义令牌。

## 3. 进场与退场

- 进场：淡入 + 轻微上移；容器进场统一挂 `.entrance`，这样 View Transition 后能被
  `.page-main[data-transitioned] .entrance { animation: none; }` 一次性抑制，不会二次播放。
- 退场：需要退场的组件用 `usePresence`（`src/components/use-presence.ts`）保持挂载到动画结束，
  再加 `is-leaving` 类；不要直接卸载。
- 退场时长：小件（Toast、按钮、提示条）用 `quick`；抽屉/弹层用 `base`。
- 页面导航使用原生 View Transitions（`src/services/motion.ts`）：
  - 学习页之间：`page`，只给 `.page-main` 命名 `learning-page`；
  - 进入/离开全屏工作区：`screen`；
  - 主题切换：`theme`，从点击原点做圆形揭示。
- 共享元素只用于「题库行标题 → 考前准备标题」：`sharedElementName()` 生成名称，
  `shareElement()` 命名来源，`clearSharedElements()` 在离开或动画结束后清掉，避免主题揭示时出现未裁剪的浮层。
- 减少动态、浏览器不支持、标签页隐藏时，所有过渡直接瞬时完成。

## 4. 减少动态

- CSS 全局兜底：`src/styles/07-responsive.css` 的 `prefers-reduced-motion` 块。
- JS 必须逐项判断：View Transition（`motion.ts`）、首页完成反馈、Toast 退场、口语波形、
  演示字幕、抽屉存在期、程序化滚动（`reducedMotion()` / `scrollBehavior`）。
- 减少动态下不允许出现位移、缩放、循环动画；淡入可以保留但应瞬时或极短。
- 打字指示点在减少动态下为静态圆点；波形冻结为固定高度。

## 5. 机考面

`src/styles/05-exam.css`、`08-host-workspace.css`、`09-host-listening.css` 中的机考作答面
（`.workspace-content.exam-mode`）保持 CD IELTS 真机复刻：

- **作答中**：选项、题号、计时、保存状态一律瞬时变化，不加过渡。
- **交卷后**（`.exam-shell.has-result`）：允许「批改落笔」——顶部摘要 360ms 数字滚动、
  题号/题号条 180ms 淡入与下划线画出、逐题反馈 180ms 上浮、全部答对时摘要成功色闪。
  仍然不加弹跳、彩带、音效。
- 作答中唯一允许的动效是听力原文定位的答案句脉冲、考试弹层进场、题间平滑滚动（且遵循减少动态）。
- 新增学习面令牌不要引用进考试 DOM；若必须引用，按 `05-exam.css` 顶部的冻结说明补值。

## 6. 里程碑反馈

复用成功色与现有进场语法，不新增庆祝特效：

- 全部答对：交卷摘要的「已提交」换成「全部答对」，并做一次成功色闪。
- 错题清零：复习页空状态使用成功色勾选图标，进场一次。
- 连续独立答对 ≥3：复习卡上的连对文本变成成功色徽章（复用 `badge-in`）。

## 7. 文件分工

| 文件 | 职责 |
|---|---|
| `01-tokens.css` | 颜色、圆角、阴影、字阶、动效令牌 |
| `02-base.css` | 基础与焦点环 |
| `03-layout.css` | 侧栏、导航、页面骨架进场 |
| `04-learning.css` | 学习面组件、Toast、骨架、分段控件 |
| `05-exam.css` | 机考面冻结样式 |
| `06-coach.css` | AI 导师抽屉、消息、打字指示 |
| `07-responsive.css` | 断点、触屏 hover 守卫、减少动态兜底 |
| `08–10-host-*.css` | 插件宿主与考试外壳 |
| `11-motion.css` | View Transitions、完成反馈、Toast 退场、计划进场 |
| `src/services/motion.ts` | View Transition 控制器、`reducedMotion()`、令牌读取 |
| `src/components/use-presence.ts` | 退场存在期 |
| `src/components/home-feedback.tsx` | 首页完成编排 |
