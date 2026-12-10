# Træning

Min egen træningsapp til Tacx Neo 2 og Garmin pulsbælte. Kører i Chrome på Android som en app (PWA).

- Forbinder til Neo 2 via Bluetooth (FTMS) og styrer watt (ERG).
- Forbinder til pulsbælte via Bluetooth.
- Programmer skrives hurtigt: `10m 50%`, `30s 300w`, `8m 50-75%`, `5x(3m 110%, 2m 55%)`.
- FTP gemmes i appen.
- Efter turen: opsummering og FIT-fil til Garmin Connect.
- Alle data ligger kun på telefonen.

Simulator uden hometrainer: tilføj `?sim` til adressen.

Tests: `node test/test.mjs` (FIT-validering kræver `@garmin/fitsdk`: `node test/test.mjs <sti til node_modules>`).
