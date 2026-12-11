module register_dut (
  input  logic        pclk,
  input  logic        presetn,
  input  logic        bus_valid,
  input  logic        bus_write,
  input  logic [15:0] bus_addr,
  input  logic [31:0] bus_wdata,
  output logic        bus_ready,
  output logic [31:0] bus_rdata,
  output logic        bus_error
);
  logic [31:0] stored;
  int unsigned wait_cycles;

  assign bus_ready = !$test$plusargs("STALL") &&
                     ($test$plusargs("ALWAYS_READY") || wait_cycles == 2);
  assign bus_error = bus_addr != 0;
  assign bus_rdata = bus_valid && !bus_write && bus_ready
                     ? stored ^ {31'b0, $test$plusargs("BAD_DATA") != 0} : '0;

  always @(posedge pclk) begin
    if (!presetn) begin
      wait_cycles <= 0;
      stored <= '0;
    end else if (bus_valid && bus_ready) begin
      wait_cycles <= 0;
      if (bus_write) stored <= bus_wdata;
      $display("DUT_ACCEPT write=%b addr=%h", bus_write, bus_addr);
    end else if (bus_valid) begin
      wait_cycles <= wait_cycles + 1;
    end
  end
endmodule
