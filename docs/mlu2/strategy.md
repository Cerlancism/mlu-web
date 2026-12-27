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

At the second base, Radiation Bombs ($75,000) earn more than any mineral there. A bomb rolls once for every tile on screen within about seven tiles of the pod: marble turns to topaz three times in ten, granite to quartz four times in ten, quartz to topaz one time in four, topaz to diamond half the time, and diamond to a Starstone three times in ten, worth $300,000 on Easy; plutonium turns to dark matter about one time in five, and emerald and ruby now and then to kryptonite and sunstone. Bombs set off one after another in one place walk the marble and granite of the deep rows down that chain: eight in a good place below row 75 make about thirty Starstones and twenty diamonds. Each Starstone carries 1,000 radiation, so the shielding sets how many a trip can bring home: two with 2,000, ten with 10,000. Dark matter carries 10,000, and two pieces can blow up the pod.

## 6. The autopilot's rules

[Game > Autopilot](specifications.md) uses the game's normal controls. It keeps the current name and difficulty. The objective is to reach column 4,980 on the surface in as few ticks as possible, including travel, shopping, waits and retries.

### Planning a trip

- Sell the haul, fill the tank and mend the drill before the hull. This leaves a usable drill even after an expensive accident. Buy equipment through the shop and top up again. Keep the price of a tank and a half, half a drill and 30% of the hull for upkeep. At Base 2, allow a full drill and 60% of the hull. For upgrades costing at least $1 million there, $15,000 for the next refill is enough.
- Set the departure time at the base. Count the minutes in which the surface is safe and the engine can dig. Favour evening at Base 1 so the deep rows are already warm. Aim to sell in the same safe spell. Waiting underground for the next one takes thousands of ticks and can leave the shaft sealed.
- Check each move at its expected arrival time, including the 100-degree effect of nearby flowing magma. Check for magma up to ten columns beyond the planned area because the camera can still bring it into view. Stay at least 12 degrees below the radiator limit and at or below 488 degrees. Work at least 10 degrees above the frost limit. On the way across the surface, allow up to 60 degrees below it without a heater, reduced to 22 after column 300 at Base 1. With a heater, stay at or above its limit. Avoid rows 4 to 6 under open sky while the surface is molten.
- Find a way home through open tunnels first. Search for digs and blasts only if the shaft closed behind the pod. Then search outwards, keeping the return through newly dug tiles as an option. A pod that flies up through a freshly dug floor cannot turn and dig sideways. Wait up to 3,000 ticks on solid ground if a route is about to become safe.
- Rank each mineral by its value per tick, counting travel, digging and a share of any extra return distance. Include wear, damage, explosives, power for the tools, and the risk of rain on the surface. Take useful side branches. The search can stop once even the most valuable pickup still possible cannot beat the best route. Complete the search when counting mission pieces or comparing Radiation Bomb sites.
- Include the value of a save and the expected cash in the price of an Inventory Sphere. Divide a mission's bonus and half a save across the pieces still needed. Any such piece counts for the mission even with a full cargo bay. Count a tile just once even if the drill and the beam can both reach it. After three plans that find too few pieces, value them at their normal price for the rest of the trip.
- Keep radiation within the shielding, avoid a second piece of dark matter, and check the engine load at a slightly colder, deeper destination. Leave room for falling rocks, gas and lava damage. A drill below 200 cannot start on granite or marble. Away from Base 1, save some drill for the return.
- Brake long falls with Up. Glide in runs of at least 18 columns over dry ground and open shafts. Stay clear of magma beneath the glider. Check the engine before gliding to a teleport even on a repeat crossing. A full Mega Fuel Tank can overload the original engine, so drive to the jump when needed. Replan when rain changes. The Lightning Charger turns strikes in flight into battery charge. Dodge rocks in open space, wait out rockfall before starting a dig, and raise a Shield for an imminent hit on a weak hull even mid-dig.

### Base 1 and the first hill

The first upgrades are the small engine and tank, Bio-X shielding, a 1,000 lb bay and a better radiator. Work towards a 600 HP engine and the Jet Glider, a 500 L tank and a 250-hit hull. Reach 500 Rx shielding and a 500-point drill. Then get a 600-hit hull, a 500 F radiator, a 1,000 L tank, a Heating Unit and a 1,000-point drill. Skip intermediate tiers when the next useful upgrade is worth saving for.

Start near home and extend the search to columns 95, 195 and 298 as the tank improves. With the 600-hit hull buy a Shield for lightning and falling rocks, and allow trips into the rain. On the way home west of column 300, if the Shield has run out, there is no Lightning Charger and at most 85 hull points remain, dig one row down into dry earth to wait for the storm to clear. Keep enough time and energy for the trip back. Wait at most 25 game minutes. With the 500-point drill and 250-hit hull, skip ordinary sales under $250. Raise that floor to $750 after column 200 with 500 Rx shielding. Keep within column 398 until the 1,000-point drill, then open up the gold and platinum field to 529. An empty trip can widen the search and make cheaper minerals worth taking again.

Give cesium double weight. When choosing a shaft above row 40 with at least 500 Rx shielding and a 500-point drill, favour deposits that can pay for several pickups on one descent. For a piece of gold, palladium, cesium or platinum, check four columns on either side, from two rows above to six below. Each other piece adds 9% to the target's score, or 18% for cesium, up to a 150% bonus. Deeper in the shaft, score each piece on its own.

Keep one Matter Transmitter for valuable missions. A contract for 24 cesium needs 600 Rx, so selling a load underground can make the last few pieces fit.

1. Set aside the Jet Glider, three Teleporter 1s, one Teleporter 2, a Matter Transmitter and a Shield, plus upkeep and $15,000. Pack a repair for a hull below 600. Choose a departure with safe landings and a long spell in row 5. Save before setting off.
2. Glide to column 190 and jump east. Jump again near 910, then jump straight on over the lake, holding Up during risky landings. Fly to 2,017 and tunnel east along row 5 under the hill.
3. Keep the surface jump back to the tunnel clear. Once the furthest column is at least 2,256 and the remaining distance fits one spell at 52 ticks a column plus 1,200 ticks, spend the spare tank on the rich ground below. Work between 2,040 and one column past the recorded landing, without moving the landing farther down. Until cash and ore reach $130,000, stay within 80 columns of the landing for an Inventory Sphere or Mega part. Count either at $68,000 so that a nearby vein can win. Afterwards go farther for the bonuses. Transmit cargo to free shielding for another load. Return by Teleporter 2 with up to $310,000 in funds and cargo, after 15,000 ticks of prospecting, or sooner if fuel, drill, hull or safe time runs short. Switching Autopilot off and back on keeps the same time limit and return plan. Reloading after a loss clears them.
4. Finish from the recorded landing using another Teleporter 2. Leave $10,000 for Base 2, or $60,000 if a heater is missing, in addition to half the normal upkeep. If the tunnel still needs several legs, compare the cost of two Teleporter 2s with repeating the surface jumps and keeping one for home. When the morning spell runs out, a safe deep wait until evening is also possible if fuel and temperature allow it.

### Base 2 and the weapons

The first task is to fund the crossing before losing the shops. Search columns 2,000 to 2,999 for the free Mega parts without drawing the meteors farther east. After crossing 3,000 or three empty trips, search east as far as 3,599. Ignore unrequested sales below $500 once the bank reaches $50,000.

- Keep TNT for marble that blocks the shaft before the first teleporter is affordable. Use dynamite on softer ceilings. Buy the Lightning Charger at Base 2 with $120,000 and enough left for upkeep. Get the Tractor Beam with the 1,000 L tank. Reach 2,000 Rx shielding and the 2,000 L tank, then aim for 10,000 Rx, the 1,000 HP engine, a 2,000-point drill, a 1,200-hit hull and a 6,000 MW battery. Fit the fuel processors as their batteries and tanks become useful. Build up to four Heating Units for the cold ground under the lava pool.
- Pull valuable neighbours from solid footing. Wait for touchdown and for the previous pull to end. A pull costs 30 energy, leaves earth behind, and avoids drill wear, quakes and a new route for magma. Keep the energy for the return even when the shaft is new. With the Lava Energy Converter the beam can also refill the battery from lava rock.
- Compare patches of deep rock using the chance of each transformation after successive Radiation Bombs. With the 1,000 L tank and 2,000 Rx shielding, buy four if the expected gain exceeds twice their price. With at least 2,000 L, aim for eight and four times their price. Allow 150 energy per bomb. Stand on the chosen tile, fire the batch, then replan for the gems. Spend a new batch before leaving for the weapons.
- Keep up to three Matter Transmitters. Each sells up to 500 lb at list price, cheapest first. Use one when the next 1,000 Rx crystal would overflow the shielding. Count the cash even if the pod returns empty. Skip a return of at least 2,700 ticks by teleporting when the haul covers four replacement teleporters. If no deposit is reachable after a quake, buy enough for two jumps before saving for more upgrades. From the surface, jump to the first empty tile in the furthest column only if it is safe. Keep one jump for the return.
- Open shafts can leave the pod with no footing for the first sideways dig. If there is no target or safe jump at the start of a trip, look for a dry ceiling to blast through. Fly up and sideways through the opening. Check for bombs, weapons, Mega parts and leaks again before firing, and save one stick for the return.
- Look for the Mega tank and hull while saving up. Take Mega cooling only with a 6,000 L tank and at least 1,000 HP. Stop waiting for free upgrades after two unproductive attempts or when the shop upgrades and supplies are funded. Estimate $4.2 million plus missing upgrades, crediting teleporters, ice bombs, shields and repairs already carried. With the 6,000 MW battery, finish a trip early once the pod has earned $400,000 and can pay for the expedition and the jump home.

Bring the Lava Energy Converter back first, followed by the Laser Cannon and Nanobots. Normally take a 1,500 HP engine, at least 3,000 L of fuel, a 500 F radiator, a 1,200-hit hull, a 2,000-point drill and a 6,000 MW battery. If two attempts at the free upgrades failed, raid for the converter with a 1,000 HP engine and 2,000 L tank. Recharging from lava can then put the Mega parts within reach.

For each weapon, compare flying east from one jump with flying west after two. Include the wind and the flight needed to line up the second jump. Pack extra Shields for the middle of the volcanic field. If the wind stalls the pod, go underground early. If a quake shifts a weapon, plan a new route to its new position. Check the blast area again before using explosives so the pod doesn't destroy a weapon it still needs. Budget the last two Shields and a Teleporter 2 for an emergency return. Skip a weapon after repeated failures to find or follow a route.

### Hill 3, the Mountain and victory

- Jump past the volcanoes and dig down near 3,637. Cut up to six tiles at a time with the Laser Cannon along row 5 towards 3,988. Shorten the last burst to preserve the exit. Turn back before 3,990 destroys Base 2. The furthest column changes only when the view scrolls, so a Teleporter 2 landing from 3,979 on is close enough. Refill, restock and choose a departure that also makes Base 3 safe to enter. Jump back to the tunnel, surface at 3,997 and save at 4,000. With over 600 hull points left, save the Shield for the Mountain on the short climb into the base. Base 3 cannot sell or refuel.
- The full load includes five Heating Units, two Teleporter 1s if still crossing the volcanoes, six Teleporter 2s (five once staged), 20 Shields, 20 hull repairs, two or three drill repairs, 30 TNT, 50 sticks of dynamite and 20 Ice Bombs. A short return from a known landing can use a smaller refill when cash runs low. Once staged with the kit complete, use spare cash for up to 13 Teleporter 2s in total. Those left after the jump out can buy pairs of jumps for cooler nights. Upgrade the battery again only with the kit complete and ample money left over.
- Leave Base 3 in a cool spell that limits radiator use. With the Laser Cannon, enter at 4,004 and cut along row 5. Pulse the laser while moving. From solid footing, shoot across an open gap before committing to it. Back up for a better angle if necessary. Use TNT for walls the laser cannot reach and keep blasts away from buried bombs. Without the laser, use the deeper route beneath the first mass of obsidian.
- Keep the battery full through the obsidian. From column 4,300 on, allow six energy per column and 2,500 extra for Ice Bombs and delays. If fuel and battery already cover the rest of the tunnel, pass up lava rock and keep moving while the Shield lasts.
- Count the streams all the way to the exit. Group neighbouring streams according to how many Ice Bombs remain. Freeze a plug behind the pod before opening the next stretch. On soft rock, start a side dig and freeze the flooded tile just after the pod moves off it. The wall stays closed until tick 45 of the dig.
- Estimate the time to cross each group. On the first attempt allow for a leak spanning the gap to a nearby stream. For a 1,200-hit hull plan for at least eight columns between independent crossings, or 14 for a 2,000-hit hull. Spend 200-tick Shields first on crossings that would exhaust the hull, giving priority to continuous molten ceilings. Each column under one costs at least 100 hull and the pod cannot stop to heal there. Hold a reserve for the Chimney and spend spare Shields on the longest remaining exposures. Recover short contacts with repairs and Nanobots. Reconsider after each change in position or supplies.
- After column 4,748, a ceiling stream over 20 columns wide can outlast a Shield. With at most one Ice Bomb, look back along a flooded tunnel for the stream and extend shots under it. Stop the shot before obsidian or old bombs. Open only one tile when making a plug. Over open magma the pod cannot stand to use the drill or laser. If there is room, go one column further before freezing so that dynamite can clear the pod without breaking through to the stream behind it.
- When repairs run out, let Nanobots heal on dry ground if the temperature forecast and fuel allow it. Aim to take the next unshielded crossing with 190 hull points left. Each hit takes 40 ticks to recover. After the Chimney, with five or fewer Shields and no way to reset the clock, use a travel limit of 420 degrees. After the last Ice Bomb, allow the higher of 420 and the radiator limit minus 115. If a safe return landing and enough teleporters remain, jump back to Base 3 to choose a cooler time, then jump out again. Climb to the surface past the final hill to win.

### Getting home and recovering from a loss

Allow 35% extra time and energy for the return. Check the climb both at the planned pace and a third slower. Leave when time, drill, fuel or cargo space runs out, or damage leaves less than 40% of the hull or 35 hits. At Base 1 protect a cash gain of $20,000 or more if two earthquake rocks could finish the pod and no Shield is available. When the forecast frost exceeds 190, try a warmer spot within 1,500 ticks. If the surface turns unsafe before the pod can return, wait below only with fuel, a safe row and explosives to reopen the shaft.

At Base 1, check the return route after a quake even if the next dig is still clear. If the shaft has closed and the pod has no Teleporter 2, reserve enough drill for every blocked tile on the way home. Allow for the cold on arrival, 35% extra wear and the 200 points needed to start each hard rock. Spend that reserve only on the return trip.

If the only way home has closed and there is no Teleporter 2, try repairs before waiting. With 165 hull points or fewer left, a kit may make it safe to dig under marble. A drill kit can restore the 200 points needed to start on hard rock.

At Base 2, teleport away from radiation, overheating, freezing, magma or impending fuel loss. A quake can connect a dry tunnel to a leak beyond the screen. If the forecast already covers the pod and no teleporter is left, use the dry route immediately with a Shield ready for first contact.

Save after significant gains in cash, upgrades and equipment. Usually aim for a quarter of the last saved value. With plentiful saves, cap the required gain at $15,000 at Base 1 and $250,000 at Base 2. Check that the saved departure time is safe on reload. Set aside saves for the final tunnel and Base 3. Keep the Base 3 save intact once the Mountain is under way.

After a loss, reload the last save or restart under the same name and difficulty if none exists. During ordinary mining, avoid the failed step and change the departure time for the next five visits. After three losses on the first crossing, return to mining for a while.

After a Mountain loss, try a cooler start with five heaters, split the longer swims through obsidian, and reserve more Shields for the last part of the route. After two losses, try going under overhead streams. Group leaks up to 14 columns apart so one Shield can bridge the gap, then try 10 columns to leave more time for the plug. Try each distance at both departure temperatures before going back to counting streams.
