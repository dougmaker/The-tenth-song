# The Tenth Song, with multiplayer

One phone (or computer) hosts, everyone else only needs a browser.

## Install once (Termux, with internet)

```
pkg update && pkg install nodejs cloudflared unzip
termux-setup-storage
```

Download `tenth-song.zip` to the phone, then unpack it:

```
cd ~ && unzip ~/storage/downloads/tenth-song.zip
```

Nothing else needs to be installed. `cloudflared` is only needed for online play.

## Same Wi-Fi or hotspot, no internet needed

```
cd ~/tenth-song
bash start-lan.sh
```

- On the host phone, open `http://localhost:8787`.
- On the other phones, open the "Same Wi-Fi" address that Termux shows.
- Everyone: Multiplayer, Offline multiplayer.

If a phone cannot find the server, type the address under "Connect to address". Some routers block devices from seeing each other; a hotspot from the host phone avoids that.

## Over the internet

```
cd ~/tenth-song
bash start-online.sh
```

- Termux prints a public address ending in `trycloudflare.com`, then a line when the address really works. Cloudflare sometimes needs several minutes for that.
- On the host phone, still open `http://localhost:8787` (faster, and it keeps your character).
- Send your friends the invitation link from the World button in the game.
- Quick Tunnels are for development and testing: no uptime promise, and a new address every start.

### Fast, direct connections

Movement, blows and voices now go straight from player to player where the networks allow it. They no longer travel to the tunnel and back, so other players are drawn where they really are. The World window shows for each player whether the line is direct.

- To find a direct way over the internet, the browsers ask public address servers (STUN) of Cloudflare and Google. A direct line also means that the players of a world can find out each other's internet address. Play online with people you know.
- Some mobile networks block direct lines. Then everything goes through the server as before: it works, but later.
- If you rent a relay (TURN), direct lines work in those networks too: `bash start-online.sh 8787 --turn "turn:host:3478 user password"`

## Voice

Browsers only allow the microphone on `localhost` and `https` pages.

- Online players and the host: press Voice.
- LAN players: open the "With voice" address (`https://…`) and accept the certificate warning once. Hearing others works everywhere.
- Two phones in one room: the game notices it and does not play the other person's voice there, because you already hear it. That stops the echo and the howling.
- Headphones still give the cleanest sound.

## Update from an earlier version

The server now needs Node.js 22.13 or newer, so update that once, with internet. Then unpack the new `tenth-song.zip` over the old folder:

```
pkg update && pkg upgrade
cd ~ && unzip -o ~/storage/downloads/tenth-song.zip
```

At the first start the server moves your worlds and all characters from `worlds/` into the new file `tenth-song.db`. It compares every world with the original before it goes on. The old files are not deleted: they lie in `worlds/before-sqlite`. Everyone reloads the page once.

## Accounts, friends and messages

At the first start the game asks for an account: a name and a password. You can also play as a guest. With an account, your characters and worlds follow you to every device and every address, nobody else on the server can use your name, and you can have friends.

- **Several accounts on one device**: Settings, Account. Add them there and choose who plays.
- **Look up your password**: Settings, Account, "Show". For that, the device keeps the password in readable form in the browser. On a phone that other people use, remove the account when you are done.
- **On another host** the game signs you in with the same name and password by itself, or creates the account there. The game never sends the password itself, only a form of it that is different for every server.
- **Recovery code**: it opens the account if you forget the password. You find it with "Show" in the same place.
- **Friends**: the Friends button is in the main menu and in the game. Enter an account name, or press "Add friend" beside a player in the World window. The other person has to accept.
- Friends see whether you are online and which world you play in. A private world is not named. You can hide that you are online under Account.
- **Messages** arrive in the menu and in every world, also later if your friend is away. "Invite here" lets a friend into your world, even a private one, without the code.
- **Block** ends the friendship and keeps that person's requests, messages, chat and voice away from you.
- **Old character in another browser?** Copy the player key there, then: Account, "Bring a character from another browser".

Forgotten password and no recovery code? On the host phone:

```
cd ~/tenth-song && node server.js --reset-password "Name"
```

Use a password that you use nowhere else. The server never gets it in plain form, but the "Same Wi-Fi" address is not encrypted, so somebody on the same network could record a sign-in and get into that account on this server. The `https://` addresses do not have this problem.

## Progression

- **Weapon mastery** rises as you swing a weapon; **gathering skills** (Mining, Woodcutting, Foraging) rise as you mine, chop and forage. Each level adds damage or yield and trims stamina cost.
- **Gear tiers**: items are Common, Uncommon, Rare, Epic or Legendary. Better metal means a higher tier, and a higher tier hits harder and lasts longer.
- **Locked recipes**: iron needs level 5, steel 10, mithril 15, dragon 20. The crafting list says "Needs level X" until you reach it.
- **Durability**: tools and weapons wear out. A broken tool does not come into the hand and cannot be used, but it can be mended at a bench or forge for a third of the making cost.
- **The headlamp** is a helmet with a lamp that follows your look and gives long-range light. Craft it at a bench from copper, resin and leather.
- **Base upgrades**: upgrade your base from a workbench to a forge to an advanced forge. A better forge rolls finer gear.
- **Enchantments**: spend mana and a gem to put fire, frost, storm or nature on a weapon.
- **Achievements, titles and exploration XP** are earned as you hunt, mine, build, tame, delve and travel. Titles appear above your head.
- **Companion levels** rise as a companion fights beside you, giving it points to grow.

## Monsters and caves

- **Goblins** come in classes — warrior, archer, shaman, rogue, brute and chief — and live in camps with a fire and loot. Killing the camp's goblins claims its treasure. Other monsters include skeletons, cave trolls, stone golems, wraiths, slimes, ogres and dark elves.
- **Elite monsters** are bigger and tougher, and drop better loot.
- **Bosses** are rare and conditional: not every cave has one. The **Death Knight** protects a hoard — defeat it to take what it guards.
- **Caves** have visible mouths. Deeper is richer and worse. Ore veins stand in the rock and in cave walls, cave monsters and treasure chests await, crystal caves glow, and mining too much in one spot brings rock down. Cave dwellers are neutral until provoked.
- **Mining**: more ores (tin, silver, crystal, and cut gems), pickaxe tiers that a vein requires, rich veins that give double, veins that regrow, a dowsing rod that points to ore, and stamina cost on every strike.

## The living world

- The world is scattered with branches, stumps, leaves, rocks, grass, flowers, mushrooms and bones; storms leave broken trees; rain leaves puddles that roll downhill.
- **Clouds darken before a thunderstorm**, and snow and rain fall from them.
- **Lava bubbles and spits fire**; fire breath scorches the ground and burns trees; ice breath freezes water so you can walk on it for a few minutes and frosts leaves and branches.
- **Water pushes against you** as you enter it, and the current carries you.
- **Footsteps** match the feet — two for both feet, more for larger creatures — and leave prints in snow.
- **The bucket** scoops water, which is finite. Set it down: it pools in a pit or runs downhill, and you can drink from it.
- **Saddle bags** are crafted and then placed on an animal; animals do not start with them.
- **Animal personalities**: a shy or placid animal that is cornered or struck may turn and fight.
- **Capes** are real cloth: they hang with weight, catch the wind, and never clip through the body.
- **Mount stats** (health, stamina, oxygen) show above the hotbar, and **breath** charges with a glowing neck before it fires, drains an energy bar, and cannot be used again until it recharges.

## Settings

- **Only the host** can turn on free play or change world settings in a shared world.
- **Graphics are per-player**: each client renders at its own quality; the shared creature count is pinned so clients stay in step.
- A **voice slider** sets how loud other players are.

## Choices when you create a world

- **Players can attack each other**: off unless you switch it on. It cannot be changed later.
- **World size**: 40, 75, 100 or 200 km, or unlimited.
- **Animal spawn rate**: how often a new group of animals comes into the land around you, from about every minute (very low) to every 6 seconds (very high). Normal is every 15 seconds. A higher rate also lets more animals be around you at the same time. You can change it later in the settings, in a shared world only the owner can.
- **Streams** are real water in worlds created from now on. Older worlds keep their land exactly, so nothing you built moves. Their streams stay painted.

## Torches, lanterns, shields

- The left hand has a place of its own in the inventory. It holds a torch, a lantern or a shield while the right hand fights or works. Choose the item, then "Hold in left hand", or drag it there. The key G puts it away and takes it up again.
- Shields (a wooden one by hand, iron and steel at the forge) stop part of every blow from the front: 45, 60 or 75 %. Each blow costs stamina. They do not help against blows from behind or while you are exhausted.
- Great swords, hammers, bows and daggers need both hands. The shield goes on your back meanwhile, the lantern on your belt.
- With a torch in either hand, look at the ground or a wall and press E (or tap the prompt) to put it there. It gives light and warms you within 9 metres. Take it back the same way.

## Companions

- Open the care menu beside a companion to give an order: follow, wander around here, sit, forage.
- To ride together, stand next to a mount and choose "Ride along". Small animals carry one person, large ones up to six. Press E (or the same button) to get off.
- Pen fences and a pen gate are on the building page of the crafting menu.

## Good to know

- Without an account, your character belongs to a player key kept in your browser, one per address. If the address changes (new tunnel, or http to https), sign in or copy the key first.
- Everything is saved in one file, `tenth-song.db`. The server keeps a second copy beside it, `tenth-song-backup.db`, renewed every few hours and used by itself if the first one is ever damaged.
- To make a backup of your own, stop the server with Ctrl+C and copy `tenth-song.db`. It also holds the accounts, so do not share it.
- Only one server can use the file at a time. Stop one window before you start another.
- Keep Termux open. If Android closes it, turn off battery optimisation for Termux.
- Another port: `bash start-lan.sh 9000`.
- Single player works without a server too, by opening `index.html` directly.
- **Save offline copy** (Settings) downloads the whole game as one file with everything it needs inside. Open that file in any browser, on any phone, to play alone without internet and without Termux. The file does not contain your saved worlds, and multiplayer still needs a server.
