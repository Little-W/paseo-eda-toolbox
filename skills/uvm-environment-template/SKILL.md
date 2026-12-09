---
name: uvm-environment-template
description: 根据实际设计接口与规格，生成并适配通用 UVM 验证环境。
---

# 通用 UVM 验证环境

模板目录为 `{{UVM_TEMPLATE_ROOT}}`。它包含 transaction、sequencer、driver、monitor、agent、environment、virtual sequencer、基础测试和一个寄存器访问示例。

## 生成环境

在目标项目目录中运行生成脚本。将参数替换为项目中的实际设计顶层、时钟、复位和时钟周期。

```bash
python3 "{{UVM_TEMPLATE_ROOT}}/scripts/instantiate.py" \
  --dest ./design_tb \
  --prefix design \
  --dut-top design_top \
  --clock clk \
  --reset rst_n \
  --clock-period-ns 10
```

## 适配并运行

1. 根据设计端口修改 `tb/<prefix>_if.sv` 和 `tb/<prefix>_tb.sv`，连接设计实例。
2. 按实际协议实现 driver、monitor 和 sequence。补充参考模型或 scoreboard、断言和功能覆盖率。
3. 更新 `vcs_com/rtl.f`，选择项目使用的仿真器和 UVM 库。
4. 运行编译与仿真，记录退出状态、已执行的检查及其结果。

模板要求使用项目提供的设计源码、UVM 库和仿真器。文件结构和验证步骤见 `references/template-contract.md` 与 `references/verification-checklist.md`。
