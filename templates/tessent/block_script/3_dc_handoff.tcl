# 两遍共用的 DC 综合交接。每次正式插入之后执行一次，或登记项目外部的合并网表。
# 允许从 run.sh 启动，也允许直接用 Tessent 的 -dofile 读取本文件。初次进入时由公共入口加载 TVAR 并验证阶段。
if {![llength [info commands ::project_path]]} {
    if {![info exists ::env(DFT_STAGE)]} {set ::env(DFT_STAGE) dc_mbist}
    if {$::env(DFT_STAGE) ni {dc_mbist dc_edt accept_dc_mbist accept_dc_edt}} {
        error "Invalid DFT_STAGE for [file tail [info script]]"
    }
    source [file join [file dirname [info script]] run_stage.tcl]
}
set top $TVAR(config,design_name)
# 选择本轮所对应的设计 ID 与交接目标：第一遍给 EDT 与 OCC，第二遍给 Scan。
switch -- $stage {
    dc_mbist - accept_dc_mbist {
        set input_stage mbist
        set id $TVAR(config,design_id_mbist)
        set result_key edt,input_netlist
    }
    dc_edt - accept_dc_edt {
        set input_stage edt
        set id $TVAR(config,design_id_edt)
        set result_key edt,mapped_netlist
    }
    default {error "Unknown DC handoff stage: $stage"}
}
# 要求真实插入阶段已完成，计划阶段没有可用的正式记录。另检查对应 TSDB 目录。
require_stage $input_stage $id
set tsdb [input_dir $TVAR(config,tsdb_dir)]
# result 是下游约定的网表路径，produced 是 DC 实际写出的源文件，两者可以不同。
set result [project_path $TVAR($result_key)]
set produced $result
if {$TVAR(config,dc_merged_$input_stage) ne ""} {
    set produced [project_path $TVAR(config,dc_merged_$input_stage)]
}
# 由设计名与 ID 确定生成目录。项目可用 TVAR 指向其实际生成的启动文件。
set build [project_path [file join $TVAR(config,synthesis_outdir) "${top}_${id}.synthesis_dc_shell"]]
set launcher {}
set copy_used {}
set method external
# 正常分支运行综合。accept_dc_* 跳过启动，直接验证外部的有效网表。
if {$stage in {dc_mbist dc_edt}} {
    set method generated_launcher
    # 综合前确认不会将已存在的文件作为新结果，也避免覆盖上一轮的正式交接。
    foreach path [lsort -unique [list $result $produced]] {
        if {[file exists $path]} {error "Move the existing mapped netlist before running DC: $path"}
    }
    # 使用明确指定的启动文件，否则查找生成目录下的 synthesis.script。
    if {$TVAR(config,dc_launcher_$input_stage) ne ""} {
        set launcher [input_file $TVAR(config,dc_launcher_$input_stage)]
        set build [file dirname $launcher]
    } else {
        set launcher [input_file [file join $build synthesis.script]]
    }
    if {$TVAR(config,dc_copy_to_tsdb) ni {yes no}} {error "Use yes or no for config,dc_copy_to_tsdb"}
    file mkdir [file dirname $result] [file dirname $produced]
    puts "DC design: $top, ID: $id"
    puts "DC launcher: $launcher"
    puts "Expected merged netlist: $produced"
    # 生成脚本通常依赖相对文件名，因此在生成目录执行。finally 保证返回原目录。
    set old_pwd [pwd]
    try {
        cd $build
        # 如果真实 DC 启动脚本失败，保留日志并终止交接，不发布完成记录。
        if {[catch {exec sh $launcher >@ stdout 2>@ stderr} message]} {
            error "DC launcher failed: $launcher\n$message"
        }
        # 若生成脚本提供 TSDB 模型安装步骤，须在成功综合之后执行，失败同样终止。
        set copy_script [file join $build file_copy.script]
        if {$TVAR(config,dc_copy_to_tsdb) eq "yes" && [file isfile $copy_script]} {
            if {[catch {exec sh $copy_script >@ stdout 2>@ stderr} message]} {
                error "TSDB model installation failed: $copy_script\n$message"
            }
            set copy_used $copy_script
        }
    } finally {
        cd $old_pwd
    }
}
# 先核查实际合并网表是否存在，再判断文件大小、生成时间和预期顶层。
if {![file isfile $produced] || ![file readable $produced]} {
    error "Merged netlist not found: $produced. Set TVAR(config,dc_merged_$input_stage) to the complete DC output."
}
if {[file size $produced] == 0 || [file mtime $produced] < [file mtime [stage_receipt $input_stage]]} {
    error "Mapped netlist is empty or older than the associated DFT run: $produced"
}

# 该检查用于识别完整交付的顶层，不执行综合网表链接或功能等价验证。
# 逐行识别完整网表中的顶层模块声明，忽略注释，兼容模块名换行和转义写法。
set f [open $produced r]
set has_top 0
set block_comment 0
set prefix {}
set name_re [format {^[[:space:]]*(module|macromodule)[[:space:]]+((automatic|static)[[:space:]]+)?(\\%s|%s)([^[:alnum:]_$]|$)} $top $top]
try {
    while {[gets $f line] >= 0} {
        set code ""
        while {$line ne ""} {
            # 注释内容不参与顶层检查，避免把注释中的 module 声明误当作设计。
            if {$block_comment} {
                set end [string first "*/" $line]
                if {$end < 0} {break}
                set line [string range $line [expr {$end + 2}] end]
                set block_comment 0
            } else {
                set block_start [string first "/*" $line]
                set line_start [string first "//" $line]
                if {$line_start >= 0 && ($block_start < 0 || $line_start < $block_start)} {
                    append code [string range $line 0 [expr {$line_start - 1}]]
                    break
                }
                if {$block_start < 0} {
                    append code $line
                    break
                }
                append code [string range $line 0 [expr {$block_start - 1}]] " "
                set line [string range $line [expr {$block_start + 2}] end]
                set block_comment 1
            }
        }
        if {[string trim $code] eq ""} {continue}
        if {$prefix ne ""} {set code "$prefix $code"}
        if {[regexp $name_re $code]} {set has_top 1; break}
        if {[regexp {^[[:space:]]*(module|macromodule)([[:space:]]+(automatic|static))?[[:space:]]*$} $code]} {
            set prefix $code
        } else {
            set prefix {}
        }
    }
} finally {
    close $f
}
if {!$has_top} {error "Mapped result has no module $top: $produced"}
# 在目标目录暂存复制结果，再改名为正式网表，避免下游误读到未写完的文件。
if {$produced ne $result} {
    if {[file exists $result]} {error "Move the previous handoff netlist before copying: $result"}
    file mkdir [file dirname $result]
    set channel [file tempfile tmp_file [file join [file dirname $result] mapped_handoff_XXXXXX]]
    close $channel
    try {
        file copy -force $produced $tmp_file
        file rename $tmp_file $result
    } finally {
        if {[file exists $tmp_file]} {file delete $tmp_file}
    }
}
# 交接报告分别记录设计、设计 ID、网表来源、目标、TSDB、SHA-256 及所执行的脚本。
set handoff_dir [file join [project_path $TVAR(config,report_dir)] dc_$input_stage]
file mkdir $handoff_dir
set manifest [file join $handoff_dir handoff.tcldict]
set f [open $manifest w]
try {
    puts $f [dict create design $top design_id $id method $method tsdb $tsdb \
        input_stage $input_stage source_netlist $produced handoff_netlist $result \
        sha256 [netlist_signature $result] launcher $launcher copy_script $copy_used]
} finally {
    close $f
}
# 所有检查完成后才发布登记文件。下游读取网表时会重新计算摘要并比较。
flow_record dc_$input_stage $id $result
puts "Registered $id mapped netlist: $result"
puts "Handoff record: $manifest"
