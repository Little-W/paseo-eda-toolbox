# 工程 I/O 与检查函数。这里处理文件、阶段登记和参数，DFT 操作保留在各阶段脚本。

# 路径以配置根目录解释。绝对路径保持独立，不受脚本切换到 DC 构建目录影响。
proc project_path {p} {
    if {$p eq ""} {error "Empty required path"}
    return [file normalize [file join $::project_dir $p]]
}
# 读取前要求输入是可读的普通文件，避免把目录、空路径或残缺交付交给工具。
proc input_file {p} {
    set f [project_path $p]
    if {![file isfile $f] || ![file readable $f]} {error "Missing or unreadable input: $f"}
    return $f
}
# 用于 TSDB 和构建目录，检查其真实存在。
proc input_dir {p} {
    set d [project_path $p]
    if {![file isdirectory $d]} {error "Missing input directory: $d"}
    return $d
}
# 依照 TVAR 中的顺序读取项目 Tcl。使用全局作用域，让扩展可以访问当前规格和顶层变量。
proc project_hook {key} {
    foreach f $::TVAR($key) {
        set p [input_file $f]
        puts "Applying TVAR($key): $p"
        uplevel #0 [list source $p]
    }
}
# 通过列表长度比较检查是否重复。原始顺序不改变，通道编号因此仍按测试机映射。
proc require_unique {values description} {
    if {[llength $values] != [llength [lsort -unique $values]]} {error "Duplicate $description: $values"}
}
# 在指定根对象下统计相对路径匹配数。仅当匹配一个时返回该配置路径。
proc require_cfg {root path} {
    set n [get_config_elements $path -in_wrapper $root -count]
    if {$n != 1} {error "Expected one $path in $root, found $n"}
    return "$root/$path"
}
source [file join [file dirname [file normalize [info script]]] result_checks.tcl]
proc netlist_signature {f} {
    if {$f eq ""} {return {}}
    require_outputs $f
    return [lindex [exec sha256sum < $f] 0]
}
# 每阶段将登记文件保存在 output 根目录，避免与报告目录中的文件混淆。
proc stage_receipt {name} {
    return [file join [project_path $::TVAR(config,output_dir)] ".$name.receipt"]
}
# 写入顶层、设计 ID、网表路径和摘要。先写临时文件，再替换对应的完成记录。
proc flow_record {name design_id {netlist ""}} {
    set p [stage_receipt $name]
    set dependencies {}
    if {[info exists ::stage_dependencies]} {set dependencies $::stage_dependencies}
    set record [list $::TVAR(config,design_name) $design_id $netlist [netlist_signature $netlist] \
        "[pid]-[clock microseconds]" $dependencies]
    if {[info exists ::dft_completion_file]} {
        set dest [open "$::dft_completion_file.path" {WRONLY CREAT EXCL}]
        puts -nonewline $dest "$p\x00"
        close $dest
        set f [open "$::dft_completion_file.receipt" {WRONLY CREAT EXCL}]
        puts $f $record
        close $f
        return
    }
    set f [open "$p.tmp" w]
    puts $f $record
    close $f
    file rename -force "$p.tmp" $p
}
# 下游按相同方法计算期望值。任何设计身份、路径或文件内容变更都终止当前流程。
proc read_stage_record {name {ancestors {}}} {
    if {$name in $ancestors} {error "Circular DFT stage dependency: $name"}
    set f [open [input_file [stage_receipt $name]] r]
    try {
        set rec [string trim [read $f]]
    } finally {
        close $f
    }
    if {[llength $rec] ni {4 6}} {error "Invalid DFT stage record: $name"}
    foreach {parent signature} [lindex $rec 5] {
        if {[netlist_signature [stage_receipt $parent]] ne $signature} {
            error "Stage $name requires the previous $parent run; repeat $name"
        }
        read_stage_record $parent [linsert $ancestors end $name]
    }
    return $rec
}
proc require_stage {name design_id {netlist ""}} {
    set rec [read_stage_record $name]
    set expected [list $::TVAR(config,design_name) $design_id $netlist [netlist_signature $netlist]]
    if {[lrange $rec 0 3] ne $expected} {error "Stage $name input has changed: $rec"}
    dict set ::stage_dependencies $name [netlist_signature [stage_receipt $name]]
}
# 为报告和产品文件各建独立阶段目录，保留既有结果。TSDB 可以在同一工程按 design ID 共享。
proc prepare_stage {stage} {
    set ::report_dir [file join [project_path $::TVAR(config,report_dir)] $stage]
    set ::output_dir [file join [project_path $::TVAR(config,output_dir)] $stage]
    foreach d [list $::report_dir $::output_dir] {
        if {[file exists $d]} {error "Stage directory exists: $d. Archive it before an explicit rerun."}
    }
    file mkdir $::report_dir $::output_dir
    file delete [stage_receipt $stage]
    set ::tsdb_outdir [project_path $::TVAR(config,tsdb_dir)]
}
# 在生成规格前校验动态端口和数据端口唯一性、链数、链长范围以及 OCC 节点。
proc validate_edt_setup {} {
    global TVAR AuxInputPorts AuxOutputPorts
    if {$TVAR(edt,shared_pad_channels) ni {yes no}} {error "Use yes or no for edt,shared_pad_channels"}
    foreach p [list $TVAR(edt,scan_en) $TVAR(edt,test_clock) $TVAR(edt,edt_update)] {
        if {[llength $p] != 1 || $p eq ""} {error "Specify one port for each dynamic EDT signal"}
    }
    require_unique [concat $AuxInputPorts $AuxOutputPorts] "control and channel ports"
    # 输入与输出分开核对，允许两侧不同，但计数必须分别对应其端口列表。
    foreach {side key} {in input out output} {
        set n $TVAR(edt,${key}_channel_count)
        if {![string is integer -strict $n] || $n < 1 || $n != [llength $TVAR(edt,channel_$side)]} {
            error "EDT $side channel count does not match the port list"
        }
    }
    if {![string is integer -strict $TVAR(edt,scan_chain_count)] || $TVAR(edt,scan_chain_count) < 1} {
        error "Invalid EDT chain count"
    }
    lassign $TVAR(edt,longest_chain_range) lo hi
    if {[llength $TVAR(edt,longest_chain_range)] != 2 ||
        ![string is integer -strict $lo] || ![string is integer -strict $hi] || $lo < 1 || $hi < $lo} {
        error "Invalid EDT longest chain range"
    }
    # 控制器 ID 与截取点分别查重。多时钟域按实际时钟结构填写。
    set ids {}; set nodes {}
    foreach row $TVAR(occ,clock_intercepts) {
        if {[llength $row] != 2} {error "OCC rows must contain a controller ID and a clock node"}
        lassign $row id node
        if {![regexp {^[A-Za-z_][A-Za-z0-9_]*$} $id] || $node eq ""} {error "Invalid OCC controller ID or node"}
        lappend ids $id
        lappend nodes $node
    }
    if {![llength $ids]} {error "Supply at least one OCC controller"}
    require_unique $ids "OCC controller IDs"
    require_unique $nodes "OCC clock nodes"
    if {$TVAR(edt,shared_pad_channels) eq "yes" && $TVAR(config,design_wrapper) ne "top"} {
        error "The shared-pad configuration uses chip boundary scan"
    }
}
# 构造传给 Tessent run_synthesis 的参数列表。星号展开在调用处逐项传递。
proc dc_generate_args {design_id} {
    global TVAR
    # 在编译前处理多端口网络和常量，编译后整理 Verilog 层次名。项目可追加必要的 DC 文件。
    set before [list {set_fix_multiple_port_nets -all -buffer_constants}]
    set after [list {change_names -hierarchy -rules verilog}]
    foreach f $TVAR(config,dc_before_compile) {lappend before [list source [input_file $f]]}
    foreach f $TVAR(config,dc_after_compile) {lappend after [list source [input_file $f]]}
    # -generate_scripts_only 只准备外部 DC 脚本，不在此等待综合完成。
    return [list -design_name $TVAR(config,design_name) -design_id $design_id \
        -generate_scripts_only -synthesis_tool dc_shell \
        -startup_file [input_file $TVAR(config,synthesis_file)] \
        -synthesis_output_directory [project_path $TVAR(config,synthesis_outdir)] \
        -compilation_options $TVAR(config,compilation_options) \
        -pre_compilation_commands $before \
        -post_compilation_commands $after]
}
