---
name: innovus-floorplan-assist
description: Review macro placements and generate candidates from an Innovus inventory, LEF geometry and design constraints.
---

# Innovus Macro Floorplan Assistant

1. Read the project with `eda_project_get`. Confirm the netlist, Tech LEF, cell and macro LEFs, and MMMC configuration.
2. For a netlist start, call `eda_project_generate_flow` with `backendOnly: true` and `backendPhase: "inventory"`. Pass the returned Innovus argument array and bundle directory to `eda_run`. Read the resulting macro report with `eda_read`.
3. Assemble the core rectangle, macro dimensions and names, orientations, placement constraints and keepouts from the project reports. Express coordinates and dimensions in micrometers.
4. Submit the plan to `eda_project_floorplan_assist` with `operation: "check"`. For candidate generation, select `operation: "optimize"` and the Innovus interface used by the project, `legacy` or `stylus`.
5. Review the geometric checks and Tcl preview. To adopt a candidate, transfer the reviewed placements to the project configuration, then generate and run the appropriate Innovus request. Check the restored design, placement status and tool reports.

The helper checks geometric containment, overlap, halos and declared keepouts. Innovus verifies library and site compatibility, placement legality, pin access and timing. The helper returns a preview without executing Tcl.
