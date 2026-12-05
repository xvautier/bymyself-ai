# CAD and manufacturing files

This release includes a complete [FreeCAD assembly](v0.1.0/Bymyself-One.FCStd), the full [assembly STEP](../step/v0.1.0/bymyself-one-assembly.step), and five individual printable parts as [STL](../stl/v0.1.0/) and [STEP](../step/v0.1.0/). The complete assembly shows the unpowered fit configuration. The solid labelled **DGX Spark nominal envelope** is a reference for interference checks and should never be printed. The native file can be inspected and measured directly. Edit the parametric source and regenerate it to make dimensional changes.

| Part | Count | Nominal dimensions, mm | Build orientation |
| --- | ---: | --- | --- |
| Base | 1 | 198 × 198 × 8 | Flat on screw-pocket side |
| Side bracket | 4 | 15.5 × 28 × 5 | Flat |
| Shroud | 1 | 198 × 198 × 62 | Upright, wide ring on plate |
| Lid | 1 | 198 × 198 × 6.5 | Finished face down, locating tabs up |
| Badge | 1 | 58 × 25 × 2.4 | Flat |

Assembled height is nominally 74 mm without adhesive feet. The decorative badge adds 2.4 mm to case depth before tape. For most fit changes, edit [parameters-v0.1.0.json](parameters-v0.1.0.json) next to [BymyselfOne.FCMacro](BymyselfOne.FCMacro). The model places the origin at the centre of the tray footprint and its underside, with positive Y to the rear and positive Z up. The code keeps stock chassis geometry separate from optional mount details. Confirm real feet, rear clearances and connector envelopes before revising dimensions.

## Regenerate

Use FreeCAD 1.1 with its included Part, Import, Mesh and MeshPart modules. The shipped files were generated with 1.1.3 and Open CASCADE 7.9. From the repository root, open the FreeCAD Python console and run:

```python
from pathlib import Path
source = Path("hardware/cad/BymyselfOne.FCMacro").resolve()
exec(compile(source.read_bytes(), str(source), "exec"), {"__file__": str(source)})
```

If FreeCAD started in another directory, give `source` the absolute path to the macro. Alternatively run `python hardware/cad/BymyselfOne.FCMacro` using a FreeCAD-enabled Python interpreter with the FreeCAD module directory on its import path. The macro writes the native assembly, assembly STEP and individual STEP/STL exports to the revision directories and checks them on the way. Expected output is a [validation report](v0.1.0/validation.json) listing nine valid assembly solids, zero interfering component pairs, each individual STEP round-trip volume check and each STL watertight check. The approximately 8,640 mm² of open lid area is geometric only. It is not a cooling-flow or compliance metric.

Use a separate revision directory for fit, print or interface changes. Keep the previous model and exports, record the measured change and cause, and regenerate all artifact types together. Several CAD export headers contain generated timestamps. Compare dimensions, solids and mesh validity across regenerations. A numerical fit check cannot substitute for first-article print, loaded testing or requalification after a material change. [Assembly build and fit procedure](../assembly/README.md)
