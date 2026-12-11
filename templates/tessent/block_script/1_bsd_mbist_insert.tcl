# MBIST 与边界扫描插入。依据宏模型和测试时钟建立 MBIST，芯片分支还实现 TAP 与边界扫描。
# 允许从 run.sh 启动，也允许直接用 Tessent 的 -dofile 读取本文件。初次进入时由公共入口加载 TVAR 并验证阶段。
if {![llength [info commands ::project_path]]} {
    if {![info exists ::env(DFT_STAGE)]} {set ::env(DFT_STAGE) mbist}
    if {$::env(DFT_STAGE) ni {mbist_plan mbist_pattern_plan mbist}} {error "Invalid DFT_STAGE for [file tail [info script]]"}
    source [file join [file dirname [info script]] run_stage.tcl]
}
# 读取本次顶层与MBIST 与边界扫描的设计 ID，后续状态记录和综合使用同一个标识。
set top $TVAR(config,design_name)
set id $TVAR(config,design_id_mbist)
# 物理块至少要启用 MBIST。芯片可以只实现 BoundaryScan，不强制存在本层存储器。
if {$TVAR(config,design_mbist) ni {yes no}} {error "Set config,design_mbist to yes or no"}
if {$TVAR(config,design_mbist) eq "no" && $TVAR(config,design_wrapper) eq "block"} {
    error "No pass-1 hardware selected for $top"
}
if {$TVAR(config,design_syn_tool) ne "DC"} {error "The mapped flow uses Design Compiler"}
# 正式运行前检查 DC 配置文件、编译选项与生成目录。两个计划模式不要求执行综合。
if {$stage eq "mbist"} {set dc_args [dc_generate_args $id]}
# 周期阈值只用于 auto 策略，避免同时给出固定策略和阈值。
if {$TVAR(mbist,use_multicycle_paths_period_threshold) ne "" && $TVAR(mbist,use_multicycle_paths) ne "auto"} {
    error "Set a period threshold only with use_multicycle_paths=auto"
}
if {$TVAR(edt,shared_pad_channels) eq "yes"} {validate_edt_setup}
# 在芯片层核查 TAP 端口，随后按当前分支设置工具层级和实际需要的测试硬件。
if {$TVAR(config,design_wrapper) eq "top"} {
    set tap_roles {}; set tap_ports {}
    foreach entry $TVAR(mbist,tap_ports) {
        if {[llength $entry] != 2} {error "TAP entries must contain a role and a port"}
        lassign $entry role port
        if {$role ni {tck tms tdi tdo trst} || $port eq ""} {error "Invalid TAP mapping: $entry"}
        lappend tap_roles $role
        lappend tap_ports $port
    }
    require_unique $tap_roles "TAP roles"
    require_unique $tap_ports "TAP ports"
    foreach role {tck tms tdi tdo} {
        if {$role ni $tap_roles} {error "Missing TAP role: $role"}
    }
}
# 只在启用 MBIST 时检查宏清单、设置存储器配置或应用具体测试向量步骤。
if {$TVAR(config,design_mbist) eq "yes"} {
    foreach key {mem_lvlib mem_v clock_define expected_instances} {
        if {![llength $TVAR(mbist,$key)]} {error "Required MBIST field is empty: $key"}
    }
    require_unique $TVAR(mbist,expected_instances) "memory instance names"
    if {$TVAR(mbist,reduced_address_count) ni {on off} ||
        $TVAR(mbist,pattern_usage) ni {signoff manufacturing}} {error "Invalid MBIST patterns setting"}
    if {$TVAR(mbist,pattern_usage) eq "manufacturing" && $TVAR(mbist,reduced_address_count) ne "off"} {
        error "Manufacturing patterns require full address coverage"
    }
    if {![llength $TVAR(mbist,pattern_targets)] && $stage eq "mbist"} {error "Specify MBIST pattern targets"}
}
if {![llength $TVAR(mbist,celllib)]} {error "Supply the Tessent cell libraries"}
# 创建阶段独立的报告和输出目录。预览模式使用独立 TSDB，不修改正式项目的 ICL。
prepare_stage $stage
if {$stage ne "mbist"} {set tsdb_outdir [file join $output_dir tsdb]}
# 原始设计已经映射，使用 -no_rtl。design ID 只用于记录此次插入结果。
set_context dft -no_rtl -design_id $id
set_tsdb_output_directory $tsdb_outdir

# 标准单元和 IO 的 Tessent 模型描述逻辑、测试功能及引脚属性。
foreach lib $TVAR(mbist,celllib) {read_cell_library [input_file $lib]}
# Memory TCD 描述宏引脚、读写时序、合法操作与修复资源，不负责替代仿真行为模型。
foreach lib $TVAR(mbist,mem_lvlib) {read_core_descriptions [input_file $lib]}
# 宏 Verilog 仅按接口读入，并排除在待综合文件清单之外。真实仿真使用另配的行为或门级模型。
foreach model $TVAR(mbist,mem_v) {
    read_verilog [input_file $model] -interface_only -exclude_from_file_dictionary
}
# 加载现有可测试 IP 的模型，并让项目自己的构建流程管理其映射与交付。
foreach model $TVAR(mbist,scan_ip_v) {
    read_verilog [input_file $model] -exclude_from_file_dictionary
}
# 读取需要的子核 TSDB 和指定视图。interface 视图保留集成所需接口，full 读取完整子设计。
foreach child $TVAR(config,subblock_list) {
    if {[llength $child] != 4} {error "Child rows must be {module TSDB design_id view}"}
    lassign $child child_name child_db child_id child_view
    open_tsdb [input_dir $child_db]
    if {$child_view ni {full interface}} {error "Unsupported child view: $child_view"}
    if {$child_view eq "full"} {
        read_design $child_name -design_id $child_id -verbose
    } else {
        read_design $child_name -design_id $child_id -view interface -verbose
    }
}
# 选择 MBIST 与边界扫描插入的起点。若配置前置 TSDB，按其设计 ID 读取。否则读功能映射网表。
if {$TVAR(config,pre_dft_tsdb) ne ""} {
    open_tsdb [input_dir $TVAR(config,pre_dft_tsdb)]
    read_design $top -design_id $TVAR(config,pre_dft_id) -verbose
} else {
    read_verilog [input_file $TVAR(config,design_netlist)]
}
# 先运行需要设计源已加载的扩展，再选定顶层。选定设计后才可进行内部连接修改。
project_hook mbist,commands_before_current_design
set_current_design $top
project_hook mbist,eco_before_drc

# 在芯片层核查 TAP 端口，随后按当前分支设置工具层级和实际需要的测试硬件。
if {$TVAR(config,design_wrapper) eq "top"} {
    set_design_level chip
    # 只在启用 MBIST 时检查宏清单、设置存储器配置或应用具体测试向量步骤。
    if {$TVAR(config,design_mbist) eq "yes"} {
        set_dft_specification_requirements -memory_test on -boundary_scan on
    } else {
        set_dft_specification_requirements -boundary_scan on
    }
    foreach pair $TVAR(mbist,tap_ports) {
        lassign $pair role port
        set_attribute_value $port -name function -value $role
    }
} else {
    set_design_level physical_block
    set_dft_specification_requirements -memory_test on
}
# BISR 仅在宏确有冗余与修复描述时启用。随后检查链的归属、顺序与物理状态。
if {$TVAR(config,design_mbist) eq "yes" && $TVAR(mbist,bisr_policy) ne ""} {
    set_dft_specification_requirements -memory_bisr_chain $TVAR(mbist,bisr_policy)
}
# DEF 可提供位置。硬模块属性用于保护不允许工具改变其内部结构的对象。
foreach def_file $TVAR(config,def) {read_def [input_file $def_file]}
# 时钟记录由节点、周期、标签组成。传给 add_clocks 的 0 表示该测试时钟的关断值。
foreach clk_define_name $TVAR(mbist,clock_define) {
    if {[llength $clk_define_name] != 3} {error "Clock rows must be {node period label}"}
    lassign $clk_define_name clk_name clk_period clk_label
    if {![regexp {^([0-9]+(?:\.[0-9]+)?)(ps|ns|us|ms|s)$} $clk_period -> period unit] || $period <= 0} {
        error "Invalid clock period: $clk_period"
    }
    add_clocks 0 $clk_name -period $clk_period -label $clk_label
}
foreach m $TVAR(config,is_hard_module) {
    set_attribute_value $m -name is_hard_module -value 1
}
# 建立工具使用的通用测试控制，再运行项目 DRC 扩展，核对使能、复位及宏的可达时钟。
add_dft_signals all_test
project_hook mbist,commands_before_drc
# 在芯片层核查 TAP 端口，随后按当前分支设置工具层级和实际需要的测试硬件。
if {$TVAR(config,design_wrapper) eq "top"} {
    foreach port $TVAR(mbist,unbsdl_port) {
        set_boundary_scan_port_options $port -cell_options dont_touch
    }
}
# 在生成硬件之前展开当前设计并检查测试条件。规则失败应复查其对应端口和时序单元。
check_design_rules
# 将信号、时钟门控、控制点、黑盒和宏清单分开保存，便于按问题定位。
report_dft_signals > [file join $report_dir dft_signals.rpt]
report_dft_clock_enables -post_drc > [file join $report_dir report_mbist_ICG_fix.rpt]
report_dft_control_points > [file join $report_dir dft_control_points_mbist.list]
report_black_boxes > [file join $report_dir report_mbist_black_box.rpt]
report_memory_instances > [file join $report_dir report_memory_instances.rpt]
# 只在启用 MBIST 时检查宏清单、设置存储器配置或应用具体测试向量步骤。
if {$TVAR(config,design_mbist) eq "yes"} {
    # 按宏实例路径比对预期与识别结果，避免同型号多实例或子核宏被误计。
    set recognized [lsort -unique [get_name_list [get_memory_instances]]]
    if {$recognized ne [lsort $TVAR(mbist,expected_instances)]} {
        error "Memory inventory differs from TVAR(mbist,expected_instances): $recognized"
    }
}

# 同步器策略仅用于已确认允许用 RTL 实现的技术库。
# 这是工艺特定的同步器选择。若不显式启用，则保留该环境的库策略和复位实现。
if {$TVAR(mbist,rtl_synchronizer_policy) eq "rtl_no_reset"} {
    set_config_value /DefaultsSpecification(user)/DftSpecification/use_rtl_cells off
    set_config_value /DefaultsSpecification(user)/DftSpecification/use_rtl_synchronizer_cell on
    set_config_value /DefaultsSpecification(user)/DftSpecification/use_synchronizer_cell_with_reset off
} elseif {$TVAR(mbist,rtl_synchronizer_policy) ne ""} {
    error "Unknown synchronizer policy"
}
# 只在启用 MBIST 时检查宏清单、设置存储器配置或应用具体测试向量步骤。
if {$TVAR(config,design_mbist) eq "yes"} {
    # 从项目选项取得值并写入默认配置层。空值保留现有策略，ControllerOptions 控制具体控制器属性。
    foreach {key relative} {
        max_power_per_step max_power_per_step
        max_memories_per_step max_memories_per_step
        max_steps_per_controller max_steps_per_controller
        max_test_time_per_controller max_test_time_per_controller
        clock_partitioning clock_partitioning
        comparator_location ControllerOptions/comparator_location
        algorithm ControllerOptions/algorithm
        operation_set ControllerOptions/operation_set
        scan_bypass_logic MemoryInterfaceOptions/scan_bypass_logic
        use_multicycle_paths ControllerOptions/use_multicycle_paths
        use_multicycle_paths_period_threshold ControllerOptions/use_multicycle_paths_period_threshold
    } {
        set value $TVAR(mbist,$key)
        if {$value eq ""} {continue}
        set property DftSpecification/MemoryBist/$relative
        switch -- $TVAR(mbist,defaults_api) {
            config_value {set_config_value /DefaultsSpecification(user)/$property $value}
            defaults_value {set_defaults_value $property $value}
            default {error "Unknown MemoryBIST defaults API"}
        }
    }
}
# 创建当前设计的实例规格。先记录工具生成值，再加入辅助端口和局部修改。
set dftspec [create_dft_specification]
report_config_data $dftspec > [file join $output_dir DftSpecification_mbist.spec.1]
# 在芯片层核查 TAP 端口，随后按当前分支设置工具层级和实际需要的测试硬件。
if {$TVAR(config,design_wrapper) eq "top"} {
    # 此字段限制供逻辑测试使用的边界扫描分段，并不设置 EDT 内部链长。
    set_config_value $dftspec/BoundaryScan/max_segment_length_for_logictest $TVAR(bscan,max_segment_length_for_logictest)
    if {$TVAR(edt,shared_pad_channels) eq "yes"} {
        # 复用功能引脚时配置辅助输入和输出。若尚无相应 wrapper，先建立再按方向添加端口。
        set aperture BoundaryScan/AuxiliaryInputOutputPorts
        if {[get_config_elements $aperture -in_wrapper $dftspec -count] == 0} {
            read_config_data -in $dftspec/BoundaryScan -from_string {
                AuxiliaryInputOutputPorts {
                    auxiliary_input_ports : ;
                    auxiliary_output_ports : ;
                }
            }
        }
        set aux [require_cfg $dftspec $aperture]
        set_config_value auxiliary_input_ports $AuxInputPorts -in $aux
        set_config_value auxiliary_output_ports $AuxOutputPorts -in $aux
    }
}
# 在正式插入前运行每控制器或宏接口的项目扩展，并保存最终规格与默认值。
project_hook mbist,commands_after_dftspec
report_config_data $dftspec > [file join $output_dir DftSpecification_mbist.spec.2]
report_config_data $dftspec -show_default > [file join $output_dir DftSpecification_mbist_w_all_default.spec]
# 先检查规格，不生成硬件。仅检查模式在此结束，正式阶段才继续插入。
process_dft_specification -validate_only
require_outputs [file join $output_dir DftSpecification_mbist.spec.2]
if {$stage eq "mbist_plan"} {return}
process_dft_specification
# 从实际插入结果提取 IJTAG 仪器访问模型。下方测试向量规格依赖该结构。
extract_icl

# 根据 signoff 或 manufacturing 生成初始测试向量结构。预览阶段只报告真实路径。
set pat_spec [create_patterns_specification $TVAR(mbist,pattern_usage)]
report_config_data $pat_spec > [file join $output_dir pattern_specification_mbist_org.spec]
require_outputs [file join $output_dir pattern_specification_mbist_org.spec]
if {$stage eq "mbist_pattern_plan"} {return}
# PDL、过程文件及运行等待等扩展在指定 wrapper 上生效，随后按项目写入地址范围。
project_hook mbist,commands_after_patspec
# 只在启用 MBIST 时检查宏清单、设置存储器配置或应用具体测试向量步骤。
if {$TVAR(config,design_mbist) eq "yes"} {
    foreach rel $TVAR(mbist,pattern_targets) {
        # 只修改恰好存在一个的目标。若宏或模式变化，先用 mbist_pattern_plan 获取新路径。
        set mem_wrapper [require_cfg $pat_spec $rel]
        set_config_value reduced_address_count -in_wrapper $mem_wrapper $TVAR(mbist,reduced_address_count)
    }
}
report_config_data $pat_spec > [file join $output_dir pattern_specification_mbist_new.spec]
# 将最终规格转换为测试向量及测试平台，生成后的验证范围由测试向量用例和地址设置决定。
process_patterns_specification
# 启用仿真时验证模型可读并检查具体结果。仿真失败不生成后续 DC 交接。
if {$TVAR(mbist,run_simulation) eq "yes" && !$TEV_ENV_GEN_ONLY} {
    set models {}
    foreach f $TVAR(sim,verilog_models) {lappend models [input_file $f]}
    if {![llength $models]} {error "Supply simulator Verilog models"}
    set_simulation_library_sources -v $models
    run_testbench_simulations
    if {[catch {check_testbench_simulations} message options]} {
        check_testbench_simulations -report_status
        return -options $options $message
    }
}
# 此阶段生成 MBIST 与边界扫描的 DC 脚本。下一步运行 dc_mbist 执行综合，或运行 accept_dc_mbist 登记外部综合网表。
run_synthesis {*}$dc_args
input_dir $tsdb_outdir
require_outputs [file join $output_dir pattern_specification_mbist_new.spec]
flow_record mbist $id
