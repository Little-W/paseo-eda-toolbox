# 扫描插入与 ATPG 的公共入口。选择阶段决定工具上下文和读取的设计 ID。
# 允许从 run.sh 启动，也允许直接用 Tessent 的 -dofile 读取本文件。初次进入时由公共入口加载 TVAR 并验证阶段。
if {![llength [info commands ::project_path]]} {
    if {![info exists ::env(DFT_STAGE)]} {set ::env(DFT_STAGE) scan}
    if {$::env(DFT_STAGE) ni {scan_plan scan atpg_dc atpg_ac atpg_post_dc atpg_post_ac}} {error "Invalid DFT_STAGE for [file tail [info script]]"}
    source [file join [file dirname [info script]] run_stage.tcl]
}
set top $TVAR(config,design_name)
set scan_id $TVAR(config,design_id_scan)
# Scan 分支读取EDT 与 OCC 综合后登记的网表及辅助数据，禁止用计划阶段代替实际综合交接。
if {$stage in {scan_plan scan}} {
    set previous $TVAR(config,design_id_edt)
    set mapped [input_file $TVAR(edt,mapped_netlist)]
    # 从 EDT 与 OCC 的综合网表登记记录确认顶层、设计 ID、路径和摘要均匹配，才使用该网表。
    require_stage dc_edt $previous $mapped
    # 0 跳过测试点分析。正整数作为数量目标，实际生成数量另查报告。
    set point_num $TVAR(scan,test_point_num)
    if {![string is integer -strict $point_num] || $point_num < 0} {error "Invalid test-point count"}
    prepare_stage $stage
    # 为测试点或普通扫描选择对应命令上下文，也只在启用测试点时运行其分析。
    if {$point_num > 0} {
        set_context dft -scan -test_points -no_rtl -design_id $scan_id
    } else {
        set_context dft -scan -no_rtl -design_id $scan_id
    }
    set source_tsdb [input_dir $tsdb_outdir]
    if {$stage eq "scan_plan"} {set tsdb_outdir [file join $output_dir tsdb]}
    set_tsdb_output_directory $tsdb_outdir
    foreach lib $TVAR(mbist,celllib) {read_cell_library [input_file $lib]}
    open_tsdb $source_tsdb
    foreach tcd_scan $TVAR(scan,mem_tcd_scan) {read_core_descriptions [input_file $tcd_scan]}
    # 关联EDT 与 OCC 合并网表与 rtl_edt 的 ICL、PDL、TCD 等辅助数据。-no_hdl 防止重新载入旧网表。
    read_verilog $mapped
    read_design $top -design_id $previous -no_hdl -verbose
    set_current_design $top

    # 严重等级调整仅用于项目确认的规则。空列表保持工具原有的规则处理。
    foreach rule $TVAR(scan,drc_warning_rules) {set_drc_handling $rule warning}
    # 在分析前设置复位、测试时钟及其他静态信号。随后输出 DRC 失败摘要。
    project_hook scan,commands_before_drc
    # 为测试点或普通扫描选择对应命令上下文，也只在启用测试点时运行其分析。
    if {$point_num > 0} {project_hook tpi,commands_before_drc}
    check_design_rules
    report_drc_rules -fails_summary > [file join $report_dir scan_drc.rpt]
    # 为测试点或普通扫描选择对应命令上下文，也只在启用测试点时运行其分析。
    if {$point_num > 0} {
        # 分析控制点和观察点，核查候选位置、扫描单元数量、时序和功能透明性。
        set_test_point_analysis -total_number $point_num
        analyze_test_points
        report_test_points > [file join $report_dir test_points.rpt]
    }
    # 如配置未指定实例，从 ICL 仪器类型定位压缩器，并转为当前网表层次路径。
    set edt_instance $TVAR(scan,edt_instance)
    if {$edt_instance eq ""} {
        set edt_modules [get_icl_module -filter tessent_instrument_type==mentor::edt]
        foreach module [get_name_list $edt_modules] {
            lappend edt_instance {*}[get_name_list [get_instance -of_module $module]]
        }
    }
    # 本示例只绑定一个 EDT 实例。多控制器设计应显式分配各模式和链。
    if {[llength $edt_instance] != 1} {error "Select one exact EDT instance in TVAR(scan,edt_instance)"}
    # 在已验证的 EDT 实例上建立模式，分析后保存真实链端、长度及分区的计划信息。
    add_scan_mode $TVAR(scan,mode) -edt_instance [lindex $edt_instance 0]
    analyze_scan_chains
    report_scan_chains > [file join $report_dir chains.planned.rpt]
    # 计划模式止于分析报告，不写正式网表和 design ID 登记。
    require_outputs [file join $report_dir chains.planned.rpt]
    if {$stage eq "scan_plan"} {return}
    # 插入扫描单元和连接，并保存实际扫描模式。再导出真实链报告和网表。
    insert_test_logic -write_in_tsdb on
    report_scan_chains > [file join $report_dir chains.actual.rpt]
    report_scan_cells > [file join $report_dir scan_cells.rpt]
    # 插入后扩展适合增加查询和报告。改连线时应重新生成匹配的 TSDB 与网表。
    project_hook scan_tpi,commands_after_insert
    set export [file join $output_dir "${top}_scan.v"]
    write_design $export -verilog -replace
    require_outputs [file join $report_dir chains.actual.rpt] [file join $report_dir scan_cells.rpt]
    flow_record scan $scan_id $export
    return
}

# 下面处理 ATPG，并按每次运行的阶段名独立保存模式。
# ATPG 分支独立读取已完成的 Scan 或布线后数据，分别创建本次 ATPG 模式。
set is_post [string match atpg_post_* $stage]
set is_ac [string match *_ac $stage]
set variant [expr {$is_ac ? "atpg_ac" : "atpg_dc"}]
# 转换故障必须先核实 OCC 发射与捕获波形以及相关时序，再启用快速捕获。
if {$is_ac && $TVAR(atpg,fast_capture_reviewed) ne "yes"} {
    error "Review OCC launch/capture and enable atpg,fast_capture_reviewed before at-speed ATPG"
}
set input_id $scan_id
# 布线后读 gate_post，并校验最终网表摘要。布线前从正式 Scan 结果读取 gate_scan。
if {$is_post} {
    set input_id $TVAR(config,design_id_post)
    set layout [input_file $TVAR(layout,design_netlist)]
    require_stage post_import $input_id $layout
} else {
    set export [input_file [file join $TVAR(config,output_dir) scan "${top}_scan.v"]]
    require_stage scan $scan_id $export
}
prepare_stage $stage
# 选择扫描测试向量生成上下文，并读取能解析最终网表和硬核的测试模型。
set_context patterns -scan -design_id $input_id
set_tsdb_output_directory $tsdb_outdir
foreach lib [concat $TVAR(mbist,celllib) $TVAR(atpg,mem_std_celllib)] {
    read_cell_library [input_file $lib]
}
foreach model $TVAR(atpg,mem_std_v) {
    read_verilog [input_file $model] -exclude_from_file_dictionary
}
open_tsdb $tsdb_outdir
# 设置当前设计与 ATPG 模式。模式名与 Scan 保存的 edt_mode 分工不同。
read_design $top -design_id $input_id -verbose
set_current_design $top
if {$TVAR(atpg,mode_type) eq ""} {
    set_current_mode $stage
} else {
    set_current_mode $stage -type $TVAR(atpg,mode_type)
}
if {$is_ac} {
    # 转换故障用保存的扫描组织，但启用 OCC 快速捕获。固定型分支不加该选项。
    import_scan_mode $TVAR(scan,mode) -fast_capture_mode on -verbose
} else {
    import_scan_mode $TVAR(scan,mode)
}
# 按当前模式设置稳定的测试控制。扫描使能这类分阶段变化的信号不要全程固定。
foreach signal $TVAR(atpg,static_signals) {
    if {[llength $signal] != 2} {error "Static DFT signal rows must be {signal value}"}
    lassign $signal name value
    set_static_dft_signal_values $name $value
}
# 如项目提供启动过程，读取 PDL 后将已验证的过程置于测试设置的前部。
if {$TEV_ATPG_SETUP_SCRIPT_PDL ne ""} {
    source [input_file $TEV_ATPG_SETUP_SCRIPT_PDL]
    set_test_setup_icall my_startup_sequence -append -front
    report_test_setup_icall > [file join $report_dir test_setup_icall.rpt]
}
# 先共同设置，再模式专用设置。此时进入分析前，仍可明确约束测试条件。
project_hook atpg,commands_before_drc
project_hook $variant,commands_before_drc
# 布线后读 gate_post，并校验最终网表摘要。布线前从正式 Scan 结果读取 gate_scan。
if {$is_post} {project_hook atpg_post,commands_before_drc}
# 展开设计并建立测试模型。先检查规则与时钟，再选择故障类型与测试向量生成设置。
set_system_mode analysis
report_drc_rules -fails_summary > [file join $report_dir atpg_drc.rpt]
report_clocks > [file join $report_dir atpg_clocks.rpt]
if {$is_ac} {
    # 转换故障要求发射和捕获关系。项目可在分析后指定与实际 PLL/OCC 匹配的过程。
    set_fault_type transition
    project_hook atpg_ac,commands_after_analysis
} else {
    # 固定型故障按固定 0 或固定 1 建模，不要求目标节点在规定时间内完成转换。
    set_fault_type stuck
}
# 对现有模式的设计范围建立故障表，再生成测试向量并记录故障分类与覆盖统计。
add_faults -all
create_patterns
report_statistics -detailed_analysis > [file join $report_dir coverage.rpt]
# 为后续故障分析或层次测试向量应用保存工具数据库，输出模式与设计 ID 保持独立。
write_tsdb_data -replace
# 单独导出串行链测试，用于逐拍核对扫描端点、移位顺序和压缩通道。
write_patterns [file join $output_dir chain_serial.v] -verilog -serial -pattern_sets chain -replace
# 串行扫描测试向量包含实际装载、捕获和卸载，而并行测试向量便于快速定位捕获与响应问题。
write_patterns [file join $output_dir scan_serial.v] -verilog -serial -pattern_sets scan -replace
write_patterns [file join $output_dir scan_parallel.v] -verilog -parallel -pattern_sets scan -replace
# STIL 供测试机流程转换。完成记录表示测试向量已写出，仿真和生产检查仍由项目执行。
write_patterns [file join $output_dir patterns.stil] -stil -replace
require_atpg_coverage [file join $report_dir coverage.rpt]
require_outputs [file join $output_dir chain_serial.v] \
    [file join $output_dir scan_serial.v] [file join $output_dir scan_parallel.v]
set stil [file join $output_dir patterns.stil]
require_stil_patterns $stil
flow_record $stage $input_id $stil
