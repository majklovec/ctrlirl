// Generated from Twitch's global chat badge catalog (Helix `chat/badges/global`,
// the same source Chatterino ships) - the authoritative set_id/version ->
// artwork mapping. Twitch moved badge artwork off the old
// `modges/1/directory/<id>/<version>` path (now a 404) to per-badge GUIDs:
// the CDN url is `https://static-cdn.jtvnw.net/badges/v1/<guid>/<version>`.
//
// Shape: `set_id` -> `version` -> `[guid, title]`. Only versions with a known,
// live image are listed; dynamic-quantity badges (bits/5000, sub-gifter/250,
// moments/10, ...) have no pre-generated art and are intentionally omitted so
// they render as nothing instead of a broken image. Channel-specific
// subscriber tiers (`subscriber_badge_<n>`) are not global and are likewise
// omitted (render as nothing).

export const TWITCH_BADGE_ART: Record<
    string,
    Record<string, [string, string]>
> = {
    "1979-revolution_1": {
        "1": ["7833bb6e-d20d-48ff-a58d-67fe827a4f84", "1979 Revolution"],
    },
    "60-seconds_1": {
        "1": ["1e7252f9-7e80-4d3d-ae42-319f030cca99", "60 Seconds!"],
    },
    "60-seconds_2": {
        "1": ["64513f7d-21dd-4a05-a699-d73761945cf9", "60 Seconds!"],
    },
    "60-seconds_3": {
        "1": ["f4306617-0f96-476f-994e-5304f81bcc6e", "60 Seconds!"],
    },
    H1Z1_1: {
        "1": ["fc71386c-86cd-11e7-a55d-43f591dc0c71", "H1Z1"],
    },
    admin: {
        "1": ["9ef7e029-4cdf-4d4d-a0d5-e2b3fb2583fe", "Admin"],
    },
    alone: {
        "1": ["10ba11a2-0171-42b6-9bba-8f2f14248172", "Alone"],
    },
    ambassador: {
        "1": ["2cbc339f-34f4-488a-ae51-efdf74f4e323", "Twitch Ambassador"],
    },
    "anomaly-2_1": {
        "1": ["d1d1ad54-40a6-492b-882e-dcbdce5fa81e", "Anomaly 2"],
    },
    "anomaly-warzone-earth_1": {
        "1": ["858be873-fb1f-47e5-ad34-657f40d3d156", "Anomaly Warzone Earth"],
    },
    "anonymous-cheerer": {
        "1": ["ca3db7f7-18f5-487e-a329-cd0b538ee979", "Anonymous Cheerer"],
    },
    "arc-raiders-launch-2025": {
        "1": [
            "d4aa495f-a0e4-4ab4-b3eb-7c2ea573b03f",
            "Arc Raiders Launch 2025",
        ],
    },
    "arcane-season-2-premiere": {
        "1": [
            "1d833bde-edc7-4d23-b7b6-ad5a13296675",
            "Arcane Season 2 Premiere",
        ],
    },
    "artist-badge": {
        "1": ["4300a897-03dc-4e83-8c0e-c332fee7057f", "Artist"],
    },
    "axiom-verge_1": {
        "1": ["f209b747-45ee-42f6-8baf-ea7542633d10", "Axiom Verge"],
    },
    battlechefbrigade_1: {
        "1": ["24e32e67-33cd-4227-ad96-f0a7fc836107", "Battle Chef Brigade"],
    },
    battlechefbrigade_2: {
        "1": ["ef1e96e8-a0f9-40b6-87af-2977d3c004bb", "Battle Chef Brigade"],
    },
    battlechefbrigade_3: {
        "1": ["107ebb20-4fcd-449a-9931-cd3f81b84c70", "Battle Chef Brigade"],
    },
    "battlefield-6": {
        "1": ["d7750af0-caca-47c5-b207-1af9be69ce1b", "Battlefield 6"],
    },
    battlerite_1: {
        "1": ["484ebda9-f7fa-4c67-b12b-c80582f3cc61", "Battlerite"],
    },
    bits: {
        "1": ["73b5c3fb-24f9-4a82-a852-2f475b59411c", "cheer 1"],
        "100": ["09d93036-e7ce-431c-9a9e-7044297133f2", "cheer 100"],
        "1000": ["0d85a29e-79ad-4c63-a285-3acd2c66f2ba", "cheer 1000"],
        "10000": ["68af213b-a771-4124-b6e3-9bb6d98aa732", "cheer 10000"],
        "100000": ["96f0540f-aa63-49e1-a8b3-259ece3bd098", "cheer 100000"],
        "1000000": ["494d1c8e-c3b2-4d88-8528-baff57c9bd3f", "cheer 1000000"],
        "1250000": ["ce217209-4615-4bf8-81e3-57d06b8b9dc7", "cheer 1250000"],
        "1500000": ["c4eba5b4-17a7-40a1-a668-bc1972c1e24d", "cheer 1500000"],
        "1750000": ["183f1fd8-aaf4-450c-a413-e53f839f0f82", "cheer 1750000"],
        "200000": ["4a0b90c4-e4ef-407f-84fe-36b14aebdbb6", "cheer 200000"],
        "2000000": ["7ea89c53-1a3b-45f9-9223-d97ae19089f2", "cheer 2000000"],
        "25000": ["64ca5920-c663-4bd8-bfb1-751b4caea2dd", "cheer 25000"],
        "2500000": ["cf061daf-d571-4811-bcc2-c55c8792bc8f", "cheer 2500000"],
        "300000": ["ac13372d-2e94-41d1-ae11-ecd677f69bb6", "cheer 300000"],
        "3000000": ["5671797f-5e9f-478c-a2b5-eb086c8928cf", "cheer 3000000"],
        "3500000": ["c3d218f5-1e45-419d-9c11-033a1ae54d3a", "cheer 3500000"],
        "400000": ["a8f393af-76e6-4aa2-9dd0-7dcc1c34f036", "cheer 400000"],
        "4000000": ["79fe642a-87f3-40b1-892e-a341747b6e08", "cheer 4000000"],
        "4500000": ["736d4156-ac67-4256-a224-3e6e915436db", "cheer 4500000"],
        "5000": ["57cd97fc-3e9e-4c6d-9d41-60147137234e", "cheer 5000"],
        "50000": ["62310ba7-9916-4235-9eba-40110d67f85d", "cheer 50000"],
        "500000": ["f6932b57-6a6e-4062-a770-dfbd9f4302e5", "cheer 500000"],
        "5000000": ["3f085f85-8d15-4a03-a829-17fca7bf1bc2", "cheer 5000000"],
        "600000": ["4d908059-f91c-4aef-9acb-634434f4c32e", "cheer 600000"],
        "700000": ["a1d2a824-f216-4b9f-9642-3de8ed370957", "cheer 700000"],
        "75000": ["ce491fa4-b24f-4f3b-b6ff-44b080202792", "cheer 75000"],
        "800000": ["5ec2ee3e-5633-4c2a-8e77-77473fe409e6", "cheer 800000"],
        "900000": ["088c58c6-7c38-45ba-8f73-63ef24189b84", "cheer 900000"],
    },
    "bits-charity": {
        "1": [
            "a539dc18-ae19-49b0-98c4-8391a594332b",
            "Direct Relief - Charity 2018",
        ],
    },
    "bits-leader": {
        "1": ["8bedf8c3-7a6d-4df2-b62f-791b96a5dd31", "Bits Leader 1"],
        "2": ["f04baac7-9141-4456-a0e7-6301bcc34138", "Bits Leader 2"],
        "3": ["f1d2aab6-b647-47af-965b-84909cf303aa", "Bits Leader 3"],
    },
    "black-ops-7-global-launch": {
        "1": [
            "e225aad6-3780-4bdc-ae38-48d3ab7dc36e",
            "Black Ops 7 Global Launch",
        ],
    },
    "borderlands-4-badge---ripper": {
        "1": [
            "098219cb-48d8-4945-96a6-80594c7a90dd",
            "Borderlands 4 Badge - Ripper",
        ],
    },
    "borderlands-4-badge---vault-symbol": {
        "1": [
            "97eee27d-c87f-4afb-a020-04a9d04456df",
            "Borderlands 4 Badge - Vault Symbol",
        ],
    },
    "bot-badge": {
        "1": ["3ffa9565-c35b-4cad-800b-041e60659cf2", "Chat Bot"],
    },
    brawlhalla_1: {
        "1": ["bf6d6579-ab02-4f0a-9f64-a51c37040858", "Brawlhalla"],
    },
    broadcaster: {
        "1": ["5527c58c-fb7d-422d-b71b-f309dcb85cc1", "Broadcaster"],
    },
    "broken-age_1": {
        "1": ["56885ed2-9a09-4c8e-8131-3eb9ec15af94", "Broken Age"],
    },
    "bubsy-the-woolies_1": {
        "1": [
            "c8129382-1f4e-4d15-a8d2-48bdddba9b81",
            "Bubsy: The Woolies Strike Back",
        ],
    },
    "chatter-cs-go-2022": {
        "1": ["57b6bd6b-a1b5-4204-9e6c-eb8ed5831603", "CS:GO Week Brazil 2022"],
    },
    "clip-champ": {
        "1": ["f38976e0-ffc9-11e7-86d6-7f98b26a9d79", "Power Clipper"],
    },
    "clip-the-halls": {
        "1": ["ce9e266a-f490-4fb2-9989-aee20036bfa5", "Clip the Halls"],
    },
    "clips-leader": {
        "1": ["12f70951-efea-48c2-b42b-d5e2ea0d71f7", "Clips Leader 1"],
        "2": ["9eddf7ab-aa46-4798-abe2-710db1043254", "Clips Leader 2"],
        "3": ["fb838633-6ff6-46df-98b4-9e53fcff84f6", "Clips Leader 3"],
    },
    "creator-cs-go-2022": {
        "1": ["a2ea6df9-ac0a-4956-bfe9-e931f50b94fa", "CS:GO Week Brazil 2022"],
    },
    cuphead_1: {
        "1": ["4384659a-a2e3-11e7-a564-87f6b1288bab", "Cuphead"],
    },
    "darkest-dungeon_1": {
        "1": ["52a98ddd-cc79-46a8-9fe3-30f8c719bc2d", "Darkest Dungeon"],
    },
    deceit_1: {
        "1": ["b14fef48-4ff9-4063-abf6-579489234fe9", "Deceit"],
    },
    "destiny-2-final-shape-raid-race": {
        "1": [
            "e79ee64f-31f1-4485-9c81-b93957e69f8a",
            "Destiny 2: The Final Shape Raid Race",
        ],
    },
    "destiny-2-the-final-shape-streamer": {
        "1": [
            "b1bcaf3c-d7a2-442b-b407-03f2b8ff624d",
            "Destiny 2: The Final Shape Streamer",
        ],
    },
    "devil-may-cry-hd_1": {
        "1": [
            "633877d4-a91c-4c36-b75b-803f82b1352f",
            "Devil May Cry HD Collection",
        ],
    },
    "devil-may-cry-hd_2": {
        "1": [
            "408548fe-aa74-4d53-b5e9-960103d9b865",
            "Devil May Cry HD Collection",
        ],
    },
    "devil-may-cry-hd_3": {
        "1": [
            "df84c5bf-8d66-48e2-b9fb-c014cc9b3945",
            "Devil May Cry HD Collection",
        ],
    },
    "devil-may-cry-hd_4": {
        "1": [
            "af836b94-8ffd-4c0a-b7d8-a92fad5e3015",
            "Devil May Cry HD Collection",
        ],
    },
    devilian_1: {
        "1": ["3cb92b57-1eef-451c-ac23-4d748128b2c5", "Devilian"],
    },
    dragonscimmy: {
        "1": ["da4c6554-4472-4949-b33b-e79164dbba0b", "DragonScimmy"],
    },
    "dreamcon-2024": {
        "1": ["5dfbd056-8ac1-407f-bdf3-f83183fa97ae", "Dream Con 2024"],
    },
    duelyst_1: {
        "1": ["7d9c12f4-a2ac-4e88-8026-d1a330468282", "Duelyst"],
    },
    duelyst_2: {
        "1": ["1938acd3-2d18-471d-b1af-44f2047c033c", "Duelyst"],
    },
    duelyst_3: {
        "1": ["344c07fc-1632-47c6-9785-e62562a6b760", "Duelyst"],
    },
    duelyst_4: {
        "1": ["39e717a8-00bc-49cc-b6d4-3ea91ee1be25", "Duelyst"],
    },
    duelyst_5: {
        "1": ["290419b6-484a-47da-ad14-a99d6581f758", "Duelyst"],
    },
    duelyst_6: {
        "1": ["c5e54a4b-0bf1-463a-874a-38524579aed0", "Duelyst"],
    },
    duelyst_7: {
        "1": ["cf508179-3183-4987-97e0-56ca44babb9f", "Duelyst"],
    },
    "elden-ring-recluse": {
        "1": [
            "5afadc6c-933b-4ede-b318-3752bbf267a9",
            "Elden Ring SuperFan badge - Recluse",
        ],
    },
    "elden-ring-wylder": {
        "1": [
            "5d5ab328-0916-4655-90b9-78b983ca4262",
            "Elden Ring Nightreign Clip badge - Wylder",
        ],
    },
    "enter-the-gungeon_1": {
        "1": ["53c9af0b-84f6-4f9d-8c80-4bc51321a37d", "Enter The Gungeon"],
    },
    eso_1: {
        "1": ["18647a68-a35f-48d7-bf97-ae5deb6b277d", "Elder Scrolls Online"],
    },
    "evo-2025": {
        "1": ["1469e9cf-14d9-4a48-a91c-81712d027439", "Evo 2025"],
    },
    extension: {
        "1": ["ea8b0f8c-aa27-11e8-ba0c-1370ffff3854", "Extension"],
    },
    firewatch_1: {
        "1": ["b6bf4889-4902-49e2-9658-c0132e71c9c4", "Firewatch"],
    },
    founder: {
        "0": ["511b78a9-ab37-472f-9569-457753bbe7d3", "Founder"],
    },
    "fright-fest-2025": {
        "1": ["2ef2cd27-2210-4640-bbf8-69b5c4d9e302", "Fright Fest 2025"],
    },
    "frog-lantern": {
        "1": ["dfc75f94-14f9-404b-b953-37eba481df37", "Frog Lantern"],
    },
    "frozen-cortext_1": {
        "1": ["2015f087-01b5-4a01-a2bb-ecb4d6be5240", "Frozen Cortext"],
    },
    "frozen-synapse_1": {
        "1": ["d4bd464d-55ea-4238-a11d-744f034e2375", "Frozen Synapse"],
    },
    "game-developer": {
        "1": ["85856a4a-eb7d-4e26-a43e-d204a977ade4", "Game Developer"],
    },
    gamerduo: {
        "1": ["be750d4d-a3b9-4116-ae75-6ee4f3294a19", "GamerDuo"],
    },
    "gears-of-war-superfan-badge": {
        "1": [
            "18b92728-aa7a-4e24-acb5-b14ea17c8b2b",
            "Gears of War Superfan Badge",
        ],
    },
    "getting-over-it_1": {
        "1": ["8d4e178c-81ec-4c71-af68-745b40733984", "Getting Over It"],
    },
    "getting-over-it_2": {
        "1": ["bb620b42-e0e1-4373-928e-d4a732f99ccb", "Getting Over It"],
    },
    "gingko-leaf": {
        "1": ["394abbbd-cc1d-427f-bc00-bce294353448", "Gingko Leaf"],
    },
    "glhf-pledge": {
        "1": ["3158e758-3cb4-43c5-94b3-7639810451c5", "GLHF Pledge"],
    },
    glitchcon2020: {
        "1": ["1d4b03b9-51ea-42c9-8f29-698e3c85be3d", "GlitchCon 2020"],
    },
    global_mod: {
        "1": ["9384c43e-4ce7-4e94-b2a1-b93656896eba", "Global Moderator"],
    },
    "gold-pixel-heart": {
        "1": ["1687873b-cf38-412c-aad3-f9a4ce17f8b6", "Gold Pixel Heart"],
    },
    "gold-pixel-heart---together-for-good-24": {
        "1": [
            "52c90eac-b7ec-4e24-b500-8fceecfe91e8",
            "Gold Pixel Heart - Together For Good '24",
        ],
    },
    "gone-bananas": {
        "1": ["e2ba99f4-6079-44d1-8c07-4ca6b58de61f", "Gone Bananas Badge"],
    },
    "gp-explorer-3": {
        "1": ["1e3b6965-2224-44d1-a67a-6d186c1fb17d", "GP Explorer 3"],
    },
    "heavy-bullets_1": {
        "1": ["fc83b76b-f8b2-4519-9f61-6faf84eef4cd", "Heavy Bullets"],
    },
    hello_neighbor_1: {
        "1": ["030cab2c-5d14-11e7-8d91-43a5a4306286", "Hello Neighbor"],
    },
    hornet: {
        "1": ["4dc7b047-8c59-4522-97f2-24fb63147f56", "Hornet"],
    },
    "hunt-crosses": {
        "1": ["b1e77273-2fc0-4d36-873a-67a7c1647efe", "Hunt Crosses"],
    },
    "hype-train": {
        "1": [
            "fae4086c-3190-44d4-83c8-8ef0cbe1a515",
            "Current Hype Train Conductor",
        ],
        "2": [
            "9c8d038a-3a29-45ea-96d4-5031fb1a7a81",
            "Former Hype Train Conductor",
        ],
    },
    innerspace_1: {
        "1": ["97532ccd-6a07-42b5-aecf-3458b6b3ebea", "Innerspace"],
    },
    innerspace_2: {
        "1": ["fc7d6018-657a-40e4-9246-0acdc85886d1", "Innerspace"],
    },
    "jackbox-party-pack_1": {
        "1": ["0f964fc1-f439-485f-a3c0-905294ee70e8", "Jackbox Party Pack"],
    },
    "jeff-the-land-shark": {
        "1": ["ad51bd4c-2621-4d7c-8580-89243002bc8b", "Jeff the Land Shark"],
    },
    "k4sen-con-2025": {
        "1": ["6ea537aa-bb9a-4410-a330-5820b7dd8a24", "The K4SEN Con 2025"],
    },
    "kingdom-new-lands_1": {
        "1": ["e3c2a67e-ef80-4fe3-ae41-b933cd11788a", "Kingdom: New Lands"],
    },
    "la-velada-iv": {
        "1": ["655dac77-0b2f-4b62-8871-6ae21f82b34e", "La Velada del Año IV"],
    },
    "la-velada-v-badge": {
        "1": ["3f728095-b84d-4e7e-9eee-541ea02ddea0", "La Velada V Badge"],
    },
    lead_moderator: {
        "1": ["0822047b-65e0-46f2-94a9-d1091d685d33", "Lead Moderator"],
    },
    "league-of-legends-mid-season-invitational-2025---grey": {
        "1": [
            "18a0b4ba-5f62-4e94-b6f1-481731608602",
            "League of Legends Mid Season Invitational 2025 Support a Streamer",
        ],
    },
    "league-of-legends-mid-season-invitational-2025---purple": {
        "1": [
            "0a99ba23-5e1a-46b7-8ff2-efbb9a6ea54c",
            "League of Legends Mid Season Invitational 2025",
        ],
    },
    legendus: {
        "1": ["55c355cf-ddbf-4f12-8369-6554a1f78b6f", "LEGENDUS"],
    },
    "lol-worlds-2025": {
        "1": ["4545b0b5-c825-487e-8958-ce5512eb6f84", "LoL Worlds 2025"],
    },
    low: {
        "1": ["58d48669-bfee-46e7-a83c-b65a30783400", "Low"],
    },
    "marathon-reveal-runner": {
        "1": ["ae1c6c62-c057-4fad-a1d4-663bf988701f", "Marathon Reveal Runner"],
    },
    mel: {
        "1": ["8a7c1d1d-12bb-40d9-9be8-0a4fdf0d870c", "Mel"],
    },
    "minecraft-15th-anniversary-celebration": {
        "1": [
            "178077b2-8b86-4f8d-927c-66ed6c1b025f",
            "Minecraft 15th Anniversary Celebration",
        ],
    },
    moderator: {
        "1": ["3267646d-33f0-4b17-b3df-f923a41db1d0", "Moderator"],
    },
    moments: {
        "1": ["bf370830-d79a-497b-81c6-a365b2b60dda", "Moments Badge - Tier 1"],
        "10": [
            "9c13f2b6-69cd-4537-91b4-4a8bd8b6b1fd",
            "Moments Badge - Tier 10",
        ],
        "11": [
            "7573e7a2-0f1f-4508-b833-d822567a1e03",
            "Moments Badge - Tier 11",
        ],
        "12": [
            "f2c91d14-85c8-434b-a6c0-6d7930091150",
            "Moments Badge - Tier 12",
        ],
        "13": [
            "35eb3395-a1d3-4170-969a-86402ecfb11a",
            "Moments Badge - Tier 13",
        ],
        "14": [
            "cb40eb03-1015-45ba-8793-51c66a24a3d5",
            "Moments Badge - Tier 14",
        ],
        "15": [
            "b241d667-280b-4183-96ae-2d0053631186",
            "Moments Badge - Tier 15",
        ],
        "16": [
            "5684d1bc-8132-4a4f-850c-18d3c5bd04f3",
            "Moments Badge - Tier 16",
        ],
        "17": [
            "3b08c1ee-0f77-451b-9226-b5b22d7f023c",
            "Moments Badge - Tier 17",
        ],
        "18": [
            "14057e75-080c-42da-a412-6232c6f33b68",
            "Moments Badge - Tier 18",
        ],
        "19": [
            "6100cc6f-6b4b-4a3d-a55b-a5b34edb5ea1",
            "Moments Badge - Tier 19",
        ],
        "2": ["fc46b10c-5b45-43fd-81ad-d5cb0de6d2f4", "Moments Badge - Tier 2"],
        "20": [
            "43399796-e74c-4741-a975-56202f0af30e",
            "Moments Badge - Tier 20",
        ],
        "3": ["d08658d7-205f-4f75-ad44-8c6e0acd8ef6", "Moments Badge - Tier 3"],
        "4": ["fe5b5ddc-93e7-4aaf-9b3e-799cd41808b1", "Moments Badge - Tier 4"],
        "5": ["c8a0d95a-856e-4097-9fc0-7765300a4f58", "Moments Badge - Tier 5"],
        "6": ["f9e3b4e4-200e-4045-bd71-3a6b480c23ae", "Moments Badge - Tier 6"],
        "7": ["a90a26a4-fdf7-4ac3-a782-76a413da16c1", "Moments Badge - Tier 7"],
        "8": ["f22286cd-6aa3-42ce-b3fb-10f5d18c4aa0", "Moments Badge - Tier 8"],
        "9": ["5cb2e584-1efd-469b-ab1d-4d1b59a944e7", "Moments Badge - Tier 9"],
    },
    no_audio: {
        "1": ["aef2cd08-f29b-45a1-8c12-d44d7fd5e6f0", "Watching without audio"],
    },
    no_video: {
        "1": ["199a0dba-58f3-494e-a7fc-1fa0a1001fb8", "Listening only"],
    },
    okhlos_1: {
        "1": ["dc088bd6-8965-4907-a1a2-c0ba83874a7d", "Okhlos"],
    },
    "overwatch-league-insider_1": {
        "1": [
            "51e9e0aa-12e3-48ce-b961-421af0787dad",
            "OWL All-Access Pass 2018",
        ],
    },
    "overwatch-league-insider_2018B": {
        "1": [
            "34ec1979-d9bb-4706-ad15-464de814a79d",
            "OWL All-Access Pass 2018",
        ],
    },
    "overwatch-league-insider_2019A": {
        "1": [
            "ca980da1-3639-48a6-95a3-a03b002eb0e5",
            "OWL All-Access Pass 2019",
        ],
        "2": [
            "ab7fa7a7-c2d9-403f-9f33-215b29b43ce4",
            "OWL All-Access Pass 2019",
        ],
    },
    "overwatch-league-insider_2019B": {
        "1": [
            "c5860811-d714-4413-9433-d6b1c9fc803c",
            "OWL All-Access Pass 2019",
        ],
        "2": [
            "75f05d4b-3042-415c-8b0b-e87620a24daf",
            "OWL All-Access Pass 2019",
        ],
        "3": [
            "765a0dcf-2a94-43ff-9b9c-ef6c209b90cd",
            "OWL All-Access Pass 2019",
        ],
        "4": [
            "a8ae0ccd-783d-460d-93ee-57c485c558a6",
            "OWL All-Access Pass 2019",
        ],
        "5": [
            "be87fd6d-1560-4e33-9ba4-2401b58d901f",
            "OWL All-Access Pass 2019",
        ],
    },
    partner: {
        "1": ["d12a2e27-16f6-41d0-ab77-b780518f00a3", "Verified"],
    },
    "path-of-exile-2-badge": {
        "1": ["8bebe4ce-6c15-4746-8c33-42312c250ceb", "Chaos Orb"],
    },
    "pokemon-legends-z-a-chikorita": {
        "1": [
            "f479e945-987b-423a-a901-7b1c3b3003fb",
            "Pokémon Legends: Z-A Chikorita",
        ],
    },
    "pokemon-legends-z-a-tepig": {
        "1": [
            "34799f2e-e165-42a4-ae79-1c9c06cf1d55",
            "Pokémon Legends: Z-A Tepig",
        ],
    },
    "pokemon-legends-z-a-totodile": {
        "1": [
            "0bdb6906-ba8f-4fb6-bc9e-3aca04d3d501",
            "Pokémon Legends: Z-A Totodile",
        ],
    },
    "power-rangers": {
        "0": ["9edf3e7f-62e4-40f5-86ab-7a646b10f1f0", "Black Ranger"],
        "1": ["1eeae8fe-5bc6-44ed-9c88-fb84d5e0df52", "Blue Ranger"],
        "2": ["21bbcd6d-1751-4d28-a0c3-0b72453dd823", "Green Ranger"],
        "3": ["5c58cb40-9028-4d16-af67-5bc0c18b745e", "Pink Ranger"],
        "4": ["8843d2de-049f-47d5-9794-b6517903db61", "Red Ranger"],
        "5": ["06c85e34-477e-4939-9537-fd9978976042", "White Ranger"],
        "6": ["d6dca630-1ca4-48de-94e7-55ed0a24d8d1", "Yellow Ranger"],
    },
    predictions: {
        "blue-1": [
            "e33d8b46-f63b-4e67-996d-4a7dcec0ad33",
            "Predicted Blue (1)",
        ],
        "blue-10": [
            "072ae906-ecf7-44f1-ac69-a5b2261d8892",
            "Predicted Blue (10)",
        ],
        "blue-2": [
            "ffdda3fe-8012-4db3-981e-7a131402b057",
            "Predicted Blue (2)",
        ],
        "blue-3": [
            "f2ab9a19-8ef7-4f9f-bd5d-9cf4e603f845",
            "Predicted Blue (3)",
        ],
        "blue-4": [
            "df95317d-9568-46de-a421-a8520edb9349",
            "Predicted Blue (4)",
        ],
        "blue-5": [
            "88758be8-de09-479b-9383-e3bb6d9e6f06",
            "Predicted Blue (5)",
        ],
        "blue-6": [
            "46b1537e-d8b0-4c0d-8fba-a652e57b9df0",
            "Predicted Blue (6)",
        ],
        "blue-7": [
            "07cd34b2-c6a1-45f5-8d8a-131e3c8b2279",
            "Predicted Blue (7)",
        ],
        "blue-8": [
            "4416dfd7-db97-44a0-98e7-40b4e250615e",
            "Predicted Blue (8)",
        ],
        "blue-9": [
            "fc74bd90-2b74-4f56-8e42-04d405e10fae",
            "Predicted Blue (9)",
        ],
        "gray-1": [
            "144f77a2-e324-4a6b-9c17-9304fa193a27",
            "Predicted Gray (1)",
        ],
        "gray-2": [
            "097a4b14-b458-47eb-91b6-fe74d3dbb3f5",
            "Predicted Gray (2)",
        ],
        "pink-1": [
            "75e27613-caf7-4585-98f1-cb7363a69a4a",
            "Predicted Pink (1)",
        ],
        "pink-2": [
            "4b76d5f2-91cc-4400-adf2-908a1e6cfd1e",
            "Predicted Pink (2)",
        ],
    },
    premium: {
        "1": ["bbbe0db0-a598-423e-86d0-f9fb98ca1933", "Prime Gaming"],
    },
    psychonauts_1: {
        "1": ["a9811799-dce3-475f-8feb-3745ad12b7ea", "Psychonauts"],
    },
    "purple-pixel-heart---together-for-good-24": {
        "1": [
            "1afb4b76-8c34-4b7b-8beb-75f7e5d2a1ab",
            "Purple Pixel Heart - Together For Good '24",
        ],
    },
    "raging-wolf-helm": {
        "1": ["3ff668be-59a3-4e3e-96af-e6b2908b3171", "Raging Wolf Helm"],
    },
    "raiden-v-directors-cut_1": {
        "1": ["441b50ae-a2e3-11e7-8a3e-6bff0c840878", "Raiden V"],
    },
    "raider-icon-badge": {
        "1": ["5007f3e0-41d4-4bda-a605-8f72cfe8c2d4", "Raider Icon"],
    },
    "rainbow-six-siege-x-10th-anniversary": {
        "1": [
            "00fc50e1-dea9-47a4-9db5-ff087e91dd0d",
            "Rainbow Six Siege X 10th Anniversary",
        ],
    },
    "revedtv-stream-awards-2025": {
        "1": [
            "03cb38fd-00cc-4ed8-8d24-ce53189ee1de",
            "RevedTV StreamAwards 2025",
        ],
    },
    rift_1: {
        "1": ["f939686b-2892-46a4-9f0d-5f582578173e", "RIFT"],
    },
    "rplace-2023": {
        "1": ["e33e0c67-c380-4241-828a-099c46e51c66", "r/place 2023 Cake"],
    },
    "ruby-pixel-heart---together-for-good-24": {
        "1": [
            "ca0aa8ce-b2a8-4582-a5de-4d5b6915dc47",
            "Ruby Pixel Heart - Together For Good '24",
        ],
    },
    "rustmas-2025": {
        "1": ["5ec1bcd1-82fa-4c42-abf1-be5b64cb63ed", "Rustmas 2025"],
    },
    "sajam-slam-badge": {
        "1": ["9fd798d6-3d67-4458-a916-9fd5d7286159", "Sajam Slam Badge"],
    },
    samusoffer_beta: {
        "0": ["aa960159-a7b8-417e-83c1-035e4bc2deb5", "beta_title1"],
    },
    "share-the-love": {
        "1": ["2de71f4f-b152-4308-a426-127a4cf8003a", "Share the Love"],
    },
    "social-sharing": {
        "1": ["d2030c7e-c400-4605-a2cf-ce32bd06af8f", "Social Media Badge"],
        "2": ["fcca0804-1da5-4d00-ab06-7677676d4d8e", "Social Media Badge"],
        "3": ["590698dd-2bc4-4401-817a-17c641f5e881", "Social Media Badge"],
    },
    "sonic-racing-crossworlds": {
        "1": ["3c5a5ea0-714f-46da-b764-5e7ceba59fca", "Sonic Racing"],
    },
    "speedons-5-badge": {
        "1": ["81d89508-850c-45ae-b0e2-dbbe6e531b8d", "Speedons 5 Badge"],
    },
    staff: {
        "1": ["d97c37bd-a6f5-4c38-8f57-4e4bef88af34", "Staff"],
    },
    starbound_1: {
        "1": ["e838e742-0025-4646-9772-18a87ba99358", "Starbound"],
    },
    strafe_1: {
        "1": ["0051508d-2d42-4e4b-a328-c86b04510ca4", "Strafe"],
    },
    "stream-for-humanity-2-2025": {
        "1": ["c02fbad3-aa4b-46d0-93a6-661719a19f1c", "Stream For Humanity 2"],
    },
    "streamer-awards-2024": {
        "1": ["efc07d3d-46e4-4738-827b-a5bf3508983a", "Streamer Awards 2024"],
    },
    "streamer-awards-tux": {
        "1": ["d52bd174-3509-460b-80ac-4a8d5840194b", "Streamer Awards Tux"],
    },
    "sub-gift-leader": {
        "1": ["21656088-7da2-4467-acd2-55220e1f45ad", "Gifter Leader 1"],
        "2": ["0d9fe96b-97b7-4215-b5f3-5328ebad271c", "Gifter Leader 2"],
        "3": ["4c6e4497-eed9-4dd3-ac64-e0599d0a63e5", "Gifter Leader 3"],
    },
    "sub-gifter": {
        "1": ["a5ef6c17-2e5b-4d8f-9b80-2779fd722414", "Sub Gifter"],
        "10": ["d333288c-65d7-4c7b-b691-cdd7b3484bf8", "10 Gift Subs"],
        "100": ["8343ada7-3451-434e-91c4-e82bdcf54460", "100 Gift Subs"],
        "1000": ["bfb7399a-c632-42f7-8d5f-154610dede81", "1000 Gift Subs"],
        "150": ["514845ba-0fc3-4771-bce1-14d57e91e621", "150 Gift Subs"],
        "200": ["c6b1893e-8059-4024-b93c-39c84b601732", "200 Gift Subs"],
        "2000": ["4e8b3a32-1513-44ad-8a12-6c90232c77f9", "2000 Gift Subs"],
        "25": ["052a5d41-f1cc-455c-bc7b-fe841ffaf17f", "25 Gift Subs"],
        "250": ["cd479dc0-4a15-407d-891f-9fd2740bddda", "250 Gift Subs"],
        "300": ["9e1bb24f-d238-4078-871a-ac401b76ecf2", "300 Gift Subs"],
        "3000": ["b18852ba-65d2-4b84-97d2-aeb6c44a0956", "3000 Gift Subs"],
        "350": ["6c4783cd-0aba-4e75-a7a4-f48a70b665b0", "350 Gift Subs"],
        "400": ["6f4cab6b-def9-4d99-ad06-90b0013b28c8", "400 Gift Subs"],
        "4000": ["efbf3c93-ecfa-4b67-8d0a-1f732fb07397", "4000 Gift Subs"],
        "450": ["b593d68a-f8fb-4516-a09a-18cce955402c", "450 Gift Subs"],
        "5": ["ee113e59-c839-4472-969a-1e16d20f3962", "5 Gift Subs"],
        "50": ["c4a29737-e8a5-4420-917a-314a447f083e", "50 Gift Subs"],
        "500": ["60e9504c-8c3d-489f-8a74-314fb195ad8d", "500 Gift Subs"],
        "5000": ["d775275d-fd19-4914-b63a-7928a22135c3", "5000 Gift Subs"],
        "550": ["024d2563-1794-43ed-b8dc-33df3efae900", "550 Gift Subs"],
        "600": ["3ecc3aab-09bf-4823-905e-3a4647171fc1", "600 Gift Subs"],
        "650": ["eeabf43c-8e4c-448d-9790-4c2172c57944", "650 Gift Subs"],
        "700": ["4a9acdc7-30be-4dd1-9898-fc9e42b3d304", "700 Gift Subs"],
        "750": ["ca17277c-53e5-422b-8bb4-7c5dcdb0ac67", "750 Gift Subs"],
        "800": ["9c1fb96d-0579-43d7-ba94-94672eaef63a", "800 Gift Subs"],
        "850": ["cc924aaf-dfd4-4f3f-822a-f5a87eb24069", "850 Gift Subs"],
        "900": ["193d86f6-83e1-428c-9638-d6ca9e408166", "900 Gift Subs"],
        "950": ["7ce130bd-6f55-40cc-9231-e2a4cb712962", "950 Gift Subs"],
    },
    subscriber: {
        "0": ["5d9f2208-5dd8-11e7-8513-2ff4adfae661", "Subscriber"],
        "1": ["5d9f2208-5dd8-11e7-8513-2ff4adfae661", "Subscriber"],
        "2": ["25a03e36-2bb2-4625-bd37-d6d9d406238d", "2-Month Subscriber"],
        "3": ["e8984705-d091-4e54-8241-e53b30a84b0e", "3-Month Subscriber"],
        "4": ["2d2485f6-d19b-4daa-8393-9493b019156b", "6-Month Subscriber"],
        "5": ["b4e6b13a-a76f-4c56-87e1-9375a7aaa610", "9-Month Subscriber"],
        "6": ["ed51a614-2c44-4a60-80b6-62908436b43a", "6-Month Subscriber"],
    },
    "subtember-2024": {
        "1": ["4149750c-9582-4515-9e22-da7d5437643b", "SUBtember 2024"],
    },
    "subtember-2025": {
        "1": ["a9c01f28-179e-486d-a4c7-2277e4f6adb4", "SUBtember 2025"],
    },
    superhot_1: {
        "1": ["c5a06922-83b5-40cb-885f-bcffd3cd6c68", "Superhot"],
    },
    "superultracombo-2023": {
        "1": ["5864739a-5e58-4623-9450-a2c0555ef90b", "SuperUltraCombo 2023"],
    },
    "support-a-streamer-ho26-badge": {
        "1": [
            "fe0814c3-87f9-40cb-95b5-d1e7453f289d",
            "Support a Streamer HO'26",
        ],
    },
    "survival-cup-4": {
        "1": ["9ff55f50-2c2a-40c2-9863-158d5ac2d5fd", "Survival Cup 4"],
    },
    "tft-paris-open": {
        "1": ["c5688799-c50c-4878-b451-de78f3ef6a56", "TFT Paris Open"],
    },
    "the-first-descendant-badge": {
        "1": [
            "a56ef091-e8cd-49bd-9de9-7b342c9a7e7e",
            "The First Descendant Badge",
        ],
    },
    "the-game-awards-2023": {
        "1": ["10cf46de-61e7-4a42-807a-7898408ce352", "The Game Awards 2023"],
    },
    "the-golden-predictor-of-the-game-awards-2023": {
        "1": [
            "c84c4dd7-9318-4e8b-9f01-1612d3f83dae",
            "The Golden Predictor of the Game Awards 2023",
        ],
    },
    "the-man-without-fear": {
        "1": ["4ca893e7-6ee3-4437-acdd-071340913d3c", "The Man Without Fear"],
    },
    "the-onryos-mask": {
        "1": ["e0d21894-8d58-4266-9127-b1bd61177899", "The Onryō's Mask"],
    },
    "the-surge_1": {
        "1": ["c9f69d89-31c8-41aa-843b-fee956dfbe23", "The Surge"],
    },
    "the-surge_2": {
        "1": ["2c4d7e95-e138-4dde-a783-7956a8ecc408", "The Surge"],
    },
    "the-surge_3": {
        "1": ["0a8fc2d4-3125-4ccb-88db-e970dfbee189", "The Surge"],
    },
    "this-war-of-mine_1": {
        "1": ["6a20f814-cb2c-414e-89cc-f8dd483e1785", "This War of Mine"],
    },
    "titan-souls_1": {
        "1": ["092a7ce2-709c-434f-8df4-a6b075ef867d", "Titan Souls"],
    },
    "together-for-good-25---good-badge": {
        "1": [
            "192fb627-82b3-46e8-95d3-ac9feba4b1bc",
            "Together for Good '25 - Good Badge",
        ],
    },
    "together-for-good-25---gooder-badge": {
        "1": [
            "84a37e81-9d61-4c29-970e-64a32ec040c7",
            "Together for Good '25 - Gooder Badge",
        ],
    },
    "together-for-good-25---goodest-badge": {
        "1": [
            "928b8033-3777-49cb-a056-230135a08a62",
            "Together for Good '25 - Goodest Badge",
        ],
    },
    "together-for-good-25---wicked-dub-badge": {
        "1": [
            "9ddae219-6674-4fbc-add9-6e4e6572ea8e",
            "Together for Good '25 - Wicked Dub Badge",
        ],
    },
    "total-war-anniversary": {
        "1": ["17604bfd-aeb6-427d-bd0e-cae93bed6f36", "Total War Anniversary"],
    },
    "touch-grass": {
        "1": ["51f536c1-96ca-495b-bc11-150c857a6d54", "Touch Grass"],
    },
    "treasure-adventure-world_1": {
        "1": [
            "59810027-2988-4b0d-b88d-fc414c751305",
            "Treasure Adventure World",
        ],
    },
    turbo: {
        "1": ["bd444ec6-8f34-4bf9-91f4-af1e3428d80f", "Turbo"],
    },
    "twitch-dj": {
        "1": ["cf91bbc0-0332-413a-a7f3-e36bac08b624", "Twitch DJ"],
    },
    "twitch-intern-2022": {
        "1": ["91ed38ea-32fe-4f14-8db1-852537d19aa5", "Twitch Intern 2022"],
    },
    "twitch-intern-2023": {
        "1": ["e239e7e0-e373-4fdf-b95e-3469aec28485", "Twitch Intern 2023"],
    },
    "twitch-intern-2024": {
        "1": ["ae96ce48-e764-4232-aa48-d9abf9a5fdab", "Twitch Intern 2024"],
    },
    "twitch-recap-2023": {
        "1": ["4d9e9812-ba9b-48a6-8690-13f3f338ee65", "Twitch Recap 2023"],
    },
    "twitch-recap-2024": {
        "1": ["72f2a6ac-3d9b-4406-b9e9-998b27182f61", "Twitch Recap 2024"],
    },
    "twitch-recap-2025": {
        "1": ["48b26ab3-c9f1-4f16-b02d-fe877be389fd", "Twitch Recap 2025"],
    },
    twitchbot: {
        "1": ["df9095f6-a8a0-4cc2-bb33-d908c0adffb8", "AutoMod"],
        "2": ["8dbdfef5-0901-457f-a644-afa77ba176e5", "AutoMod"],
    },
    "twitchcon-2024---rotterdam": {
        "1": [
            "95b10c66-775c-4652-9b86-10bd3a709422",
            "TwitchCon 2024 - Rotterdam",
        ],
    },
    "twitchcon-2024---san-diego": {
        "1": [
            "6575f0d1-2dc2-4f45-a13f-a1a969dcf8fa",
            "TwitchCon 2024 - San Diego",
        ],
    },
    "twitchcon-2025---rotterdam": {
        "1": ["f4d97fd0-437f-4d8d-b4d3-4b6d18e4705b", "TwitchCon 2025"],
    },
    "twitchcon-referral-program-2025-bleedpurple": {
        "1": [
            "81952c7b-cfec-479c-a8f6-2bccc296786c",
            "TwitchCon Referral Program 2025 (bleedPurple)",
        ],
    },
    "twitchcon-referral-program-2025-chrome-star": {
        "1": [
            "d139bccf-8184-4fec-a970-cd8d81a7f51a",
            "TwitchCon Referral Program 2025 (Chrome Star)",
        ],
    },
    twitchcon2017: {
        "1": [
            "0964bed0-5c31-11e7-a90b-0739918f1d9b",
            "TwitchCon 2017 - Long Beach",
        ],
    },
    twitchcon2018: {
        "1": [
            "e68164e4-087d-4f62-81da-d3557efae3cb",
            "TwitchCon 2018 - San Jose",
        ],
    },
    twitchconAmsterdam2020: {
        "1": [
            "ed917c9a-1a45-4340-9c64-ca8be4348c51",
            "TwitchCon 2020 - Amsterdam",
        ],
    },
    twitchconEU2019: {
        "1": [
            "590eee9e-f04d-474c-90e7-b304d9e74b32",
            "TwitchCon 2019 - Berlin",
        ],
    },
    twitchconEU2022: {
        "1": [
            "e4744003-50b7-4eb8-9b47-a7b1616a30c6",
            "TwitchCon 2022 - Amsterdam",
        ],
    },
    twitchconEU2023: {
        "1": ["a8f2084e-46b9-4bb9-ae5e-00d594aafc64", "TwitchCon 2023 - Paris"],
    },
    twitchconNA2019: {
        "1": [
            "569c829d-c216-4f56-a191-3db257ed657c",
            "TwitchCon 2019 - San Diego",
        ],
    },
    twitchconNA2020: {
        "1": [
            "ed917c9a-1a45-4340-9c64-ca8be4348c51",
            "TwitchCon 2020 - North America",
        ],
    },
    twitchconNA2022: {
        "1": [
            "344d429a-0b34-48e5-a84c-14a1b5772a3a",
            "TwitchCon 2022 - San Diego",
        ],
    },
    twitchconNA2023: {
        "1": [
            "c90a753f-ab20-41bc-9c42-ede062485d2c",
            "TwitchCon 2023 - Las Vegas",
        ],
    },
    tyranny_1: {
        "1": ["0c79afdf-28ce-4b0b-9e25-4f221c30bfde", "Tyranny"],
    },
    "ugly-sweater": {
        "1": ["8eddf4ab-68f8-4ee8-a07d-9d7e8520463e", "Ugly Sweater"],
    },
    "user-anniversary": {
        "1": ["ccbbedaa-f4db-4d0b-9c2a-375de7ad947c", "Twitchiversary Badge"],
    },
    "vct-paris-2025": {
        "1": ["63c91cf1-53d1-4ee9-821f-b4d6e4144e8e", "VCT Paris 2025"],
    },
    "vga-champ-2017": {
        "1": ["03dca92e-dc69-11e7-ac5b-9f942d292dc7", "2017 VGA Champ"],
    },
    "video-games-day": {
        "1": ["34a57a67-b058-45a9-b088-da681aebc83e", "Video Games Day"],
    },
    vip: {
        "1": ["b817aba4-fad8-49e2-b88a-7cc744dfa6ec", "VIP"],
    },
    warcraft: {
        alliance: ["c4816339-bad4-4645-ae69-d1ab2076a6b0", "Alliance"],
        horde: ["de8b26b6-fd28-4e6c-bc89-3d597343800d", "Horde"],
    },
    "zevent-2024": {
        "1": ["2040d479-b815-4617-8a55-9aed027e30d0", "ZEVENT 2024"],
    },
    zevent25: {
        "1": ["7c39aa87-4659-4e8f-abaf-c29614cd8a29", "ZEVENT25"],
    },
};
