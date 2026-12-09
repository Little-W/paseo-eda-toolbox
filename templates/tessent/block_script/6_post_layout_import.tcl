# 为最终布线网表建立独立设计 ID，以便后续复验。
# 允许从 run.sh 启动，也允许直接用 Tessent 的 -dofile 读取本文件。初次进入时由公共入口加载 TVAR 并验证阶段。
if {![llength [info commands ::project_path]]} {
    if {![info exists ::env(DFT_STAGE)]} {set ::env(DFT_STAGE) post_import}
    if {$::env(DFT_STAGE) ni {post_import}} {error "Invalid DFT_STAGE for [file tail [info script]]"}
    source [file join [file dirname [info script]] run_stage.tcl]
}
# 获取最终顶层和两个 design ID。保留已有 gate_scan，并用 gate_post 标识最终网表。
set top $TVAR(config,design_name)
set scan_id $TVAR(config,design_id_scan)
set id $TVAR(config,design_id_post)
set scan_export [input_file [file join $TVAR(config,output_dir) scan "${top}_scan.v"]]
# 验证此前正式扫描交付。实际扫描顺序或仪器层次变化时先更新对应设计辅助数据。
require_stage scan $scan_id $scan_export
# 只有完成最终结构的核对后才开启该步骤，避免把旧链描述直接套到新网表上。
if {$TVAR(atpg_post,scan_modes_reviewed) ne "yes"} {
    error "Confirm final chain order, instrument hierarchy and mode data before importing layout"
}
# 当前阶段同时核对最终网表、功能 SDC 与扫描 SDC 路径。SDC 不在本阶段执行 STA。
set post_netlist [input_file $TVAR(layout,design_netlist)]
set scan_sdc [input_file $TVAR(atpg_post,scan_sdc)]
set func_sdc [input_file $TVAR(atpg_post,func_sdc)]
prepare_stage $stage
# 按独立 design ID 打开 TSDB，读取实际布线网表与旧设计中可复用的 DFT 数据。
set_context patterns -ijtag -design_id $id
set_tsdb_output_directory $tsdb_outdir
foreach lib $TVAR(mbist,celllib) {read_cell_library [input_file $lib]}
open_tsdb $tsdb_outdir
# 实际电路取自布线结果，-no_hdl 防止覆盖为旧扫描网表。
read_verilog $post_netlist
read_design $top -design_id $scan_id -no_hdl -verbose
set_current_design $top
set_design_level [expr {$TVAR(config,design_wrapper) eq "top" ? "chip" : "physical_block"}]
# 将读入网表与工具数据建立引用。后续 ATPG 重新核对该文件的内容摘要。
write_design -tsdb -softlink_netlist -verbose
# 记录 STA 所需的实际输入路径，供功能和测试模式分别执行时序验证。
set f [open [file join $output_dir sta_inputs.tcllist] w]
puts $f [list $post_netlist $scan_sdc $func_sdc]
close $f
flow_record post_import $id $post_netlist
