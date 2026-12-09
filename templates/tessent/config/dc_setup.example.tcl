# 将所用工艺的标准单元、IO 和 SRAM .db 文件加入对应列表，再作为项目的 Design Compiler 启动脚本。
set target_library [list]
set link_library [concat "*" $target_library]
if {![llength $target_library]} {error "Set target_library to the DC target libraries"}
