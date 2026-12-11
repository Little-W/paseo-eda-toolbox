# UVM register-bus testbench

The example uses an active-low reset and a single clock. The driver presents a request on a falling edge. The DUT accepts it on a rising edge when both `bus_valid` and `bus_ready` are high. The driver and monitor sample the response on that edge.

| DUT port                 | Direction at DUT | Width  |
| ------------------------ | ---------------- | ------ |
| `__CLOCK__`, `__RESET__` | Input            | 1 each |
| `bus_valid`, `bus_write` | Input            | 1 each |
| `bus_addr`, `bus_wdata`  | Input            | 16, 32 |
| `bus_ready`, `bus_error` | Output           | 1 each |
| `bus_rdata`              | Output           | 32     |

The example sequence writes 1 to address 0, reads it back and reports the result. For another protocol or register model, adapt the connections in `tb/__PREFIX___tb.sv`, interface, agent and sequence to the design specification.

## Run with VCS and UVM 1.2

From the generated project directory, list the DUT sources in `vcs_com/rtl.f` and run the following commands.

```bash
make comp
make run
make regress
```

`make comp RTL_FILELIST=/path/to/dut.f` selects another source list. `make run UVM_TESTNAME=__PREFIX___smoke_test SEQ=__PREFIX___smoke_seq` selects the test and sequence. Individual cases can be run with `./scripts/run_case.sh smoke`. The launchers save output under `logs/` and check the simulator exit status and UVM summary.

For a different UVM simulator, compile its UVM library first. Compile the DUT sources, optional VIP and `vcs_com/verif.f` in order, select `__TB_TOP__` and supply the same test and sequence plusargs.
