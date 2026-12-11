# 本地测试用的模拟 Tcl 接口。它记录工具调用并生成最少的测试文件，不计算电路、时序或覆盖率。

# 记录命令与参数。参数转为 Base64，令多行字符串、空格和括号都可以稳定地由 Python 读取。
proc event {name args} {
    set encoded {}
    foreach arg $args {lappend encoded [binary encode base64 -maxlen 0 [encoding convertto utf-8 $arg]]}
    puts "CALL|$name|[join $encoded |]"
    # 测试指定步骤出现错误时，下游是否停止并且不写正式登记。
    if {[info exists ::env(MOCK_FAIL)] && $name eq $::env(MOCK_FAIL)} {error "Requested tool failure in $name"}
    # 按测试需要模拟库、配置对象、报告、网表和综合输出的基本调用，请勿将这些结果用于设计。
    switch -- $name {
        set_tsdb_output_directory {
            file mkdir [lindex $args 0]
        }
        open_tsdb {
            if {![file isdirectory [lindex $args 0]]} {error "TSDB missing"}
        }
        create_dft_specification {return {DftSpecification(mock,id)}}
        create_patterns_specification {return {PatternsSpecification(mock,id)}}
        # 模拟按相对路径读取配置数量，包括目标不存在和 EDT 子项尚未创建。
        get_config_elements {
            set rel [lindex $args 0]
            if {[string match *missing* $rel]} {return 0}
            if {[string match {EDT/Controller(c0)/Connections/*} $rel]} {
                return [expr {[info exists ::mock_wrapper($rel)] ? 1 : 0}]
            }
            if {$rel eq "BoundaryScan/AuxiliaryInputOutputPorts"} {return [info exists ::mock_aux]}
            return 1
        }
        read_config_data {
            if {[regexp {((EdtChannelsIn|EdtChannelsOut)\([0-9]+\))} [lindex $args end] -> node]} {
                set ::mock_wrapper(EDT/Controller(c0)/Connections/$node) 1
            }
            if {[string match {*AuxiliaryInputOutputPorts*} [lindex $args end]]} {set ::mock_aux 1}
        }
        add_config_element {return "[lindex $args end]/[lindex $args 0]"}
        get_memory_instances {
            if {[info exists ::env(MOCK_MEMORIES)]} {return $::env(MOCK_MEMORIES)}
            return {u_sram}
        }
        get_name_list - get_single_name {return [lindex $args 0]}
        get_auxiliary_pins {return "aux/[lindex $args 0]"}
        get_icl_module {return edt_module}
        get_instance {
            if {[info exists ::env(MOCK_EDT)]} {return $::env(MOCK_EDT)}
            return u_edt
        }
        write_patterns {
            set file [lindex $args 0]
            set f [open $file w]
            if {[file extension $file] eq ".stil"} {
                puts $f {STIL 1.0;}
                if {![info exists ::env(MOCK_EMPTY_STIL)]} {
                    puts $f {Pattern "sample" { V { si = 0; } }}
                }
            } else {
                puts $f {module test_patterns; endmodule}
            }
            close $f
        }
        report_statistics {
            set f [open [lindex $args end] w]
            puts $f [expr {[info exists ::env(MOCK_EMPTY_COVERAGE)] ? "Coverage report" : "test_coverage 95%"}]
            close $f
        }
        write_design {
            if {![string match -* [lindex $args 0]]} {
                set f [open [lindex $args 0] w]
                puts $f "local test output: $name"
                close $f
            }
        }
        # 生成只输出虚拟 Verilog 的 shell 文件，用于核查两次 DC 交接的路径和调用顺序。
        run_synthesis {
            foreach key {-design_name -design_id -synthesis_output_directory} {
                set i [lsearch -exact $args $key]
                if {$i < 0} {error "Missing synthesis argument $key"}
                set value($key) [lindex $args [expr {$i + 1}]]
            }
            set dir [file join $value(-synthesis_output_directory) "$value(-design_name)_$value(-design_id).synthesis_dc_shell"]
            file mkdir $dir
            set f [open [file join $dir synthesis.script] w]
            puts $f [format {printf 'module %s(); endmodule\n' > "$MOCK_DC_RESULT"} $value(-design_name)]
            close $f
        }
        default {
            set mark [lsearch -exact $args >]
            if {$mark >= 0} {
                set f [open [lindex $args [expr {$mark+1}]] w]
                puts $f "local test output: $name"
                close $f
            }
        }
    }
}
# 为被验证的 Tessent 命令安装模拟 Tcl 过程，保留独立测试对未知命令的检查。
foreach cmd {
    set_context set_tsdb_output_directory read_cell_library read_core_descriptions read_verilog
    open_tsdb read_design set_current_design set_design_level set_dft_specification_requirements
    read_def set_attribute_value add_clocks add_dft_signals set_boundary_scan_port_options check_design_rules
    report_dft_signals report_dft_clock_enables report_dft_control_points report_black_boxes
    report_memory_instances get_name_list get_memory_instances set_config_value set_defaults_value
    create_dft_specification report_config_data get_config_elements read_config_data add_config_element
    process_dft_specification extract_icl create_patterns_specification process_patterns_specification
    set_simulation_library_sources run_testbench_simulations check_testbench_simulations run_synthesis
    get_auxiliary_pins get_single_name set_drc_handling report_drc_rules set_test_point_analysis analyze_test_points
    report_test_points get_icl_module get_instance add_scan_mode analyze_scan_chains report_scan_chains
    insert_test_logic report_scan_cells write_design set_current_mode import_scan_mode set_static_dft_signal_values
    set_test_setup_icall report_test_setup_icall set_system_mode report_clocks set_fault_type
    add_faults create_patterns report_statistics write_tsdb_data write_patterns add_core_instances
    report_core_descriptions read_patterns add_input_constraints
} {
    proc $cmd args [format {event %s {*}$args} $cmd]
}
# 运行当前被测阶段入口。来自工具的流程逻辑与命令参数均与教程脚本相同。
source [lindex $argv 0]
