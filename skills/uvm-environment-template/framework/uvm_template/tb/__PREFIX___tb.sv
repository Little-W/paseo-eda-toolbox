module __TB_TOP__;
  timeunit 1ns;
  timeprecision 1ps;
  import uvm_pkg::*;
  `include "uvm_macros.svh"
  import __PREFIX___test_pkg::*;

  logic __CLOCK__;
  logic __RESET__;

  __PREFIX___if u_if(__CLOCK__);
  assign u_if.__RESET__ = __RESET__;

  __DUT_TOP__ u_dut (
    .__CLOCK__ (__CLOCK__),
    .__RESET__ (__RESET__),
    .bus_valid (u_if.bus_valid),
    .bus_ready (u_if.bus_ready),
    .bus_write (u_if.bus_write),
    .bus_addr  (u_if.bus_addr),
    .bus_wdata (u_if.bus_wdata),
    .bus_rdata (u_if.bus_rdata),
    .bus_error (u_if.bus_error)
  );

  initial begin
    __CLOCK__ = 1'b0;
    forever #(__CLOCK_PERIOD_NS__/2.0) __CLOCK__ = ~__CLOCK__;
  end

  initial begin
    __RESET__ = 1'b0;
    repeat (5) @(negedge __CLOCK__);
    __RESET__ = 1'b1;
  end

  initial begin
    string vcd_path;
    if ($value$plusargs("vcdfile=%s", vcd_path)) begin
      $dumpfile(vcd_path);
      $dumpvars(0, __TB_TOP__);
    end
  end

`ifdef DUMP_FSDB
  initial begin
    string fsdb_path;
    if ($value$plusargs("fsdbfile=%s", fsdb_path)) begin
      $fsdbDumpfile(fsdb_path);
      $fsdbDumpvars(0, "__TB_TOP__");
    end
  end
`endif

  initial begin
    uvm_config_db#(virtual __PREFIX___if)::set(null, "uvm_test_top", "vif", u_if);
    $timeformat(-9, 3, "ns", 0);
    run_test();
  end
endmodule
