# MLU 2: how to play well

This strategy explains how to take MLU2: Crematoria from a new game towards the victory at the far east of the map, and section 6 gives the rules the autopilot plays by. Its rules come from the game's own numbers, set out in the [specification](specifications.md). The game's autopilot (Game > Autopilot) plays by it.

MLU 2 is much harder than MLU 1. The world is wide, not deep, the ground's temperature swings with the time of day, the stock hull takes only 5 damage, and many hazards end the game at once. Saves are limited, so a lost game costs everything since the last save.

## 1. The rules that end a game

A fatal message ends the game after 80 ticks and returns to the start page. Only a saved game can be loaded again.

### Heat

The temperature depends on the time of day, the column and the row. On the surface it swings from about −400 to 1,160 degrees; deeper down the swing is smaller and the ground is colder. Above the radiator's limit the pod shows "OVERHEAT!" at once, whatever it is doing, and Ice9 does not prevent this. Flowing magma anywhere on the screen adds 100 degrees, and so does standing in magma.

The temperature range at the first base, by row:

| Row | Depth | Coldest | Hottest |
|---|---|---|---|
| 4 (the surface) | 0 ft | −396 | 1,158 |
| 30 | 260 ft | −375 | 887 |
| 60 | 560 ft | −351 | 575 |
| 95 | 910 ft | −323 | 211 |

The hottest part of the day is around 4:00, and the coldest around 7:50 and just after midnight. The east end runs about an hour later than the west.

### Frost

Below −100 degrees (lower with Heating Units) frost builds every 100 ticks by a twentieth of the temperature; above it, it melts by up to 20. At 250 the pod freezes: "SHIP FROZEN!". At −200 that takes about 2,500 ticks. Leaving a base clears the frost. So the cold is a budget that a short trip can spend, not an instant end.

### Engine load

Every tick the energy the pod uses, times 5,500, is its engine load; above the engine's power the game shows "ENGINE FAILURE!". Digging is what loads the engine. A dig's energy grows with depth (3 % more per row) and with cold: below 0 degrees each degree adds to it. A stock engine (150 HP) can dig only down to row 45 even on warm ground, and on cold ground it cannot dig at all. The Jet Glider alone needs about 210 HP, so it fails a stock engine.

### Damage

The hull's capacity is its limit, and any damage past it wrecks the pod: "SHIP DAMAGED!". The stock hull takes 5. Damage comes from:

- a landing faster than 8 pixels a tick (2 to 4 damage): tap Up during a long fall to slow it;
- marble falling from above the pod's column after a dig (30), and earthquake rocks east of column 200 (80);
- gas pockets (20), lava rock (100) and magma (10 a tick);
- acid rain, lightning (70) and volcanic ash on the surface, and meteors (300) east of column 3,000.

### Radiation

Many minerals are radioactive. Carrying more than the Bio-X shielding's limit (20 at first) starts a countdown that ends in "RADIATION EXPOSURE", and only entering a base stops it. Two pieces of lead or a few of silver are already too many for the stock shielding.

### Fuel

Running out of fuel ends the game. Every trip must keep the fuel for the way home. Idling uses fuel too, so a trip that waits for the temperature spends fuel while it waits.

## 2. The day

The game clock stands still in a base, and the departure time is chosen when leaving. So every trip can start at the best moment of the day. A day is 8 hours, 144,000 ticks.

### Safe spells

The pod can be at a row only while the temperature there is below the radiator's limit and not far below the frost limit. The spells when it is between −100 degrees and the radiator's limit, at the first base:

| Radiator | Surface | Row 30 | Row 60 | Row 95 |
|---|---|---|---|---|
| Stock, 100 F | 1:21–1:43 and 6:23–6:45 | 1:26–1:51 and 6:14–6:40 | 1:35–2:08 and 5:58–6:31 | 1:57–2:55 and 5:11–6:09 |
| 200 F | 1:21–1:53 and 6:13–6:45 | 1:26–2:03 and 6:03–6:40 | 1:35–2:23 and 5:43–6:31 | 1:57–3:42 and 4:24–6:09 |
| 400 F | 1:21–2:11 and 5:55–6:45 | 1:26–2:26 and 5:40–6:40 | 1:35–2:58 and 5:08–6:31 | 1:57–6:09 |
| 600 F | 1:21–2:30 and 5:36–6:45 | 1:26–2:51 and 5:15–6:40 | 1:35–6:31 | 1:57–6:09 |
| 800 F | 1:21–2:51 and 5:15–6:45 | 1:26–3:25 and 4:41–6:40 | 1:35–6:31 | 1:57–6:09 |
| Mega, 1,200 F | 1:21–6:45 | 1:26–6:40 | 1:35–6:31 | 1:57–6:09 |

Outside them it is too hot or too cold. With the stock pod a trip lasts about 20 game minutes, the surface spell in the morning or the evening. Deeper rows stay safe longer, so with a 400 F radiator a pod deep down can stay through the hot afternoon, but it can only come home through the surface while the surface is safe. Teleporter 2 brings it home from underground at any time.

Within a safe spell, digging needs warm enough ground for the engine: in the morning the surface warms first and the deep rows last, and in the evening the other way round.

### The surface melts

Between 3:00 and 5:00 the surface row of ground under open sky is molten, in bands of 500 columns: the first band, columns 0 to 499, melts at 3:00 and refreezes at 5:00, the next six minutes later, and so on. A pod standing on the surface falls into the magma, and one in the top rows of a shaft is caught: the shaft's second row becomes earth and the pod is pushed up into the magma. Leaving a base during those hours drops the pod into the magma. Whenever the pod leaves a base, the top two rows of every open shaft are filled with earth again.

## 3. Saves

A save keeps the map, the money, the upgrades, the gadgets and the furthest column reached. It loses the cargo, the Ice9 and the pod's position: a loaded game starts beside the base where it was saved, at the last departure time chosen. Each save uses up one of the game's saves (50 on Easy, 30 on Normal, 20 on Hard). An Inventory Sphere gives one more, and so do half the missions completed. Loading costs nothing.

So save when the game has gained enough since the last save to be worth a save: after a large sale or purchase, and always before a first crossing into new country. Keep a few saves for the late game, where the risks are highest. Never save a game that cannot go on, such as one with no money for fuel.

## 4. Getting started

1. **The first trips (to $2,000):** stay west of column 200, where there are no earthquakes, and above row 40, in the first safe spell of the morning or the evening. Avoid gas, lava rock and any tile with marble above it on screen, since the stock hull cannot take any of them. Keep radiation within the shielding.
2. **First upgrades:** the small engine first ($500), so that the pod can dig through the cold edges of the safe spells, then the fuel tank, the hull, the Bio-X shielding and the cargo bay. The radiator lengthens every safe spell. The steel drill cuts granite and marble.
3. **Deeper (to $50,000):** silver, gold, palladium, cesium and platinum lie below row 40, with fields of quartz at columns 100 to 149, cesium at 200 to 399, and gold and platinum at 400 to 599. They are radioactive, so buy shielding as they appear. From column 200, with marble about, earthquakes need a hull of 100 or more.

## 5. The way east

The game is won by reaching column 4,980 on the surface. The bases are at columns 0 and 2,603, and both are destroyed on the way (at columns 3,005 and 3,990); the abandoned base at 4,000 can only save, and the last base at 4,990 ends the game.

- **Columns 530 to 689:** a strip of surface magma. The glider falls into it; fly over.
- **Columns 1,000 to 1,499:** the magma lake, from the surface down to row 29 at its middle, with a lava fall at columns 1,249 to 1,251 down to the bottom. Fly over it, or jump it with Teleporter 1, which moves the pod about 500 columns along the surface.
- **Columns 1,600 to 1,999:** kimberlite pipes, magma columns from the surface down, with diamonds. The pipes at 1,600–1,601 and 1,997–1,998 reach the bottom, so the way east is over the top.
- **Columns 2,020 to 2,600:** a hill that cannot be flown over, so the pod digs under it to the second base. The Mega parts lie between columns 2,000 and 2,999, rows 60 to 99, and each fits the best of its category for nothing; the Mega cooling system ends the overheating.
- **Columns 3,000 to 3,599:** volcanoes, each a column of magma from the surface to the bottom, a magma chamber below and meteors overhead. The five power weapons lie under the chamber.
- **Columns 3,600 to 3,999:** a hill over fields of old nuclear bombs and magma.
- **Columns 4,000 to 4,999:** a mountain to dig under, with obsidian that only the laser cuts, a magma chimney at columns 4,650 to 4,849 and the alexxzandrite field at the end.

The shield (200 ticks) makes the pod safe in magma, so it is the way through the magma columns.

## 6. The autopilot's rules

The game's autopilot (Game > Autopilot, described in the [specification](specifications.md)) plays by this strategy. It plays Easy first; for now it works around the first base, makes its way to the second base, and works around that, but does not yet head further east. Its rules, in full, with "it" for the autopilot:

- **Its game:** it plays the game it was switched on in, under the game's name and level. After a loss it loads the game's last save from the start page, typing the name. If it has not saved the game yet, it starts a new game under the same name and level.
- **Saves:** in the base, after selling, buying and refuelling, it saves once the game, its money and the price of its upgrades, is worth more than at the last save by a quarter, or, while more than 15 saves are left, by $15,000 if that is less, and by at least $1,500. With 5 saves or fewer left, it saves only when the game is worth four times as much. It never saves without a full tank and the money it keeps back from buying, or when the game, loaded, would start in danger: a loaded game starts on the surface beside the base at the last departure time chosen, perhaps at another base, so that time must be at least 20 degrees within the limits it allows on the surface there, and the surface must not be molten then or within 10 minutes. So a loaded game can always go on.
- **A loss it would repeat:** after a loss, it never again goes for the tile it was going for when the game was lost, in that game, and does not leave within 10 minutes of that trip's departure time for the next five visits to the base, since the loaded game would go the same way.
- **The departure time:** it leaves the base at the minute of the day that gives the most minutes of digging before it must be home, counting a minute as one when some row from 6 to 98 is safe and the engine can dig there, and a minute when it can only wait as half a minute lost. A trip ends with the surface's safe spell, less 4 minutes for the way home, or, if some row from 30 to 98 stays safe to wait in from just before that spell ends until just after the next one begins, with the next spell. A departure whose trip found nothing at all to dig, or brought nothing home to sell, is not used again for the next three visits, or until it next buys something. After 30 such trips in a row it stays in the base: stalled.
- **Safe tiles:** it plans a route only through tiles that are safe at the moment it will be there: no hotter than 12 degrees below the radiator's limit, no colder than 10 degrees above the frost limit, so that no frost builds while it works, and not in the top rows of an open shaft while the surface is molten. A tile not yet safe may be planned for the moment it turns safe, within 3,000 ticks, with the pod waiting meanwhile on the tile before it, if that stays safe and the pod can stand there, on ground, which in a fall or in the air it cannot: deep rows warm up later in the morning than the surface. When nothing at all is safe to reach, its own tile included, and that tile turns safe within 1,500 ticks and stays so for 2,000 more, before its frost could pass 150, it waits there for the ground to warm up. Only the surface rows, which it passes on the way out and home, may be as cold as 60 degrees below the frost limit. Within 10 columns and 8 rows of flowing magma it counts the magma's 100 degrees.
- **Choosing what to dig:** it plans routes over the 560 columns either side of the pod, and always as far as the base, by flying, falling, driving and digging, counted in ticks. It goes for the tile worth most per tick, with the extra time its way home takes from there. The way home from each tile is the shortest way to the base door, through open tiles or back along the route it dug. It goes for a tile only with the fuel for the way there and back with a third to spare, and only if the way home still ends before the surface's safe spell does, with a third more time and 1,000 ticks to spare (400 more than it needs to go on, so that a tile chosen stays within reach when it plans again on the way), or else, with a radiator of 400 F or more, if it can wait at the tile's row, without frost, until the next safe spell and through half the time its climb home takes, and then get home within the spell. Waiting counts the energy of standing still at the temperatures of each part of the wait: the radiator runs only above 50 degrees, and the heaters only below −10.
- **Tiles it digs:** none it cannot cut (obsidian, and granite or marble with a drill under 200), none the drill or the engine cannot manage, checked 15 degrees colder and a little deeper than planned, none beside or below magma, which would flood it, and none whose hazard the hull cannot take: gas without the gas burner, lava rock without the lava energy converter, marble in the column above it without room for three falling rocks, and, east of column 200 and below row 15, marble anywhere above the rows of the nearby columns, which an earthquake would drop, without room for one rock where earthquakes are rare and two elsewhere. Every dig also counts the drill's repair, $3 a point, in ticks at what its trips earn per tick: a tile wears the drill by (1 − 0.014 × temperature)(1 + 0.015 × row) points, at least 1, so in the cold it wears it several times more, and granite and marble far more. Hazards count their hull repair the same way. Every tile dug is collected, so it digs no mineral whose radiation would pass the shielding's limit, on the way or as a target, and takes none as a target that does not fit in the cargo bay. Mega parts, power weapons, fuel caches and Inventory Spheres are worth digging too: an Inventory Sphere at 2.1 × (19.9 × its column + 500), the money it gives on average, plus a save (counted as $20,000) and $3,000 for its minerals. With the Coal Burner or the Petroleum Refinery, and room in the battery for the charge, coal and petroleum are worth their charge, 10 and 20, at $8 a unit, instead of their price.
- **Missions:** a mineral the mission still wants is worth its share of the mission's bonus and of the half chance of a save (counted as $20,000), spread over the pieces still wanted, on top of its price. It counts even when it does not fit in the cargo bay, since the mission counts it off all the same. So the trip goes for those pieces first: the mission ends at the next base, finished or not. Each time it plans, it counts the pieces of each wanted mineral it could reach and get home from; if any mineral has fewer such pieces than the mission still wants, it gives the mission up for this trip, and the pieces are worth their price only. While the mission can still be finished, a full cargo bay does not send it home.
- **Rain:** in rain, it plans moves along the surface rows at four times their ticks, so that it keeps underground where it can, except moves in the air once it has the Lightning Charger, and with the charger it keeps in the air just above the row it travels along, rising a little and falling back: lightning then charges the battery instead of striking the pod.
- **Side branches:** standing before a dig on its route, it looks at the tile just left and just right on its own row, each with ground under it. If a mineral there is worth more per tick than the target it is digging for, the dig out to it and the drive back counted, it takes it first and then goes on with the route.
- **Frost:** when the frost would pass 190 by the time it got home, it first looks for warmer ground: a tile within 1,500 ticks, reached through colder tiles if need be, that stays at least 20 degrees above the frost limit, and below the radiator's limit, for the next 2,000 ticks. It goes there and mines on, while the frost melts. Only with no such tile does it go home.
- **The Jet Glider:** it plans a drive along the surface row, over open sky and solid ground, at 5 ticks a column instead of 11 while it has the glider and its engine can take the glider's load within 90 % of its power. Following a route, it switches the glider on for a run of 10 or more such columns one way, facing that way first, and off again about a column before the run's end; not in rain without the Lightning Charger.
- **Moving:** it taps Up during a fall once the fall speed passes 7.9, so every landing is safe. When a falling rock would hit it, standing or in the air, it moves sideways out of its way, the shorter way, if the tiles that way are open and it can get clear before the rock arrives: a rock hits within the pod's 75 pixels across, and the pod moves 5 pixels a tick. Just before each dig it checks the engine again for the temperature the dig will end at, and if the engine could fail it leaves that tile alone for a while.
- **Going home:** it heads home when the way home would no longer end before the surface's safe spell does, unless it can wait where it is until the next spell with the fuel for it; when the fuel is down to the way home with a third to spare, and any wait for the next spell, unless the climb home would be unsafe, since going home then is worse than waiting; when the frost would pass 190 by the time it is home and there is no warmer ground near (see "Frost"); when the cargo bay is full; or when the hits the hull has left fall below 40 % of its capacity, or below 35, after damage taken on this trip (a pod that left damaged, without the money for the repair, goes on), unless the climb home would be unsafe. The climb counts as safe when each row on the way, taken as climbed at an even pace, is safe at the time the pod passes it, both at the pod's column and at the base's: in the evening the upper rows cool last, so a safe surface on arrival is not enough. While it waits for the next spell it goes on digging what it can reach in time, and heads home once that spell has begun and the climb is safe, or at the latest 6,000 ticks after. If its row would turn unsafe before then, it moves to the nearest tile within 1,500 ticks whose row stays safe; with none, it goes home only if the climb is safe, and otherwise stays, since climbing through the midday heat is certain loss. Its waits are reckoned with the ticks the way home takes, not counting what a blast costs. Since the molten surface fills in the shafts meanwhile, it waits for the next spell only with two sticks of dynamite, and on the way home blasts open with them a closed tile above it, each blast counting 60 ticks, the stick's price and 3,000 ticks more, so that it blasts only where there is no other way. It also goes home when nothing worth digging is in reach, and comes out again at a better time. When it finds no way home but is safe where it is for the next 3,000 ticks, with the fuel to idle that long, as when the surface above it is molten, it waits there and looks again every second.
- **The way to the second base:** from the first base, once it has a 600 HP engine, a 500 L fuel tank, a 400 F radiator, a 250-hit hull and a 1,000-point drill, and the money for the kit with its upkeep and two Teleporter 2s more kept back, for the second leg its tunnel will need, it buys the kit: the Jet Glider, three Teleporter 1s (none once its tunnel is under way), one Teleporter 2 and a hull repair kit. Once its tunnel is under way, the kit is either two Teleporter 2s, one to go out and one to come home, or three Teleporter 1s to go out by the surface again and one Teleporter 2, whichever costs less to complete with what it has. Until then, at the first base it buys only the upgrades the expedition needs, and no higher tiers of them, and besides them the shielding up to tier 5, the cargo bay up to tier 4, the battery up to 1,000 MW and the 1,000 L fuel tank; once the expedition's upgrades are in it buys only the fuel tank, the battery and the shielding among the rest, saving for the kit. It waits for both legs' money because past column 1,000 the missions at the first base ask for minerals that are not found near it, while before that they pay $40,000 to $150,000. Then it saves the game and sets out; on later trips it sets out only with the whole kit in hand, and mines meanwhile. It leaves at the minute of the day that gives the longest safe spell in the tunnel, with the base's surface safe as it leaves and, when it goes by the surface, the way out safe for 15 minutes.
  - By the surface, it glides or drives to column 190 and jumps east with Teleporter 1, landing at 690 to 740, past the surface lava strip. It glides on to column 910 and jumps again, holding Up, to land over the magma lake at 1,410 to 1,460, and jumps again at once, which lands it at 1,910 to 2,010, short of the hill. It holds Up through each jump that may land over magma, and presses the arrows again whenever volcanic ash lets go of them. It then flies to column 2,017, the nearest to the hill it may dig down, lands and digs down.
  - In the tunnel, it plans the way east along row 5, under the hill, to column 2,601, checking the temperature only for the next 3,000 ticks, or else to the furthest column it can reach in rows 5 and 6. At column 2,601 it comes up beside the second base and drives in.
  - It leaves the tunnel by Teleporter 2, which takes it straight into the first base, when its tile will be unsafe within 500 ticks, its fuel and charge are below 30, its drill below 40, or its hull within 90 of its limit without a repair kit, or its frost above 150. It then saves the game in the base. A later trip goes back by Teleporter 2 from the surface, which drops it at the furthest column it has reached, if that lands it in its tunnel under the hill, in row 5 or 6, and it has two Teleporter 2s; otherwise it goes by the surface again.
  - It uses a drill repair kit when the drill falls below 60 and a hull repair kit when the hull is within 120 of its limit and has taken at least 250.
  - It gives the expedition up for a while, and goes back to mining, after three losses on it, after two trips out that get less than 10 columns further, or when it is out of Teleporter 1s for the surface. On entering the second base it saves the game, as soon as a loaded game would start safely there, and from then on it mines around that base.
- **In the base:** it sells the cargo, refuels and repairs, then buys upgrades in a set order while it keeps back a tank and a half of fuel, half a drill's repair and repairs for 30 % of the hull: the engine, fuel tank, battery, hull, shielding and cargo bay first, then the drill and radiator, and then each again a tier higher. Once it has the 600 HP engine it buys the Jet Glider. Once its trips have gone past column 300, where rain begins, it buys the Lightning Charger first, when it can keep that money back too, once its battery holds 400 MW it buys the Coal Burner and then the Petroleum Refinery, and once it has the 400 F radiator it keeps three sticks of dynamite. Then it refuels and repairs again, saves if it is time to, and leaves.
