# MLU 1: how to play well

This strategy explains how to take Motherload Unlimited 1 from a new game to the victory, stage by stage, and section 5 gives the rules the autopilot plays by. Its rules come from the game's own numbers, set out in the [specification](specifications.md). The game's autopilot (Game > Autopilot) plays by it.

## 1. The rules that end a game

Most mistakes in MLU 1 end the game at once. The game shows a fatal message and returns to the start page. Know these limits before going deeper.

### Engine load

Every tick, the energy the pod uses, times 5,500, is its engine load. If the load is above the engine's power, the game shows "ENGINE FAILURE!". A dig uses more energy the deeper it is, so the engine sets the deepest row the pod can dig. The radiator's running cost is part of the load too, unless Ice9 is cooling the pod. Flying with a heavy cargo bay and a full fuel tank adds load. Holding Up and an arrow together adds more, and the jet booster doubles the cost of flying.

### Heat

The pod's temperature is half its row, less 10 degrees. If it is above the radiator's limit while no Ice9 is left, digging down or falling shows "OVERHEAT!". Digging sideways and flying never overheat. Magma and lava each add 100 degrees, so in the magma rows keep 100 degrees in hand: work no deeper than 200 rows above the radiator's limit. While any Ice9 is left, the pod cannot overheat at all.

### Depth limits by tier

The engine and the radiator each set a deepest row. With both at the same tier, these are the limits:

| Tier | Engine power | Deepest dig for the engine | Radiator limit | Deepest row for the radiator |
|---|---|---|---|---|
| 1 (stock) | 100 HP | 410 ft | 50 F | 1,160 ft |
| 2 | 250 HP | 2,120 ft | 100 F | 2,160 ft |
| 3 | 400 HP | 3,820 ft | 200 F | 4,160 ft |
| 4 | 600 HP | 5,990 ft | 300 F | 6,160 ft |
| 5 | 750 HP | 7,500 ft | 400 F | 8,160 ft |
| 6 | 1,000 HP | 9,800 ft | 500 F | 10,160 ft |
| 7 | 1,500 HP | 15,060 ft | 600 F | 12,160 ft |
| Mega | 3,000 HP | the whole map | 1,200 F | 24,160 ft |

The Mega cooling system's running cost is high: 0.06 energy a tick while no Ice9 is left. With it, a 12-cylinder engine can dig only to 7,200 ft, and a Turbo-X only to 13,100 ft. A pod that picks up the Mega cooling system deeper than its engine allows fails at once, and the running cost also shortens how deep the tank can climb home from. So collect the Mega engine first, or take the cooling with a Turbo-X only if the tank still climbs home from as deep.

### Fuel

Flying up costs far more than falling. Each climb starts slowly while lift builds up. Keep a margin for that acceleration, the radiator and the extra cargo on the way back. A straight shaft and a jet booster make the climb much cheaper once the pod reaches full speed.

### Teleporters

A teleporter brings the pod home at once, but it is used up, so each use costs its price. Teleporter 1 works from down to 8,000 ft, Teleporter 2 from anywhere.

- **Below the depth the tank can fly home from:** the teleporter is the way home, and the trip must earn more than it costs.
- **Above that depth:** fly home and keep the teleporter for when the fuel runs short, unless the cargo is worth several times its price.
- **Below 10,000 ft,** where earthquakes can close the way up: always go home by Teleporter 2.
- **Below 10,960 ft (row 1,100):** a teleport does not always reach home. As often as (row ÷ 4 + 250) times in 1,000, it lands the pod on a random open tile up to 400 rows higher, and the pod must teleport again from there. That is 55 % of the time at row 1,200 and nearly always at the bottom of the map. A long campaign takes dozens of returns. For a target of fewer than one stranding per 10,000 returns, carry at least 5 Teleporter 2s at row 1,200, 7 at row 1,600, 10 at row 2,000, 12 at row 2,400 and 16 at the bottom. These estimates assume evenly distributed openings. Fewer leave a real chance of running out: with the expected number of hops plus three, the pod is stranded once in 20 to 40 trips home from below row 2,000. Where the rows just above are mined out, most open tiles lie near the pod, so failed hops climb less and more are needed. Head home before the count in hand drops below what the depth needs.

### Battery and burners

The pod spends battery charge before fuel. The base refills only the fuel tank: the battery is charged in the field, and its charge weighs nothing.

- **The coal burner ($1,000) and the petroleum refinery ($5,000):** with the processor on (key C), each piece of coal becomes 10 charge and each piece of petroleum 20, if the battery has room, instead of filling the cargo bay. That is worth more than selling them, and it lengthens every trip. Buy both early, and keep the processor on.
- **The natural gas burner ($50,000):** each gas pocket then adds 50 charge instead of exploding. Gas pockets lie from row 600 (5,960 ft) down to row 2,000, so buy the burner as soon as the pod works there and the money allows. Take the charge from the pockets the pod digs through anyway, but do not go out of the way for them: the time costs more than the charge is worth.
- **The nuclear reactors:** with the processor on, thorium, uranium and plutonium become 100, 150 and 250 charge, twice that with the improved reactor. The metals lie only above row 1,300 (12,960 ft), and they are soon mined out, but the battery keeps its charge from trip to trip, so charge made there powers the deep trips later. Buy the reactor ($200,000) once the Mega parts are in, turn the processor on at every depth, and buy a battery big enough to store the charge (6,000 or 10,000). Buy the improved reactor ($1,000,000) straight after, while radioactive metals are still left to dig; once they are gone it adds nothing.
- **Bigger batteries:** once the burners keep the battery full, a bigger one holds more.
- **Without the burners:** coal and petroleum are cheap and heavy, so take them only when nothing better is near.
- **Lava:** it charges the battery only for the super-ship. For the normal pod it is 100 damage. The super-ship's laser uses the lava tile up for 100 charge, but the tractor beam pulls the charge in and leaves the lava where it is, for 30 energy a pull: standing beside one lava tile, the super-ship can fill its battery.

### Radiation

Radioactive minerals add their radiation to the pod while they are carried. Above the Bio-X shielding's limit, the game shows "RADIATION EXPOSURE!". With the stock shielding (10), two pieces of lead are enough to end the game. Selling the cargo clears the radiation. A mineral that does not fit in the cargo bay is not taken, and adds none.

### Damage

The hull takes damage from hard landings, gas pockets (20), lava (100), magma (10 every tick), earthquake rocks (80) and a jet booster bumping into rock (3). Past the hull's limit the game shows "SHIP DAMAGED!". A fall only hurts when the fall speed has grown past 8. Each press of Up resets the fall speed to 7, so tapping Up just before the landing makes it safe, and lets the rest of the fall go at full speed. Turning off a fall sideways into a branch is a landing too: brake before it.

### Magma

Below row 1,190, magma flows into any open tile beside it or below it. Opening a tile next to magma (left, right or below it) floods the pod and the tunnels it is joined to. The normal pod must never do that. An ice bomb freezes the magma within about seven tiles of the pod into earth, so set one off before digging a tile beside magma. It needs no footing: above a magma pool, hover, set one off, and land on the frozen earth. Deep crystals often sit beside magma, and a bomb costs $50,000, far less than they are worth. Below about 13,000 ft, pools of magma bar the way down. An ice bomb set off beside one turns it into earth to dig through. A pod caught in magma loses 10 hull every tick, so it must get out at once: by teleporter, or by an ice bomb.

## 2. Choosing what to dig

The whole map is generated when the game starts. A good player, or the autopilot, which can see the whole map, goes straight for the best tile in reach. There is no need to search.

- **The main shaft:** dig one straight shaft down right beside the base, in the column next to it, and make it the only hole in the surface: every trip falls down it, branches out sideways from it, and flies back up it straight into the base, so no trip spends time and energy digging its own way down, or a way back up from a hole far from the base. From where the teleporters land, hover across its mouth to the base. Where rock blocks it, go round and back into the shaft below the rock. Keep it as deep as the pod has ever dug, from the first trip on: start every trip by opening whatever is closed, from the top down, whether not yet dug or closed since (below 10,000 ft earthquakes shuffle tiles into it, and frozen magma turns to earth in it). A tile out of reach for now, rock the drill cannot take, say, is left for a later trip. Rock in the shaft can be drilled through, blasted with dynamite ($2,000 a stick, 3 by 3 tiles, granite but not marble) or blasted with TNT ($10,000 a stick, 5 by 5 tiles, marble included): take whichever costs less. Drilling granite or marble wears the drill by hundreds or thousands, but with repair kits in hand the drill is not what ends the trip. Before a blast, check that no Martian bomb, Ice9 or valuable mineral is in it and no magma is next to it, since the blast opens every tile in range. Away from the shaft too, once TNT is cheap next to the money a trip earns, a stick that opens several tiles of the way at once saves the energy and time of digging them, but mind the drop of up to two rows into the hole below the cooling's limit, and the magma that flows into the hole later.
- **When the shaft is not enough:** a hole dug down from a branch walls off the rows above its bottom too, since the pod cannot dig sideways out of it. So on a tight budget, the shallow minerals away from the shaft can end up out of reach while the next upgrade is still unpaid. Then, and only then, dig down from the surface beside them: driving along the surface costs little.
- **Value per tick:** weigh each mineral by its sale price per tick: the time to dig the way to it, and its share of the climb home. The climb is made once a trip however full the cargo bay is, so a deep mineral bears only the part of the climb its weight takes up of the bay. That makes deep, valuable minerals worth the way down, and shallow, cheap ones worth only when they are near. Weigh money spent on the way (ice bombs, repair kits) by what the money is worth now: late in the game, with millions to spare and little left to sell, it is cheap.
- **Energy, drill and hull deep down:** below 11,000 ft a trip ends when the tank, the drill or the hull runs out, not when the money does. Each dig there costs a lot of energy, granite and marble wear the drill by hundreds or thousands, and lava and earthquake rocks hit the hull hard. So weigh all three as time: keep to the tunnels already open, go round rock, leave lava alone, and use a hull repair kit once the damage passes half the hull. A drill repair restores the whole drill. A hull repair restores up to 250 hits. Carrying several lets the pod stay out longer.
- **Earthquakes:** below 10,000 ft each dig may start one, and each earthquake swaps 600 pairs of tiles above and below the pod. Tunnels deep down do not last, so do not count on the way back being open.
- **The tractor beam ($150,000):** with Ctrl and an arrow, it pulls in the neighbouring tile's contents without moving the pod. It wears no drill, starts no earthquake and opens nothing, since a tile that held something turns to earth. Deep down, use it instead of digging. It takes minerals beside magma with no ice bomb, and the tile below the pod with no Ice9.
- **Chains:** the best next mineral is the one that leads on to good ones. Of the best few, take the one whose best neighbour, dug next, makes the best pair.
- **Side branches on the way down:** the pod cannot dig upwards, so a mineral passed on the way down can only be reached again by flying back up and digging across to it. When digging down, take a mineral a few tiles to the side on the way, by a short branch dug out and driven back along, if it is worth more for the time than the target below. Keep the branches short: four tiles is about right.
- **Footings beside the shaft:** the pod digs sideways only with ground under it, so once the shaft is dug past a row, no branch can leave it there unless a tile beside it is already open to stand in. Away from the shaft, the rows above the shallowest such tile are shut off for good, since the surface has no other hole. So as the shaft goes down, dig out the tile on each side of it at row 6, the first row a side dig may open, and every few rows below, through the shallow rows, and drive back into the shaft. Each costs a moment, and every row near the surface stays in reach for the early, poor trips that need it.
- **In reach:** a tile is in reach only if the fuel takes the pod there and home again. It must also be safe to dig: within the engine's and radiator's limits, within the hull's and shielding's limits, and not next to magma.
- **Granite and marble:** these wear the drill hard and need a drill of at least 200, so dig round them.
- **When to go home:** when the cargo bay is full, the fuel is down to the climb home, the drill is worn, or nothing worth digging is left in reach.

## 3. Buying: fix the bottleneck

Deeper rows pay much more, so most of the money should go on working deeper.

- **Working depth.** Stay within the engine and radiator limits. Unless a teleporter can bring the pod back, the tank must cover both the work and the full climb with a margin.
- **The best buy:** of the engine, radiator and fuel tank upgrades (one, two or all three together), buy the set that adds most rows per dollar.
- **What makes trips end early:** while saving up for that set, buy the cheaper upgrade that fixes this:
  - a full cargo bay: a bigger cargo bay;
  - a worn drill: a better drill;
  - valuable radioactive minerals left behind: better Bio-X shielding.
- **Upgrades before teleporters:** spend on the engine, the radiator and the fuel tank while they still take the pod deeper. A teleporter is used up each time it saves a climb, so buy teleporters for depth only when no upgrade goes deeper, or when what is left to mine can no longer pay for one. Buy them only with a drill of at least 1,000. With a weaker one, each deep trip ends early and earns less than the teleporter it uses. And buy them only while a trip earns more than the teleporter that ends it, or the deep trips lose money until the next upgrade is out of reach for good. With fuel enough to fly home, fly, and keep the teleporter.
- **Stretching the rig:** when everything above the working depth is mined out and the next upgrade is out of reach, a tank of 50 or more can take a longer climb: let the climb home use nearly half of it.
- **Saving through a teleporter's depth:** while the tank, or a teleporter in hand, is what sets the depth, the engine and radiator seem to add nothing. Keep the money for the one the next depth needs all the same, and buy it once the money is in. Spent on extras, it is gone when the teleporter is, and the pod is held at the engine's or radiator's row with the rows above it mined out.
- **The hull:** keep a hull that the working depth needs: 10 hits at first, 30 below 1,500 ft, 200 below 6,000 ft (gas and lava), and 600 below 10,000 ft (earthquakes). But buy it only if that leaves the money for the next deeper upgrade on course, unless the hull is what keeps the pod above 10,000 ft: a pod without it just keeps clear of the gas, lava and falls its hull cannot take.
- **The burners first:** the coal burner and the refinery cost little and pay for themselves within a trip or two.
- **Never go broke:** always keep money for two full refills. Before any purchase, check that what is left to mine in reach, with the money remaining, still pays for the next deeper upgrade. Otherwise the shallow rows can run out before the pod can go deeper. If they do run out, the upgrade may take the money down to what this refill costs. If even that is short, dig down from the surface to what the shaft has shut off, then stretch the climb, and only then wait in the base rather than burn fuel on empty trips.
- **A cargo bay or fuel tank that is too big:** flying with a full cargo bay and tank must stay within the engine's power, so a bigger one may need a bigger engine first.

## 4. The stages

1. **The surface (to $2,000):** coal, iron, copper and quartz near the top, with the stock pod. First buy the small engine and radiator, then the coal burner, a bigger fuel tank and cargo bay.
2. **Silver and gold (to $50,000):** between 700 and 2,500 ft. They are radioactive, so buy Bio-X shielding as they appear. The jet booster makes climbs quicker and cheaper.
3. **Gems (to $1,000,000):** opal to diamond, between 4,000 and 12,000 ft, with the radioactive gems (moonstone to dark matter) between 7,500 and 10,000 ft for strong shielding. Teleporter 1 brings the pod home from down to 8,000 ft and saves the long climb.
4. **The Mega parts:** the five parts of the Superboring Machine lie between rows 800 and 1,200 (7,960 to 11,960 ft). Each installs the best of its category for nothing. Get the Mega engine before the Mega cooling system.
5. **Deep crystals (rows 1,200 to 2,000):** each worth $75,000 to $500,000 times the money factor. Below 10,000 ft earthquakes can close the way up, so carry Teleporter 2s, and a hull that takes the rocks. Carry ice bombs for the crystals beside magma.
6. **The deep layer (rows 2,000 to 2,999):** super-ship materials (150 mithril, 75 unobtainium, 100 adamantium), Martian bombs (explosives for the mantle) and Ice9. Below 22,000 ft, with magma about, only Ice9 keeps the pod safe from heat. So collect Ice9 first, keep about 150 in hand, and carry spare drill and hull repair kits. Below the radiator's limit, climbing and digging sideways stay safe without Ice9; only digging down and falling need it, so the Ice9 found on the way keeps the pod going deeper. Once the pod runs out of Ice9 there, it cannot get below the limit again without more Ice9 from above, so below the limit take Ice9 before minerals until about 100 is in hand: the next trip down drains about 20 on the way, and once the Ice9 just below the limit is used up, more is needed to dig down to the next. Within 200 rows above that limit, magma's 100 degrees overheat a pod without Ice9 at once, so never fall into magma there, even after a teleport lands the pod above it.
   - **Ice9 keys:** Ice9 drains all the time, so Ice9 dug far above the limit is gone before the pod gets down. Leave the Ice9 in the 150 rows just above the limit alone, and more rows as the keys there run out. Once the pod's own Ice9 is used up, take a few keys, about 40 Ice9, and go straight down with them, collecting the Ice9 below as it goes. Ice9 is the one way below the limit, so every tile wasted higher up is a trip lost later. Magma is everywhere: never open a tile next to it without freezing it first.
7. **The super-ship.** The ship costs $100,000,000 and the three materials. Leave enough for teleporters and ice bombs to finish collecting them. The ship can travel through magma, but needs Ice9 to keep cool below the radiator's limit. Pick up Ice9 while hunting for bombs, and pull from lava with the tractor beam to charge the battery. Gather 45,600 tons of explosives including the bombs collected before buying the ship. Reach the mantle with at least 410 Ice9 and 9,500 units of fuel and battery charge combined.
8. **The mantle:** dive at full speed, dodge the rising rocks, and set off a detonation within 150 ft of each target depth: 85,200, 102,300, 105,000, 147,300 and 162,500 ft. The fifth restarts the core and wins the game.

## 5. The autopilot's rules

The [autopilot](specifications.md) uses the same keys as the player. Its goal is to restart the core as soon as possible. It counts time in game ticks, including the time spent shopping.

### Getting to the Mega parts

- Start the main shaft beside the base at column 44. Keep the rest of the surface intact unless the pod has exhausted every way out through the shaft. Downward digs here count at half cost because later trips use them too. At row 6 and every 12 rows through row 120, cut a footing on either side where the ground allows. A standing pod can dig sideways, so these little branches give later trips a way out of the shaft.
- Compare the engine, radiator and tank upgrades, separately and together, by how many rows each dollar opens up. Keep the money for the next useful set. Even after teleporters make the climb cheap, buy the 500, 1,000 and 2,000 L tanks as the engine can carry them. With the 500 L tank, give the 1,000-point drill priority. Buy the first cargo upgrade, then wait for the free Mega bay. Upgrade the drill and Bio-X when wear or radiation leaves valuable tiles behind.
- Allow a third of a small tank for the climb, 48% from 100 L on, including a safety margin. The climb starts slowly and reaches cruising speed after about eight rows. Estimate a return load of half the bay up to 1,500 lb, or the real load if heavier. This keeps an early Mega bay from stranding the pod above the other parts. If the reachable rows run out, try buying depth with just enough left for this visit's repairs, a new surface opening, then a climb budget of 60% on tanks of 50 L and up. Stop in the base if all three fail.
- Between rows 680 and 1,250, look up to 245 rows ahead for a reachable Mega part. Take it on the way past, even if the old shaft continues farther. The pod has to dig a part to install it. Take Mega cooling early only if the engine can carry its running cost and it will still be possible to work as deep.
- In the base, sell the cargo, buy upgrades and gadgets one key at a time, refuel, repair and save. Normally keep money for two refills. Buy the coal burner, refinery and jet booster early. Use the gas burner in the gas layer, and keep the processor on. With the five parts and over $500,000, get the nuclear reactor. Buy its improvement if at least 20 radioactive fuel tiles remain, and grow the battery to 6,000. That and the Mega tank cover the dive.

### Choosing a route

- Search over flight, falls, driving and digs. Remember whether the pod reached a tile by flying up through a newly dug floor. It cannot start a sideways dig there. Check the engine load, heat, damage, radiation, drill and energy for the outward trip and return. Refresh a stale return route after opening a new tunnel. Replan after earthquakes and set aside a step that has held the pod up for 240 ticks. Use the jet booster on long climbs and brake near landings and turns.
- Compare the value of a pickup with the time to reach it and its share of the climb back. Among the five best options, look one pickup farther ahead. For searches over 400 rows, skip that second pickup and look at beam targets only if there is no dig. The ship also skips the look ahead. A side branch can collect a better neighbour before continuing down.
- Count damage, drill wear and consumables in ticks using recent income or spare cash spread over a million ticks, whichever gives the higher income. Above $20 million, reserve the ship price and value supplies at a replacement rate of at least $100 per tick. Otherwise a trip spent collecting ship parts can make the next ice bomb look unaffordable.
- Below row 1,100, value a whole drill and a whole hull at 20,000 ticks each. A drill kit replaces a whole drill and a hull kit restores up to 250 hits. Treat a full tank plus current battery charge as 20,000 ticks of work. When comparing routes, also allow 14,000 ticks for the next descent if travel uses that energy up. Allow for Ice9 switching off the radiator while it lasts.
- Count wear on granite and marble even in the shallow rows. Leave a ledge in the shaft when it costs over a quarter of a drill and there is no safe blast. After a poor trip, if the tank and hull still have room for another run, repair a badly worn drill before spending the remaining cash on the hull.
- From $600,000, buy the tractor beam for work below row 1,000. Pull valuable neighbours, including reactor fuel, from solid ground. Weigh each pull's 30 energy against the work it could power. A pull saves drill wear and leaves earth in place. Avoid pulling a tile that the route will dig anyway unless magma makes the pull safer.
- Freeze dangerous magma before a dig or while hovering above it. Use dynamite for soft blockages and granite, TNT for marble or several expensive digs together. Only blast if the fall is safe, there is no magma on the rim to flood the opening, and the blast will spare needed valuables, Ice9 and bombs. If caught in magma, try a teleporter, an ice bomb or flight.
- Return when the fuel, drill, hull, teleporters or useful targets run low. Keep drill for two digs at the trip's deepest row, plus 30 earth digs below row 1,000 without kits. Fly through existing tunnels or spend a teleporter if the climb requires it or the haul pays for the time saved. Prefer Teleporter 1 through row 804. Below that, Teleporter 2 can pay from $150,000 of cargo or with over $400,000 in cash.
- Below row 1,100 a Teleporter 2 may land underground. Count hops using both uniformly spaced openings and the actual open tiles in the last 400 rows. Use the larger count for a target failure probability under 0.01%, and carry at least two below row 1,000. Restock for the depth the rig can work at, saving for these hops ahead of extras. With no Ice9, try to climb clear of the 200 rows above the heat limit before jumping. A hop into magma there can overheat the pod immediately.

### Paying for the ship and finding its materials

- Once the five Mega parts are in, with $1 million and supplies for deep work, follow whichever tunnels survived the earthquakes. Plan in legs of up to 250 rows. Stop first for deep crystals around rows 1,550, 1,800 and 1,910 as funds grow. Compare small detours for reactor fuel, valuable crystals and missing materials with the time to get back on course.
- Start heading for materials at $25 million including cargo. After the first mithril, keep going there as long as $15 million remains. Collect tanzanite en route to fund the ship, giving it extra weight below $60 million. If materials are still missing and the pod has all five Mega parts, buy the 10,000-point drill as soon as it leaves $30 million to spend on supplies.
- Collect **150 mithril, 75 unobtainium and 100 adamantium**. First aim for row 2,110, then 2,300. With at least 70 mithril and 55 Ice9, head for the shallowest group of six missing pieces in 45 rows. Give the last 20 of each material extra weight when cooling permits. If the pod stops finding parts with little coolant, go to the first remaining Ice9 between row 2,000 and the heat limit. If all parts are in but a trip made no money, return to the shallower crystal layer.
- Keep a supply of Ice9 just above the cooling limit. Leave the last 150 rows of that band alone while carrying 40 Ice9 or more, widening it as tiles run out. Below the limit, give Ice9 priority until carrying 100 and keep collecting up to 150. Check Ice9 for each hot dig or fall with 2,000 ticks to spare. Magma drains it faster. Near the end, keep $100 million for the ship once cash reaches $102 million, allowing up to $5 million of that for teleporters and ice bombs if still needed.

### The final descent

Return as soon as the materials and $101.5 million including the haul are in hand. Buy the ship before optional upgrades. Restock up to eight Teleporter 2s and get a 6,000 battery if a loaded game lacks one.

Hunt bombs and Ice9 together. In the deepest rows, search across the layer before spending the remaining depth. Repeated pulls on the same lava tile can gain 70 charge each. A ship with a beam and at least 3,000 energy can keep gathering in a sealed pocket. If a jump out of an exhausted pocket lands underground, look for supplies there before using another teleporter.

Dive with 45,600 tons of explosives, 9,500 energy and 410 Ice9 plus one extra Ice9 per five rows still to travel, up to 100 extra. Keep the 410 in hand all the way to the mantle. Dive at full speed, compare nine moves to dodge rising rocks and use only surplus explosives to clear danger. Set off each of the five detonations within 150 ft of its target.
