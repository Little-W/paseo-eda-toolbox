# Tcl 阶段分派入口。run.sh 为每次调用设置 DFT_STAGE 并启动对应进程。

# 采用当前脚本的目录定位公共函数和所有阶段文件，避免依赖调用者的工作目录。
set script_dir [file dirname [file normalize [info script]]]
# 将配置错误和工具错误统一返回给调用者。日志保留 Tcl 错误的调用位置。
if {[catch {
    if {![info exists ::env(DFT_STAGE)]} {error "Set DFT_STAGE through run.sh"}
    # 默认使用工程根目录的 top_setup.tcl，也允许从环境变量指定独立配置。
    if {![info exists ::env(TVAR_SETUP)]} {set ::env(TVAR_SETUP) [file join $script_dir .. top_setup.tcl]}
    set stage $::env(DFT_STAGE)
    # 先建立公共路径和检查函数，再读取项目的 TVAR 内容。
    source [file join $script_dir flow_io.tcl]
    source $::env(TVAR_SETUP)
    if {$TVAR(config,design_wrapper) ni {top block}} {error "Use top or block for config,design_wrapper"}
    if {![regexp {^[A-Za-z_][A-Za-z0-9_]*$} $TVAR(config,design_name)]} {error "Invalid design name"}
    # 每个插入或关联输出分别使用独立 design ID，防止扫描和后端数据混淆。
    set design_ids [list $TVAR(config,design_id_mbist) $TVAR(config,design_id_edt) $TVAR(config,design_id_scan) $TVAR(config,design_id_post)]
    foreach design_id $design_ids {
        if {![regexp {^[A-Za-z_][A-Za-z0-9_]*$} $design_id]} {error "Invalid design ID: $design_id"}
    }
    require_unique $design_ids "design IDs"
    # 按阶段调用 MBIST 与边界扫描插入、EDT 与 OCC 插入、DC 综合、扫描链插入或指定的 ATPG 模式。
    switch -- $stage {
        mbist_plan - mbist_pattern_plan - mbist {set script 1_bsd_mbist_insert.tcl}
        dc_mbist - dc_edt - accept_dc_mbist - accept_dc_edt {set script 3_dc_handoff.tcl}
        edt_plan - edt {set script 2_edt_occ_insert.tcl}
        scan_plan - scan - atpg_dc - atpg_ac - atpg_post_dc - atpg_post_ac {set script 4_scan_atpg.tcl}
        reta {set script 5_retarget_atpg.tcl}
        post_import {set script 6_post_layout_import.tcl}
        default {error "Unknown DFT stage: $stage"}
    }
    # 在当前工具会话中执行所选阶段。早期计划分支可提前返回，成功后正常结束进程。
    source [file join $script_dir $script]
    if {[info exists ::dft_completion_file]} {
        set completed [open $::dft_completion_file {WRONLY CREAT EXCL}]
        puts $completed $stage
        close $completed
    }
} message options]} {
    puts stderr [dict get $options -errorinfo]
    exit 1
}
exit 0
