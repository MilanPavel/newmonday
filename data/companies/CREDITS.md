# Credits for the company directory

The files `data/companies/*.jsonl` hold public facts about companies: name, site, the hiring system and board name, offices and a logo link. Nothing in them is about a person. Each office keeps where it came from in its `from` field, so you can see which licence applies.

| `from` | Source | Licence | What to do |
| --- | --- | --- | --- |
| `osm` | [OpenStreetMap](https://www.openstreetmap.org/copyright) | ODbL 1.0 | Credit line below must stay with the data. |
| `wikidata` | [Wikidata](https://www.wikidata.org/) | CC0 1.0 (public domain) | No condition. We name it as a courtesy. |
| `register` | Public company registers, for example the Czech ARES register of economic subjects | Public data of the registers | Only the registered seat is used. |
| `site`, `page` | The companies' own public sites (contact, about and imprint pages) | Facts only (an address is a fact); no text or pictures are copied | The company stays the owner of its pages. |
| `hand` | A person typed it | Not shipped | The export never writes these. |

## Required credit line

Office data from OpenStreetMap is "© OpenStreetMap contributors", available under the [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/). Any app or page that shows these offices on a map must show this line.

## Logos

Logos ship as a link and a check sum (SHA-256 of the picture) only. No image file is in this repository. The app fetches the picture from the company's own site on first use. A logo stays the property of its company.

## How the files are made

* `bun run directory:export` writes them from a newMonday database. The result is sorted with a fixed key order, so a diff shows only what changed. Read the diff before you commit it.
* `bun run directory:seed` made the first version from the company lists in `server/feeds/data/companies.json` and Wikidata (site and head office). It sends one request every two seconds and a generic User-Agent. It is run by hand, never by the app or by tests.
* On start the app loads the files into its database. An office from here is stored with source "shipped" and never replaces one the app found or a person typed.
