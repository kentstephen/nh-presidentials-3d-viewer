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
| C | Live conditions, or a clear summer day |
| V, R | Wind ribbons, radar |
| P, L, T, H, F | Both views, labels, lidar points, hide cards, full screen |

The picture goes still after five minutes without input, to spare the computer. Any movement or key starts it again, and the weather keeps updating meanwhile.

Walking follows the trail you are facing. Turn well away from it and you walk onto open ground. The pace follows Tobler's hiking function, so climbs are slower.

## How it works

Everything is read live by the browser. No data is stored in this repository.

| Data | Source |
|---|---|
| Lidar points | USGS 3DEP, `NH_Umbagog_2016` with the 2015 Connecticut River survey to the west, as Entwine Point Tiles on AWS |
| Bare ground | NH GRANIT lidar elevation model, with USGS 3DEP as a fallback |
| Aerial photos | NAIP 2023 from NH GRANIT, and USGS NAIP Plus for the distance and past the state line |
| Trails, water, buildings, summits | OpenStreetMap |
| Wind, temperature, cloud, sight, snow depth | Hourly reports from the summit of Mount Washington (KMWN), through the National Weather Service |
| Underside of the cloud | Whitefield and Berlin airports (KHIE, KBML) |
| Wind in the valleys | NOAA RTMA Rapid Update analysis, 2.5 km, every 15 minutes |
| Rain and snow falling | NOAA MRMS radar mosaic, 1 km, every 2 minutes |
| Where snow lies on open ground | Sentinel-2, newest clear pixels of the last 35 days, 20 m |
| Snow depth in the valley | NOHRSC snow analysis, 1 km |

- Ground comes in four nested squares that follow the person: 123 km wide at 320 m, 24 km at 48 m, 3 km at 6 m, and 768 m at 1 m. Each one eases onto the next at its edge in height, lighting and photo, so no line shows between them.
- You can go anywhere the lidar covers, from Franconia to the Canadian border and into Maine. Places without lidar are grayed out from above, and walking stops there.
- Low lidar returns roughen the ground into boulders. Taller ones are drawn as foliage, lit by which side of the crown they are on and colored from the photo. Trunks stand under the tops of the canopy. A thinner set of returns covers the 3 km square.
- OpenStreetMap trails can sit a few meters off the photo. Each one is moved onto the worn path the photo shows, and left alone where none shows.

| File | Job |
|---|---|
| `main.js` | Scene, movement and controls |
| `data.js` | Live data readers |
| `ground.js` | The nested ground squares, drawn as one surface |
| `points.js` | Foliage and trunks from the lidar |
| `weather.js` | Reads the stations and works out the conditions |
| `grib.js` | Reads the radar and wind files |
| `flow.js` | Wind ribbons |
| `shade.js` | Shadows the mountains cast |
| `snow.worker.js` | Snow pattern from the satellite |
| `air.js` | Cloud layer, falling and blowing snow |
| `lidar.worker.js` | Lidar tile unpacking and sorting, off the main thread |
| `trails.js` | Trail network and junctions |
| `tread.js` | Moves trails onto the path in the photo |

## Live conditions

The slider covers the last day. What is reported: wind, temperature, how far the observers can see, falling and blowing snow, snow depth at the summit, and the top and underside of a cloud layer below the summit. What is worked out or invented: the shapes in the cloud, where the snow is scoured or drifted (from wind direction and slope), snow depth between the valley and the summit, and ice on the lakes (after a day averaging below -3 C at the summit).

The wind ribbons mix measurement and estimate. Up high they follow the summit report, in the valleys NOAA's 15-minute analysis, and between the two a blend by height, faster over ridges, slower in hollows and bent around steep faces. That bending is a rule of thumb, not a flow model. NOAA's grid is not used up high because it smooths these mountains and can show the summit nearly calm in a strong wind. Radar sees poorly behind mountains; thin stripes on the overhead map mark those places. The snow pattern dates from the last clear satellite pass, and says little under trees.

## Limits

- This is a prototype and not for navigation or rescue.
- Aerial lidar sees treetops better than trunks, so trunks are placed by guess under each treetop.
- Past the New Hampshire line the ground and photos come from slower national servers.
- Conditions are hourly and from a few places. Mountain weather differs over short distances.
- The sky, water ripples and fine ground texture are generated.
- The first visit can take 20 to 30 seconds to load trails beyond the lakes. The browser then keeps them for a week.

## Credits

Lidar and elevation: USGS 3D Elevation Program and NH GRANIT. Imagery: USDA NAIP. Map data © OpenStreetMap contributors, available under the Open Database License. Built with three.js, laz-perf and geotiff.js.
