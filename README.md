# NH Presidentials 3D Viewer

A map of the Presidential Range in New Hampshire that plays with who is looking. On the left, the terrain from above. On the right, what a person standing on that spot would see, at 1.7 m eye height. Both are the same 3D scene, so moving in one moves the other.

![The overhead map beside the view from the ground at Lakes of the Clouds](docs/screenshot.jpg)

## Run it

There is no build step and nothing to install. Serve the folder and open it:

```sh
python3 -m http.server 8137 --bind 127.0.0.1
```

Then go to http://127.0.0.1:8137/. It needs an internet connection, and was tested in Chrome.

## Getting around

| Control | What it does |
|---|---|
| W, S | Walk toward where you are facing, or back |
| A, D, or drag the ground view | Look around |
| Arrows | Work on the map you last clicked: slide the overhead one, or walk and look in the other |
| B | Bring the overhead map back to the person |
| Space | Walk along the trail, or stop |
| Click the overhead map | Go to that trail or spot |
| `/` | Search trails, summits and huts |
| 1 to 9 | Take a branch where trails meet |
| P, L, T, H, F | Both views, labels, lidar points, hide cards, full screen |

The picture goes still after five minutes without input, to spare the computer. Any movement or key starts it again.

Walking follows the trail you are facing. Turn well away from it and you walk onto open ground. The pace follows Tobler's hiking function, so climbs are slower.

## How it works

Everything is read live by the browser. No data is stored in this repository.

| Data | Source |
|---|---|
| Lidar points | USGS 3DEP, `NH_Umbagog_2016` with the 2015 Connecticut River survey to the west, as Entwine Point Tiles on AWS |
| Bare ground | NH GRANIT lidar elevation model, with USGS 3DEP as a fallback |
| Aerial photos | NAIP 2023 from NH GRANIT, and USGS NAIP Plus for the distance and past the state line. The USGS imagery base map stands in when those servers are down |
| Trails, water, buildings, summits | OpenStreetMap |

- Ground comes in four nested squares that follow the person: 123 km wide at 320 m, 24 km at 48 m, 3 km at 6 m, and 768 m at 1 m. Each one eases onto the next at its edge in height, lighting and photo, so no line shows between them.
- You can go anywhere the lidar covers, from Franconia to the Canadian border and into Maine. Places without lidar are grayed out from above, and walking stops there.
- Low lidar returns roughen the ground into boulders. Taller ones are drawn as foliage, lit by which side of the crown they are on and colored from the photo. Trunks stand under the tops of the canopy. A thinner set of returns covers the 3 km square, and a coarser one reaches out to 9 km. Far patches draw only as many points as can be told apart.
- OpenStreetMap trails can sit a few meters off the photo. Each one is moved onto the worn path the photo shows, and left alone where none shows.

| File | Job |
|---|---|
| `main.js` | Scene, movement and controls |
| `data.js` | Live data readers |
| `ground.js` | The nested ground squares, drawn as one surface |
| `points.js` | Foliage and trunks from the lidar |
| `lidar.worker.js` | Lidar tile unpacking and sorting, off the main thread |
| `trails.js` | Trail network and junctions |
| `weather.js`, `grib.js`, `flow.js`, `air.js`, `shade.js`, `snow.worker.js` | Live weather, switched off for now (`WEATHER` in `main.js`) |
| `tread.js` | Moves trails onto the path in the photo |

## Limits

- This is a prototype and not for navigation or rescue.
- Aerial lidar sees treetops better than trunks, so trunks are placed by guess under each treetop.
- Past the New Hampshire line the ground and photos come from slower national servers.
- The sky, water ripples and fine ground texture are generated.
- The first visit can take 20 to 30 seconds to load trails beyond the lakes. The browser then keeps them for a week.

## Credits

Lidar and elevation: USGS 3D Elevation Program and NH GRANIT. Imagery: USDA NAIP. Map data © OpenStreetMap contributors, available under the Open Database License. Built with three.js, laz-perf and geotiff.js.
