# 雅思口语评分与验收

口语模考和单项练习共用 [评分提示词](../src/services/speaking-review.ts)。提示词用原创英文概述四项标准的 Band 1–9，逐项对照相邻档位，并要求每个分数附本场证据。模考综合三个 Part，单项练习仅评当前样本。四项都有分时，模考取等权平均并四舍五入至最近半分。原始音频通过现有 WebRTC 传送，复盘按账号保存分数、评语和转写。 [IELTS 官方档位](https://ielts.org/cdn/ielts-guides/ielts-speaking-band-descriptors.pdf) · [IELTS 官方评分标准](https://ielts.org/take-a-test/your-results/ielts-scoring-in-detail)

应用可以校验考生作答编号、转写引文及供应商是否提交过音频项。音频的实际可听性由模型判断。模考的流利度和发音各需要至少两个 Part 的可听证据。千问当前型号按最多 100 轮、累计 600 秒保留音频，超出时淘汰较早内容。 [百炼模型上下文](https://help.aliyun.com/en/model-studio/qwen3-8-omni-flash-realtime)

## 官方样本盲测

从官方考官点评页面选择以下片段。官方标签供测试者核对。只有确认样本可以提交到百炼用于本次测试后，才将音频送入模型。仓库仅记录出处和评分结果。 [IELTS 官方样本](https://ielts.org/organisations/ielts-for-organisations/understanding-ielts-scoring/resources-for-setting-your-ielts-scores) · [样本使用条款](https://ielts.org/legal/ielts-copyright-and-trade-mark-statement)

| 样本 | Part | 参考分 |
| --- | --- | ---: |
| Tina | 2 | 5.0 |
| Stephen | 3 | 6.0 |
| Michal | 2 | 6.5 |
| Alexandra | 3 | 7.0 |
| Monika | 3 | 8.0 |
| Anuradha | 3 | 9.0 |

1. 用服务端百炼凭证启动 `npm run dev`，在本机网页登录测试账号。每段样本准备对应题目、考官提问、考生原声和对齐的英文转写。按作答轮次切分，只保留考生说话，统一使用同一组音频文件和转写。打开已登录页面的开发者工具，导入 [盲测工具](../tools/speaking-benchmark.ts)。工具通过与应用相同的 WebRTC 端点连接，每次调用使用一个全新会话。
2. 在浏览器中准备 `sample`。`part` 为数字，`task` 和 `questions` 为题目和考官问题。`answers` 为对象数组，每项包含 `audio`（本地文件选择器返回的 `File`，也可传 `Blob`）和该段的 `transcript`。输入中省略参考分、考官评语和文件名。太长的停顿可能令 VAD 提交多个音频项。出现这类错误时沿停顿切分音频并同步转写，再用相同文件重跑全部四次。

   ```js
   const { runSpeakingBenchmark } = await import('/tools/speaking-benchmark.ts');
   const runs = [];
   for (const variant of ['baseline', 'rubric', 'rubric', 'baseline']) {
     runs.push(await runSpeakingBenchmark(sample, variant));
   }
   console.table(runs.map(({ variant, band }) => ({ variant, band })));
   ```

3. 记录两版评分及其与参考分的绝对差、同版本两次评分的差、null 次数、以及逐项证据和考官评语的一致性。样本的真实标签只在评分结束后记入结果。发布门槛为新版 12 次评分中至少 10 次落在参考分 ±0.5 内，平均绝对误差不高于旧版。缺分计为未命中，单独报告覆盖率；新版出现缺分时，平均误差仅在两版均有分的配对上计算。逐条听原声检查发音和流利度，遇到虚构的引文或听感证据先修正再重测。此处的对照是片段表现，整场成绩还需预览验收。

音频以实时速度通过 WebRTC 发送，每段额外约 4 秒等待 VAD 收尾。24 次试验预计约 60–100 分钟，按六个样本分批执行。浏览器每个会话一次只解码一个片段；两分钟单声道音频按 48 kHz 浮点采样约占 22 MiB，另有压缩文件和浏览器缓冲。主要资源开销是模型推理和实时播放，本机磁盘仅存测试材料和结果。

## 预览验收

运行 `npm test` 与 `npm run build`。在 Vercel Preview 用真实麦克风完整做一场，分别在早期和末尾提供可区分的自然停顿、重音或语调。核对评分是否引用正确的 Part、事实和听感，发音证据缺失时是否只留下已有分项及转写，同时回看一条旧记录。官方样本对照与真实预览均通过后按 [Vercel 发布流程](deploy-vercel.md) 操作。

实现参考了 Bandly 的四维反馈组织及 SpeechRater 的分维度证据、拒评和人工对照方法。 [Bandly](https://github.com/Aman554-EQ/Bandly-IELTS-Speaking-APP) · [ETS SpeechRater](https://onlinelibrary.wiley.com/doi/full/10.1002/ets2.12198)
