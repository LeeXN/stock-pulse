# Stock Pulse — K 线行情与持仓助手

![Version](https://img.shields.io/badge/version-1.5.1-4fc3f7)
![Chrome](https://img.shields.io/badge/Chrome-%E2%89%A5114-4285F4)
![Manifest](https://img.shields.io/badge/Manifest-V3-34A853)

Stock Pulse 是一款 Chrome 侧边栏工具。浏览网页时即可查看 A 股、港股、美股、全球指数和 BTC / ETH，管理自选股，记录个人交易，核对实际持仓收益，并连接自选 AI 模型辅助研究。

## 安装与更新

- [Chrome Web Store](https://chromewebstore.google.com/detail/cgibhfcnjohepmllgndmedjbbmfdjlbe) 提供正式安装入口。
- [GitHub v1.5.1](https://github.com/LeeXN/stock-pulse/releases/tag/v1.5.1) 提供发布说明及解压安装包。解压后，在 `chrome://extensions/` 中开启开发者模式并选择「加载已解压的扩展程序」。[安装与升级步骤](docs/INSTALLATION.md)
- [v1.5.1 更新说明](RELEASE_NOTES_v1.5.1.md) · [历史版本](CHANGELOG.md) · [构建与发布](docs/RELEASING.md)

**升级到 v1.5.1 后，如果你使用 AI 或截图识别，请在「设置 → AI / 大模型」重新填写一次 API Key。**

## 主要功能

| 模块 | 功能 |
| --- | --- |
| 行情与 K 线 | 个股分时、日 K、周 K、月 K、年 K，支持均线、BOLL、MACD、KDJ、成交量、均价线及交易标记。拖动或点击按钮可以加载更早的历史。 |
| 全球市场 | 自定义指数与币种，点击查看走势。市场栏与主图可独立收起，多标的列表展示最新价、涨跌幅和 30 日迷你走势。 |
| 自选股与预警 | 支持分组、名称或代码搜索、批量添加和右键快捷加入。侧边栏或独立窗口打开时，按刷新到的价格或涨跌幅触发提醒并记录。 |
| 持仓与清仓复盘 | 记录买卖、费用、现金分红、拆股和送转，按账户标签筛选。查看成本、市值、累计盈亏和清仓胜率。 |
| 收益对比 | 按实际交易和分红计算持仓累计收益，也可查看标的价格表现。可叠加市场基准，单独显示、隐藏或高亮各条曲线。 |
| 批量导入与 OCR | 支持 CSV、TSV、券商复制文本或配置视觉模型后使用截图识别。交易可在导入前预览、修改、校验和去重。 |
| AI 分析 | 内置基本面速读、技术面解读、风险与机会，支持自定义 Skill。分析可流式显示和停止，支持 Markdown、追问和按标的保留本地历史。 |
| 个性化与备份 | 支持暗色及亮色主题、多时区、CNY / HKD / USD 汇总、`Alt+P` 持仓脱敏和本地 JSON 备份。 |

境内外股票可分别选择实时报价和 K 线数据源。指数按点位显示，股票使用对应货币，数字资产涨跌幅采用近 24 小时口径。行情可用性与历史范围取决于数据源和网络。

AI 与 OCR 使用用户配置的服务。内置预设支持 OpenAI 兼容接口，以及 DeepSeek、通义千问、月之暗面、OpenRouter、Gemini 等服务。OCR 需要支持图片输入的模型，识别结果可在写入前核对。

## 界面展示

以下为 v1.5.0 扩展的实际界面，行情与交易为样例数据，AI 回复来自本地测试服务。

![全球指数与市场图表](docs/marketing/v1.5.0/screenshots/01-global-markets.png)

| 持仓与交易记录 | 收益与市场基准 |
| --- | --- |
| ![持仓、账户标签与交易记录](docs/marketing/v1.5.0/screenshots/02-portfolio.png) | ![实际收益与市场基准](docs/marketing/v1.5.0/screenshots/03-benchmark.png) |

| 价格与涨跌幅预警 | AI 流式解读与追问 |
| --- | --- |
| ![预警规则与触发历史](docs/marketing/v1.5.0/screenshots/04-price-alerts.png) | ![AI 分析与 Markdown](docs/marketing/v1.5.0/screenshots/05-ai-research.png) |

[商店原图与上传顺序](docs/marketing/v1.5.0/README.md)

## 数据与隐私

- 浏览器本地保存自选、持仓、交易、预警、AI 历史、设置和 Skill。工具栏隐私按钮可隐藏界面上的持仓金额、数量及交易备注。
- 行情源会收到标的代码等查询信息。主动运行 AI 或 OCR 时，分析上下文或图片会发送给用户配置的模型服务。
- JSON 备份默认去除 API Key 和 Token，仍包含交易与对话等本地数据。 [隐私政策](privacy.html)

本项目用于信息查看与个人研究。
