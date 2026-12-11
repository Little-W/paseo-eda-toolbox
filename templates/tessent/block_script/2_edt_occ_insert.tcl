# 门级 EDT 与 OCC 插入。EDT 配置扫描数据通道，OCC 配置移位和捕获时钟。
# 允许从 run.sh 启动，也允许直接用 Tessent 的 -dofile 读取本文件。初次进入时由公共入口加载 TVAR 并验证阶段。
if {![llength [info commands ::project_path]]} {
    if {![info exists ::env(DFT_STAGE)]} {set ::env(DFT_STAGE) edt}
    if {$::env(DFT_STAGE) ni {edt_plan edt}} {error "Invalid DFT_STAGE for [file tail [info script]]"}
    source [file join [file dirname [info script]] run_stage.tcl]
}
# 记录 MBIST 与边界扫描设计 ID 和 EDT 与 OCC 设计 ID。校验已登记的 MBIST 与边界扫描综合网表后再构建 EDT 与 OCC 规格。
set top $TVAR(config,design_name)
set previous $TVAR(config,design_id_mbist)
set id $TVAR(config,design_id_edt)
set mapped [input_file $TVAR(edt,input_netlist)]
require_stage dc_mbist $previous $mapped
# 先检查通道数、列表和时钟控制器，再用正式模式生成后续 DC 参数。
validate_edt_setup
if {$stage eq "edt"} {set dc_args [dc_generate_args $id]}
prepare_stage $stage
# 在映射网表上插入 EDT 与 OCC，输出设计 ID 通常为 rtl_edt。
set_context dft -no_rtl -design_id $id
set source_tsdb [input_dir $tsdb_outdir]
if {$stage eq "edt_plan"} {set tsdb_outdir [file join $output_dir tsdb]}
set_tsdb_output_directory $tsdb_outdir
# 库和宏描述组合需与前一遍映射结果一致。宏接口用于解析边界，不展开行为实现。
foreach lib $TVAR(mbist,celllib) {read_cell_library [input_file $lib]}
foreach lib $TVAR(mbist,mem_lvlib) {read_core_descriptions [input_file $lib]}
foreach model $TVAR(mbist,mem_v) {
    read_verilog [input_file $model] -interface_only -exclude_from_file_dictionary
}
foreach model $TVAR(mbist,scan_ip_v) {
    read_verilog [input_file $model] -exclude_from_file_dictionary
}
# 读取核的完整或接口视图，根据芯片连接保留已有的核内测试实现。
foreach child $TVAR(config,subblock_list) {
    lassign $child child_name child_db child_id child_view
    open_tsdb [input_dir $child_db]
    if {$child_view eq "full"} {
        read_design $child_name -design_id $child_id -verbose
    } else {
        read_design $child_name -design_id $child_id -view $child_view -verbose
    }
}
# 打开 MBIST 与边界扫描阶段使用的项目数据库。read_verilog 读取完整合并网表，read_design -no_hdl 只读辅助数据。
open_tsdb $source_tsdb
read_verilog $mapped
read_design $top -design_id $previous -no_hdl -verbose
# 选定顶层，随后按芯片或物理块分别定义约束与工具展开方式。
set_current_design $top
if {$TVAR(config,design_wrapper) eq "top"} {
    set_design_level chip
} else {
    set_design_level physical_block
}
# 本次专门申请逻辑测试硬件。ltest_en 表示逻辑测试使能。
set_dft_specification_requirements -logic_test on
add_dft_signals ltest_en
# 如为芯片引脚，核对 Tessent 从主端口解析到的 pad 相关测试连接。
# -source_nodes 中列表成员必须与前面的信号逐一对应，顺序为扫描使能、移位时钟和 EDT 更新。
add_dft_signals scan_en test_clock edt_update \
    -source_nodes [list $TVAR(edt,scan_en) $TVAR(edt,test_clock) $TVAR(edt,edt_update)]
# 由已有控制创建移位、捕获与 EDT 时钟。使用报告及波形检查其真实控制路径。
add_dft_signals shift_capture_clock edt_clock -create_from_other_signals
# 加载 EDT 与 OCC 设置并检查设计。通过信号和控制点报告定位端口与实际连接。
project_hook edt,commands_before_drc
check_design_rules
report_dft_signals > [file join $report_dir dft_signals_edt.rpt]
report_dft_control_points > [file join $report_dir dft_control_points_edt.rpt]

# -sri_sib_list 为 OCC 和 EDT 生成关联的访问分段，两类仪器各自保持独立的控制配置。
set dftspec [create_dft_specification -sri_sib_list {occ edt}]
report_config_data $dftspec > [file join $output_dir DftSpecification_edt.spec.1]
lassign $TVAR(edt,longest_chain_range) low high
# 下方大括号内为 Tessent 规格语法。format 将范围、链数、输入和输出数填入单控制器示例。
read_config_data -in $dftspec -from_string [format {
    OCC {
        ijtag_host_interface : Sib(occ);
    }
    EDT {
        ijtag_host_interface : Sib(edt);
        Controller(c0) {
            longest_chain_range : %d, %d;
            scan_chain_count : %d;
            input_channel_count : %d;
            output_channel_count : %d;
        }
    }
} $low $high $TVAR(edt,scan_chain_count) $TVAR(edt,input_channel_count) $TVAR(edt,output_channel_count)]
# 按已核实的层次节点建立每个 OCC 控制器。截取点决定哪些寄存器接收其测试脉冲。
foreach occ_entry $TVAR(occ,clock_intercepts) {
    lassign $occ_entry occ_id clock_node
    set occ_wrapper [add_config_element OCC/Controller($occ_id) -in $dftspec]
    set_config_value clock_intercept_node -in $occ_wrapper $clock_node
}

# 分别绑定输入与输出。通道编号从 1 开始，按 TVAR 列表原顺序映射到测试机。
foreach {side kind direction} {in EdtChannelsIn input out EdtChannelsOut output} {
    set i 0
    foreach port $TVAR(edt,channel_$side) {
        incr i
        set relative EDT/Controller(c0)/Connections/${kind}($i)
        if {[get_config_elements $relative -in_wrapper $dftspec -count] == 0} {
            # 下方大括号内为 Tessent 规格语法。format 将范围、链数、输入和输出数填入单控制器示例。
            read_config_data -in $dftspec/EDT/Controller(c0) -from_string "Connections +{ ${kind}($i) {} }"
        }
        # 芯片复用时查询辅助节点并要求唯一结果。专用端口直接使用实际逻辑端口。
        if {$TVAR(edt,shared_pad_channels) eq "yes"} {
            set pin [get_single_name [get_auxiliary_pins $port -direction $direction]]
            if {$pin eq ""} {error "Missing auxiliary $direction node for $port"}
        } else {
            set pin $port
        }
        # 已明确配置路径后设定绑定节点。require_cfg 先确认该路径只对应一个配置对象。
        set_config_value port_pin_name -in_wrapper [require_cfg $dftspec $relative] $pin
    }
}
# 保存项目修改后的实际规格。一同验证通道、OCC 截取点、静态信号和访问分段。
project_hook edt,commands_after_dftspec
report_config_data $dftspec > [file join $output_dir DftSpecification_edt.spec.2]
# 计划阶段止于规格检查。正式插入执行下一条 process 命令并提取 ICL。
process_dft_specification -validate_only
require_outputs [file join $output_dir DftSpecification_edt.spec.2]
if {$stage eq "edt_plan"} {return}
process_dft_specification
extract_icl
# 生成 EDT 与 OCC 的 DC 启动文件。运行 dc_edt 或 accept_dc_edt 登记完整综合网表后再执行扫描链插入。
run_synthesis {*}$dc_args
flow_record edt $id
