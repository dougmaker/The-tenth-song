# The Tenth Song: study and suggested improvements

## How the game is built

One HTML file with 16 script blocks. Later blocks wrap functions from earlier ones, so the order matters. Everything is generated from the seed: land, rivers, 28 biomes, settlements, roads, caves, plants, creatures, clothes, sounds and icons.

| System | What it does | What to know before changing it |
|---|---|---|
| World | Terrain is built in background workers. Soil digging changes heights, tunnels are a separate 3D grid. New worlds use land version 4 with real streams | A dig has to reach the workers, plants and grass as well. The version is stored in the save, so never change the formulas of an old one |
| Water | Rivers, lakes and sea lie at height 0. Streams have their own level, found with `wl(x, z)` | Never compare a height with 0 to find water. Ask `wl` |
| Lava | Three rivers per volcano with a real level and speed, a lake in the crater, and a small flow simulation where somebody digs | The flow into dug holes is worked out on each device from the same soil. It is not sent, so two players can see it a little differently |
| Player | Walk, run, crouch, climb, swim, glide, roll, grapple, snowboard, mounts | One pose function (`poseHuman`) blends everything. Attack clips strike only if their hit window starts before 1 |
| Survival | Health, stamina, mana, food, water, heat, wetness, wounds, sickness | Runs after movement, once per frame |
| Creatures | 315 species, 11 ways to tame, sizes, colours, growth, needs, hunting, flight, nests, eggs | They only react to `PL`, the player on that device. New groups arrive at a rate (`Spawn`), the most at once follows from it |
| People | Villagers with jobs and homes, guards, traders, bandits, caravans, village stores and projects | Looks and names are random at creation |
| Magic | 10 schools with 40 spells each | 36 of each 40 share one table of forms |
| Building | 53 pieces with collision boxes, farms, containers, doors, stations | Pieces had no identity. Multiplayer adds one |
| Weather | Every region has its own. `WX.at(x, z, H)` tells it for any place and time from the seed and the clock alone, so all players see the same storm and nothing has to be sent | Everything it uses must be the same on every device. Round values before using them, not after |
| Bodies | Feet stand on the real ground, hands hold on to rock, loose handles swing, capes and robes are cloth. The left hand holds an item of its own | Runs after the pose and only for people near the camera |
| Map | Covered until you have been there, in squares of 250 m | Kept with the character, not with the world |
| Time | 21 minutes per day, 5 days per season, a large event on some days | Trees and plants return after three days |

## Suggested improvements

Measured on this test machine with Light graphics. A phone is several times slower.

**Performance**
1. **Create settlements in steps.** This is the largest stutter. Building one takes about 90 ms, and creating all its people about 250 ms more, all in single frames. Creating two or three people per frame would hide it.
2. **Same for bridges (up to 88 ms) and caravans (54 ms).**
3. **Merge identical villagers.** Every person gets a body of their own (about 10 ms each). A limited set of clothes and faces would be reused.
4. **Reuse small objects in the spell code.** It creates new vectors for every particle burst, which adds cleaning pauses in long fights.
5. Normal play is already light: about 2 ms of game logic per frame and 20 to 35 draw calls. Lowering picture quality further would gain little.

**Play**
1. Show the controls on screen the first time each action is possible. Many systems (bowing, feeding, carrying) are only explained in the field guide.
2. Let the map show which places are already looted or cleared.
3. Add a sort button to the inventory and chests, and "store all of this kind".
4. Followers do not come along into caves. They should, or say so.
5. On narrow screens the "First person" button covers the health bars.

**Found and fixed on the way**
1. Arrows and bolts aimed at a person's chest counted as a miss, because the distance was measured to the feet.
2. The Free play switch never turned on, because it shared its name with "Release companion".
3. The leap spells (one in every school) did nothing for a player who had not rolled yet. The leap had no direction, so the player was put back on the spot.
4. Multiplayer, in the version before this one: after a dropped connection in a young world, a player could miss changes others had made meanwhile. Everything is fetched now.

**Safety**
1. The single-player save lives in browser storage only. An export and import button would protect long games.
2. If storage is full, saving fails silently. The game should say so.

The suggestions are not built, because you asked for suggestions first. I would start with creating settlements in steps.

## How multiplayer is connected

- The server keeps the truth: soil, tunnels, plants, buildings, doors, chests, crops, places, villages, clock and weather. Two people reaching for the same thing are decided there, and only one gets it.
- Each creature and person is run by the device of the player closest to it, and handed over when someone else comes nearer, attacks or tames it. That is why every taming and fighting rule still works.
- In a fight between players, the attacker's device decides that a blow lands and the victim's device takes the damage. The server only lets it through if the world allows fighting and both stand within 150 metres.
- Your own movement is never delayed. Players send their movement to each other over direct lines (WebRTC) and also to the server, which stays the truth for the world. Others are drawn at the place where they are now, worked out from their last position, speed and turn and a clock all devices share. In the test (10 m/s, sharp turns) the picture is 5 cm off on average over a direct line, and 40 cm through a slow server.
- Voices use the same direct lines. A processor on the audio thread holds back echoes, stops feedback and evens out the volume. If it hears the same person through the air as over the line, both are in one room and the line is muted there.
- The server keeps everything in one SQLite file, `tenth-song.db`. Changes are written three times a second in one transaction, so a phone that kills the server loses less than half a second, and never half a change.
- An account is a name and a password on one server. The page mixes the password with the identity of the server and hashes it before sending it, so what one host stores is of no use on another, and the server hashes that again with a random salt. Sessions and recovery codes are stored only as hashes.
- A character belongs to `a` plus the account number, or to the hash of a guest's key. Signing in moves what the guest had into the account.
- Friends and messages use a line of their own, so they also work in the menu.
- Sources are in `dev/src`. `node dev/build.js` puts them into the untouched original. It stops if a patch no longer fits exactly.
