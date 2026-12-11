# 项目配置。此文件在 Tessent 或普通 Tcl 会话中先于阶段脚本读取。
# 每个 TVAR(...) 是一个 Tcl 数组元素，逗号仅用于区分字段类别。运行脚本使用字段值调用工具。

# 从当前配置文件计算项目根目录。后续相对路径以此为起点，与启动时的工作目录无关。
set project_dir [file dirname [file normalize [info script]]]

# 一、项目身份、数据目录和综合选项。
# 顶层必须与输入 Verilog 的 module 名一致。芯片覆盖配置可替换名称及配套路径。
set TVAR(config,design_name) {}
# MBIST 与边界扫描插入阶段默认从已映射的功能网表开始。
# 布线后功能模式复验使用同一设计版本的功能 SDC；atpg_post,func_sdc 留空时采用此路径。
set TVAR(config,design_netlist) {}
set TVAR(config,func_sdc) {}
# yes 表示由当前层实现宏测试。block 采用物理块层级，top 才建立芯片级边界扫描。
set TVAR(config,design_mbist) yes
set TVAR(config,design_wrapper) block
# 门级工程使用 DC 映射新增测试逻辑。synthesis_file 是实际 DC 启动配置。
set TVAR(config,design_syn_tool) DC
set TVAR(config,synthesis_file) {}
# 每条记录是 {子核模块 该核TSDB 设计ID 视图}。无下层交付时用空列表。
set TVAR(config,subblock_list) {}
# DEF 列表用于提供物理放置信息。is_hard_module 列表用于标记不可修改的硬模块。
set TVAR(config,def) {}
set TVAR(config,is_hard_module) {}
# pre_dft_tsdb 留空时读原始综合网表。填入时按 pre_dft_id 读取已有的前置 DFT 版本。
set TVAR(config,pre_dft_id) rtl_pre_dft
set TVAR(config,pre_dft_tsdb) {}
# TSDB 保存设计和模式。output 保存规格、测试向量和正式登记文件，Must_check 保存检查报告。
set TVAR(config,tsdb_dir) tsdb_outdir
set TVAR(config,output_dir) output
set TVAR(config,report_dir) Must_check
set TVAR(config,synthesis_outdir) block_script/synthesis_outdir
# MBIST 与边界扫描插入的设计 ID。该阶段读取门级网表，默认 ID 为 rtl_mbist。
set TVAR(config,design_id_mbist) rtl_mbist
# EDT 与 OCC 插入的设计 ID。该阶段读取门级网表，默认 ID 为 rtl_edt。
set TVAR(config,design_id_edt) rtl_edt
# 扫描链插入完成后写入 TSDB 的设计 ID。
set TVAR(config,design_id_scan) gate_scan
# 布线后网表导入 TSDB 时使用的设计 ID。四个设计 ID 必须各不相同。
set TVAR(config,design_id_post) gate_post
# 将 -scan 作为 DC 编译选项传递。项目可按实际综合策略修改，扫描缝合由 Tessent 阶段完成。
set TVAR(config,compilation_options) {-scan}
# 可填写需要在编译前或编译后读取的实际 DC Tcl 文件列表。
set TVAR(config,dc_before_compile) {}
set TVAR(config,dc_after_compile) {}
# 默认启动文件是各设计 ID 构建目录下的 synthesis.script。路径不同才覆盖。
set TVAR(config,dc_launcher_mbist) {}
set TVAR(config,dc_launcher_edt) {}
# 填写 DC 在 MBIST 与边界扫描插入后生成的完整合并网表，留空时按默认输出位置查找。
set TVAR(config,dc_merged_mbist) {}
# 填写 DC 在 EDT 与 OCC 插入后生成的完整合并网表，留空时按默认输出位置查找。
set TVAR(config,dc_merged_edt) {}
# yes 时，如果生成目录中有 file_copy.script，则在 DC 成功后执行其模型安装步骤。
set TVAR(config,dc_copy_to_tsdb) yes

# 二、存储器测试和芯片边界扫描。
# 每行是 {真实时钟节点 周期 标签}。周期必须带单位，标签用于区分工具报告中的时钟。
set TVAR(mbist,clock_define) {}
# 填当前层应测试的真实实例路径。两个实例即使共享一种宏型号，也要分别列出。
set TVAR(mbist,expected_instances) {}
# 芯片分支填写 {TAP角色 实际端口} 对。unbsdl_port 保存明确排除边界单元的端口。
set TVAR(mbist,tap_ports) {}
set TVAR(mbist,unbsdl_port) {}
# 留空保持默认。使用 auto 或 on 前确认 Memory TCD 中确有冗余资源与修复访问描述。
set TVAR(mbist,bisr_policy) {}
# 每步并发宏的估算功耗上限，单位为 mW。
set TVAR(mbist,max_power_per_step) {}
# 对每一步的宏数量设置上限。max_steps_per_controller 留空时不覆盖生效默认值。
set TVAR(mbist,max_memories_per_step) {}
set TVAR(mbist,max_steps_per_controller) {}
# 控制器分组的时间上限，单位为 ns。
set TVAR(mbist,max_test_time_per_controller) {}
# auto 配合周期阈值决定工具的实现策略。实际路径及保持时序由最终 SDC 和 STA 核查。
set TVAR(mbist,use_multicycle_paths) auto
set TVAR(mbist,use_multicycle_paths_period_threshold) {}
# 默认保持库策略。仅当工艺同步器、功能复位和 CDC 已核查时，才选择 RTL 同步器策略。
set TVAR(mbist,rtl_synchronizer_policy) {}
# 选择 Tessent 支持的 MBIST 默认值接口。config_value 写入 DefaultsSpecification(user)，defaults_value 调用 set_defaults_value。
set TVAR(mbist,defaults_api) config_value
# 可选的时钟分组、比较器、算法、操作集合及旁路配置。空值沿用工艺或当前会话设置。
set TVAR(mbist,clock_partitioning) {}
set TVAR(mbist,comparator_location) {}
set TVAR(mbist,algorithm) {}
set TVAR(mbist,operation_set) {}
set TVAR(mbist,scan_bypass_logic) {}
# 限制边界扫描用于逻辑测试的分段长度，对 EDT 内部链长度无直接约束。
set TVAR(bscan,max_segment_length_for_logictest) 80
# off 使指定步骤使用完整地址。只在调试阶段对明确的步骤启用缩减地址。
set TVAR(mbist,reduced_address_count) off
# 填写从初始测试向量规格报告中取得的相对路径。名字随模式、算法与工具版本变化。
set TVAR(mbist,pattern_targets) {}
# signoff 用于项目验证，manufacturing 用于制定正式制造测试向量设置。后者要求完整地址。
set TVAR(mbist,pattern_usage) signoff
# 默认只生成测试向量。启用时须准备实际仿真器及同版本的标准单元和宏模型。
set TVAR(mbist,run_simulation) no
# 下列项目扩展值都是 Tcl 文件路径的列表。按字段标出的执行位置使用，空列表直接跳过。
set TVAR(mbist,commands_before_current_design) {}
set TVAR(mbist,eco_before_drc) {}
set TVAR(mbist,commands_before_drc) {}
set TVAR(mbist,commands_after_dftspec) {}
set TVAR(mbist,commands_after_patspec) {}
# 如启用测试向量扩展，逐条填入目标 Patterns 或 AdvancedOptions 相对路径及对应参数。
set TVAR(mbist,setup_patterns) {}
set TVAR(mbist,profile_assignments) {}
set TVAR(mbist,time_multipliers) {}

# 三、EDT 通道与 OCC 时钟。
# 三个动态信号分别用于移位使能、测试时钟和 EDT 更新。逐项填写真实来源，不交换顺序。
set TVAR(edt,scan_en) {}
set TVAR(edt,test_clock) {}
set TVAR(edt,edt_update) {}
# 输入、输出列表都按测试机通道顺序记录。第一个列表成员对应工具的通道 1。
set TVAR(edt,channel_in) {}
set TVAR(edt,channel_out) {}
# 外部通道数必须与各自列表长度一致。
set TVAR(edt,scan_chain_count) 0
set TVAR(edt,input_channel_count) 0
set TVAR(edt,output_channel_count) 0
# 停用时使用专用引脚。芯片顶层启用时，MBIST 与边界扫描插入阶段会根据 EDT 通道清单准备复用端口。
set TVAR(edt,shared_pad_channels) no
# 这里定义规划采用的最长链范围。实际长度由扫描分区、时钟域和已有链段决定。
set TVAR(edt,longest_chain_range) {}
set TVAR(edt,commands_before_drc) {}
set TVAR(edt,commands_after_dftspec) {}
# 每行为 {控制器ID 时钟截取节点}。检查截取点的时钟来源和实际扇出。
set TVAR(occ,clock_intercepts) {}
# EDT 与 OCC 插入所读的完整门级网表。留空使用 MBIST 与边界扫描综合后登记的网表。
set TVAR(edt,input_netlist) {}
# 扫描链规划与插入使用的完整门级网表。留空使用 EDT 与 OCC 综合后登记的网表。
set TVAR(edt,mapped_netlist) {}

# 四、扫描、测试点、ATPG 和重定向。
# 扫描模式名供 ATPG 导入。edt_instance 留空时查询 ICL 后定位实际网表实例。
set TVAR(scan,mode) edt_mode
set TVAR(scan,edt_instance) {}
# 测试点目标数。设为 0 时仅分析和插入扫描链。
set TVAR(scan,test_point_num) 0
# 保存硬核预置扫描段的描述文件。无该类宏时留空。
set TVAR(scan,mem_tcd_scan) {}
# 保持空列表可沿用工具的默认严格处理。仅为已审核的具体问题调整规则等级。
set TVAR(scan,drc_warning_rules) {}
# 扫描条件与测试点设置在 DRC 前加载。插入后的扩展适合查询和报告。
set TVAR(scan,commands_before_drc) {}
set TVAR(tpi,commands_before_drc) {}
set TVAR(scan_tpi,commands_after_insert) {}
# ATPG 可追加存储器或宏的测试模型。已有完整工艺模型时无需重复读入。
set TVAR(atpg,mem_std_celllib) {}
set TVAR(atpg,mem_std_v) {}
# 每行指定 {静态DFT信号 值}。只登记在整个对应测试模式中保持稳定的值。
set TVAR(atpg,static_signals) {}
set TVAR(atpg,mode_type) {}
# 先验证 OCC 发射、捕获脉冲及到达时序，再启用转换故障模式。
set TVAR(atpg,fast_capture_reviewed) no
# 共同条件先加载，atpg_dc 或 atpg_ac 的专用设置随后加载。转换模式还可在分析后配置捕获过程。
set TVAR(atpg,commands_before_drc) {}
set TVAR(atpg_dc,commands_before_drc) {}
set TVAR(atpg_ac,commands_before_drc) {}
set TVAR(atpg_ac,commands_after_analysis) {}
set TVAR(reta,commands_before_drc) {}
set TVAR(reta_ac,commands_before_drc) {}
# 每条是 {核模块 核TSDB 设计ID}。另行指定芯片实例、核 ATPG 模式及核测试向量的故障类型。
set TVAR(reta,subblock_list) {}
set TVAR(reta,core_instance) {}
set TVAR(reta,core_module) {}
set TVAR(reta,core_mode) {}
set TVAR(reta,mode) chip_core_retarget
set TVAR(reta,fault_type) stuck
set TVAR(reta,commands_after_analysis) {}

# 五、布线后验证输入。
# 供布线后复验的完整网表路径。扫描与功能 SDC 在真实 STA 流程中分别使用。
set TVAR(layout,design_netlist) {}
set TVAR(atpg_post,scan_sdc) {}
set TVAR(atpg_post,func_sdc) {}
set TVAR(atpg_post,commands_before_drc) {}
# 使用已有扫描描述关联后端设计前，验证实际链顺序、通道和仪器层次仍匹配。
set TVAR(atpg_post,scan_modes_reviewed) no
# MBIST 与 ATPG 分别选择项目 PDL。测试向量生成可只准备环境，不在当前阶段启动仿真。
set TEV_TEST_SETUP_SCRIPT_PDL {}
set TEV_ATPG_SETUP_SCRIPT_PDL {}
set TEV_ENV_GEN_ONLY 0

# 应用 Paseo 配置。项目覆盖文件读取后再计算派生值。
set TVAR(mbist,celllib) {}
set TVAR(mbist,mem_lvlib) {}
set TVAR(mbist,mem_v) {}
set TVAR(mbist,scan_ip_v) {}
set TVAR(sim,verilog_models) {}
set project_overlay {}
source [file join $project_dir config project.tcl]
if {$project_overlay ne ""} {
    source [file normalize $project_overlay]
}
set local_setup [file join $project_dir config local.tcl]
if {[file exists $local_setup]} {source $local_setup}

foreach side {input output} port_side {in out} {
    set key edt,${side}_channel_count
    if {$TVAR($key) == 0} {set TVAR($key) [llength $TVAR(edt,channel_$port_side)]}
}
foreach pass {mbist edt} key {input_netlist mapped_netlist} {
    if {$TVAR(edt,$key) eq ""} {
        set TVAR(edt,$key) [file join results "$TVAR(config,design_name).$TVAR(config,design_id_$pass).mapped.v"]
    }
}
if {$TVAR(atpg_post,func_sdc) eq ""} {set TVAR(atpg_post,func_sdc) $TVAR(config,func_sdc)}
set AuxInputPorts [list $TVAR(edt,scan_en) $TVAR(edt,test_clock) $TVAR(edt,edt_update) {*}$TVAR(edt,channel_in)]
set AuxOutputPorts [list {*}$TVAR(edt,channel_out)]
