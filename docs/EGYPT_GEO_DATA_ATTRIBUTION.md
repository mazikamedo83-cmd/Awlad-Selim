# Egypt administrative geography data attribution

The static geographic catalog in `server/utils/egyptAdministrativeDivisions.json` is derived from:

- Dataset: Egypt Administrative Divisions
- Publisher: Open Admin Data
- Upstream repository: https://github.com/open-admin-data/egypt-administrative-divisions
- Underlying administrative-boundary source: OCHA COD-AB (CAPMAS source)
- License: Creative Commons Attribution 4.0 International (CC BY 4.0)
- Upstream snapshot commit: `76b47b22872288c0d8b0c757975980e6986945e8`
- Snapshot date: 2026-12-28

Included counts in the source snapshot:

- 27 governorates
- 365 districts / administrative centers
- 5,716 shiyakhas

## Coverage and compatibility

This is an administrative-unit gazetteer, not a complete street, block, informal-neighborhood, or delivery-address database. Coordinates are representative administrative coordinates, not customer pins or guaranteed entrance coordinates. Some source coverage may be partial or require local verification.

The application retains its pre-existing governorate, district, and curated-neighborhood identifiers. New source districts and shiyakhas are added using stable source IDs. Administrators can continue adding verified local neighborhoods without changing historical customer assignments or sales routes.

Do not use this dataset to overwrite customer GPS coordinates, manually maintained neighborhoods, sales routes, or existing database foreign keys.
