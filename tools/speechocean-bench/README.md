# speechocean762 朗读评分基准

用真人录音检验 `index.html` 的朗读评分：[speechocean762](https://huggingface.co/datasets/mispeech/speechocean762)（Apache-2.0）是 5000 句母语为汉语的学习者朗读的英语短句，每个词有 5 位专家给的发音准确度（0–10）。脚本把录音按页面完全相同的提示词和请求参数交给两个评分模型，缓存模型听写的 `said`，再用页面里的校验和打分函数（直接从 `index.html` 读取）算分，与专家分对比。结果见 [docs/DESIGN.md](../../docs/DESIGN.md) 第 7.7 节。

```bash
cd tools/speechocean-bench
mkdir -p data && curl -L -o data/test.parquet https://huggingface.co/datasets/mispeech/speechocean762/resolve/main/data/test-00000-of-00001.parquet
python3 -m venv data/venv && data/venv/bin/pip install pyarrow
data/venv/bin/python export.py data/test.parquet data/bench 240   # 240 句：2/3 含专家打 6 分及以下的词
node listen.js page 240 3      # 真实调用 .env 里的两个评分模型，约 5 分钟，结果缓存在 data/results/page.json，可断点续跑
node evaluate.js page          # 不调用接口，只算指标；改了 index.html 的打分规则后直接重跑
SHOW=fp node evaluate.js page  # 列出专家给 10 分却被标出的词；SHOW=miss 列出漏标的错词
```

指标：把专家分 ≤ 6 的词当作“确实读错”，页面分数 ≤ 80（黄或红）当作“标出”，计算召回率、精确率、F1，以及专家打满分的词被误标的比例；另算词分与专家分、句均分与专家整句准确度的 Pearson 相关。

`qwen3.5-omni-plus` 的并发限额较低，`listen.js` 的并发（第 3 个参数）超过 3 时会频繁遇到 429；失败的句子删掉结果后重跑即可补齐。会产生少量百炼费用（240 句两个模型约几毛钱）。
