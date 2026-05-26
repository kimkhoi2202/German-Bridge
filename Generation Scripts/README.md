# German Bridge Icon Generation

This folder contains the reproducible source script for the generated favicon and app icon files in `public/`.

## Script Mapping

- `generate_favicon_assets.py` generates:
  - `public/favicon.svg`
  - `public/favicon.ico`
  - `public/favicon-48x48.png`
  - `public/apple-touch-icon.png`
  - `public/icon-192.png`
  - `public/icon-512.png`

## Notes For The Next Agent

The SVG is the editable source of truth. It uses the supplied German Bridge icon shape with the app palette:

- table green background: `#063f31`
- warm cream main icon: `#fff7de`
- muted gold side accent: `#d6a84c`

Run this from the repository root to regenerate the assets:

```sh
python3 "Generation Scripts/generate_favicon_assets.py"
```
