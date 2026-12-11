# 芯片级核测试向量重定向。每次处理一个已交付的核模式。
# 允许从 run.sh 启动，也允许直接用 Tessent 的 -dofile 读取本文件。初次进入时由公共入口加载 TVAR 并验证阶段。
if {![llength [info commands ::project_path]]} {
    if {![info exists ::env(DFT_STAGE)]} {set ::env(DFT_STAGE) reta}
    if {$::env(DFT_STAGE) ni {reta}} {error "Invalid DFT_STAGE for [file tail [info script]]"}
    source [file join [file dirname [info script]] run_stage.tcl]
}
# 读取父层顶层和扫描 design ID。重定向必须在芯片工程中运行。
set top $TVAR(config,design_name)
set chip_id $TVAR(config,design_id_scan)
if {$TVAR(config,design_wrapper) ne "top"} {error "Retargeting runs in the chip project"}
set chip_scan [input_file [file join $TVAR(config,output_dir) scan "${top}_scan.v"]]
# 锁定父层正式扫描网表和完成记录，避免使用尚未插入扫描的设计。
require_stage scan $chip_id $chip_scan
# 分别核对芯片实例名、核模块、源模式及子核 TSDB。根据这些配置定位子核测试向量。
foreach key {core_instance core_module core_mode subblock_list} {
    if {$TVAR(reta,$key) eq ""} {error "Specify reta,$key"}
}
set kind $TVAR(reta,fault_type)
if {$kind ni {stuck transition}} {error "Retargeting expects stuck or transition"}
if {$kind eq "transition" && $TVAR(atpg,fast_capture_reviewed) ne "yes"} {error "Review chip OCC capture before at-speed retargeting"}
prepare_stage $stage
# 选择扫描测试向量重定向上下文，加载父层库和各核的 TSDB。
set_context patterns -scan_retargeting -design_id $chip_id
set_tsdb_output_directory $tsdb_outdir
foreach lib [concat $TVAR(mbist,celllib) $TVAR(atpg,mem_std_celllib)] {
    read_cell_library [input_file $lib]
}
open_tsdb $tsdb_outdir
# 按指定设计 ID 读取 graybox，保留重定向所需边界通路和控制逻辑。
foreach child $TVAR(reta,subblock_list) {
    if {[llength $child] != 3} {error "Retarget core view rows must be {module TSDB design_id}"}
    lassign $child module db design_id
    open_tsdb [input_dir $db]
    read_design $module -design_id $design_id -view graybox
}
# 选定芯片扫描设计及重定向模式，再应用实际测试访问和启动条件。
read_design $top -design_id $chip_id -verbose
set_current_design $top
set_current_mode $TVAR(reta,mode)
project_hook reta,commands_before_drc
if {$kind eq "transition"} {project_hook reta_ac,commands_before_drc}
# 将芯片物理实例与核模块和核 ATPG 模式关联，避免同模块多实例时选错。
add_core_instances -instances [list $TVAR(reta,core_instance)] -core $TVAR(reta,core_module) -mode $TVAR(reta,core_mode)
report_core_descriptions > [file join $report_dir core_descriptions.rpt]
# 建立芯片层模式并检查 DRC。之后只读目标实例及故障类型对应的核测试向量。
set_system_mode analysis
report_drc_rules -fails_summary > [file join $report_dir retarget_drc.rpt]
# 将核测试向量转换为芯片层访问序列。若需要快速捕获，应用已验证的父层时钟过程。
read_patterns -instances [list $TVAR(reta,core_instance)] -fault_type $kind -mode $TVAR(reta,core_mode)
project_hook reta,commands_after_analysis
# 写出芯片端的测试向量供仿真和测试机流程使用，核对芯片引脚次序及启动时间。
write_patterns [file join $output_dir retarget_serial.v] -verilog -serial -replace
# 写出芯片端的测试向量供仿真和测试机流程使用，核对芯片引脚次序及启动时间。
write_patterns [file join $output_dir retarget.stil] -stil -replace
require_outputs [file join $output_dir retarget_serial.v]
set stil [file join $output_dir retarget.stil]
require_stil_patterns $stil
flow_record reta $chip_id $stil
