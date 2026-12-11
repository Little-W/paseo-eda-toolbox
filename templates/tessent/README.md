# Tessent DFT 脚本包

此脚本包根据《Tessent DFT 工程实操手册》的生产流程模板生成。生成过程不会执行 Tessent 或 Design Compiler。运行示例使用 Linux、Bash、Tcl 8.6、`flock` 和 `sha256sum`。工具路径可通过 `TESSENT_BIN`、`TCLSH_BIN` 设置，Design Compiler 由 Tessent 生成的综合启动脚本调用。

## 准备工程

- `config/project.tcl` 保存生成时填写的顶层、文件路径及设计层级。相对输入路径由 Paseo 以 EDA 项目根目录解析。
- 复制 `config/local.example.tcl` 为 `config/local.tcl`，填写 Memory TCD、宏实例与时钟、TAP、EDT 通道、OCC 及其他本项目设置。也可从 Paseo 指定项目覆盖脚本，再用 `config/local.tcl` 补充设置。覆盖文件中另行填写的相对路径从脚本包根目录计算。只使用可信的 Tcl 配置文件。
- `top_setup.tcl` 列出所有 `TVAR` 设置。按需要准备工艺库、仿真模型和 Design Compiler 启动脚本。`config/dc_setup.example.tcl` 给出了 DC 工艺库配置的结构。

## 运行阶段

使用 `bash run.sh list` 查看 17 个阶段，可按名称或编号启动。每次运行独立启动工具进程。

| 操作           | 阶段                                          | 产物和使用条件                                                                                       |
| -------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 预览 MBIST 规格 | `mbist_plan`、`mbist_pattern_plan`            | DFT 规格、MBIST 测试向量目标。按向量规格填写项目配置。                                               |
| MBIST 与边界扫描插入     | `mbist`                                       | MBIST、可选芯片边界扫描、ICL、测试向量及MBIST 与边界扫描的 DC 脚本。                                             |
| MBIST 与边界扫描综合 | `dc_mbist` 或 `accept_dc_mbist`               | 核查完整综合网表，登记供 EDT 使用的网表。                                                            |
| EDT 与 OCC 插入     | `edt_plan`、`edt`                             | 先检查通道和 OCC，再输出设计、ICL 及EDT 与 OCC 的 DC 脚本。                                                 |
| EDT 与 OCC 综合 | `dc_edt` 或 `accept_dc_edt`                   | 核查完整综合网表，登记供 Scan 使用的网表。                                                           |
| 扫描链插入     | `scan_plan`、`scan`                           | 先检查链规划，再生成带扫描链的网表、链报告和扫描模式。                                               |
| ATPG           | `atpg_dc`、`atpg_ac`                          | 固定型与转换故障覆盖率报告、串行和并行 Verilog 测试平台及 STIL 文件。转换故障要求事先验证 OCC 波形。 |
| 芯片层重定向   | `reta`                                        | 读取子核 TSDB，在芯片顶层生成重定向的 Verilog 和 STIL 测试向量。                                     |
| 布线后复验     | `post_import`、`atpg_post_dc`、`atpg_post_ac` | 核对扫描链与仪器层次后导入布线后网表，生成两类故障的复验向量。                                       |

TSDB、报告、阶段输出、综合交接网表和日志保存在脚本包目录下。外部 DC 交付使用 `accept_dc_*`。阶段记录保存设计名称、设计 ID、网表的 SHA-256 摘要及其依赖的运行记录。重新执行上游阶段后，应重新生成相应的下游结果。`manifest.json` 中的 `requiresAnyOf` 列出可提供当前阶段输入的阶段，空列表表示该阶段直接使用项目输入。请在正式使用前以实际工艺模型验证覆盖率、功能等价性和测试时序。
