# Changelog

## 2.0.0

Rebuilt as a small, confirm-first companion to the `bambu-studio-ai` skill.

### Added
- Two-step confirmation for start, pause, resume and cancel, using a one-time code tied to exactly what was described.
- Checks before a print: sliced plate, printer model, nozzle size, filament material and color.
- Success is reported only after the printer's own status shows it.
- `setup` command that takes the access code outside the chat.
- Tests with a simulated printer.

### Changed
- Access codes are encrypted on Windows and owner-only elsewhere. Existing plain-text configs are converted on first use.
- Actions apply to one printer at a time.
- `stop_print` is now `cancel_print`.
- 3MF files are read directly instead of through the external `unzip` program.
- Dependencies updated; `npm audit` reports no known vulnerabilities.

### Fixed
- An unmatched color or unreadable file no longer falls back to a default slot or plate.
- Files are now started from the folder they are uploaded to.
- A refused command is no longer reported as successful.
- A damaged config file is no longer treated as empty and overwritten.

### Removed
- Raw G-code, temperature, speed, nozzle, light, camera and filament-change tools.
- File download and delete, multi-printer starts, skip objects, and printing plain `.gcode`.
- `add_printer` and `remove_printer`, because they put the access code in the chat.
- `sign_message` and the bundled private key extracted from Bambu Connect.
