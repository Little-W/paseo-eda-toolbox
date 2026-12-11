# MBIST 测试向量配置扩展。启用时由 MBIST 与边界扫描插入脚本在创建测试向量规格后读取。

# 所有相对配置路径以本次初始测试向量规格报告为准。
# PDL 路径和目标测试向量路径均存在时，注册初始化过程。仅配置变量不会自动调用 iProc。
if {$TEV_TEST_SETUP_SCRIPT_PDL ne "" && [llength $TVAR(mbist,setup_patterns)]} {
    # 读取项目 PDL，确认其中有 top_setup 过程且匹配当前 ICL 访问结构。
    source [input_file $TEV_TEST_SETUP_SCRIPT_PDL]
    foreach rel $TVAR(mbist,setup_patterns) {
        # 为当前测试向量创建第一个 ProcedureStep，随后加入 iCall。设置 on 表示先运行过程，再应用相应控制设置。
        set step [add_config_element ProcedureStep(top_setup) -replace -first -in [require_cfg $pat_spec $rel]]
        add_config_element iCall(top_setup) -in $step
        set_config_value run_before_dft_control_settings -in $step on
    }
}
# 每条为 {实际 AdvancedOptions 路径 测试过程文件}，引用目标必须唯一。
foreach row $TVAR(mbist,profile_assignments) {
    if {[llength $row] != 2} {error "Profile rows must be {AdvancedOptions_path procfile}"}
    lassign $row rel procfile
    set_config_value procfile_name -in_wrapper [require_cfg $pat_spec $rel] [input_file $procfile]
}
# 每条为 {实际 AdvancedOptions 路径 等待倍率}。只调整指定测试步骤或控制器的等待预算。
foreach row $TVAR(mbist,time_multipliers) {
    if {[llength $row] != 2} {error "Multiplier rows must be {AdvancedOptions_path factor}"}
    lassign $row rel factor
    if {![string is double -strict $factor] || $factor < 1} {error "Time multiplier must be at least one"}
    set_config_value test_time_multiplier -in_wrapper [require_cfg $pat_spec $rel] $factor
}
