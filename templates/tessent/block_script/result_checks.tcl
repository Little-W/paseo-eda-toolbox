proc require_outputs {args} {
    foreach f $args {
        if {![file isfile $f] || ![file readable $f] || [file size $f] == 0} {
            error "Missing or empty stage output: $f"
        }
    }
}
# Verilog 和 STIL 采用相同的行注释和块注释。引号中的内容不参与关键字检查。
proc hdl_code {line state} {
    upvar 1 $state block_comment
    set code ""
    while {$line ne ""} {
        if {$block_comment} {
            set end [string first "*/" $line]
            if {$end < 0} {break}
            set line [string range $line [expr {$end + 2}] end]
            set block_comment 0
        } elseif {[regexp -indices {"(?:\\.|[^"\\])*"|//|/\*} $line token]} {
            lassign $token first last
            append code [string range $line 0 [expr {$first - 1}]]
            set matched [string range $line $first $last]
            if {$matched eq "//"} {break}
            if {$matched eq "/*"} {
                set block_comment 1
                append code " "
            } else {
                append code {""}
            }
            set line [string range $line [expr {$last + 1}] end]
        } else {
            append code $line
            break
        }
    }
    return $code
}
proc require_atpg_coverage {path} {
    require_outputs $path
    set f [open $path r]
    try {
        while {[gets $f line] >= 0} {
            if {[regexp -nocase {\m(fault|test)[_[:space:]]+coverage[[:space:]]*[:=]?[[:space:]]*([0-9]+(?:\.[0-9]+)?)[[:space:]]*%} $line -> kind value] && $value <= 100} {return}
        }
    } finally {
        close $f
    }
    error "No fault or test coverage percentage found in $path"
}
proc require_stil_patterns {path} {
    require_outputs $path
    set f [open $path r]
    set header 0
    set block_comment 0
    try {
        while {[gets $f line] >= 0} {
            set code [hdl_code $line block_comment]
            if {[regexp {^\s*STIL\s+[0-9]+\.[0-9]+\s*[;\{]} $code]} {set header 1}
            if {$header && [regexp {(?:^|[;\}])\s*Pattern\s+[^[:space:]]} $code]} {return}
        }
    } finally {
        close $f
    }
    error "No STIL pattern declaration found in $path"
}
