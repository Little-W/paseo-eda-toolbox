# 复制为 config/local.tcl 后按实际设计填写。相对路径从脚本包根目录计算。
# 本文件在 config/project.tcl 和项目覆盖文件之后读取。

# MBIST。填写项目库、存储器实例和测试时钟。MBIST 预览生成向量规格后，填写其中的目标路径。
# set TVAR(mbist,mem_lvlib) {models/sram.tcd_memory}
# set TVAR(mbist,mem_v) {models/sram.v}
# set TVAR(mbist,expected_instances) {u_sram}
# set TVAR(mbist,clock_define) {{clk 10ns mem_clk}}
# set TVAR(mbist,pattern_targets) {Patterns(MemoryBist_P1)/TestStep(run_time_prog)/MemoryBist}
# set TVAR(mbist,commands_after_patspec) {hooks/mbist_patterns.example.tcl}

# 芯片级工程的 TAP 可选 trst。需要读取子核时，将其 TSDB、设计 ID 和视图填入对应记录。
# set TVAR(mbist,tap_ports) {{tck tck} {tms tms} {tdi tdi} {tdo tdo}}
# set TVAR(config,subblock_list) {{core inputs/core-tsdb rtl_mbist interface}}

# EDT 通道顺序应与测试机端口顺序一致。通道数默认按列表长度计算。
# set TVAR(edt,scan_en) scan_en
# set TVAR(edt,test_clock) scan_clk
# set TVAR(edt,edt_update) edt_update
# set TVAR(edt,channel_in) {edt_in0 edt_in1}
# set TVAR(edt,channel_out) {edt_out0 edt_out1}
# set TVAR(edt,scan_chain_count) 32
# set TVAR(edt,longest_chain_range) {85 115}
# set TVAR(occ,clock_intercepts) {{occ_clk clk}}

# 按插入阶段填写实际完整综合网表。dc_merged_mbist 对应 MBIST 与边界扫描，dc_merged_edt 对应 EDT 与 OCC。留空时使用 results 下的默认路径。
# set TVAR(config,dc_merged_mbist) results/mbist_merged.v
# set TVAR(config,dc_merged_edt) results/edt_merged.v

# 核查 OCC 发射和捕获波形后，方可启用转换故障 ATPG。
# set TVAR(atpg,fast_capture_reviewed) yes
# set TVAR(atpg,static_signals) {{test_mode 1}}

# 重定向只适用于芯片级工程。先准备子核 ATPG 模式和 TSDB。
# set TVAR(reta,subblock_list) {{core inputs/core-tsdb gate_scan}}
# set TVAR(reta,core_instance) u_core
# set TVAR(reta,core_module) core
# set TVAR(reta,core_mode) atpg_dc
# set TVAR(reta,commands_before_drc) {hooks/reset_inactive.example.tcl}

# 核对最终扫描链顺序、通道和仪器层次后，导入布线后网表和约束。
# set TVAR(layout,design_netlist) inputs/post_route.v
# set TVAR(atpg_post,scan_sdc) inputs/post_route_scan.sdc
# set TVAR(atpg_post,func_sdc) inputs/post_route_functional.sdc
# set TVAR(atpg_post,scan_modes_reviewed) yes
