const abbreviations: Record<string, string> = {
  atpg: "ATPG",
  mbist: "MBIST",
  rtl: "RTL",
  io: "I/O",
  cts: "CTS",
  occ: "OCC",
  edt: "EDT",
  def: "DEF",
  lef: "LEF",
  lefs: "LEFs",
  sdc: "SDC",
  mmmc: "MMMC",
  drc: "DRC",
  tcl: "Tcl",
  sha256: "SHA-256",
  tsdb: "TSDB",
  svf: "SVF",
  dc: "DC",
  id: "ID",
  cpu: "CPU",
  gds: "GDS",
  pdl: "PDL",
  rc: "RC",
  ui: "UI",
};

export function fieldTitle(key: string) {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split("_");
  return words
    .map(
      (word, index) =>
        abbreviations[word] ?? (index === 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word),
    )
    .join(" ");
}

const fieldTitles: Record<string, string> = {
  top: "Top module",
  active_mode: "SDC constraint mode",
  active_stage: "SDC constraint stage",
  clock: "Primary clock port",
  periodNs: "Primary clock period (ns)",
  name: "Name",
  tech_lef: "Technology LEF",
  cell_lefs: "Cell and macro LEF files",
  setup_views: "Active setup views",
  hold_views: "Active hold views",
  coordinates: "Coordinates",
  floorplan_init: "Floorplan initialization",
  libs: "Liberty files",
  ui: "Innovus command interface",
  timing: "Waveform edges",
  source_files: "RTL sources",
  include_directories: "RTL include directories",
  constraint_file: "SDC constraints file",
  mmmc_file: "MMMC Tcl file",
  floorplan_def: "Floorplan DEF",
  reset_active_state: "Reset active level",
  enable_active_state: "Scan enable active level",
  max_cores: "Synthesis CPU cores",
  nworst: "Worst paths per endpoint",
  targetLibraries: "Target libraries",
  filelist: "RTL file list",
  level: "Tessent design level",
  designName: "Tessent top module",
  cellLibrary: "Tessent cell library",
  cellLibraries: "Additional Tessent cell libraries",
  dcSetup: "Design Compiler startup Tcl",
  netlist: "Input netlist",
  functionalSdc: "Functional SDC",
  overlay: "Project overlay Tcl (optional)",
  simulation: "Simulation and PDL",
};
export const labelForParameter = (key: string) => fieldTitles[key] ?? fieldTitle(key);
