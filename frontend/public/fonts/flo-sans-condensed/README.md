# Flo Sans Condensed — static family candidate 0.010

Selected direction: Condensed. All outlines derive from Anuphan under SIL OFL 1.1. Tahoma informs Latin/numeral proportions only; no Tahoma outlines or font files are included. Original copyright and the complete OFL are retained. Sukhumvit, Kantalad and Supermarket outlines are not used.

## Contents

Five real static weights: Thin 100, ExtraLight 200, Light 300, Regular 400 and Medium 500. Each is provided as TTF, CFF-based OTF and WOFF2 in `preview/family/`. These are candidates for testing, not a completed production release. No fonts have been automatically installed in FloCafe, Windows, POS or the VPS.

Open `preview/family.html` for the offline specimen and restaurant UI mockups, or run `python -m http.server 8767 --bind 127.0.0.1` in this folder and visit [the local specimen](http://127.0.0.1:8767/preview/family.html). The weight slider changes the mock UI between the five actual weights; individual specimen cards show their named weight. Font synthesis is disabled.

Thai width is 80% and body-height scale is 105%; Latin and figures use 92% width to preserve readability. Optical correction compensates the vertical strokes separately. The lightest master is limited to genuine Anuphan source weight 100, rather than artificially eroding contours. Safety spacing exceptions and source weights are recorded in `family-build.json`. Two isolated glyphs retain their clean source contour without the added horizontal optical offset: Thin `uni0E0A.ss01` and ExtraLight `section`.

## Validation performed

- Each weight retains 790 glyphs and 671 Unicode mappings.
- Original GSUB data and feature inventories are preserved; GPOS anchors are recalculated.
- HarfBuzz shaping and FreeType raster collision checks passed the supplied test matrix.
- FontForge reports no open contours, self-intersections or wrong contour direction in the emitted files.
- WOFF2 roundtrips retain the glyph and layout tables.
- OTF keeps the same cmap, GSUB, GPOS, GDEF and metrics as its TTF source, with correct CFF contour direction.
- Eight scoped FontBakery checks across ten TTF/OTF files: 70 PASS, 10 SKIP, zero failures or warnings. This is not the full universal release profile.
- Windows Chrome, Edge and Firefox: all five weights load; size controls at 12, 14, 16, 18, 24, 32, 40 and 64 px; responsive widths 390/768/1440; controls, themes and mockups passed.

Actual Android/iOS devices and physical receipt printers have not been tested. A mobile viewport and a screen receipt do not substitute for those tests. Thin at very small sizes needs device-specific visual review.

## Variable font

No variable font is emitted. Compatibility validation found different contour structures in 788 glyphs across the optically corrected masters. Forced interpolation would produce invalid or distorted glyphs. Compatible contour reconstruction and additional width masters are required first. See `reports/interpolation.json`.

## Rebuild

Build the isolated Docker toolchain, then run:

```powershell
docker build -t flo-font-lab:local .
docker run --rm --network none --mount "type=bind,source=$($PWD.Path),target=/work" flo-font-lab:local python scripts/run-family.py
```

The Python dependency lock and installed Debian package inventory are included. The recorded image ID is in the project README. Exact output across different FontForge/Skia versions is not guaranteed; use the recorded toolchain. The original source is never overwritten. Scripts fail with a nonzero exit when the implemented font checks fail. Browser QA requires the existing Playwright installation, installed Chrome/Edge/Firefox, and the local preview server.

## License

Retain `OFL.txt` and the original Anuphan copyright with every distribution. Derivatives remain under SIL OFL 1.1. Do not sell font files alone, or imply endorsement by the original font authors. See `LICENSE-DECISION.md` for the source/reference boundary.
